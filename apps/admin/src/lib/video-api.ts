import { SupabaseClient } from '@supabase/supabase-js';
import * as tus from 'tus-js-client';

export function getVideoServiceUrl(): string {
  const domain =
    import.meta.env.VITE_VIDEO_DOMAIN ||
    (process.env.NODE_ENV === 'production' ? '' : 'localhost:8090');
  if (!domain) {
    return '';
  }
  if (domain.startsWith('http://') || domain.startsWith('https://')) {
    return domain.replace(/\/$/, '');
  }
  if (domain.includes('localhost') || domain.includes('127.0.0.1')) {
    return `http://${domain}`;
  }
  return `https://${domain}`;
}

/**
 * Ensures the upload URL returned by tusd matches the configured video base URL origin.
 * If behind a reverse proxy that misreports origin or drops the port, rewrites to expectedBase origin.
 */
export function normalizeUploadUrl(rawUrl: string, expectedBase?: string): string {
  const base = expectedBase || getVideoServiceUrl();
  try {
    const baseParsed = new URL(base);
    const rawParsed = new URL(rawUrl, baseParsed);
    if (rawParsed.origin !== baseParsed.origin) {
      return `${baseParsed.origin}${rawParsed.pathname}${rawParsed.search}`;
    }
    return rawParsed.toString();
  } catch {
    return rawUrl;
  }
}

/**
 * Custom tus-js-client HttpStack that enforces correct origin and port on all outgoing requests.
 */
export class RobustHttpStack extends tus.DefaultHttpStack {
  private baseOrigin: string;

  constructor(baseOrigin?: string, options: any = {}) {
    super(options);
    this.baseOrigin = baseOrigin || getVideoServiceUrl();
  }

  createRequest(method: string, url: string) {
    const rewrittenUrl = normalizeUploadUrl(url, this.baseOrigin);
    return super.createRequest(method, rewrittenUrl);
  }
}

export type VideoErrorCode =
  | 'token_missing'
  | 'token_malformed'
  | 'token_expired'
  | 'token_signature_invalid'
  | 'token_video_mismatch'
  | 'file_too_large'
  | 'video_not_found'
  | 'network_error'
  | 'server_error'
  | 'unknown_error';

export interface FormattedUploadError {
  title: string;
  message: string;
  details?: string;
  code?: VideoErrorCode | string;
  canRetry: boolean;
  type: 'network' | 'auth' | 'size' | 'server' | 'generic';
}

