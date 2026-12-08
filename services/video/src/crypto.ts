import crypto from 'crypto';
import { PreviewTokenPayload, StudentPlaybackTokenPayload, UploadTokenPayload } from './types.js';

/**
 * Derives a consistent 32-byte key from the master key string.
 */
export function deriveKey32(keyInput: string): Buffer {
  if (keyInput.length === 64 && /^[0-9a-fA-F]+$/.test(keyInput)) {
    return Buffer.from(keyInput, 'hex');
  }
  return crypto.createHash('sha256').update(keyInput).digest();
}

/**
 * Encrypts a 16-byte HLS encryption key using AES-256-GCM with the master key.
 * Returns the hex-encoded ciphertext (with appended 16-byte auth tag) and hex-encoded IV.
 */
export function encryptVideoKey(
  plaintextKey: Buffer,
  masterKeyInput: string
): { key_encrypted: string; iv: string } {
  const key = deriveKey32(masterKeyInput);
  const iv = crypto.randomBytes(12); // 12-byte IV standard for GCM
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);

  const encrypted = Buffer.concat([cipher.update(plaintextKey), cipher.final()]);
  const authTag = cipher.getAuthTag(); // 16 bytes

  // Combined ciphertext: encrypted + authTag
  const combined = Buffer.concat([encrypted, authTag]);

  return {
    key_encrypted: combined.toString('hex'),
    iv: iv.toString('hex'),
  };
}

/**
 * Decrypts an AES-256-GCM encrypted HLS key using the master key and IV.
 */
export function decryptVideoKey(
  keyEncryptedHex: string,
  ivHex: string,
  masterKeyInput: string
): Buffer {
  const key = deriveKey32(masterKeyInput);
  const iv = Buffer.from(ivHex, 'hex');
  const combined = Buffer.from(keyEncryptedHex, 'hex');

  if (combined.length < 16) {
    throw new Error('Invalid encrypted key payload: length too short');
  }

  // Last 16 bytes is auth tag
  const authTag = combined.subarray(combined.length - 16);
  const ciphertext = combined.subarray(0, combined.length - 16);

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted;
}

/**
 * Helper to encode/decode URL-safe base64 strings
 */
function base64UrlEncode(str: string): string {
  return Buffer.from(str)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(str: string): string {
  let base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4) {
    base64 += '=';
  }
  return Buffer.from(base64, 'base64').toString('utf8');
}

/**
 * Creates an HMAC-SHA256 signed token.
 */
export function signToken<T extends object>(payload: T, secret: string): string {
  const header = { alg: 'HS256', typ: 'JWT' };
  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));

  const dataToSign = `${encodedHeader}.${encodedPayload}`;
  const signature = crypto
    .createHmac('sha256', secret)
    .update(dataToSign)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  return `${dataToSign}.${signature}`;
}

export type TokenErrorCode =
  | 'token_missing'
  | 'token_malformed'
  | 'token_expired'
  | 'token_signature_invalid'
  | 'token_video_mismatch';

export class TokenError extends Error {
  code: TokenErrorCode;
  statusCode: number;

