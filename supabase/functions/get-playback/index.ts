// Follow Step 11 (Lean Version) Playback Authorization Edge Function
// Verifies JWT, checks lesson access & drip/block state, enforces device limit & concurrent streams,
// creates video_sessions row (hashed IP only), and mints 10-minute student playback token.

import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import { createClient } from "npm:@supabase/supabase-js@2.39.0";
import {
  buildCorsHeaders,
  checkMemoryRateLimit,
  createStudentToken,
  extractClientIp,
  generateWatermarkCode,
  hashIpAddress,
  isOriginAllowed,
  maskEmail,
  validatePlaybackRequest,
} from "../_shared/video-tokens.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const VIDEO_TOKEN_SECRET = Deno.env.get("VIDEO_TOKEN_SECRET") || "";
const RAW_VIDEO_DOMAIN =
  Deno.env.get("VIDEO_DOMAIN") ||
  Deno.env.get("VITE_VIDEO_DOMAIN") ||
  Deno.env.get("VIDEO_SERVICE_URL") ||
  "http://localhost:8090";
const ROOT_DOMAIN =
  Deno.env.get("ROOT_DOMAIN") ||
  Deno.env.get("VITE_ROOT_DOMAIN") ||
  "abrainoconscious.com";

const VIDEO_ORIGIN = (
  RAW_VIDEO_DOMAIN.startsWith("http://") || RAW_VIDEO_DOMAIN.startsWith("https://")
    ? RAW_VIDEO_DOMAIN
    : `https://${RAW_VIDEO_DOMAIN}`
).replace(/\/+$/, "");

