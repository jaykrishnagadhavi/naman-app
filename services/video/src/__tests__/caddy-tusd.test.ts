import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import type { Database } from '../../../../packages/shared/src/database.types';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { signUploadToken, verifyUploadToken, sanitizeToken, inspectTokenShape, TokenError } from '../crypto.js';

function getEnvConfig(): Record<string, string> {
  const env: Record<string, string> = { ...process.env } as Record<string, string>;
  const envPath = path.resolve(process.cwd(), '.env');
  if (fs.existsSync(envPath)) {
    const lines = fs.readFileSync(envPath, 'utf-8').split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
        const idx = trimmed.indexOf('=');
        const k = trimmed.slice(0, idx).trim();
        const v = trimmed.slice(idx + 1).trim();
        if (!env[k]) env[k] = v;
      }
    }
  }
  // The live resume test writes a fixture. Resolve its database strictly from local Supabase CLI.
  let rawStatus = '';
  try {
    rawStatus = execFileSync('supabase', ['status', '-o', 'json'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err: any) {
    const stderrMsg = typeof err?.stderr === 'string' ? err.stderr.trim() : '';
    throw new Error(
      `Local Supabase is unavailable ('supabase status -o json' failed). Ensure Docker is running, Supabase CLI is on PATH, and 'supabase start' succeeded before running video integration tests.${stderrMsg ? ` CLI detail: ${stderrMsg}` : ''}`
    );
  }

  let status: { API_URL?: string; SERVICE_ROLE_KEY?: string };
  try {
    status = JSON.parse(rawStatus);
  } catch {
    throw new Error("Unable to parse JSON output from 'supabase status -o json'. Ensure local Supabase finished starting cleanly.");
  }

  if (!status.API_URL || !status.SERVICE_ROLE_KEY) {
    throw new Error("Local 'supabase status -o json' output is missing API_URL or SERVICE_ROLE_KEY.");
  }

  const parsedUrl = new URL(status.API_URL);
  if (!['localhost', '127.0.0.1'].includes(parsedUrl.hostname)) {
    throw new Error(`Refusing non-local Supabase endpoint in integration tests: ${parsedUrl.origin}`);
  }

  return {
    ...env,
    SUPABASE_URL: status.API_URL,
    SUPABASE_SERVICE_ROLE_KEY: status.SERVICE_ROLE_KEY,
    SERVICE_ROLE_TOKEN: env.SERVICE_ROLE_TOKEN || 'internal-dev-service-token',
  };
}

export function normalizeUploadUrl(rawUrl: string, expectedBase: string): string {
  try {
    const baseParsed = new URL(expectedBase);
    const rawParsed = new URL(rawUrl, baseParsed);
    if (rawParsed.origin !== baseParsed.origin) {
      return `${baseParsed.origin}${rawParsed.pathname}${rawParsed.search}`;
    }
    return rawParsed.toString();
  } catch {
    return rawUrl;
  }
}

describe('Caddy & Tusd Proxy Integration', () => {
  const env = getEnvConfig();
  const caddyBase = 'http://localhost:8090';
  let supabase: SupabaseClient<Database> | null = null;
  let isCaddyRunning = false;
  let isSupabaseAccessible = false;

  const requireCaddyIntegration = process.env.REQUIRE_CADDY_INTEGRATION === 'true';

  beforeAll(async () => {
    // 1. Check if Caddy reverse-proxy is reachable
    try {
      const res = await fetch(`${caddyBase}/health`, { signal: AbortSignal.timeout(2500) });
      if (res.ok) {
        isCaddyRunning = true;
      }
    } catch {
      isCaddyRunning = false;
    }

    // 2. Check if Supabase is reachable
    if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) {
      try {
        supabase = createClient<Database>(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
          auth: { persistSession: false },
        });
        const { error } = await supabase.from('videos').select('id').limit(1);
        if (!error) {
          isSupabaseAccessible = true;
        }
      } catch {
        isSupabaseAccessible = false;
      }
    }
  });

  describe('Upload URL normalization guard', () => {
    it('rewrites proxy URLs missing the port to configured video domain', () => {
      const misreportedUrl = 'http://localhost/files/upload-12345';
      const normalized = normalizeUploadUrl(misreportedUrl, 'http://localhost:8090');
      expect(normalized).toBe('http://localhost:8090/files/upload-12345');
    });

    it('rewrites http to https for production video domain', () => {
      const httpProdUrl = 'http://video.abrainoconscious.com/files/upload-67890';
      const normalized = normalizeUploadUrl(httpProdUrl, 'https://video.abrainoconscious.com');
      expect(normalized).toBe('https://video.abrainoconscious.com/files/upload-67890');
    });

    it('preserves matching origin and port without alteration', () => {
      const correctUrl = 'http://localhost:8090/files/upload-abc';
      const normalized = normalizeUploadUrl(correctUrl, 'http://localhost:8090');
      expect(normalized).toBe('http://localhost:8090/files/upload-abc');
    });

    it('resolves relative URLs against expected base URL', () => {
      const relativeUrl = '/files/upload-def';
      const normalized = normalizeUploadUrl(relativeUrl, 'http://localhost:8090');
      expect(normalized).toBe('http://localhost:8090/files/upload-def');
    });
  });

  describe('CORS and Tus headers exposure through Caddy', () => {
    it('OPTIONS /files/ exposes required Tus headers and allows authorization headers', async () => {
      if (!isCaddyRunning) {
        if (requireCaddyIntegration) {
          throw new Error(`Caddy reverse proxy is not reachable at ${caddyBase}/health while REQUIRE_CADDY_INTEGRATION=true`);
        }
        console.warn('Skipping live Caddy OPTIONS test: Caddy not running on port 8090');
        return;
      }

      const res = await fetch(`${caddyBase}/files/`, {
        method: 'OPTIONS',
        headers: {
          Origin: 'http://localhost:5174',
          'Access-Control-Request-Method': 'PATCH',
          'Access-Control-Request-Headers': 'authorization,upload-token,upload-offset,content-type',
        },
      });

      expect(res.status).toBe(200);
      const allowHeaders = (res.headers.get('access-control-allow-headers') || '').toLowerCase();
      expect(allowHeaders).toContain('authorization');
      expect(allowHeaders).toContain('upload-token');

      const allowMethods = (res.headers.get('access-control-allow-methods') || '').toUpperCase();
      expect(allowMethods).toContain('POST');
      expect(allowMethods).toContain('HEAD');
      expect(allowMethods).toContain('PATCH');
      expect(allowMethods).toContain('OPTIONS');
    });
  });

  describe('Live chunked upload through Caddy with interruption and resumption', () => {
    let testVideoId: string;

    afterAll(async () => {
      if (supabase && testVideoId) {
        try {
          const result = await fetch(`${caddyBase}/ops/delete-video`, {
            method: 'POST', headers: { Authorization: `Bearer ${env.SERVICE_ROLE_TOKEN}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ videoId: testVideoId }),
          });
          expect(result.ok).toBe(true);
        } catch (error) { throw new Error('Failed to clean up local Caddy test media', { cause: error }); }
      }
    });

    it('creates upload through Caddy, validates Location header, uploads in chunks, interrupts and resumes with HEAD', async () => {
      if (!isCaddyRunning || !isSupabaseAccessible || !supabase) {
        if (requireCaddyIntegration) {
          throw new Error(
            `Live Caddy/TUS/Supabase integration prerequisites missing while REQUIRE_CADDY_INTEGRATION=true (isCaddyRunning=${isCaddyRunning}, isSupabaseAccessible=${isSupabaseAccessible})`
          );
        }
        console.warn('Skipping live Caddy upload test: Caddy (:8090) or Supabase is not reachable');
        return;
      }

      testVideoId = crypto.randomUUID();
      const clip = fs.readFileSync(path.resolve(process.cwd(), '../../docs/qa-step10/fixtures/test_short.mp4'));
      const fileSize = clip.length;
      const chunk1Size = Math.floor(fileSize / 2);

      // 1. Insert test record in videos table
      const { error: insertErr } = await supabase.from('videos').insert({
        id: testVideoId,
        original_filename: 'integration_caddy_chunk_test.mp4',
        size_bytes: fileSize,
        status: 'uploading',
        progress: 0,
      });
      expect(insertErr).toBeNull();

      // 2. Sign upload token
      const tokenSecret = env.VIDEO_TOKEN_SECRET || 'test-video-token-secret-min-32-chars-long-12345';
      const token = signUploadToken(
        {
          video_id: testVideoId,
          user_id: 'test-admin-caddy',
          allowed_size: 10 * 1024 * 1024,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
        },
        tokenSecret
      );

      const metadata = [
        `filename ${Buffer.from('integration_caddy_chunk_test.mp4').toString('base64')}`,
        `filetype ${Buffer.from('video/mp4').toString('base64')}`,
        `video_id ${Buffer.from(testVideoId).toString('base64')}`,
        `upload_token ${Buffer.from(token).toString('base64')}`,
      ].join(',');

      // 3. Initiate upload via POST through Caddy (:8090)
      const postRes = await fetch(`${caddyBase}/files/`, {
        method: 'POST',
        headers: {
          Origin: 'http://localhost:5174',
          'Tus-Resumable': '1.0.0',
          'Upload-Length': String(fileSize),
          'Upload-Metadata': metadata,
          'Upload-Token': token,
          Authorization: `Bearer ${token}`,
        },
      });

      expect([200, 201]).toContain(postRes.status);
      const location = postRes.headers.get('location');
      expect(location).toBeTruthy();

      // Assert Location header preserves port 8090
      const parsedLocation = new URL(location!);
      expect(parsedLocation.port).toBe('8090');
      expect(parsedLocation.pathname).toContain('/files/');

      // Assert CORS expose headers includes Location and Tus headers
      const exposeHeaders = (postRes.headers.get('access-control-expose-headers') || '').toLowerCase();
      expect(exposeHeaders).toContain('location');
      expect(exposeHeaders).toContain('upload-offset');

      // 4. Upload chunk 1 (1024 bytes) via PATCH
      const chunk1Data = clip.subarray(0, chunk1Size);
      const patch1Res = await fetch(location!, {
        method: 'PATCH',
        headers: {
          Origin: 'http://localhost:5174',
          'Tus-Resumable': '1.0.0',
          'Upload-Offset': '0',
          'Content-Type': 'application/offset+octet-stream',
          'Upload-Token': token,
          Authorization: `Bearer ${token}`,
        },
        body: chunk1Data,
      });

      expect(patch1Res.status).toBe(204);
      expect(patch1Res.headers.get('upload-offset')).toBe(String(chunk1Size));

      // 5. Simulate network interruption and query offset via HEAD to resume
      const headRes = await fetch(location!, {
        method: 'HEAD',
        headers: {
          Origin: 'http://localhost:5174',
          'Tus-Resumable': '1.0.0',
          'Upload-Token': token,
          Authorization: `Bearer ${token}`,
        },
      });

      expect(headRes.status).toBe(200);
      const resumedOffset = headRes.headers.get('upload-offset');
      expect(resumedOffset).toBe(String(chunk1Size));

      // 6. Finish upload with chunk 2 (1024 bytes) starting from resumed offset
      const chunk2Data = clip.subarray(chunk1Size);
      const patch2Res = await fetch(location!, {
        method: 'PATCH',
        headers: {
          Origin: 'http://localhost:5174',
          'Tus-Resumable': '1.0.0',
          'Upload-Offset': resumedOffset!,
          'Content-Type': 'application/offset+octet-stream',
          'Upload-Token': token,
          Authorization: `Bearer ${token}`,
        },
        body: chunk2Data,
      });

      expect(patch2Res.status).toBe(204);
      expect(patch2Res.headers.get('upload-offset')).toBe(String(fileSize));

      // tusd hands the completed upload to the worker and removes its temporary URL.
      await expect.poll(async () => {
        const { data, error } = await supabase!.from('videos').select('status').eq('id', testVideoId).single();
        if (error) throw error;
        return data.status;
      }, { timeout: 25000 }).toBe('ready');
    }, 35000);
  });

  describe('Upload Token Verifier Tolerances & Error Codes', () => {
    const tokenSecret = env.VIDEO_TOKEN_SECRET || 'test-video-token-secret-min-32-chars-long-12345';
    const videoId = 'test-vid-tolerances-123';

    it('accepts raw tokens, Bearer-prefixed tokens, whitespace, and comma-concatenated duplicate tokens', () => {
      const rawToken = signUploadToken(
        {
          video_id: videoId,
          user_id: 'admin-tolerance-user',
          allowed_size: 1024,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
        },
        tokenSecret
      );

      // Raw token
      const p1 = verifyUploadToken(rawToken, tokenSecret, videoId);
      expect(p1.video_id).toBe(videoId);

      // Bearer-prefixed
      const p2 = verifyUploadToken(`Bearer ${rawToken}`, tokenSecret, videoId);
      expect(p2.video_id).toBe(videoId);

      // Whitespace
      const p3 = verifyUploadToken(`   ${rawToken}   `, tokenSecret, videoId);
      expect(p3.video_id).toBe(videoId);

      // Comma-concatenated (simulating duplicate setRequestHeader in XHR)
      const p4 = verifyUploadToken(`${rawToken}, ${rawToken}`, tokenSecret, videoId);
      expect(p4.video_id).toBe(videoId);
    });

    it('returns specific error codes for missing, malformed, expired, and mismatched tokens', () => {
      // 1. Missing
      try {
        verifyUploadToken('', tokenSecret);
        expect.unreachable('Should have thrown');
      } catch (err: any) {
        expect(err).toBeInstanceOf(TokenError);
        expect(err.code).toBe('token_missing');
      }

      // 2. Malformed (not 3 dot-separated parts)
      try {
        verifyUploadToken('not-a-valid-token', tokenSecret);
        expect.unreachable('Should have thrown');
      } catch (err: any) {
        expect(err).toBeInstanceOf(TokenError);
        expect(err.code).toBe('token_malformed');
      }

      // 2b. Invalid signature
      try {
        verifyUploadToken('eyJhbGciOiJIUzI1NiJ9.eyJ2aWRlb19pZCI6IjEyMyIsImV4cGlyZXNfYXQiOjk5OTk5OTk5OTl9.invalidsignature', tokenSecret);
        expect.unreachable('Should have thrown');
      } catch (err: any) {
        expect(err).toBeInstanceOf(TokenError);
        expect(err.code).toBe('token_signature_invalid');
      }

      // 3. Expired
      const expiredToken = signUploadToken(
        {
          video_id: videoId,
          user_id: 'admin-user',
          allowed_size: 1024,
          expires_at: Math.floor(Date.now() / 1000) - 100,
        },
        tokenSecret
      );
      try {
        verifyUploadToken(expiredToken, tokenSecret);
        expect.unreachable('Should have thrown');
      } catch (err: any) {
        expect(err).toBeInstanceOf(TokenError);
        expect(err.code).toBe('token_expired');
      }

      // 4. Video mismatch
      const validToken = signUploadToken(
        {
          video_id: videoId,
          user_id: 'admin-user',
          allowed_size: 1024,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
        },
        tokenSecret
      );
      try {
        verifyUploadToken(validToken, tokenSecret, 'other-video-uuid');
        expect.unreachable('Should have thrown');
      } catch (err: any) {
        expect(err).toBeInstanceOf(TokenError);
        expect(err.code).toBe('token_video_mismatch');
      }
    });

    it('inspectTokenShape reports structure without revealing secret content', () => {
      const shape = inspectTokenShape('Bearer part1.part2.part3');
      expect(shape.hasBearerPrefix).toBe(true);
      expect(shape.partsCount).toBe(3);
      expect(shape.isEmpty).toBe(false);

      const emptyShape = inspectTokenShape('   ');
      expect(emptyShape.isEmpty).toBe(true);
      expect(emptyShape.partsCount).toBe(0);
    });
  });
});
