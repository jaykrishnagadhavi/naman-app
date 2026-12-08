import crypto from 'crypto';
import { describe, expect, it } from 'vitest';
import {
  decryptVideoKey,
  encryptVideoKey,
  signPreviewToken,
  signUploadToken,
  verifyPreviewToken,
  verifyUploadToken,
} from '../crypto.js';
import { validateVideoBuffer } from '../magic.js';
import { buildRenditionLadder, cleanFilenameToTitle } from '../transcoder.js';

const MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TOKEN_SECRET = 'video-token-secret-for-vitest-testing-min-32-chars';

describe('Video Service: Cryptographic Key Encryption & Decryption (AES-256-GCM)', () => {
  it('encrypts and decrypts a 16-byte HLS key roundtrip', () => {
    const rawKey = crypto.randomBytes(16);
    const { key_encrypted, iv } = encryptVideoKey(rawKey, MASTER_KEY);

    expect(key_encrypted).toBeDefined();
    expect(iv).toBeDefined();
    expect(iv.length).toBe(24); // 12 bytes = 24 hex characters

    const decrypted = decryptVideoKey(key_encrypted, iv, MASTER_KEY);
    expect(decrypted.equals(rawKey)).toBe(true);
  });

  it('rejects tampered ciphertext with GCM authentication failure', () => {
    const rawKey = crypto.randomBytes(16);
    const { key_encrypted, iv } = encryptVideoKey(rawKey, MASTER_KEY);

    // Tamper single hex character
    const tampered = key_encrypted.slice(0, -2) + (key_encrypted.slice(-2) === 'aa' ? 'bb' : 'aa');

    expect(() => decryptVideoKey(tampered, iv, MASTER_KEY)).toThrow();
  });

  it('rejects wrong IV with GCM authentication failure', () => {
    const rawKey = crypto.randomBytes(16);
    const { key_encrypted } = encryptVideoKey(rawKey, MASTER_KEY);
    const fakeIv = crypto.randomBytes(12).toString('hex');

    expect(() => decryptVideoKey(key_encrypted, fakeIv, MASTER_KEY)).toThrow();
  });
});

describe('Video Service: Token Signing & Verification (HMAC-SHA256)', () => {
  it('signs and verifies a valid upload token', () => {
    const now = Math.floor(Date.now() / 1000);
    const token = signUploadToken(
      {
        video_id: '00000000-0000-0000-0000-000000000001',
        user_id: '11111111-1111-1111-1111-111111111111',
        allowed_size: 500 * 1024 * 1024,
        expires_at: now + 3600,
      },
      TOKEN_SECRET
    );

    const payload = verifyUploadToken(token, TOKEN_SECRET);
    expect(payload.video_id).toBe('00000000-0000-0000-0000-000000000001');
    expect(payload.allowed_size).toBe(500 * 1024 * 1024);
  });

  it('rejects an expired token', () => {
    const pastTime = Math.floor(Date.now() / 1000) - 100;
    const token = signUploadToken(
      {
        video_id: '00000000-0000-0000-0000-000000000001',
        user_id: '11111111-1111-1111-1111-111111111111',
        allowed_size: 100000,
        expires_at: pastTime,
      },
      TOKEN_SECRET
    );

    expect(() => verifyUploadToken(token, TOKEN_SECRET)).toThrow('Token has expired');
  });

  it('rejects tampered token signature', () => {
    const now = Math.floor(Date.now() / 1000);
    const token = signUploadToken(
      {
        video_id: '00000000-0000-0000-0000-000000000001',
        user_id: '11111111-1111-1111-1111-111111111111',
        allowed_size: 100000,
        expires_at: now + 3600,
      },
      TOKEN_SECRET
    );

    const parts = token.split('.');
    const tampered = `${parts[0]}.${parts[1]}.badsignature`;
    expect(() => verifyUploadToken(tampered, TOKEN_SECRET)).toThrow();
  });

  it('signs and verifies an admin preview token', () => {
    const now = Math.floor(Date.now() / 1000);
    const token = signPreviewToken(
      {
        video_id: '00000000-0000-0000-0000-000000000001',
        user_id: '11111111-1111-1111-1111-111111111111',
        role: 'admin',
        expires_at: now + 900,
      },
      TOKEN_SECRET
    );

    const payload = verifyPreviewToken(token, TOKEN_SECRET);
    expect(payload.role).toBe('admin');
  });

  it('rejects preview token signed with student role', () => {
    const now = Math.floor(Date.now() / 1000);
    const token = signPreviewToken(
      {
        video_id: '00000000-0000-0000-0000-000000000001',
        user_id: '11111111-1111-1111-1111-111111111111',
        role: 'student' as any,
        expires_at: now + 900,
      },
      TOKEN_SECRET
    );

    expect(() => verifyPreviewToken(token, TOKEN_SECRET)).toThrow('Unauthorized role for preview token');
  });
});

