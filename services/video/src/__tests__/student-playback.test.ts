import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FastifyInstance } from 'fastify';
import {
  clearMemoryAntiScrapingStateForTests,
  evaluateAntiScraping,
} from '../anti-scraping.js';
import { createServer } from '../server.js';
import { encryptVideoKey, signPreviewToken, signStudentToken } from '../crypto.js';
import crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

describe('Video Service: Student Playback & Anti-Piracy Endpoints', () => {
  let app: FastifyInstance;
  const masterKey = 'test-master-key-min-32-chars-long-security-xyz';
  const tokenSecret = 'test-video-token-secret-min-32-chars-long-12345';
  const testStorageDir = path.join(process.cwd(), 'temp-student-test-storage');
  const testVideoId = '11111111-2222-3333-4444-555555555555';
  const otherVideoId = '99999999-8888-7777-6666-555555555555';
  const testUserId = 'user-student-123';
  const testLessonId = 'lesson-student-456';
  const testSessionId = 'session-student-789';

  beforeAll(async () => {
    process.env.DATA_DIR = testStorageDir;
    process.env.VIDEO_MASTER_KEY = masterKey;
    process.env.VIDEO_TOKEN_SECRET = tokenSecret;
    process.env.PORT = '8098';
    process.env.BASE_URL = 'http://localhost:8098';
    process.env.REDIS_URL = 'redis://127.0.0.1:6379';
    process.env.SUPABASE_URL = 'https://qwzmonsevvpbxvclnlhw.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-service-key-abcdef1234567890';

    // Create mock video HLS folder on disk
    const videoHlsDir = path.join(testStorageDir, 'hls', testVideoId);
    fs.mkdirSync(videoHlsDir, { recursive: true });

    // Write mock master.m3u8
    fs.writeFileSync(
      path.join(videoHlsDir, 'master.m3u8'),
      '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1400000,RESOLUTION=1280x720\nstream_720p.m3u8\n'
    );

    // Write mock stream_720p.m3u8 (using /preview/key prefix like real transcoder)
    fs.writeFileSync(
      path.join(videoHlsDir, 'stream_720p.m3u8'),
      '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="/preview/key/' +
        testVideoId +
        '",IV=0x01\n#EXTINF:6.000000,\nsegment_000.ts\n#EXT-X-ENDLIST\n'
    );

    // Write mock subtitle track
    fs.writeFileSync(
      path.join(videoHlsDir, 'en.vtt'),
      'WEBVTT\n\n00:00:00.000 --> 00:00:04.000\nWelcome to the lesson.\n'
    );

    // Write mock segment_000.ts
    fs.writeFileSync(
      path.join(videoHlsDir, 'segment_000.ts'),
      Buffer.from([0x47, 0x40, 0x00, 0x10, 0x00, 0x00])
    );

    app = createServer();
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
    try {
      fs.rmSync(testStorageDir, { recursive: true, force: true });
    } catch {}
  });

  function getStudentToken(videoId = testVideoId, expiresOffset = 300) {
    const now = Math.floor(Date.now() / 1000);
    return signStudentToken(
      {
        role: 'student',
        user_id: testUserId,
        video_id: videoId,
        lesson_id: testLessonId,
        device_id: 'dev-1',
        session_id: testSessionId,
        token_session_id: 'tok-sess-1',
        expires_at: now + expiresOffset,
      },
      tokenSecret
    );
  }

  function getPreviewToken(videoId = testVideoId) {
    const now = Math.floor(Date.now() / 1000);
    return signPreviewToken(
      {
        role: 'admin',
        user_id: 'admin-1',
        video_id: videoId,
        expires_at: now + 300,
      },
      tokenSecret
    );
  }

  it('1. GET /student/master/:videoId.m3u8 rejects missing token with 401', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/student/master/${testVideoId}.m3u8`,
    });
    expect(res.statusCode).toBe(401);
  });

  it('2. GET /student/master/:videoId.m3u8 rejects preview token on student route with 403', async () => {
    const previewToken = getPreviewToken();
    const res = await app.inject({
      method: 'GET',
      url: `/student/master/${testVideoId}.m3u8`,
      headers: { authorization: `Bearer ${previewToken}` },
    });
    expect(res.statusCode).toBe(403);
    const body = JSON.parse(res.payload);
    expect(body.error).toContain('student token required');
  });

  it('3. GET /preview/master/:videoId.m3u8 rejects student token on preview route with 403', async () => {
    const studentToken = getStudentToken();
    const res = await app.inject({
      method: 'GET',
      url: `/preview/master/${testVideoId}.m3u8`,
      headers: { authorization: `Bearer ${studentToken}` },
    });
    expect(res.statusCode).toBe(403);
    const body = JSON.parse(res.payload);
    expect(body.error).toContain('Unauthorized role for preview token');
  });

  it('4. GET /student/master/:videoId.m3u8 rejects token for different video id with 403', async () => {
    const studentToken = getStudentToken(otherVideoId);
    const res = await app.inject({
      method: 'GET',
      url: `/student/master/${testVideoId}.m3u8`,
      headers: { authorization: `Bearer ${studentToken}` },
    });
    expect(res.statusCode).toBe(403);
    const body = JSON.parse(res.payload);
    expect(body.error).toContain('Token not valid for this video');
  });

  it('5. GET /student/master/:videoId.m3u8 serves master playlist with Bearer header and rewrites rendition URLs', async () => {
    const studentToken = getStudentToken();
    const res = await app.inject({
      method: 'GET',
      url: `/student/master/${testVideoId}.m3u8`,
      headers: { authorization: `Bearer ${studentToken}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/vnd.apple.mpegurl');
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.payload).toContain(`/student/rendition/${testVideoId}/720p.m3u8`);
    expect(res.payload).not.toContain('?token=');
  });

  it('6. GET /student/master/:videoId.m3u8 serves master playlist with ?token= query parameter and rewrites child stream links', async () => {
    const studentToken = getStudentToken();
    const res = await app.inject({
      method: 'GET',
      url: `/student/master/${testVideoId}.m3u8?token=${encodeURIComponent(studentToken)}`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.payload).toContain(`/student/rendition/${testVideoId}/720p.m3u8?token=`);
  });

  it('7. GET /student/rendition/:videoId/:resolution.m3u8 rewrites key & segments for BOTH Bearer and ?token= modes', async () => {
    const studentToken = getStudentToken();

    // Bearer mode (hls.js)
    const bearerRes = await app.inject({
      method: 'GET',
      url: `/student/rendition/${testVideoId}/720p.m3u8`,
      headers: { authorization: `Bearer ${studentToken}` },
    });
    expect(bearerRes.statusCode).toBe(200);
    expect(bearerRes.payload).toContain(`/student/key/${testVideoId}`);
    expect(bearerRes.payload).not.toContain(`/preview/key/${testVideoId}`);
    expect(bearerRes.payload).toContain(`/student/segment/${testVideoId}/segment_000.ts`);

    // Query token mode (Safari native HLS)
    const queryRes = await app.inject({
      method: 'GET',
      url: `/student/rendition/${testVideoId}/720p.m3u8?token=${encodeURIComponent(studentToken)}`,
    });
    expect(queryRes.statusCode).toBe(200);
    expect(queryRes.payload).toContain(`/student/segment/${testVideoId}/segment_000.ts?token=`);
    expect(queryRes.payload).toContain(`/student/key/${testVideoId}?token=`);
  });

  it('8. GET /student/rendition/:videoId/:resolution.m3u8 rejects invalid resolution with 400', async () => {
    const studentToken = getStudentToken();
    const res = await app.inject({
      method: 'GET',
      url: `/student/rendition/${testVideoId}/invalid.m3u8`,
      headers: { authorization: `Bearer ${studentToken}` },
    });
    expect(res.statusCode).toBe(400);
  });

  it('9. GET /student/segment/:videoId/:segment serves segment with valid token and private cache headers', async () => {
    const studentToken = getStudentToken();
    const res = await app.inject({
      method: 'GET',
      url: `/student/segment/${testVideoId}/segment_000.ts`,
      headers: { authorization: `Bearer ${studentToken}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('video/mp2t');
    expect(res.headers['cache-control']).toContain('private');
    expect(res.rawPayload.length).toBe(6);
  });

  it('10. GET /student/segment/:videoId/:segment rejects invalid filename format with 400', async () => {
    const studentToken = getStudentToken();
    const res = await app.inject({
      method: 'GET',
      url: `/student/segment/${testVideoId}/invalid_segment.php`,
      headers: { authorization: `Bearer ${studentToken}` },
    });
    expect(res.statusCode).toBe(400);

    const res2 = await app.inject({
      method: 'GET',
      url: `/student/segment/${testVideoId}/segment_000.mp4`,
      headers: { authorization: `Bearer ${studentToken}` },
    });
    expect(res2.statusCode).toBe(400);
  });

  it('11. GET /student/subtitles/:videoId/:filename serves VTT with token and rejects invalid paths', async () => {
    const studentToken = getStudentToken();
    const okRes = await app.inject({
      method: 'GET',
      url: `/student/subtitles/${testVideoId}/en.vtt`,
      headers: { authorization: `Bearer ${studentToken}` },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.headers['content-type']).toContain('text/vtt');
    expect(okRes.payload).toContain('WEBVTT');

    const badRes = await app.inject({
      method: 'GET',
      url: `/student/subtitles/${testVideoId}/..%2Fsecret.txt`,
      headers: { authorization: `Bearer ${studentToken}` },
    });
    expect(badRes.statusCode).toBe(400);
  });

  it('12. Origin and Referer allow-list blocks disallowed origins on /student/* with 403', async () => {
    const studentToken = getStudentToken();
    const badOriginRes = await app.inject({
      method: 'GET',
      url: `/student/master/${testVideoId}.m3u8`,
      headers: {
        authorization: `Bearer ${studentToken}`,
        origin: 'https://evil-scraper.test',
      },
    });
    expect(badOriginRes.statusCode).toBe(403);

    const badRefererRes = await app.inject({
      method: 'GET',
      url: `/student/segment/${testVideoId}/segment_000.ts`,
      headers: {
        authorization: `Bearer ${studentToken}`,
        referer: 'https://evil-abrainoconscious.com/steal',
      },
    });
    expect(badRefererRes.statusCode).toBe(403);

    const goodOriginRes = await app.inject({
      method: 'GET',
      url: `/student/master/${testVideoId}.m3u8`,
      headers: {
        authorization: `Bearer ${studentToken}`,
        origin: 'http://localhost:5173',
      },
    });
    expect(goodOriginRes.statusCode).toBe(200);
  });

  it('13. GET /student/key/:videoId never serves AES key without valid student token', async () => {
    const missingRes = await app.inject({
      method: 'GET',
      url: `/student/key/${testVideoId}`,
    });
    expect(missingRes.statusCode).toBe(401);

    const previewRes = await app.inject({
      method: 'GET',
      url: `/student/key/${testVideoId}`,
      headers: { authorization: `Bearer ${getPreviewToken()}` },
    });
    expect(previewRes.statusCode).toBe(403);
  });

  it('14. Direct access to /originals or /hls paths returns 404', async () => {
    const res1 = await app.inject({ method: 'GET', url: `/originals/${testVideoId}.mp4` });
    const res2 = await app.inject({ method: 'GET', url: `/hls/${testVideoId}/master.m3u8` });
    expect(res1.statusCode).toBe(404);
    expect(res2.statusCode).toBe(404);
  });

  it('15. Anti-scraping flags and returns 429 on >4x real-time speed with Redis state + batched piracy_flags write', async () => {
    clearMemoryAntiScrapingStateForTests();
    const insertedFlags: Array<Record<string, unknown>> = [];
    const redisStore = new Map<string, string>();
    const fakeRedis = {
      status: 'ready',
      async get(k: string) {
        return redisStore.get(k) ?? null;
      },
      async set(k: string, v: string) {
        redisStore.set(k, v);
        return 'OK';
      },
    };
    const fakeSupabase = {
      from(table: string) {
        if (table === 'video_sessions') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    is_active: true,
                    position_seconds: 0,
                    last_heartbeat_at: new Date(1_000_000).toISOString(),
                  },
                  error: null,
                }),
              }),
            }),
            update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
          };
        }
        if (table === 'piracy_flags') {
          return {
            insert: async (row: Record<string, unknown>) => {
              insertedFlags.push(row);
              return { error: null };
            },
          };
        }
        return {};
      },
    } as any;

    // Simulate 6 segments (36s of media) pulled over 5 seconds (>7x speed)
    for (let i = 0; i < 5; i++) {
      const r = await evaluateAntiScraping({
        sessionId: 'sess-speed-1',
        userId: testUserId,
        videoId: testVideoId,
        segment: `segment_720p_00${i}.ts`,
        nowMs: 1_000_000 + i * 1000,
        redis: fakeRedis,
        supabase: fakeSupabase,
      });
      expect(r.allowed).toBe(true);
    }

    const blocked = await evaluateAntiScraping({
      sessionId: 'sess-speed-1',
      userId: testUserId,
      videoId: testVideoId,
      segment: 'segment_720p_005.ts',
      nowMs: 1_004_500,
      redis: fakeRedis,
      supabase: fakeSupabase,
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.rule).toBe('speed');
    expect(insertedFlags.length).toBe(1);
    expect(insertedFlags[0].type).toBe('scraping');
  });

  it('16. Anti-scraping flags and returns 429 when requesting >60s ahead of declared position', async () => {
    clearMemoryAntiScrapingStateForTests();
    const insertedFlags: Array<Record<string, unknown>> = [];
    const redisStore = new Map<string, string>();
    const fakeRedis = {
      status: 'ready',
      async get(k: string) {
        return redisStore.get(k) ?? null;
      },
      async set(k: string, v: string) {
        redisStore.set(k, v);
        return 'OK';
      },
    };
    const now = 2_000_000;
    const fakeSupabase = {
      from(table: string) {
        if (table === 'video_sessions') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    is_active: true,
                    position_seconds: 10,
                    last_heartbeat_at: new Date(now).toISOString(),
                  },
                  error: null,
                }),
              }),
            }),
            update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
          };
        }
        if (table === 'piracy_flags') {
          return {
            insert: async (row: Record<string, unknown>) => {
              insertedFlags.push(row);
              return { error: null };
            },
          };
        }
        return {};
      },
    } as any;

    // Request 3 segments around 180s..192s (segment index 30, 31, 32 -> >170s ahead of position 10s)
    const r1 = await evaluateAntiScraping({
      sessionId: 'sess-ahead-1',
      userId: testUserId,
      videoId: testVideoId,
      segment: 'segment_720p_030.ts',
      nowMs: now + 1000,
      redis: fakeRedis,
      supabase: fakeSupabase,
    });
    const r2 = await evaluateAntiScraping({
      sessionId: 'sess-ahead-1',
      userId: testUserId,
      videoId: testVideoId,
      segment: 'segment_720p_031.ts',
      nowMs: now + 6000,
      redis: fakeRedis,
      supabase: fakeSupabase,
    });
    const r3 = await evaluateAntiScraping({
      sessionId: 'sess-ahead-1',
      userId: testUserId,
      videoId: testVideoId,
      segment: 'segment_720p_032.ts',
      nowMs: now + 11000,
      redis: fakeRedis,
      supabase: fakeSupabase,
    });

    expect(r1.allowed).toBe(true);
    expect(r2.allowed).toBe(true);
    expect(r3.allowed).toBe(false);
    expect(r3.statusCode).toBe(429);
    expect(r3.rule).toBe('ahead');
    expect(insertedFlags.length).toBe(1);
    expect(insertedFlags[0].type).toBe('scraping');
  });
});
