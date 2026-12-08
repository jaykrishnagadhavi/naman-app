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

export interface StudentPlaybackTokenPayload {
  role: 'student';
  user_id: string;
  video_id: string;
  lesson_id: string;
  device_id: string;
  session_id: string;
  token_session_id: string;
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
  if (typeof payload.expires_at !== 'number' || !Number.isFinite(payload.expires_at) || payload.expires_at <= 0) {
    throw new TokenError('token_malformed', 'Missing valid expires_at in token payload', 403);
  }
  if (payload.expires_at < nowInSeconds) {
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
  const payload = await verifyToken<UploadTokenPayload & { role?: unknown }>(token, secret);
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

export async function createStudentToken(
  payload: StudentPlaybackTokenPayload,
  secret: string
): Promise<string> {
  if (payload.role !== 'student') {
    throw new TokenError('token_malformed', 'Role must be student for playback token', 403);
  }
  if (!payload.video_id || !payload.lesson_id || !payload.session_id) {
    throw new TokenError('token_malformed', 'Missing required fields in student token payload', 403);
  }
  return await signToken(payload, secret);
}

export async function verifyStudentToken(
  token: string,
  secret: string,
  expected?:
    | string
    | { videoId?: string; userId?: string; deviceId?: string; sessionId?: string }
): Promise<StudentPlaybackTokenPayload> {
  const payload = await verifyToken<StudentPlaybackTokenPayload>(token, secret);
  if (payload.role !== 'student') {
    throw new TokenError('token_signature_invalid', 'Unauthorized role: student token required', 403);
  }
  if (!payload.video_id || !payload.lesson_id || !payload.session_id || !payload.user_id) {
    throw new TokenError('token_malformed', 'Missing required fields in student token payload', 403);
  }
  const expectedObj = typeof expected === 'string' ? { videoId: expected } : (expected || {});
  if (expectedObj.videoId && payload.video_id !== expectedObj.videoId) {
    throw new TokenError('token_video_mismatch', 'Token not valid for this video', 403);
  }
  if (expectedObj.userId && payload.user_id !== expectedObj.userId) {
    throw new TokenError('token_signature_invalid', 'Token user mismatch', 403);
  }
  if (expectedObj.deviceId && payload.device_id !== expectedObj.deviceId) {
    throw new TokenError('token_signature_invalid', 'Token device mismatch', 403);
  }
  if (expectedObj.sessionId && payload.session_id !== expectedObj.sessionId) {
    throw new TokenError('token_signature_invalid', 'Token session mismatch', 403);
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

export interface PlaybackRequestData {
  lesson_id: string;
  device_hash: string;
  label?: string;
  user_agent_summary?: string;
}

export function validatePlaybackRequest(
  data: unknown
): { success: true; data: PlaybackRequestData } | { success: false; error: string; details?: Record<string, string[]> } {
  if (!data || typeof data !== 'object') {
    return { success: false, error: 'Request body must be a JSON object' };
  }

  const obj = data as Record<string, unknown>;
  const errors: Record<string, string[]> = {};

  if (typeof obj.lesson_id !== 'string' || !UUID_REGEX.test(obj.lesson_id)) {
    errors.lesson_id = ['lesson_id must be a valid UUID'];
  }

  if (typeof obj.device_hash !== 'string' || obj.device_hash.trim().length === 0) {
    errors.device_hash = ['device_hash is required'];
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
      lesson_id: obj.lesson_id as string,
      device_hash: (obj.device_hash as string).trim(),
      label: typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim() : undefined,
      user_agent_summary: typeof obj.user_agent_summary === 'string' && obj.user_agent_summary.trim() ? obj.user_agent_summary.trim() : undefined,
    },
  };
}

export interface HeartbeatRequestData {
  session_id: string;
  position_seconds: number;
  watched_seconds?: number;
}

export function validateHeartbeatRequest(
  data: unknown
): { success: true; data: HeartbeatRequestData } | { success: false; error: string; details?: Record<string, string[]> } {
  if (!data || typeof data !== 'object') {
    return { success: false, error: 'Request body must be a JSON object' };
  }

  const obj = data as Record<string, unknown>;
  const errors: Record<string, string[]> = {};

  if (typeof obj.session_id !== 'string' || !UUID_REGEX.test(obj.session_id)) {
    errors.session_id = ['session_id must be a valid UUID'];
  }

  if (typeof obj.position_seconds !== 'number' || obj.position_seconds < 0) {
    errors.position_seconds = ['position_seconds must be a non-negative number'];
  }

  if (obj.watched_seconds !== undefined && (typeof obj.watched_seconds !== 'number' || obj.watched_seconds < 0)) {
    errors.watched_seconds = ['watched_seconds must be a non-negative number'];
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
      session_id: obj.session_id as string,
      position_seconds: Math.floor(obj.position_seconds as number),
      watched_seconds: obj.watched_seconds !== undefined ? Math.floor(obj.watched_seconds as number) : undefined,
    },
  };
}

export interface EndPlaybackRequestData {
  session_id: string;
  position_seconds?: number;
  reason?: string;
  access_token?: string;
}

export function validateEndPlaybackRequest(
  data: unknown
): { success: true; data: EndPlaybackRequestData } | { success: false; error: string; details?: Record<string, string[]> } {
  if (!data || typeof data !== 'object') {
    return { success: false, error: 'Request body must be a JSON object' };
  }

  const obj = data as Record<string, unknown>;
  const errors: Record<string, string[]> = {};

  if (typeof obj.session_id !== 'string' || !UUID_REGEX.test(obj.session_id)) {
    errors.session_id = ['session_id must be a valid UUID'];
  }

  if (obj.position_seconds !== undefined && obj.position_seconds !== null && (typeof obj.position_seconds !== 'number' || !Number.isFinite(obj.position_seconds) || obj.position_seconds < 0)) {
    errors.position_seconds = ['position_seconds must be a non-negative number'];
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
      session_id: obj.session_id as string,
      position_seconds: typeof obj.position_seconds === 'number' ? Math.floor(obj.position_seconds) : undefined,
      reason: typeof obj.reason === 'string' && obj.reason.trim() ? obj.reason.trim().slice(0, 64) : 'user_closed',
      access_token: typeof obj.access_token === 'string' && obj.access_token.trim() ? obj.access_token.trim() : undefined,
    },
  };
}

export interface ReportFlagRequestData {
  type: string;
  severity?: 'low' | 'medium' | 'high';
  evidence?: Record<string, unknown>;
  video_id?: string;
  session_id?: string;
}

const ALLOWED_FLAG_TYPES = new Set([
  'scraping',
  'too_many_devices',
  'concurrent_streams',
  'watermark_tampering',
]);

const ALLOWED_SEVERITIES = new Set(['low', 'medium', 'high']);

export function validateReportFlagRequest(
  data: unknown
): { success: true; data: ReportFlagRequestData } | { success: false; error: string; details?: Record<string, string[]> } {
  if (!data || typeof data !== 'object') {
    return { success: false, error: 'Request body must be a JSON object' };
  }

  const obj = data as Record<string, unknown>;
  const errors: Record<string, string[]> = {};

  if (typeof obj.type !== 'string' || !ALLOWED_FLAG_TYPES.has(obj.type.trim())) {
    errors.type = ['type must be one of: scraping, too_many_devices, concurrent_streams, watermark_tampering'];
  }

  if (obj.severity !== undefined && obj.severity !== null) {
    if (typeof obj.severity !== 'string' || !ALLOWED_SEVERITIES.has(obj.severity)) {
      errors.severity = ['severity must be low, medium, or high'];
    }
  }

  if (obj.video_id !== undefined && obj.video_id !== null) {
    if (typeof obj.video_id !== 'string' || !UUID_REGEX.test(obj.video_id)) {
      errors.video_id = ['video_id must be a valid UUID'];
    }
  }

  if (obj.session_id !== undefined && obj.session_id !== null) {
    if (typeof obj.session_id !== 'string' || !UUID_REGEX.test(obj.session_id)) {
      errors.session_id = ['session_id must be a valid UUID'];
    }
  }

  if (Object.keys(errors).length > 0) {
    return {
      success: false,
      error: 'Validation failed',
      details: errors,
    };
  }

  // Sanitize evidence to counters/booleans/short strings only (never raw IP or tokens)
  const rawEvidence = obj.evidence && typeof obj.evidence === 'object' ? (obj.evidence as Record<string, unknown>) : {};
  const sanitizedEvidence: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawEvidence)) {
    const keyLower = k.toLowerCase();
    if (keyLower.includes('ip') || keyLower.includes('token') || keyLower.includes('secret')) continue;
    if (typeof v === 'number' && Number.isFinite(v)) sanitizedEvidence[k] = v;
    else if (typeof v === 'boolean') sanitizedEvidence[k] = v;
    else if (typeof v === 'string') sanitizedEvidence[k] = v.slice(0, 120);
  }

  return {
    success: true,
    data: {
      type: (obj.type as string).trim(),
      severity: (obj.severity as 'low' | 'medium' | 'high') || 'medium',
      evidence: sanitizedEvidence,
      video_id: (obj.video_id as string) || undefined,
      session_id: (obj.session_id as string) || undefined,
    },
  };
}

