import { describe, it, expect, vi } from 'vitest';
import {
  createRobustTusUpload,
  formatUploadError,
  normalizeUploadUrl,
} from './video-api';

describe('video-api client helpers', () => {
  describe('normalizeUploadUrl', () => {
    it('rewrites proxy location missing port to configured video domain', () => {
      const badLocation = 'http://localhost/files/abc-123';
      const normalized = normalizeUploadUrl(badLocation, 'http://localhost:8090');
      expect(normalized).toBe('http://localhost:8090/files/abc-123');
    });

    it('upgrades http to https for production domain', () => {
      const httpProd = 'http://video.abrainoconscious.com/files/def-456';
      const normalized = normalizeUploadUrl(httpProd, 'https://video.abrainoconscious.com');
      expect(normalized).toBe('https://video.abrainoconscious.com/files/def-456');
    });
  });

  describe('formatUploadError', () => {
    it('formats specific token error codes into user-friendly messages with code details', () => {
      // 1. token_missing
      const missingErr = {
        message: 'Request failed',
        originalResponse: {
          getStatus: () => 403,
          getBody: () => JSON.stringify({ code: 'token_missing', error: 'Upload authorization token is missing' }),
        },
      };
      const fmtMissing = formatUploadError(missingErr);
      expect(fmtMissing.code).toBe('token_missing');
      expect(fmtMissing.title).toBe('Upload Token Missing');
      expect(fmtMissing.details).toContain('token_missing');

      // 2. token_malformed
      const malformedErr = {
        message: 'Request failed',
        originalResponse: {
          getStatus: () => 403,
          getBody: () => JSON.stringify({ code: 'token_malformed', error: 'Malformed token: expected 3 non-empty parts' }),
        },
      };
      const fmtMalformed = formatUploadError(malformedErr);
      expect(fmtMalformed.code).toBe('token_malformed');
      expect(fmtMalformed.title).toBe('Malformed Upload Token');
      expect(fmtMalformed.details).toContain('token_malformed');

      // 3. token_expired
      const expiredErr = {
        message: 'Request failed',
        originalResponse: {
          getStatus: () => 403,
          getBody: () => JSON.stringify({ code: 'token_expired', error: 'Token has expired' }),
        },
      };
      const fmtExpired = formatUploadError(expiredErr);
      expect(fmtExpired.code).toBe('token_expired');
      expect(fmtExpired.title).toBe('Upload Token Expired');
      expect(fmtExpired.canRetry).toBe(true);
      expect(fmtExpired.details).toContain('token_expired');

      // 4. token_signature_invalid
      const sigErr = {
        message: 'Request failed',
        originalResponse: {
          getStatus: () => 403,
          getBody: () => JSON.stringify({ code: 'token_signature_invalid', error: 'Invalid token signature' }),
        },
      };
      const fmtSig = formatUploadError(sigErr);
      expect(fmtSig.code).toBe('token_signature_invalid');
      expect(fmtSig.title).toBe('Invalid Token Signature');
      expect(fmtSig.details).toContain('token_signature_invalid');

      // 5. token_video_mismatch
      const mismatchErr = {
        message: 'Request failed',
        originalResponse: {
          getStatus: () => 403,
          getBody: () => JSON.stringify({ code: 'token_video_mismatch', error: 'Token not valid for this video' }),
        },
      };
      const fmtMismatch = formatUploadError(mismatchErr);
      expect(fmtMismatch.code).toBe('token_video_mismatch');
      expect(fmtMismatch.title).toBe('Video ID Mismatch');
      expect(fmtMismatch.details).toContain('token_video_mismatch');
    });
  });

  describe('createRobustTusUpload', () => {
    const mockFile = new File(['test video content'], 'test.mp4', { type: 'video/mp4' });

    it('attaches raw Upload-Token header to POST, PATCH, HEAD, and DELETE requests via onBeforeRequest', async () => {
      const rawToken = 'header.payload.sig';
      const upload = createRobustTusUpload({
        file: mockFile,
        endpoint: 'http://localhost:8090/files/',
        token: `Bearer ${rawToken}`, // Provided with Bearer prefix
      });

      // Assert auth headers are not in options.headers to avoid browser XHR concatenation
      expect((upload.options as any).headers?.['Upload-Token']).toBeUndefined();
      expect((upload.options as any).headers?.['Authorization']).toBeUndefined();

      const onBeforeRequest = (upload.options as any).onBeforeRequest;
      expect(typeof onBeforeRequest).toBe('function');

      const methods = ['POST', 'PATCH', 'HEAD', 'DELETE'];
      for (const method of methods) {
        const mockReq = {
          getMethod: () => method,
          setHeader: vi.fn(),
        };

        await onBeforeRequest(mockReq);

        // Expect raw token without 'Bearer ' prefix
        expect(mockReq.setHeader).toHaveBeenCalledWith('Upload-Token', rawToken);
      }
    });

    it('triggers token refresh and retries when token_expired is encountered', async () => {
      let callCount = 0;
      const initialToken = 'token.part1.initial';
      const refreshedToken = 'token.part1.refreshed';

      const refreshToken = vi.fn().mockImplementation(async () => {
        callCount++;
        return refreshedToken;
      });

      const upload = createRobustTusUpload({
        file: mockFile,
        endpoint: 'http://localhost:8090/files/',
        token: initialToken,
        refreshToken,
      });

      const onBeforeRequest = (upload.options as any).onBeforeRequest;
      const onShouldRetry = (upload.options as any).onShouldRetry;

      // 1. Initial request: uses initialToken
      const initialReq = { getMethod: () => 'POST', setHeader: vi.fn() };
      await onBeforeRequest(initialReq);
      expect(initialReq.setHeader).toHaveBeenCalledWith('Upload-Token', initialToken);
      expect(refreshToken).not.toHaveBeenCalled();

      // 2. Simulate server returning 403 token_expired
      const expiredErr = {
        message: 'Upload failed',
        originalResponse: {
          getStatus: () => 403,
          getBody: () => JSON.stringify({ code: 'token_expired', error: 'Token has expired' }),
        },
      };

      const shouldRetry = onShouldRetry(expiredErr, 0, upload.options);
      expect(shouldRetry).toBe(true);

      // 3. Retry request: onBeforeRequest should call refreshToken and attach the refreshed token
      const retryReq = { getMethod: () => 'POST', setHeader: vi.fn() };
      await onBeforeRequest(retryReq);

      expect(refreshToken).toHaveBeenCalledTimes(1);
      expect(retryReq.setHeader).toHaveBeenCalledWith('Upload-Token', refreshedToken);
    });

    it('does not retry fatal non-expired 401/403/404/413 errors', () => {
      const upload = createRobustTusUpload({
        file: mockFile,
        endpoint: 'http://localhost:8090/files/',
        token: 'token.valid.jwt',
      });

      const onShouldRetry = (upload.options as any).onShouldRetry;

      const fatalErr = {
        message: 'Fatal malformed token',
        originalResponse: {
          getStatus: () => 403,
          getBody: () => JSON.stringify({ code: 'token_malformed', error: 'Malformed token' }),
        },
      };

      const shouldRetry = onShouldRetry(fatalErr, 0, upload.options);
      expect(shouldRetry).toBe(false);
    });
  });
});