  constructor(code: TokenErrorCode, message: string, statusCode = 403) {
    super(message);
    this.name = 'TokenError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

/**
 * Sanitizes an incoming token string:
 * - strips surrounding whitespace
 * - if comma-concatenated (e.g. from multiple setRequestHeader calls), takes first part
 * - strips leading 'Bearer ' prefix case-insensitively
 */
export function sanitizeToken(rawToken: unknown): string {
  if (typeof rawToken !== 'string') return '';
  let token = rawToken.trim();
  if (token.includes(',')) {
    token = token.split(',')[0].trim();
  }
  if (/^bearer\s+/i.test(token)) {
    token = token.replace(/^bearer\s+/i, '').trim();
  }
  return token;
}

/**
 * Inspects token SHAPE without revealing or logging any secret or token content.
 */
export function inspectTokenShape(rawToken: unknown): {
  partsCount: number;
  length: number;
  hasBearerPrefix: boolean;
  isEmpty: boolean;
  isLiteralUndefinedOrNull: boolean;
} {
  const str = typeof rawToken === 'string' ? rawToken : String(rawToken ?? '');
  const trimmed = str.trim();
  const isLiteralUndefinedOrNull = trimmed === 'undefined' || trimmed === 'null';
  const hasBearerPrefix = /^bearer\s+/i.test(trimmed);
  const clean = sanitizeToken(trimmed);
  const parts = clean ? clean.split('.') : [];
  return {
    partsCount: parts.length,
    length: trimmed.length,
    hasBearerPrefix,
    isEmpty: trimmed.length === 0,
    isLiteralUndefinedOrNull,
  };
}

/**
 * Verifies an HMAC-SHA256 signed token, checking signature and expiration.
 */
export function verifyToken<T extends { expires_at: number }>(rawToken: string, secret: string): T {
  if (typeof rawToken !== 'string' || !rawToken.trim()) {
    throw new TokenError('token_missing', 'Upload authorization token is missing', 401);
  }

  const token = sanitizeToken(rawToken);
  if (!token) {
    throw new TokenError('token_missing', 'Upload authorization token is missing', 401);
  }

  const parts = token.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new TokenError('token_malformed', 'Malformed token: expected 3 non-empty parts', 403);
  }

  const [encodedHeader, encodedPayload, signature] = parts;
  const dataToSign = `${encodedHeader}.${encodedPayload}`;

  const expectedSignature = crypto
    .createHmac('sha256', secret)
    .update(dataToSign)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  const sigBuffer = Buffer.from(signature);
  const expectedSigBuffer = Buffer.from(expectedSignature);

  if (sigBuffer.length !== expectedSigBuffer.length || !crypto.timingSafeEqual(sigBuffer, expectedSigBuffer)) {
    throw new TokenError('token_signature_invalid', 'Invalid token signature', 403);
  }

  let payload: T;
  try {
    payload = JSON.parse(base64UrlDecode(encodedPayload));
  } catch {
    throw new TokenError('token_malformed', 'Malformed token: invalid payload JSON', 403);
  }

  const nowInSeconds = Math.floor(Date.now() / 1000);

  if (typeof payload.expires_at !== 'number' || !Number.isFinite(payload.expires_at) || payload.expires_at <= 0) {
    throw new TokenError('token_malformed', 'Missing valid expires_at in token payload', 403);
  }

  if (payload.expires_at < nowInSeconds) {
    throw new TokenError('token_expired', 'Token has expired', 403);
  }

  return payload;
}

export function signUploadToken(payload: UploadTokenPayload, secret: string): string {
  return signToken(payload, secret);
}

export function verifyUploadToken(token: string, secret: string, expectedVideoId?: string): UploadTokenPayload {
  const payload = verifyToken<UploadTokenPayload & { role?: unknown }>(token, secret);
  if (
    !payload.video_id ||
    !payload.user_id ||
    typeof payload.allowed_size !== 'number' ||
    !Number.isFinite(payload.allowed_size) ||
    payload.allowed_size <= 0 ||
    payload.role !== undefined
  ) {
    throw new TokenError('token_malformed', 'Invalid upload token claims', 403);
  }
  if (expectedVideoId && payload.video_id !== expectedVideoId) {
    throw new TokenError('token_video_mismatch', 'Token not valid for this video', 403);
  }
  return payload;
}

export function signPreviewToken(payload: PreviewTokenPayload, secret: string): string {
  return signToken(payload, secret);
}

export function verifyPreviewToken(token: string, secret: string, expectedVideoId?: string): PreviewTokenPayload {
  const payload = verifyToken<PreviewTokenPayload>(token, secret);
  if (payload.role !== 'admin' && payload.role !== 'staff') {
    throw new TokenError('token_signature_invalid', 'Unauthorized role for preview token', 403);
  }
  if (!payload.video_id) {
    throw new TokenError('token_malformed', 'Missing video_id in token payload', 403);
  }
  if (expectedVideoId && payload.video_id !== expectedVideoId) {
    throw new TokenError('token_video_mismatch', 'Token not valid for this video', 403);
  }
  return payload;
}

export function signStudentToken(payload: StudentPlaybackTokenPayload, secret: string): string {
  if (payload.role !== 'student') {
    throw new TokenError('token_malformed', 'Role must be student for playback token', 403);
  }
  if (!payload.video_id || !payload.lesson_id || !payload.session_id) {
    throw new TokenError('token_malformed', 'Missing required fields in student token payload', 403);
  }
  return signToken(payload, secret);
}

export function verifyStudentToken(token: string, secret: string, expectedVideoId?: string): StudentPlaybackTokenPayload {
  const payload = verifyToken<StudentPlaybackTokenPayload>(token, secret);
  if (payload.role !== 'student') {
    throw new TokenError('token_signature_invalid', 'Unauthorized role: student token required', 403);
  }
  if (!payload.video_id || !payload.lesson_id || !payload.session_id) {
    throw new TokenError('token_malformed', 'Missing required fields in student token payload', 403);
  }
  if (expectedVideoId && payload.video_id !== expectedVideoId) {
    throw new TokenError('token_video_mismatch', 'Token not valid for this video', 403);
  }
  return payload;
}