export function formatUploadError(err: unknown): FormattedUploadError {
  if (!err) {
    return {
      title: 'Upload Failed',
      message: 'An unknown error occurred during upload.',
      canRetry: true,
      type: 'generic',
      code: 'unknown_error',
    };
  }

  const errorObj = err as any;
  const rawMsg = errorObj.message || String(err);
  const status = errorObj.originalResponse?.getStatus?.() || 0;
  const statusText = errorObj.originalResponse?.getBody?.() || '';

  // Network unreachable / ProgressEvent / connection dropped
  if (
    rawMsg.includes('[object ProgressEvent]') ||
    rawMsg.includes('Failed to fetch') ||
    rawMsg.includes('NetworkError') ||
    rawMsg.includes('ERR_CONNECTION_REFUSED') ||
    status === 0
  ) {
    return {
      title: 'Network Unreachable',
      message: `Could not connect to video upload server at ${getVideoServiceUrl()}. Please check your connection and ensure the video service is running.`,
      details: `Network error: ${rawMsg}${statusText ? `\nServer Response: ${statusText}` : ''}`,
      canRetry: true,
      type: 'network',
      code: 'network_error',
    };
  }

  // Parse server JSON body if available
  let serverCode: string | undefined;
  let serverErrorDetail: string | undefined;
  try {
    if (statusText) {
      const parsed = JSON.parse(statusText);
      serverCode = parsed.code || parsed.error_code;
      serverErrorDetail = parsed.error || parsed.message;
    }
  } catch {
    // not JSON
  }

  // Identify code from server body or message
  const code = serverCode || (
    rawMsg.includes('token_missing') || statusText.includes('token_missing') ? 'token_missing' :
    rawMsg.includes('token_expired') || statusText.includes('token_expired') ? 'token_expired' :
    rawMsg.includes('token_signature_invalid') || statusText.includes('token_signature_invalid') ? 'token_signature_invalid' :
    rawMsg.includes('token_video_mismatch') || statusText.includes('token_video_mismatch') ? 'token_video_mismatch' :
    rawMsg.includes('token_malformed') || statusText.includes('token_malformed') ? 'token_malformed' :
    undefined
  );

  if (code === 'token_missing') {
    return {
      title: 'Upload Token Missing',
      message: 'Upload authorization token was not provided. Please request a new upload token.',
      details: `Code: token_missing\nHTTP ${status}: ${serverErrorDetail || statusText || rawMsg}`,
      canRetry: false,
      type: 'auth',
      code: 'token_missing',
    };
  }

  if (code === 'token_malformed') {
    return {
      title: 'Malformed Upload Token',
      message: 'The upload authorization token is corrupted or malformed. Please request a new token.',
      details: `Code: token_malformed\nHTTP ${status}: ${serverErrorDetail || statusText || rawMsg}`,
      canRetry: false,
      type: 'auth',
      code: 'token_malformed',
    };
  }

  if (code === 'token_expired') {
    return {
      title: 'Upload Token Expired',
      message: 'Your upload authorization token has expired. Requesting a fresh token to continue...',
      details: `Code: token_expired\nHTTP ${status}: ${serverErrorDetail || statusText || rawMsg}`,
      canRetry: true,
      type: 'auth',
      code: 'token_expired',
    };
  }

  if (code === 'token_signature_invalid') {
    return {
      title: 'Invalid Token Signature',
      message: 'The upload authorization token signature could not be verified. Please request a new token.',
      details: `Code: token_signature_invalid\nHTTP ${status}: ${serverErrorDetail || statusText || rawMsg}`,
      canRetry: false,
      type: 'auth',
      code: 'token_signature_invalid',
    };
  }

  if (code === 'token_video_mismatch') {
    return {
      title: 'Video ID Mismatch',
      message: 'The upload token does not match the target video identifier. Please start a new upload.',
      details: `Code: token_video_mismatch\nHTTP ${status}: ${serverErrorDetail || statusText || rawMsg}`,
      canRetry: false,
      type: 'auth',
      code: 'token_video_mismatch',
    };
  }

  // Token expired or invalid generic
  if (
    status === 401 ||
    status === 403 ||
    rawMsg.toLowerCase().includes('token') ||
    rawMsg.toLowerCase().includes('unauthorized')
  ) {
    return {
      title: 'Upload Token Invalid',
      message: 'Upload authorization token has expired or is invalid. Please request a new token.',
      details: `HTTP ${status}: ${serverErrorDetail || statusText || rawMsg}`,
      canRetry: false,
      type: 'auth',
      code: code || 'token_malformed',
    };
  }

  // File too large
  if (status === 413 || code === 'file_too_large' || rawMsg.toLowerCase().includes('exceed') || rawMsg.toLowerCase().includes('too large')) {
    return {
      title: 'File Too Large',
      message: 'The selected file exceeds the maximum allowed upload limit of 10 GB.',
      details: `HTTP ${status}: ${serverErrorDetail || statusText || rawMsg}`,
      canRetry: false,
      type: 'size',
      code: 'file_too_large',
    };
  }

  // Server error (5xx)
  if (status >= 500) {
    return {
      title: 'Server Error',
      message: 'The video upload server encountered an unexpected error. Please retry.',
      details: `HTTP ${status}: ${serverErrorDetail || statusText || rawMsg}`,
      canRetry: true,
      type: 'server',
      code: 'server_error',
    };
  }

  return {
    title: 'Upload Error',
    message: serverErrorDetail || rawMsg || 'Upload failed.',
    details: status ? `HTTP ${status}: ${statusText || rawMsg}` : rawMsg,
    canRetry: true,
    type: 'generic',
    code: 'unknown_error',
  };
}

export interface CreateRobustTusUploadOptions {
  file: File;
  endpoint: string;
  token: string;
  metadata?: Record<string, string>;
  expectedBase?: string;
  chunkSize?: number;
  refreshToken?: () => Promise<string>;
  onProgress?: (bytesUploaded: number, bytesTotal: number) => void;
  onSuccess?: () => void;
  onError?: (error: FormattedUploadError, raw: any) => void;
  onUploadUrlAvailable?: (url: string) => void;
}

/**
 * Creates a configured tus.Upload instance with:
 * - Origin & port rewriting (preventing proxy port stripping)
 * - Automatic retryDelays for network drops
 * - Resumption HEAD retry handling
 * - Single standardized Upload-Token header (raw token, no Bearer prefix) attached via onBeforeRequest on ALL requests (POST, HEAD, PATCH, DELETE)
 * - Automatic token refresh on token_expired without failing or restarting upload
 * - Clear formatted errors with technical details
 */