// ============================================================================
// Origin, CORS, Privacy & Rate-Limit Helpers (Shared across Edge Functions)
// ============================================================================

export function isOriginAllowed(origin: string | null, rootDomain: string): boolean {
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') {
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    }
    const cleanRoot = rootDomain
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '')
      .split(':')[0];
    if (!cleanRoot) return false;
    return parsed.protocol === 'https:' && (host === cleanRoot || host.endsWith(`.${cleanRoot}`));
  } catch {
    return false;
  }
}

export function buildCorsHeaders(
  origin: string | null,
  rootDomain: string,
  extraAllowHeaders: string[] = []
): Record<string, string> {
  const allowHeaders = [
    'authorization',
    'x-client-info',
    'apikey',
    'content-type',
    ...extraAllowHeaders,
  ].join(', ');
  const base: Record<string, string> = {
    'Access-Control-Allow-Headers': allowHeaders,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
  if (origin && isOriginAllowed(origin, rootDomain)) {
    base['Access-Control-Allow-Origin'] = origin;
  }
  return base;
}

export function utf8ToBase64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function extractClientIp(req: Request): string {
  const cfIp = req.headers.get('cf-connecting-ip')?.trim();
  if (cfIp) return cfIp;
  const realIp = req.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  return 'unknown';
}

export async function hashIpAddress(rawIp: string, secret: string): Promise<string> {
  if (!rawIp || rawIp === 'unknown') return 'unknown';
  const msgUint8 = new TextEncoder().encode(`${secret}:${rawIp}`);
  const hashBuffer = await crypto.subtle.digest('SHA-256', msgUint8);
  const bytes = new Uint8Array(hashBuffer);
  return Array.from(bytes.slice(0, 12))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function maskEmail(email: string): string {
  const trimmed = (email || '').trim();
  const parts = trimmed.split('@');
  if (parts.length !== 2 || !parts[0]) return 'student';
  const local = parts[0];
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visible}***@${parts[1]}`;
}

export function generateWatermarkCode(): string {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const buf = new Uint8Array(6);
  crypto.getRandomValues(buf);
  let code = 'WM-';
  for (let i = 0; i < buf.length; i++) {
    code += alphabet[buf[i] % alphabet.length];
  }
  return code;
}

const rateBuckets = new Map<string, number[]>();

export function checkMemoryRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number,
  nowMs = Date.now()
): { allowed: boolean; retryAfterSeconds: number } {
  const cutoff = nowMs - windowMs;
  const existing = (rateBuckets.get(key) || []).filter((ts) => ts > cutoff);
  if (existing.length >= maxRequests) {
    const oldest = existing[0] ?? nowMs;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
    rateBuckets.set(key, existing);
    return { allowed: false, retryAfterSeconds };
  }
  existing.push(nowMs);
  rateBuckets.set(key, existing);
  if (rateBuckets.size > 2000) {
    for (const [k, vals] of rateBuckets.entries()) {
      const filtered = vals.filter((ts) => ts > cutoff);
      if (filtered.length === 0) rateBuckets.delete(k);
      else rateBuckets.set(k, filtered);
    }
  }
  return { allowed: true, retryAfterSeconds: 0 };
}
