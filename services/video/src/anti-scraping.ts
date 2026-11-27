import type { SupabaseClient } from '@supabase/supabase-js';

export const SEGMENT_DURATION_SECONDS = 6;
export const SCRAPE_SPEED_LIMIT = 4.0;
export const SCRAPE_MIN_ELAPSED_SECONDS = 4;
export const SCRAPE_MIN_SEGMENTS_FOR_SPEED = 6;
export const SCRAPE_AHEAD_SECONDS_LIMIT = 60;
export const SCRAPE_AHEAD_MIN_SEGMENTS = 3;

export interface SessionScrapeState {
  startedAtMs: number;
  segmentCount: number;
  aheadCount: number;
  maxAheadSeconds: number;
  flagged: boolean;
  flagReported: boolean;
}

export interface SessionDeclaredState {
  isActive: boolean;
  positionSeconds: number;
  lastHeartbeatMs: number;
  fetchedAtMs: number;
}

export interface RedisClientLike {
  status?: string;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, expiryMode: 'EX', time: number): Promise<unknown>;
}

export interface AntiScrapingCheckInput {
  sessionId: string;
  userId: string;
  videoId: string;
  segment: string;
  segmentDurationSeconds?: number;
  nowMs?: number;
  redis?: RedisClientLike | null;
  supabase?: SupabaseClient | null;
}

export interface AntiScrapingResult {
  allowed: boolean;
  statusCode?: 403 | 429;
  reason?: string;
  rule?: 'ended' | 'speed' | 'ahead' | 'flagged';
}

const memorySessions = new Map<string, SessionScrapeState>();
const memoryDeclaredStates = new Map<string, SessionDeclaredState>();

export function parseSegmentIndex(segmentFilename: string): number | null {
  const match = segmentFilename.match(/_(\d+)\.ts$/);
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export function clearMemoryAntiScrapingStateForTests() {
  memorySessions.clear();
  memoryDeclaredStates.clear();
}

async function readScrapeState(
  sessionId: string,
  redis: RedisClientLike | null | undefined
): Promise<SessionScrapeState | null> {
  const key = `stream:scrape:v2:${sessionId}`;
  if (redis && redis.status === 'ready') {
    try {
      const raw = await Promise.race([
        redis.get(key),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 150)),
      ]);
      if (raw) {
        return JSON.parse(raw) as SessionScrapeState;
      }
    } catch {
      // Fallback to in-memory mirror
    }
  }
  return memorySessions.get(sessionId) || null;
}

async function writeScrapeState(
  sessionId: string,
  state: SessionScrapeState,
  redis: RedisClientLike | null | undefined
): Promise<void> {
  memorySessions.set(sessionId, state);
  const key = `stream:scrape:v2:${sessionId}`;
  if (redis && redis.status === 'ready') {
    try {
      await Promise.race([
        redis.set(key, JSON.stringify(state), 'EX', 900),
        new Promise<void>((resolve) => setTimeout(resolve, 150)),
      ]);
    } catch {
      // Ignore transient redis timeout
    }
  }
}

async function readDeclaredSessionState(
  sessionId: string,
  nowMs: number,
  redis: RedisClientLike | null | undefined,
  supabase: SupabaseClient | null | undefined
): Promise<SessionDeclaredState | null> {
  const cacheKey = `stream:vstate:${sessionId}`;

  const mem = memoryDeclaredStates.get(sessionId);
  if (mem && nowMs - mem.fetchedAtMs < 15_000) {
    return mem;
  }

  if (redis && redis.status === 'ready') {
    try {
      const raw = await Promise.race([
        redis.get(cacheKey),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 150)),
      ]);
      if (raw) {
        const parsed = JSON.parse(raw) as SessionDeclaredState;
        memoryDeclaredStates.set(sessionId, parsed);
        return parsed;
      }
    } catch {
      // Continue to DB
    }
  }

  if (!supabase) return null;

  try {
    const queryPromise = supabase
      .from('video_sessions')
      .select('is_active, position_seconds, last_heartbeat_at')
      .eq('id', sessionId)
      .maybeSingle();

    const result = await Promise.race([
      queryPromise,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 300)),
    ]);

    if (!result || result.error || !result.data) return null;
    const data = result.data;

    const state: SessionDeclaredState = {
      isActive: Boolean(data.is_active),
      positionSeconds: Number(data.position_seconds) || 0,
      lastHeartbeatMs: data.last_heartbeat_at ? Date.parse(data.last_heartbeat_at) : nowMs,
      fetchedAtMs: nowMs,
    };

    memoryDeclaredStates.set(sessionId, state);
    if (redis && redis.status === 'ready') {
      redis.set(cacheKey, JSON.stringify(state), 'EX', 15).catch(() => {});
    }
    return state;
  } catch {
    return null;
  }
}

