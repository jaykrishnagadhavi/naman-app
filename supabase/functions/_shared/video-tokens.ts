// supabase/functions/_shared/video-tokens.ts
// Shared token helpers for video upload and preview access.
// Pure cryptographic and validation utilities using Web Crypto.
// NEVER start a server or read environment variables at the module level here.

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

export interface UploadTokenPayload {
  video_id: string;
  user_id: string;
  allowed_size: number;
  expires_at: number; // Unix timestamp in seconds
}

export interface PreviewTokenPayload {
  video_id: string;
  user_id: string;
  role: 'admin' | 'staff' | string;
  expires_at: number; // Unix timestamp in seconds
}

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB

// ============================================================================
// Base64URL Helpers (No padding, URL-safe characters)
// ============================================================================

export function base64urlEncode(data: Uint8Array | string): string {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

export function base64urlDecode(str: string): Uint8Array {
  if (typeof str !== 'string' || !str) {
    throw new Error('Invalid base64url input: input must be a non-empty string');
  }
  let base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4 !== 0) {
    base64 += '=';
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function base64urlDecodeText(str: string): string {
  const bytes = base64urlDecode(str);
  return new TextDecoder().decode(bytes);
}

export function base64urlDecodeJson<T = unknown>(str: string): T {
  const text = base64urlDecodeText(str);
  return JSON.parse(text) as T;
}

// ============================================================================
// Constant-Time Comparison
// ============================================================================

export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

// ============================================================================
// Core HMAC SHA-256 Token Signing and Verification
// ============================================================================

const TOKEN_HEADER = { alg: 'HS256', typ: 'JWT' };

async function getHmacKey(secret: string, usages: KeyUsage[]): Promise<CryptoKey> {
  if (!secret || typeof secret !== 'string') {
    throw new Error('Token secret must be a non-empty string');
  }
  const secretBytes = new TextEncoder().encode(secret);
  return await crypto.subtle.importKey(
    'raw',
    secretBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    usages
  );
}

export async function signToken<T extends object>(payload: T, secret: string): Promise<string> {
  const encodedHeader = base64urlEncode(JSON.stringify(TOKEN_HEADER));
  const encodedPayload = base64urlEncode(JSON.stringify(payload));
  const dataToSign = `${encodedHeader}.${encodedPayload}`;

  const key = await getHmacKey(secret, ['sign']);
  const sigBuffer = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(dataToSign));
  const signature = base64urlEncode(new Uint8Array(sigBuffer));

  return `${dataToSign}.${signature}`;
}

export async function verifyToken<T extends { expires_at: number }>(
  rawToken: string,
  secret: string
): Promise<T> {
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

  let sigBytes: Uint8Array;
  try {
    sigBytes = base64urlDecode(signature);
  } catch {
    throw new TokenError('token_malformed', 'Malformed token: invalid signature encoding', 403);
  }

  const key = await getHmacKey(secret, ['sign']);
  const expectedSigBuffer = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(dataToSign));
  const expectedSigBytes = new Uint8Array(expectedSigBuffer);

  if (!timingSafeEqual(sigBytes, expectedSigBytes)) {
    throw new TokenError('token_signature_invalid', 'Invalid token signature', 403);
  }

  let payload: T;
  try {
    payload = base64urlDecodeJson<T>(encodedPayload);
  } catch {
    throw new TokenError('token_malformed', 'Malformed token: invalid payload JSON', 403);
  }

  const nowInSeconds = Math.floor(Date.now() / 1000);
  if (typeof payload.expires_at === 'number' && payload.expires_at < nowInSeconds) {
    throw new TokenError('token_expired', 'Token has expired', 403);
  }

  return payload;
}

// ============================================================================
// Specialized Upload & Preview Token Functions
// ============================================================================

export async function createUploadToken(
  payload: UploadTokenPayload,
  secret: string
): Promise<string> {
  if (!payload.video_id) {
    throw new TokenError('token_malformed', 'Missing video_id in upload token payload', 403);
  }
  return await signToken(payload, secret);
}