describe('Video Service: Magic-Byte Video Header Detection', () => {
  it('detects MP4 ISO container', () => {
    const buffer = Buffer.alloc(32);
    buffer.write('ftyp', 4, 'ascii');
    buffer.write('isom', 8, 'ascii');

    const result = validateVideoBuffer(buffer);
    expect(result.valid).toBe(true);
    expect(result.format).toBe('mp4');
  });

  it('detects QuickTime MOV container', () => {
    const buffer = Buffer.alloc(32);
    buffer.write('ftyp', 4, 'ascii');
    buffer.write('qt  ', 8, 'ascii');

    const result = validateVideoBuffer(buffer);
    expect(result.valid).toBe(true);
    expect(result.format).toBe('mov');
  });

  it('detects MKV / WebM container via EBML header', () => {
    const buffer = Buffer.alloc(32);
    buffer[0] = 0x1a;
    buffer[1] = 0x45;
    buffer[2] = 0xdf;
    buffer[3] = 0xa3;

    const result = validateVideoBuffer(buffer);
    expect(result.valid).toBe(true);
    expect(result.format).toBe('mkv');
  });

  it('rejects non-video file buffers', () => {
    const textBuffer = Buffer.from('This is a plain text file or script\n');
    const result = validateVideoBuffer(textBuffer);
    expect(result.valid).toBe(false);
    expect(result.error).toContain('Unsupported or invalid video format');
  });
});

describe('Video Service: Rendition Ladder Builder (Never Upscales)', () => {
  it('builds full 4-tier ladder for 1080p (or higher) source', () => {
    const ladder = buildRenditionLadder(1920, 1080);
    const names = ladder.map((r) => r.name);
    expect(names).toEqual(['360p', '480p', '720p', '1080p']);
  });

  it('does NOT include 1080p for 720p source', () => {
    const ladder = buildRenditionLadder(1280, 720);
    const names = ladder.map((r) => r.name);
    expect(names).toEqual(['360p', '480p', '720p']);
    expect(names).not.toContain('1080p');
  });

  it('does NOT upscale 480p source to 720p or 1080p', () => {
    const ladder = buildRenditionLadder(854, 480);
    const names = ladder.map((r) => r.name);
    expect(names).toEqual(['360p', '480p']);
  });

  it('always preserves 360p baseline for 360p source', () => {
    const ladder = buildRenditionLadder(640, 360);
    const names = ladder.map((r) => r.name);
    expect(names).toEqual(['360p']);
  });
});

describe('Video Service: Filename to Clean Title Parser', () => {
  it('cleans numbered prefixes, underscores, and formats to Title Case', () => {
    expect(cleanFilenameToTitle('01_morning_resilience_routine.mp4')).toBe('Morning Resilience Routine');
    expect(cleanFilenameToTitle('02-how-to-meditate-deeply.mov')).toBe('How To Meditate Deeply');
    expect(cleanFilenameToTitle('3. contemplation_exercise.mkv')).toBe('Contemplation Exercise');
    expect(cleanFilenameToTitle('12_breathwork_advanced.webm')).toBe('Breathwork Advanced');
  });

  it('handles edge case filenames cleanly', () => {
    expect(cleanFilenameToTitle('intro.mp4')).toBe('Intro');
    expect(cleanFilenameToTitle('.mp4')).toBe('Untitled Lesson');
  });
});

describe('Video Service: Security & Path Traversal Protections', () => {
  it('segment filename validation blocks directory traversal payloads', () => {
    const segmentRegex = /^[a-zA-Z0-9_-]+\.ts$/;

    expect(segmentRegex.test('segment_360p_001.ts')).toBe(true);
    expect(segmentRegex.test('../../etc/passwd')).toBe(false);
    expect(segmentRegex.test('../../../windows/win.ini')).toBe(false);
    expect(segmentRegex.test('segment_001.ts\0.exe')).toBe(false);
    expect(segmentRegex.test('segment_001.mp4')).toBe(false);
  });

  it('rejects tokens with expires_at = 0', () => {
    const token = signUploadToken(
      {
        video_id: '00000000-0000-0000-0000-000000000001',
        user_id: '11111111-1111-1111-1111-111111111111',
        allowed_size: 10000,
        expires_at: 0,
      },
      TOKEN_SECRET
    );

    expect(() => verifyUploadToken(token, TOKEN_SECRET)).toThrow('Missing valid expires_at');
  });
});