function recordBatchedScrapingFlag(
  supabase: SupabaseClient | null | undefined,
  input: {
    userId: string;
    videoId: string;
    sessionId: string;
    state: SessionScrapeState;
    elapsedSeconds: number;
    mediaSeconds: number;
    rule: 'speed' | 'ahead';
  }
) {
  if (!supabase) return;
  const reason =
    input.rule === 'speed'
      ? `Segment download rate exceeded ${SCRAPE_SPEED_LIMIT}x real-time`
      : `Requested media more than ${SCRAPE_AHEAD_SECONDS_LIMIT}s ahead of declared playback position`;

  Promise.resolve(
    supabase.from('piracy_flags').insert({
      user_id: input.userId,
      video_id: input.videoId,
      session_id: input.sessionId,
      type: 'scraping',
      severity: 'high',
      reason,
      evidence: {
        segments_requested: input.state.segmentCount,
        elapsed_seconds: Math.round(input.elapsedSeconds * 10) / 10,
        media_seconds: input.mediaSeconds,
        ahead_count: input.state.aheadCount,
        max_ahead_seconds: Math.round(input.state.maxAheadSeconds),
        rule: input.rule,
      },
      status: 'open',
    })
  ).catch(() => {});

  // Mark session as flagged (keep ended_at/end_reason for telemetry)
  Promise.resolve(
    supabase
      .from('video_sessions')
      .update({ end_reason: 'flagged' })
      .eq('id', input.sessionId)
      .eq('user_id', input.userId)
  ).catch(() => {});
}

export async function evaluateAntiScraping(
  input: AntiScrapingCheckInput
): Promise<AntiScrapingResult> {
  const nowMs = input.nowMs ?? Date.now();

  // 1. Check declared playback state & active status (cached 15s)
  const declared = await readDeclaredSessionState(
    input.sessionId,
    nowMs,
    input.redis,
    input.supabase
  );
  if (declared && !declared.isActive) {
    return {
      allowed: false,
      statusCode: 403,
      reason: 'Playback session has ended',
      rule: 'ended',
    };
  }

  // 2. Load or initialize session scrape telemetry
  const existing = await readScrapeState(input.sessionId, input.redis);
  if (existing?.flagged) {
    return {
      allowed: false,
      statusCode: 429,
      reason: 'Rate limit exceeded: session flagged for automated scraping',
      rule: 'flagged',
    };
  }

  const state: SessionScrapeState = existing
    ? {
        ...existing,
        segmentCount: existing.segmentCount + 1,
      }
    : {
        startedAtMs: nowMs,
        segmentCount: 1,
        aheadCount: 0,
        maxAheadSeconds: 0,
        flagged: false,
        flagReported: false,
      };

  const elapsedSeconds = Math.max(1, (nowMs - state.startedAtMs) / 1000);
  const duration = input.segmentDurationSeconds ?? SEGMENT_DURATION_SECONDS;
  const mediaSeconds = state.segmentCount * duration;

  // 3. Speed check (>4x real-time sustained over >4s and >=6 segments)
  if (
    elapsedSeconds >= SCRAPE_MIN_ELAPSED_SECONDS &&
    state.segmentCount >= SCRAPE_MIN_SEGMENTS_FOR_SPEED &&
    mediaSeconds / elapsedSeconds > SCRAPE_SPEED_LIMIT
  ) {
    state.flagged = true;
    const shouldReport = !state.flagReported;
    state.flagReported = true;
    await writeScrapeState(input.sessionId, state, input.redis);
    if (shouldReport) {
      recordBatchedScrapingFlag(input.supabase, {
        userId: input.userId,
        videoId: input.videoId,
        sessionId: input.sessionId,
        state,
        elapsedSeconds,
        mediaSeconds,
        rule: 'speed',
      });
    }
    return {
      allowed: false,
      statusCode: 429,
      reason: 'Rate limit exceeded: excessive playback speed detected',
      rule: 'speed',
    };
  }

  // 4. Ahead-of-declared-position check (>60s ahead of declared position + 2x drift grace)
  const segIndex = parseSegmentIndex(input.segment);
  if (declared && segIndex !== null) {
    const segStartSec = segIndex * duration;
    const elapsedSinceHbSec = Math.max(0, (nowMs - declared.lastHeartbeatMs) / 1000);
    const effectivePositionSec = declared.positionSeconds + Math.min(elapsedSinceHbSec, 90) * 2;
    const aheadBy = segStartSec - effectivePositionSec;

    if (aheadBy > SCRAPE_AHEAD_SECONDS_LIMIT) {
      state.aheadCount += 1;
      state.maxAheadSeconds = Math.max(state.maxAheadSeconds, aheadBy);
      if (state.aheadCount >= SCRAPE_AHEAD_MIN_SEGMENTS) {
        state.flagged = true;
        const shouldReport = !state.flagReported;
        state.flagReported = true;
        await writeScrapeState(input.sessionId, state, input.redis);
        if (shouldReport) {
          recordBatchedScrapingFlag(input.supabase, {
            userId: input.userId,
            videoId: input.videoId,
            sessionId: input.sessionId,
            state,
            elapsedSeconds,
            mediaSeconds,
            rule: 'ahead',
          });
        }
        return {
          allowed: false,
          statusCode: 429,
          reason: 'Rate limit exceeded: requests too far ahead of declared playback position',
          rule: 'ahead',
        };
      }
    }
  }

  await writeScrapeState(input.sessionId, state, input.redis);
  return { allowed: true };
}