export function createRobustTusUpload(options: CreateRobustTusUploadOptions): tus.Upload {
  const base = options.expectedBase || getVideoServiceUrl();
  const normalizedEndpoint = normalizeUploadUrl(options.endpoint, base);

  let currentToken = options.token.replace(/^bearer\s+/i, '').trim();
  let needsTokenRefresh = false;
  let refreshingPromise: Promise<string> | null = null;

  async function getFreshToken(): Promise<string> {
    if (!options.refreshToken) return currentToken;
    if (!refreshingPromise) {
      refreshingPromise = options.refreshToken()
        .then((newToken) => {
          currentToken = newToken.replace(/^bearer\s+/i, '').trim();
          needsTokenRefresh = false;
          refreshingPromise = null;
          return currentToken;
        })
        .catch((err) => {
          refreshingPromise = null;
          throw err;
        });
    }
    return refreshingPromise;
  }

  const upload: tus.Upload = new tus.Upload(options.file, {
    endpoint: normalizedEndpoint,
    retryDelays: [0, 1000, 3000, 5000],
    httpStack: new RobustHttpStack(base),
    chunkSize: options.chunkSize || 512 * 1024,
    // NOTE: Do NOT set options.headers for auth headers to avoid browser XHR concatenating duplicate header values.
    metadata: options.metadata || {},
    onBeforeRequest: async (req: tus.HttpRequest) => {
      // If token expired, refresh before sending retry request
      if (needsTokenRefresh && options.refreshToken) {
        try {
          await getFreshToken();
        } catch (err) {
          console.warn('[Video-API] Auto token refresh failed:', err);
        }
      }

      // Standardize on ONE header name (Upload-Token) and raw format (no Bearer)
      const cleanToken = currentToken.replace(/^bearer\s+/i, '').trim();
      req.setHeader('Upload-Token', cleanToken);
    },
    onShouldRetry: (err: any, retryAttempt: number, uploadOptions: any) => {
      const status = err.originalResponse ? err.originalResponse.getStatus() : 0;
      const body = err.originalResponse ? err.originalResponse.getBody() : '';
      const rawMsg = err.message || '';

      // Check if failure is due to token expiration
      const isTokenExpired =
        (status === 401 || status === 403) &&
        (body.includes('token_expired') || rawMsg.includes('token_expired') || body.includes('expired'));

      if (isTokenExpired && options.refreshToken) {
        console.info('[Video-API] Upload token expired, triggering automatic refresh and retry...');
        needsTokenRefresh = true;
        // Retry with refreshed token
        return retryAttempt < (uploadOptions.retryDelays?.length || 4);
      }

      // Do not retry fatal client errors: 401, 403, 404, 413
      if (status === 401 || status === 403 || status === 404 || status === 413) {
        return false;
      }

      // Failed resume (HEAD request): retry up to retryDelays.length
      const isHead = err.originalRequest?.getMethod?.() === 'HEAD';
      if (isHead) {
        return retryAttempt < (uploadOptions.retryDelays?.length || 4);
      }

      // Network drops or 5xx server errors
      return retryAttempt < (uploadOptions.retryDelays?.length || 4);
    },
    onUploadUrlAvailable: () => {
      if (upload.url) {
        upload.url = normalizeUploadUrl(upload.url, base);
        if (options.onUploadUrlAvailable) {
          options.onUploadUrlAvailable(upload.url);
        }
      }
    },
    onProgress: (bytesUploaded: number, bytesTotal: number) => {
      if (options.onProgress) {
        options.onProgress(bytesUploaded, bytesTotal);
      }
    },
    onSuccess: () => {
      if (options.onSuccess) {
        options.onSuccess();
      }
    },
    onError: (rawErr: any) => {
      const formatted = formatUploadError(rawErr);
      if (options.onError) {
        options.onError(formatted, rawErr);
      }
    },
  });

  return upload;
}

export interface VideoDiskUsage {
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  usedPercent: number;
  alert: boolean;
  totalFormatted: string;
  usedFormatted: string;
  freeFormatted: string;
}

export interface VideoQueueStatus {
  waiting: number;
  active: number;
  completed: number;
  failed: number;
  delayed: number;
  paused: number;
}

export interface VideoServerHealth {
  status: 'ok' | 'degraded' | 'offline';
  timestamp: string;
  service: string;
  uptimeSeconds: number;
  storage: {
    baseDir: string;
    writable: boolean;
  };
  queue: {
    healthy: boolean;
  };
}

/**
 * Fetch signed admin preview token from Edge Function (or fallback directly)
 */