const HEARTBEAT_INTERVAL_SECONDS = 60;
const TOKEN_TTL_SECONDS = 300; // 5 minutes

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

    const ipRate = checkMemoryRateLimit(`gp:ip:${ipHash}`, 30, 60_000);
    if (!ipRate.allowed) {
      return jsonResponse(
        { error: "rate_limited", message: "Too many playback requests. Please wait a moment." },
        429,
        { ...corsHeaders, "Retry-After": String(ipRate.retryAfterSeconds) }
      );
    }

    const authHeader = req.headers.get("Authorization") || "";
    const jwt = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (!jwt) {
      return jsonResponse({ error: "unauthorized", message: "Please sign in to watch this lesson." }, 401, corsHeaders);
    }

    const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: { user }, error: authErr } = await supabaseAdmin.auth.getUser(jwt);
    if (authErr || !user) {
      return jsonResponse({ error: "unauthorized", message: "Invalid or expired session." }, 401, corsHeaders);
    }

    const userRate = checkMemoryRateLimit(`gp:u:${user.id}`, 20, 60_000);
    if (!userRate.allowed) {
      return jsonResponse(
        { error: "rate_limited", message: "Too many playback requests. Please wait a moment." },
        429,
        { ...corsHeaders, "Retry-After": String(userRate.retryAfterSeconds) }
      );
    }

    const bodyText = await req.text();
    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(bodyText);
    } catch {
      return jsonResponse({ error: "invalid_json" }, 400, corsHeaders);
    }

    const reqVal = validatePlaybackRequest(parsedBody);
    if (!reqVal.success) {
      return jsonResponse({ error: reqVal.error, details: reqVal.details }, 400, corsHeaders);
    }

    const { lesson_id, device_hash, label, user_agent_summary } = reqVal.data;

    // User-scoped client so auth.uid() resolves cleanly inside SECURITY DEFINER RPCs
    const supabaseUser = createClient(
      SUPABASE_URL,
      SUPABASE_ANON_KEY || SUPABASE_SERVICE_ROLE_KEY,
      {
        global: { headers: { Authorization: `Bearer ${jwt}` } },
        auth: { persistSession: false, autoRefreshToken: false },
      }
    );

    // 1. Check lesson playback access first
    const { data: accessRes, error: accessErr } = await supabaseUser.rpc("get_lesson_playback_access", {
      p_lesson_id: lesson_id,
    });

    if (accessErr) {
      console.error("[get-playback] access_check_failed:", accessErr.message);
      return jsonResponse(
        { error: "access_check_failed" },
        500,
        corsHeaders
      );
    }

    const access = accessRes as {
      allowed?: boolean;
      reason?: string;
      unlocks_at?: string | null;
      video_id?: string | null;
    } | null;

    if (!access || !access.allowed || !access.video_id) {
      const reason = access?.reason || "not_enrolled";
      const status = reason === "not_published" ? 404 : 403;
      return jsonResponse(
        {
          error: reason,
          reason,
          unlocks_at: access?.unlocks_at || null,
          message:
            reason === "blocked"
              ? "Your account access has been restricted."
              : reason === "access_expired"
              ? "Your access to this course has ended."
              : reason === "not_released"
              ? "This lesson is not released yet."
              : reason === "video_not_ready"
              ? "This lesson video is still processing. Please check back shortly."
              : reason === "not_published"
              ? "This lesson is not available."
              : "Please enrol in this course to watch this lesson.",
        },
        status,
        corsHeaders
      );
    }

    const videoId = access.video_id;

    // 2. Enforce registered device limit
    const { data: devReg, error: devErr } = await supabaseUser.rpc("register_device", {
      p_device_hash: device_hash,
      p_label: label || "Web Browser",
      p_user_agent_summary: user_agent_summary || null,
    });

    if (devErr) {
      console.error("[get-playback] device_registration_failed:", devErr.message);
      return jsonResponse({ error: "device_registration_failed" }, 500, corsHeaders);
    }

    const devObj = devReg as { ok?: boolean; error?: string; message?: string; device_id?: string; max_devices?: number } | null;
    if (!devObj?.ok || !devObj.device_id) {
      const normalizedErr =
        devObj?.error === "device_limit_reached" || devObj?.error === "too_many_devices"
          ? "too_many_devices"
          : devObj?.error || "too_many_devices";
      return jsonResponse(
        {
          error: normalizedErr,
          max_devices: devObj?.max_devices || 2,
          message:
            devObj?.message ||
            "Your account is already used on 2 devices. Remove one in Profile, Devices to watch here.",
        },
        403,
        corsHeaders
      );
    }

    const deviceId = String(devObj.device_id);

    // 3. Load protection settings, profile, video duration, progress, and subtitles
    const [{ data: settings }, { data: profile }, { data: lessonRow }, { data: mediaRow }, { data: videoRow }, { data: progRow }] =
      await Promise.all([
        supabaseAdmin
          .from("site_settings")
          .select("watermark_enabled, watermark_opacity, watermark_interval_seconds, max_concurrent_streams")
          .eq("id", true)
          .maybeSingle(),
        supabaseAdmin
          .from("profiles")
          .select("full_name, email")
          .eq("id", user.id)
          .maybeSingle(),
        supabaseAdmin
          .from("lessons")
          .select("subtitles")
          .eq("id", lesson_id)
          .maybeSingle(),
        supabaseAdmin
          .from("lesson_media")
          .select("subtitles")
          .eq("lesson_id", lesson_id)
          .maybeSingle(),
        supabaseAdmin
          .from("videos")
          .select("duration_seconds")
          .eq("id", videoId)
          .maybeSingle(),
        supabaseAdmin
          .from("lesson_progress")
          .select("position_seconds, last_position_seconds")
          .eq("user_id", user.id)
          .eq("lesson_id", lesson_id)
          .maybeSingle(),
      ]);

    // The insert trigger enforces the stream limit in this transaction.
    const sessionId = crypto.randomUUID();
    const tokenSessionId = crypto.randomUUID();
    const watermarkCode = generateWatermarkCode();
    const resumePosition = Number(progRow?.position_seconds ?? progRow?.last_position_seconds ?? 0) || 0;
    const nowIso = new Date().toISOString();

    const { error: sessErr } = await supabaseAdmin.from("video_sessions").insert({
      id: sessionId,
      user_id: user.id,
      lesson_id,
      video_id: videoId,
      device_id: deviceId,
      token_session_id: tokenSessionId,
      watermark_id: watermarkCode,
      ip_hash: ipHash,
      ip_address: null,
      is_active: true,
      started_at: nowIso,
      last_heartbeat: nowIso,
      last_heartbeat_at: nowIso,
      position_seconds: resumePosition,
    });

    if (sessErr) {
      console.error("[get-playback] session_create_failed:", sessErr.message);
      return jsonResponse({ error: "session_create_failed" }, 500, corsHeaders);
    }

    // 6. Mint 5-minute student playback token
    const expiresAt = Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS;
    const token = await createStudentToken(
      {
        role: "student",
        user_id: user.id,
        video_id: videoId,
        lesson_id,
        device_id: deviceId,
        session_id: sessionId,
        token_session_id: tokenSessionId,
        expires_at: expiresAt,
      },
      VIDEO_TOKEN_SECRET
    );

    // 7. Build student watermark display text (name, masked email, short watermark code)
    const studentName = (profile?.full_name || "").trim();
    const masked = maskEmail(profile?.email || user.email || "");
    const watermarkText = studentName
      ? `${studentName} · ${masked} · ${watermarkCode}`
      : `${masked} · ${watermarkCode}`;

    // 8. Coalesce subtitles from lesson_media or lessons and sign Supabase Storage course-assets URLs if applicable
    const rawSubtitles =
      Array.isArray(mediaRow?.subtitles) && mediaRow.subtitles.length > 0
        ? mediaRow.subtitles
        : Array.isArray(lessonRow?.subtitles)
        ? lessonRow.subtitles
        : [];

    const resolvedSubtitles = await Promise.all(
      rawSubtitles.map(async (sub: Record<string, unknown>, idx: number) => {
        const rawUrl = typeof sub?.url === "string" ? sub.url : "";
        let finalUrl = rawUrl;
        const marker = "/storage/v1/object/public/course-assets/";
        const markerPrivate = "/storage/v1/object/course-assets/";
        let storagePath = "";
        if (rawUrl.includes(marker)) {
          storagePath = decodeURIComponent(rawUrl.split(marker)[1] || "");
        } else if (rawUrl.includes(markerPrivate)) {
          storagePath = decodeURIComponent(rawUrl.split(markerPrivate)[1] || "");
        }
        if (storagePath && !storagePath.split(/[\\/]/).includes("..")) {
          const { data: signed } = await supabaseAdmin.storage
            .from("course-assets")
            .createSignedUrl(storagePath, TOKEN_TTL_SECONDS);
          if (signed?.signedUrl) {
            finalUrl = signed.signedUrl;
          }
        } else if (rawUrl.includes("/student/subtitles/") && !rawUrl.includes("token=")) {
          const sep = rawUrl.includes("?") ? "&" : "?";
          finalUrl = `${rawUrl}${sep}token=${encodeURIComponent(token)}`;
        }
        return {
          label: typeof sub?.label === "string" && sub.label.trim() ? sub.label : `Track ${idx + 1}`,
          language: typeof sub?.language === "string" && sub.language.trim() ? sub.language : "en",
          url: finalUrl,
        };
      })
    );

    const manifestUrl = `${VIDEO_ORIGIN}/student/master/${videoId}.m3u8`;

    return jsonResponse(
      {
        token,
        expires_at: expiresAt,
        heartbeat_interval_seconds: HEARTBEAT_INTERVAL_SECONDS,
        manifest_url: manifestUrl,
        playback_url: manifestUrl,
        resume_position: resumePosition,
        session_id: sessionId,
        video_id: videoId,
        duration_seconds: Number(videoRow?.duration_seconds) || 0,
        watermark: {
          enabled: settings?.watermark_enabled ?? true,
          text: watermarkText,
          code: watermarkCode,
          opacity: Number(settings?.watermark_opacity) || 0.35,
          interval_seconds: Number(settings?.watermark_interval_seconds) || 5,
        },
        subtitles: resolvedSubtitles.filter((s: { url?: string }) => Boolean(s.url)),
      },
      200,
      corsHeaders
    );
  } catch (err: unknown) {
    console.error("[get-playback] Unexpected error:", err instanceof Error ? err.message : err);
    return jsonResponse({ error: "internal_error" }, 500, corsHeaders);
  }
});
