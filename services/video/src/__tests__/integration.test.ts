import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { FastifyInstance } from 'fastify';
import { createServer } from '../server.js';
import { signUploadToken, signPreviewToken, verifyUploadToken, decryptVideoKey } from '../crypto.js';
import { transcodeToEncryptedHls } from '../transcoder.js';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

describe('Video Service Integration Endpoints', () => {
  let app: FastifyInstance;
  const masterKey = 'test-master-key-min-32-chars-long-security-xyz';
  const tokenSecret = 'test-video-token-secret-min-32-chars-long-12345';
  const testStorageDir = path.join(process.cwd(), 'temp-test-storage');

  beforeAll(async () => {
    // Set test env
    process.env.DATA_DIR = testStorageDir;
    process.env.VIDEO_MASTER_KEY = masterKey;
    process.env.VIDEO_TOKEN_SECRET = tokenSecret;
    process.env.PORT = '8099';
    process.env.BASE_URL = 'http://localhost:8099';
    process.env.REDIS_URL = 'redis://127.0.0.1:6379';
    process.env.SUPABASE_URL = 'https://qwzmonsevvpbxvclnlhw.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-service-key-abcdef1234567890';

    // Ensure test directories exist
    fs.mkdirSync(path.join(testStorageDir, 'hls'), { recursive: true });
    fs.mkdirSync(path.join(testStorageDir, 'thumbnails'), { recursive: true });

    app = createServer();
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
    try {
      fs.rmSync(testStorageDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  });

  it('1. GET /health returns service status and storage info', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/health',
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.payload);
    expect(body.status).toBe('ok');
    expect(body.service).toBe('abrainoconscious-video-service');
  });

  it('2. POST /hooks/tus/pre-create rejects request without auth header with 403 and token_missing', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/hooks/tus/pre-create',
      payload: {
        Upload: {
          ID: 'upload-no-auth',
          Size: 1024 * 1024,
        },
      },
    });

    expect(res.statusCode).toBe(403);
    const body = JSON.parse(res.payload);
    expect(body.code).toBe('token_missing');
  });

  it('2b. POST /hooks/tus/pre-create rejects malformed token with 403 and token_malformed', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/hooks/tus/pre-create',
      headers: {
        'Upload-Token': 'malformed-not-three-parts',
      },
      payload: {
        Upload: {
          ID: 'upload-malformed',
          Size: 1024 * 1024,
        },
      },
    });

    expect(res.statusCode).toBe(403);
    const body = JSON.parse(res.payload);
    expect(body.code).toBe('token_malformed');
  });

  it('2c. POST /hooks/tus/pre-create rejects invalid signature with 403 and token_signature_invalid', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/hooks/tus/pre-create',
      headers: {
        'Upload-Token': 'header.payload.invalidsig',
      },
      payload: {
        Upload: {
          ID: 'upload-invalid-sig',
          Size: 1024 * 1024,
        },
      },
    });

    expect(res.statusCode).toBe(403);
    const body = JSON.parse(res.payload);
    expect(body.code).toBe('token_signature_invalid');
  });

  it('2d. POST /hooks/tus/pre-create rejects expired token with 403 and token_expired', async () => {
    const expiredToken = signUploadToken(
      {
        video_id: 'vid-expired-123',
        user_id: 'admin-user-id',
        allowed_size: 1024 * 1024,
        expires_at: Math.floor(Date.now() / 1000) - 100,
      },
      tokenSecret
    );

    const res = await app.inject({
      method: 'POST',
      url: '/hooks/tus/pre-create',
      headers: {
        'Upload-Token': expiredToken,
      },
      payload: {
        Upload: {
          ID: 'upload-expired',
          Size: 1024 * 1024,
        },
      },
    });

    expect(res.statusCode).toBe(403);
    const body = JSON.parse(res.payload);
    expect(body.code).toBe('token_expired');
  });

  it('3. Token signing & verification matches Fastify hook expectation', () => {
    const videoId = 'vid-token-test-123';
    const uploadToken = signUploadToken(
      {
        video_id: videoId,
        user_id: 'admin-user-id',
        allowed_size: 5 * 1024 * 1024 * 1024,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      },
      tokenSecret
    );

    const decoded = verifyUploadToken(uploadToken, tokenSecret);
    expect(decoded.video_id).toBe(videoId);
    expect(decoded.user_id).toBe('admin-user-id');
  });

  it('4. GET /preview/master/:videoId.m3u8 rejects invalid preview token with 403', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/preview/master/some-vid.m3u8',
      headers: {
        authorization: 'Bearer invalid-token',
      },
    });

    expect(res.statusCode).toBe(403);
  });

  it('5. GET /preview/master/:videoId.m3u8 returns master playlist with valid preview token', async () => {
    const videoId = 'test-vid-playlist-1';
    const token = signPreviewToken(
      {
        video_id: videoId,
        user_id: 'admin-user-1',
        role: 'admin',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      },
      tokenSecret
    );

    // Create a mock master playlist file in storage
    const hlsDir = path.join(testStorageDir, 'hls', videoId);
    fs.mkdirSync(hlsDir, { recursive: true });
    fs.writeFileSync(
      path.join(hlsDir, 'master.m3u8'),
      '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=896000,RESOLUTION=640x360\nstream_360p.m3u8'
    );

    const res = await app.inject({
      method: 'GET',
      url: `/preview/master/${videoId}.m3u8`,
      headers: {
        authorization: `Bearer ${token}`,
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/vnd.apple.mpegurl');
    expect(res.payload).toContain('#EXTM3U');
    expect(res.payload).toContain('stream_360p.m3u8');
  });

  it('6. Path traversal attack on segment retrieval is blocked', async () => {
    const videoId = 'test-vid-traversal';
    const token = signPreviewToken(
      {
        video_id: videoId,
        user_id: 'admin-user-1',
        role: 'admin',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      },
      tokenSecret
    );

    const res = await app.inject({
      method: 'GET',
      url: `/preview/segment/${videoId}/..%2F..%2F..%2Fetc%2Fpasswd`,
      headers: {
        authorization: `Bearer ${token}`,
      },
    });

    // Invalid segment regex rejects before reading disk
    expect([400, 403, 404]).toContain(res.statusCode);
  });

  it('7. Transcoding with generated test video produces AES-128 encrypted HLS streams and reaches ready', async () => {
    const videoId = 'test-generated-vid-ready';
    const sourceVideoPath = path.join(testStorageDir, 'test_source.mp4');
    const outputHlsDir = path.join(testStorageDir, 'hls', videoId);
    const thumbnailsDir = path.join(testStorageDir, 'thumbnails');

    // 1. Generate real 2-second MP4 test video using ffmpeg
    const gen = spawnSync('ffmpeg', [
      '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x240:rate=24',
      '-f', 'lavfi', '-i', 'sine=frequency=1000:duration=2',
      '-c:v', 'libx264', '-c:a', 'aac', '-pix_fmt', 'yuv420p',
      '-y', sourceVideoPath,
    ]);
    expect(gen.status).toBe(0);
    expect(fs.existsSync(sourceVideoPath)).toBe(true);

    // 2. Execute transcoding pipeline
    const reportedProgress: number[] = [];
    const result = await transcodeToEncryptedHls({
      videoId,
      sourcePath: sourceVideoPath,
      outputHlsDir,
      thumbnailsDir,
      masterKey,
      onProgress: async (p) => {
        reportedProgress.push(p);
      },
    });

    // 3. Confirm probe results and status
    expect(result.duration).toBeGreaterThanOrEqual(1.8);
    expect(result.width).toBe(320);
    expect(result.height).toBe(240);
    expect(result.renditions.length).toBeGreaterThan(0);
    expect(reportedProgress).toContain(100);

    // 4. Confirm HLS output files exist
    expect(fs.existsSync(path.join(outputHlsDir, 'master.m3u8'))).toBe(true);
    const masterContent = fs.readFileSync(path.join(outputHlsDir, 'master.m3u8'), 'utf-8');
    expect(masterContent).toContain('#EXTM3U');
    expect(masterContent).toContain('stream_360p.m3u8');

    // 5. Confirm AES-128 encryption key header in rendition playlist
    const renditionContent = fs.readFileSync(path.join(outputHlsDir, 'stream_360p.m3u8'), 'utf-8');
    expect(renditionContent).toContain('#EXT-X-KEY:METHOD=AES-128');
    expect(renditionContent).toContain(`URI="/preview/key/${videoId}"`);

    // 6. Confirm segments were written
    const segmentFiles = fs.readdirSync(outputHlsDir).filter((f) => f.endsWith('.ts'));
    expect(segmentFiles.length).toBeGreaterThan(0);

    // 7. Confirm plaintext key is removed
    expect(fs.existsSync(path.join(outputHlsDir, `.temp_key_${videoId}.bin`))).toBe(false);

    // 8. Confirm encrypted key can be decrypted back with master key
    const decryptedKey = decryptVideoKey(result.keyEncrypted, result.iv, masterKey);
    expect(decryptedKey.length).toBe(16);
  }, 30000);
});