export async function getAdminPreviewToken(
  supabase: SupabaseClient,
  videoId: string
): Promise<{ token: string; videoId: string }> {
  try {
    const { data, error } = await supabase.functions.invoke('admin-preview-token', {
      body: { video_id: videoId },
    });
    if (!error && data?.token) {
      return data;
    }
    if (error) {
      console.warn('Edge function admin-preview-token failed, checking direct token:', error);
    }
  } catch (err) {
    console.warn('Error invoking admin-preview-token function:', err);
  }

  // Fallback: If edge functions are not running locally, request directly with current session token
  const session = (await supabase.auth.getSession()).data.session;
  const videoBase = getVideoServiceUrl();
  const resp = await fetch(`${videoBase}/preview/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session?.access_token || ''}`,
    },
    body: JSON.stringify({ video_id: videoId, videoId }),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => 'Failed to obtain preview token');
    throw new Error(`Failed to obtain preview token (${resp.status}): ${errText}`);
  }

  return await resp.json();
}

/**
 * Request signed tus upload token from Edge Function
 */
export async function createVideoUploadToken(
  supabase: SupabaseClient,
  payload: {
    filename: string;
    size: number;
    mime: string;
    lesson_id?: string | null;
    video_id?: string | null;
    title?: string;
  }
): Promise<{ token: string; video_id: string; upload_url: string; tus_endpoint: string }> {
  // Sanitize: never send "" for lesson_id or video_id — only send a real UUID or omit
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const body: Record<string, unknown> = {
    filename: payload.filename,
    size: payload.size,
    mime: payload.mime,
  };
  if (payload.lesson_id && UUID_RE.test(payload.lesson_id)) {
    body.lesson_id = payload.lesson_id;
  }
  if (payload.video_id && UUID_RE.test(payload.video_id)) {
    body.video_id = payload.video_id;
  }
  if (payload.title) {
    body.title = payload.title;
  }

  const { data, error } = await supabase.functions.invoke('create-video-upload', { body });

  if (error) {
    // Surface the real error message from the Edge Function
    const detail =
      typeof (error as any).context?.json === 'function'
        ? await (error as any).context.json().catch(() => null)
        : null;
    const msg = detail?.error || detail?.message || error.message || 'Failed to create video upload token';
    throw new Error(msg);
  }

  if (!data?.token) {
    throw new Error('Edge Function returned no token — check server logs');
  }

  return data;
}

/**
 * Fetch health of video server
 */
export async function fetchVideoServerHealth(): Promise<VideoServerHealth> {
  const base = getVideoServiceUrl();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 4000);

  try {
    const res = await fetch(`${base}/health`, { signal: controller.signal });
    clearTimeout(timeoutId);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } catch {
    clearTimeout(timeoutId);
    return {
      status: 'offline',
      timestamp: new Date().toISOString(),
      service: 'abrainoconscious-video-service',
      uptimeSeconds: 0,
      storage: { baseDir: '', writable: false },
      queue: { healthy: false },
    };
  }
}

/**
 * Fetch disk usage stats from video server ops
 */
export async function fetchVideoDiskUsage(supabase: SupabaseClient): Promise<VideoDiskUsage | null> {
  const base = getVideoServiceUrl();
  const session = (await supabase.auth.getSession()).data.session;

  try {
    const res = await fetch(`${base}/ops/disk-usage`, {
      headers: {
        Authorization: `Bearer ${session?.access_token || ''}`,
      },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch (err) {
    console.warn('Failed to fetch video disk usage:', err);
    return null;
  }
}

/**
 * Fetch BullMQ transcode queue status
 */
export async function fetchVideoQueueStatus(supabase: SupabaseClient): Promise<VideoQueueStatus | null> {
  const base = getVideoServiceUrl();
  const session = (await supabase.auth.getSession()).data.session;

  try {
    const res = await fetch(`${base}/ops/queue-status`, {
      headers: {
        Authorization: `Bearer ${session?.access_token || ''}`,
      },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch (err) {
    console.warn('Failed to fetch queue status:', err);
    return null;
  }
}

/**
 * Request re-processing of a failed or existing video
 */
export async function reprocessVideo(supabase: SupabaseClient, videoId: string): Promise<boolean> {
  const base = getVideoServiceUrl();
  const session = (await supabase.auth.getSession()).data.session;

  const res = await fetch(`${base}/ops/reprocess`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session?.access_token || ''}`,
    },
    body: JSON.stringify({ video_id: videoId, videoId }),
  });

  const result = await res.json();
  if (!res.ok || !result.success) throw new Error(result.message || result.error || `Re-process failed (HTTP ${res.status})`);
  return true;
}

