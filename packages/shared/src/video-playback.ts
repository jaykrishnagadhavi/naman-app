// Client-side video playback, device management, and Step 11 (Lean) protection helpers.

import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { Database } from './database.types';
import { loadClientEnv } from './env';

export interface DeviceInfo {
  deviceHash: string;
  label: string;
  userAgentSummary: string;
}

function stableShortHash(input: string): string {
  // Non-cryptographic FNV-1a 32-bit hex digest for combining light platform/screen hints
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function getScreenClass(): string {
  if (typeof window === 'undefined' || !window.screen) return 'desktop';
  const w = Math.max(window.screen.width || 0, window.innerWidth || 0);
  if (w < 640) return 'mobile';
  if (w < 1024) return 'tablet';
  return 'desktop';
}

/**
 * Generates or loads a stable device identifier stored in localStorage plus a light,
 * non-invasive hashed platform and screen-class hint.
 */
export function getDeviceFingerprint(): DeviceInfo {
  if (typeof window === 'undefined') {
    return {
      deviceHash: 'server-render',
      label: 'Server Environment',
      userAgentSummary: 'SSR',
    };
  }

  const ua = navigator.userAgent || '';
  let os = 'Unknown OS';
  if (/windows/i.test(ua)) os = 'Windows';
  else if (/macintosh|mac os x/i.test(ua)) os = 'macOS';
  else if (/iphone|ipad|ipod/i.test(ua)) os = 'iOS';
  else if (/android/i.test(ua)) os = 'Android';
  else if (/linux/i.test(ua)) os = 'Linux';

  let browser = 'Browser';
  if (/edg/i.test(ua)) browser = 'Edge';
  else if (/chrome|crios/i.test(ua)) browser = 'Chrome';
  else if (/firefox|fxios/i.test(ua)) browser = 'Firefox';
  else if (/safari/i.test(ua) && !/chrome/i.test(ua)) browser = 'Safari';

  const screenClass = getScreenClass();
  const hint = stableShortHash(`${os}|${browser}|${screenClass}`);

  const STORAGE_KEY = 'abraino_device_hash';
  let randomId = '';
  try {
    randomId = localStorage.getItem(STORAGE_KEY) || '';
  } catch {
    randomId = '';
  }

  if (!randomId) {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      randomId = crypto.randomUUID();
    } else {
      randomId = 'dev_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    }
    try {
      localStorage.setItem(STORAGE_KEY, randomId);
    } catch {
      // Ignore storage quota / private mode restriction
    }
  }

  // Normalize so existing UUID-only stored values seamlessly carry the light hint suffix
  const baseUuid = randomId.includes(':') ? randomId.split(':')[0] : randomId;
  const deviceHash = `${baseUuid}:${hint}`;

  const label = `${browser} on ${os}`;
  const userAgentSummary = `${browser} (${os}, ${screenClass})`;

  return { deviceHash, label, userAgentSummary };
}

export interface SubtitleTrackData {
  id?: string;
  label: string;
  language: string;
  url: string;
  src?: string;
  default?: boolean;
}

export interface PlaybackSessionData {
  ok: boolean;
  manifest_url: string;
  playback_url: string;
  token: string;
  expires_at: number;
  heartbeat_interval_seconds: number;
  session_id: string;
  video_id: string;
  duration_seconds: number;
  watermark: {
    enabled: boolean;
    text: string;
    code: string;
    opacity: number;
    interval_seconds: number;
  };
  resume_position: number;
  resume_position_seconds: number;
  subtitles: SubtitleTrackData[];
  completed: boolean;
  error?: string;
  code?: string;
  message?: string;
  unlocks_at?: string | null;
  max_devices?: number;
}

export interface HeartbeatResponse {
  active: boolean;
  stop_reason?: 'ended_by_new_stream' | 'revoked_access' | 'blocked' | 'timeout' | string;
  completed?: boolean;
  token?: string;
  expires_at?: number;
  heartbeat_interval_seconds?: number;
  error?: string;
}

export interface UserDevice {
  id: string;
  label: string;
  device_hash?: string;
  user_agent_summary: string | null;
  first_seen_at: string;
  last_seen_at: string;
  revoked_at?: string | null;
}

export interface ListDevicesResponse {
  devices: UserDevice[];
  max_devices: number;
  removals_used_7d: number;
  removals_limit?: number;
}

const GetPlaybackResponseSchema = z.object({
  token: z.string().min(1),
  expires_at: z.number().optional(),
  heartbeat_interval_seconds: z.number().optional(),
  manifest_url: z.string().optional(),
  playback_url: z.string().optional(),
  resume_position: z.number().optional(),
  resume_position_seconds: z.number().optional(),
  session_id: z.string().uuid(),
  video_id: z.string().optional(),
  duration_seconds: z.number().optional(),
  completed: z.boolean().optional(),
  watermark: z
    .object({
      enabled: z.boolean().default(true),
      text: z.string().default(''),
      code: z.string().default(''),
      opacity: z.number().default(0.35),
      interval_seconds: z.number().default(5),
    })
    .optional(),
  subtitles: z
    .array(
      z.object({
        label: z.string().default('English'),
        language: z.string().default('en'),
        url: z.string().min(1),
      })
    )
    .optional(),
});

const HeartbeatResponseSchema = z.object({
  active: z.boolean().optional(),
  stop: z.boolean().optional(),
  stop_reason: z.string().optional(),
  reason: z.string().optional(),
  completed: z.boolean().optional(),
  token: z.string().optional(),
  expires_at: z.number().optional(),
  heartbeat_interval_seconds: z.number().optional(),
});

/**
 * Requests a short-lived playback token and creates an active video session.
 */
export async function fetchPlaybackAccess(
  supabase: SupabaseClient<Database>,
  lessonId: string
): Promise<PlaybackSessionData> {
  const deviceInfo = getDeviceFingerprint();

  const { data, error } = await supabase.functions.invoke<Record<string, unknown>>('get-playback', {
    body: {
      lesson_id: lessonId,
      device_hash: deviceInfo.deviceHash,
      label: deviceInfo.label,
      user_agent_summary: deviceInfo.userAgentSummary,
    },
  });

  if (error) {
    let errorJson: Record<string, any> | null = null;
    try {
      const ctx = (error as { context?: { json?: () => Promise<Record<string, any>> } }).context;
      if (ctx && typeof ctx.json === 'function') {
        errorJson = await ctx.json();
      }
    } catch {
      // Ignore parse failures from non-JSON HTTP errors
    }

    const errorCode = String(errorJson?.error || errorJson?.reason || (error as { message?: string }).message || 'playback_access_failed');
    const message = String(errorJson?.message || 'Unable to start playback for this lesson.');

    return {
      ok: false,
      manifest_url: '',
      playback_url: '',
      token: '',
      expires_at: 0,
      heartbeat_interval_seconds: 60,
      session_id: '',
      video_id: '',
      duration_seconds: 0,
      watermark: { enabled: false, text: '', code: '', opacity: 0.35, interval_seconds: 5 },
      resume_position: 0,
      resume_position_seconds: 0,
      subtitles: [],
      completed: false,
      error: errorCode,
      code: errorCode,
      message,
      unlocks_at: errorJson?.unlocks_at ? String(errorJson.unlocks_at) : null,
      max_devices: typeof errorJson?.max_devices === 'number' ? errorJson.max_devices : undefined,
    };
  }

  const parsed = GetPlaybackResponseSchema.safeParse(data);
  if (!parsed.success) {
    return {
      ok: false,
      manifest_url: '',
      playback_url: '',
      token: '',
      expires_at: 0,
      heartbeat_interval_seconds: 60,
      session_id: '',
      video_id: '',
      duration_seconds: 0,
      watermark: { enabled: false, text: '', code: '', opacity: 0.35, interval_seconds: 5 },
      resume_position: 0,
      resume_position_seconds: 0,
      subtitles: [],
      completed: false,
      error: 'invalid_playback_payload',
      code: 'invalid_playback_payload',
      message: 'Playback server returned an unexpected response format.',
    };
  }

  const d = parsed.data;
  const url = d.manifest_url || d.playback_url || '';
  const resumePos = d.resume_position ?? d.resume_position_seconds ?? 0;

  return {
    ok: true,
    manifest_url: url,
    playback_url: url,
    token: d.token,
    expires_at: d.expires_at || Math.floor(Date.now() / 1000) + 600,
    heartbeat_interval_seconds: d.heartbeat_interval_seconds || 60,
    session_id: d.session_id,
    video_id: d.video_id || '',
    duration_seconds: d.duration_seconds || 0,
    watermark: d.watermark || {
      enabled: true,
      text: '',
      code: '',
      opacity: 0.35,
      interval_seconds: 5,
    },
    resume_position: resumePos,
    resume_position_seconds: resumePos,
    subtitles: (d.subtitles || []).map((s, idx) => ({
      id: `sub-${idx}`,
      label: s.label,
      language: s.language,
      url: s.url,
      src: s.url,
    })),
    completed: Boolean(d.completed),
  };
}

/**
 * Pings heartbeat to keep stream alive, persists watch progress, and rotates short-lived token.
 */
export async function sendVideoHeartbeat(
  supabase: SupabaseClient<Database>,
  sessionId: string,
  positionSeconds: number,
  watchedSeconds = 0
): Promise<HeartbeatResponse> {
  const { data, error } = await supabase.functions.invoke<Record<string, unknown>>('video-heartbeat', {
    body: {
      session_id: sessionId,
      position_seconds: Math.max(0, Math.floor(positionSeconds)),
      watched_seconds: Math.max(0, Math.floor(watchedSeconds)),
    },
  });

  if (error) {
    return { active: true, error: error.message };
  }

  const parsed = HeartbeatResponseSchema.safeParse(data);
  if (!parsed.success) {
    return { active: false, error: "Invalid heartbeat response" };
  }

  const res = parsed.data;
  const isActive = res.active !== undefined ? res.active : !res.stop;
  return {
    active: isActive,
    stop_reason: res.stop_reason || res.reason,
    completed: res.completed,
    token: res.token,
    expires_at: res.expires_at,
    heartbeat_interval_seconds: res.heartbeat_interval_seconds,
  };
}

/**
 * Ends playback cleanly via Supabase Edge Function invocation.
 */
export async function endVideoPlayback(
  supabase: SupabaseClient<Database>,
  sessionId: string,
  positionSeconds?: number,
  reason = 'user_closed'
): Promise<void> {
  try {
    await supabase.functions.invoke('end-playback', {
      body: {
        session_id: sessionId,
        position_seconds: positionSeconds !== undefined ? Math.max(0, Math.floor(positionSeconds)) : undefined,
        reason,
      },
    });
  } catch {
    // Non-blocking best effort on navigation/unmount
  }
}

/**
 * Ends playback via navigator.sendBeacon during pagehide/beforeunload so tab closes register reliably.
 */
export function sendEndPlaybackBeacon(
  sessionId: string,
  positionSeconds: number | undefined,
  accessToken: string | undefined,
  reason = 'pagehide'
): boolean {
  if (typeof window === 'undefined' || !sessionId || !accessToken) return false;
  try {
    const clientEnv = loadClientEnv();
    const supabaseUrl = clientEnv.VITE_SUPABASE_URL.replace(/\/+$/, '');
    const anonKey = clientEnv.VITE_SUPABASE_ANON_KEY;
    const url = `${supabaseUrl}/functions/v1/end-playback${anonKey ? `?apikey=${encodeURIComponent(anonKey)}` : ''}`;
    const payload = JSON.stringify({
      session_id: sessionId,
      position_seconds: positionSeconds !== undefined ? Math.max(0, Math.floor(positionSeconds)) : undefined,
      reason,
      access_token: accessToken,
    });

    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([payload], { type: 'text/plain;charset=UTF-8' });
      return navigator.sendBeacon(url, blob);
    }

    fetch(url, {
      method: 'POST',
      keepalive: true,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
        ...(anonKey ? { apikey: anonKey } : {}),
      },
      body: payload,
    }).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

/**
 * Reports client-side watermark tampering via rate-limited Edge Function.
 */
export async function reportVideoPiracyFlag(
  supabase: SupabaseClient<Database>,
  type: string,
  severity: 'low' | 'medium' | 'high' = 'medium',
  evidence: Record<string, unknown> = {},
  videoId?: string,
  sessionId?: string
): Promise<void> {
    const { error } = await supabase.functions.invoke('report-flag', {
      body: {
        type,
        severity,
        evidence,
        video_id: videoId || null,
        session_id: sessionId || null,
      },
    });
    if (error) throw error;
}

/**
 * Lists all active devices for the signed-in student.
 */
export async function listStudentDevices(
  supabase: SupabaseClient<Database>
): Promise<ListDevicesResponse> {
  const { data, error } = await supabase.rpc('list_my_devices');
  if (error) {
    throw new Error(error.message);
  }
  return data as unknown as ListDevicesResponse;
}

/**
 * Removes a student device (rate-limited to 2 removals per 7 days).
 */
export async function removeStudentDevice(
  supabase: SupabaseClient<Database>,
  deviceId: string
): Promise<{ ok: boolean; error?: string; message?: string }> {
  const { data, error } = await supabase.rpc('remove_my_device', {
    p_device_id: deviceId,
  });

  if (error) {
    return { ok: false, error: error.message };
  }

  return (data as { ok: boolean; error?: string; message?: string }) || { ok: false, error: 'unknown' };
}

export interface DripScheduleFields {
  release_mode?: string | null;
  release_at?: string | null;
  release_offset_days?: number | null;
}

export interface LessonUnlockStatus {
  locked: boolean;
  unlocksAt: Date | null;
  daysRemaining: number;
}

function resolveDripDate(fields: DripScheduleFields | undefined, enrolledAt: string | null | undefined): Date | null {
  if (!fields) return null;
  const mode = fields.release_mode || 'immediate';
  if (mode === 'fixed_date' && fields.release_at) {
    const d = new Date(fields.release_at);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (mode === 'days_after_enrolment' && (fields.release_offset_days || 0) > 0 && enrolledAt) {
    const start = new Date(enrolledAt);
    if (Number.isNaN(start.getTime())) return null;
    return new Date(start.getTime() + Number(fields.release_offset_days) * 86_400_000);
  }
  return null;
}

/**
 * Computes effective drip unlock timestamp across both section and lesson release settings.
 */
export function computeLessonUnlockStatus(
  section: DripScheduleFields | undefined,
  lesson: DripScheduleFields & { is_free_preview?: boolean },
  enrolledAt: string | null | undefined,
  nowMs = Date.now()
): LessonUnlockStatus {
  if (lesson.is_free_preview) {
    return { locked: false, unlocksAt: null, daysRemaining: 0 };
  }
  const secDate = resolveDripDate(section, enrolledAt);
  const lesDate = resolveDripDate(lesson, enrolledAt);
  const effective =
    secDate && lesDate ? (secDate.getTime() >= lesDate.getTime() ? secDate : lesDate) : secDate || lesDate;

  if (!effective || effective.getTime() <= nowMs) {
    return { locked: false, unlocksAt: effective, daysRemaining: 0 };
  }

  const diffMs = effective.getTime() - nowMs;
  const daysRemaining = Math.max(1, Math.ceil(diffMs / 86_400_000));
  return { locked: true, unlocksAt: effective, daysRemaining };
}