export async function verifyUploadToken(
  token: string,
  secret: string,
  expectedVideoId?: string
): Promise<UploadTokenPayload> {
  const payload = await verifyToken<UploadTokenPayload>(token, secret);
  if (!payload.video_id) {
    throw new TokenError('token_malformed', 'Missing video_id in token payload', 403);
  }
  if (expectedVideoId && payload.video_id !== expectedVideoId) {
    throw new TokenError('token_video_mismatch', 'Token not valid for this video', 403);
  }
  return payload;
}

export async function createPreviewToken(
  payload: PreviewTokenPayload,
  secret: string
): Promise<string> {
  if (!payload.video_id) {
    throw new TokenError('token_malformed', 'Missing video_id in preview token payload', 403);
  }
  return await signToken(payload, secret);
}

export async function verifyPreviewToken(
  token: string,
  secret: string,
  expectedVideoId?: string
): Promise<PreviewTokenPayload> {
  const payload = await verifyToken<PreviewTokenPayload>(token, secret);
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

// ============================================================================
// Request & Role Validation Helpers
// ============================================================================

export interface UploadRequestData {
  lesson_id?: string | null;
  video_id?: string | null;
  filename: string;
  size: number;
  mime: string;
}

export interface PreviewRequestData {
  video_id: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isRoleAllowed(role?: string | null, isBlocked?: boolean): boolean {
  if (isBlocked) {
    return false;
  }
  return role === 'admin' || role === 'staff';
}

export function validateUploadRequest(
  data: unknown
): { success: true; data: UploadRequestData } | { success: false; error: string; details?: Record<string, string[]> } {
  if (!data || typeof data !== 'object') {
    return { success: false, error: 'Request body must be a JSON object' };
  }

  const obj = data as Record<string, unknown>;
  const errors: Record<string, string[]> = {};

  // Filename
  if (typeof obj.filename !== 'string' || obj.filename.trim().length === 0) {
    errors.filename = ['Filename is required'];
  }

  // Size
  if (typeof obj.size !== 'number' || !Number.isInteger(obj.size) || obj.size <= 0) {
    errors.size = ['File size must be a positive integer'];
  } else if (obj.size > MAX_UPLOAD_BYTES) {
    errors.size = [
      `File size (${Math.round(obj.size / (1024 * 1024))} MB) exceeds maximum upload limit of 10 GB`,
    ];
  }

  // MIME
  if (typeof obj.mime !== 'string' || obj.mime.trim().length === 0) {
    errors.mime = ['MIME type is required'];
  }

  // Lesson ID (optional UUID)
  if (obj.lesson_id !== undefined && obj.lesson_id !== null) {
    if (typeof obj.lesson_id !== 'string' || !UUID_REGEX.test(obj.lesson_id)) {
      errors.lesson_id = ['lesson_id must be a valid UUID or null'];
    }
  }

  // Video ID (optional UUID for re-issuing token on resume/refresh)
  if (obj.video_id !== undefined && obj.video_id !== null) {
    if (typeof obj.video_id !== 'string' || !UUID_REGEX.test(obj.video_id)) {
      errors.video_id = ['video_id must be a valid UUID or null'];
    }
  }

  if (Object.keys(errors).length > 0) {
    return {
      success: false,
      error: 'Validation failed',
      details: errors,
    };
  }

  return {
    success: true,
    data: {
      lesson_id: (obj.lesson_id as string | null) ?? null,
      video_id: (obj.video_id as string | null) ?? null,
      filename: (obj.filename as string).trim(),
      size: obj.size as number,
      mime: (obj.mime as string).trim(),
    },
  };
}

export function validatePreviewRequest(
  data: unknown
): { success: true; data: PreviewRequestData } | { success: false; error: string; details?: Record<string, string[]> } {
  if (!data || typeof data !== 'object') {
    return { success: false, error: 'Request body must be a JSON object' };
  }

  const obj = data as Record<string, unknown>;
  const errors: Record<string, string[]> = {};

  if (typeof obj.video_id !== 'string' || !UUID_REGEX.test(obj.video_id)) {
    errors.video_id = ['Invalid video UUID'];
  }

  if (Object.keys(errors).length > 0) {
    return {
      success: false,
      error: 'Validation failed',
      details: errors,
    };
  }

  return {
    success: true,
    data: {
      video_id: obj.video_id as string,
    },
  };
}
