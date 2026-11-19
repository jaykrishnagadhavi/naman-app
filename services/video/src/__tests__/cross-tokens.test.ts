// services/video/src/__tests__/cross-tokens.test.ts
// Cross-check test: tokens created by Supabase Edge Function helpers verify inside services/video verifier.

import { describe, expect, it } from 'vitest';
import {
  createPreviewToken as createEdgePreviewToken,
  createUploadToken as createEdgeUploadToken,
} from '../../../../supabase/functions/_shared/video-tokens.js';
import { verifyPreviewToken, verifyUploadToken } from '../crypto.js';

const FIXED_SECRET = 'fixed-obviously-fake-secret-for-cross-check-32ch';
const WRONG_SECRET = 'wrong-obviously-fake-secret-for-cross-check-32ch';
const FIXED_VIDEO_ID = '00000000-0000-0000-0000-000000000001';
const WRONG_VIDEO_ID = '99999999-9999-9999-9999-999999999999';
const FIXED_USER_ID = '11111111-1111-1111-1111-111111111111';

describe('Cross-Check: Edge Function Tokens in services/video Verifier', () => {
  it('verifies upload token created by Edge Function helper in services/video verifier', async () => {
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    const token = await createEdgeUploadToken(
      {
        video_id: FIXED_VIDEO_ID,
        user_id: FIXED_USER_ID,
        allowed_size: 104857600,
        expires_at: expiresAt,
      },
      FIXED_SECRET
    );

    const payload = verifyUploadToken(token, FIXED_SECRET, FIXED_VIDEO_ID);
    expect(payload.video_id).toBe(FIXED_VIDEO_ID);
    expect(payload.user_id).toBe(FIXED_USER_ID);
    expect(payload.allowed_size).toBe(104857600);
    expect(payload.expires_at).toBe(expiresAt);
  });

  it('verifies preview token created by Edge Function helper in services/video verifier', async () => {
    const expiresAt = Math.floor(Date.now() / 1000) + 900;
    const token = await createEdgePreviewToken(
      {
        video_id: FIXED_VIDEO_ID,
        user_id: FIXED_USER_ID,
        role: 'admin',
        expires_at: expiresAt,
      },
      FIXED_SECRET
    );

    const payload = verifyPreviewToken(token, FIXED_SECRET, FIXED_VIDEO_ID);
    expect(payload.video_id).toBe(FIXED_VIDEO_ID);
    expect(payload.role).toBe('admin');
  });

  it('rejects tampered upload token in services/video verifier', async () => {
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    const token = await createEdgeUploadToken(
      {
        video_id: FIXED_VIDEO_ID,
        user_id: FIXED_USER_ID,
        allowed_size: 104857600,
        expires_at: expiresAt,
      },
      FIXED_SECRET
    );

    const parts = token.split('.');
    const tampered = `${parts[0]}.${parts[1]}.tamperedSignature`;
    expect(() => verifyUploadToken(tampered, FIXED_SECRET, FIXED_VIDEO_ID)).toThrow('Invalid token signature');
  });

  it('rejects expired token in services/video verifier', async () => {
    const pastTime = Math.floor(Date.now() / 1000) - 120;
    const token = await createEdgeUploadToken(
      {
        video_id: FIXED_VIDEO_ID,
        user_id: FIXED_USER_ID,
        allowed_size: 104857600,
        expires_at: pastTime,
      },
      FIXED_SECRET
    );

    expect(() => verifyUploadToken(token, FIXED_SECRET, FIXED_VIDEO_ID)).toThrow('Token has expired');
  });

  it('rejects wrong video id binding in services/video verifier', async () => {
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    const token = await createEdgeUploadToken(
      {
        video_id: FIXED_VIDEO_ID,
        user_id: FIXED_USER_ID,
        allowed_size: 104857600,
        expires_at: expiresAt,
      },
      FIXED_SECRET
    );

    expect(() => verifyUploadToken(token, FIXED_SECRET, WRONG_VIDEO_ID)).toThrow('Token not valid for this video');
  });

  it('rejects wrong secret in services/video verifier', async () => {
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    const token = await createEdgeUploadToken(
      {
        video_id: FIXED_VIDEO_ID,
        user_id: FIXED_USER_ID,
        allowed_size: 104857600,
        expires_at: expiresAt,
      },
      FIXED_SECRET
    );

    expect(() => verifyUploadToken(token, WRONG_SECRET, FIXED_VIDEO_ID)).toThrow('Invalid token signature');
  });

  it('rejects preview token with student role in services/video verifier', async () => {
    const expiresAt = Math.floor(Date.now() / 1000) + 900;
    const token = await createEdgePreviewToken(
      {
        video_id: FIXED_VIDEO_ID,
        user_id: FIXED_USER_ID,
        role: 'student',
        expires_at: expiresAt,
      },
      FIXED_SECRET
    );

    expect(() => verifyPreviewToken(token, FIXED_SECRET, FIXED_VIDEO_ID)).toThrow(
      'Unauthorized role for preview token'
    );
  });
});
