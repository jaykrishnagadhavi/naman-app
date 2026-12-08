// Step 11 (Lean Version) Video Heartbeat Edge Function
// Keeps video session alive, saves lesson_progress + 90% completion,
// detects ended_by_new_stream/revoked_access/blocked/timeout, and rotates 10-min token.

import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import {
  buildCorsHeaders,
  checkMemoryRateLimit,
  createStudentToken,
  extractClientIp,
  hashIpAddress,
  isOriginAllowed,
  validateHeartbeatRequest,
} from "../_shared/video-tokens.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const VIDEO_TOKEN_SECRET = Deno.env.get("VIDEO_TOKEN_SECRET") || "";
const ROOT_DOMAIN =
  Deno.env.get("ROOT_DOMAIN") ||
  Deno.env.get("VITE_ROOT_DOMAIN") ||
  "abrainoconscious.com";

const HEARTBEAT_INTERVAL_SECONDS = 60;
const TOKEN_TTL_SECONDS = 300;

function jsonResponse(body: unknown, status: number, corsHeaders: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

serve(async (req: Request) => {
  const origin = req.headers.get("origin");
  const corsHeaders = buildCorsHeaders(origin, ROOT_DOMAIN);

  if (req.method === "OPTIONS") {
    if (origin && !isOriginAllowed(origin, ROOT_DOMAIN)) {
      return new Response("Forbidden origin", { status: 403, headers: corsHeaders });
    }
    return new Response("ok", { headers: corsHeaders });
  }

  if (origin && !isOriginAllowed(origin, ROOT_DOMAIN)) {
    return jsonResponse({ error: "origin_not_allowed" }, 403, corsHeaders);
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "method_not_allowed" }, 405, corsHeaders);
  }

  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !VIDEO_TOKEN_SECRET) {
    return jsonResponse({ error: "server_misconfigured" }, 500, corsHeaders);
  }

  try {
    const rawIp = extractClientIp(req);
    const ipHash = await hashIpAddress(rawIp, VIDEO_TOKEN_SECRET);
    const ipRate = checkMemoryRateLimit(`hb:ip:${ipHash}`, 90, 60_000);
    if (!ipRate.allowed) {
      return jsonResponse({ error: "rate_limited" }, 429, {
        ...corsHeaders,
        "Retry-After": String(ipRate.retryAfterSeconds),
      });
    }

    const authHeader = req.headers.get("Authorization") || "";
    const jwt = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (!jwt) {
      return jsonResponse({ error: "unauthorized" }, 401, corsHeaders);
    }

    const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: { user }, error: authErr } = await supabaseAdmin.auth.getUser(jwt);
    if (authErr || !user) {
      return jsonResponse({ error: "unauthorized" }, 401, corsHeaders);
    }

    const userRate = checkMemoryRateLimit(`hb:u:${user.id}`, 45, 60_000);
    if (!userRate.allowed) {
      return jsonResponse({ error: "rate_limited" }, 429, {
        ...corsHeaders,
        "Retry-After": String(userRate.retryAfterSeconds),
      });
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: "invalid_json" }, 400, corsHeaders);
    }

    const val = validateHeartbeatRequest(body);
    if (!val.success) {
      return jsonResponse({ error: val.error, details: val.details }, 400, corsHeaders);
    }

    const { session_id, position_seconds, watched_seconds } = val.data;

    const supabaseUser = createClient(
      SUPABASE_URL,
      SUPABASE_ANON_KEY || SUPABASE_SERVICE_ROLE_KEY,
      {
        global: { headers: { Authorization: `Bearer ${jwt}` } },
        auth: { persistSession: false, autoRefreshToken: false },
      }
    );

    const { data: hbRes, error: hbErr } = await supabaseUser.rpc("record_video_heartbeat", {
      p_session_id: session_id,
      p_position_seconds: position_seconds,
      p_watched_seconds: watched_seconds || 0,
    });

    if (hbErr) {
      console.error("[video-heartbeat] heartbeat_failed:", hbErr.message);
      return jsonResponse({ error: "heartbeat_failed" }, 500, corsHeaders);
    }

    const hb = hbRes as { active?: boolean; stop_reason?: string; completed?: boolean } | null;
    if (!hb?.active) {
      return jsonResponse(
        {
          active: false,
          stop_reason: hb?.stop_reason || "revoked_access",
        },
        200,
        corsHeaders
      );
    }

    const { data: sess } = await supabaseAdmin
      .from("video_sessions")
      .select("id, video_id, lesson_id, device_id, token_session_id")
      .eq("id", session_id)
      .eq("user_id", user.id)
      .maybeSingle();

    if (!sess) {
      return jsonResponse({ active: false, stop_reason: "revoked_access" }, 200, corsHeaders);
    }

    const expiresAt = Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS;
    const rotatedToken = await createStudentToken(
      {
        role: "student",
        user_id: user.id,
        video_id: sess.video_id,
        lesson_id: sess.lesson_id || sess.video_id,
        device_id: sess.device_id,
        session_id: sess.id,
        token_session_id: sess.token_session_id || sess.id,
        expires_at: expiresAt,
      },
      VIDEO_TOKEN_SECRET
    );

    return jsonResponse(
      {
        active: true,
        completed: Boolean(hb.completed),
        token: rotatedToken,
        expires_at: expiresAt,
        heartbeat_interval_seconds: HEARTBEAT_INTERVAL_SECONDS,
      },
      200,
      corsHeaders
    );
  } catch (err: unknown) {
    console.error("[video-heartbeat] Unexpected error:", err instanceof Error ? err.message : err);
    return jsonResponse({ error: "internal_error" }, 500, corsHeaders);
  }
});
