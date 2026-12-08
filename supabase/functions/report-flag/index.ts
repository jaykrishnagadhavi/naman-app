// Step 11 (Lean Version) Report Flag Edge Function
// Rate-limited endpoint letting the player report watermark tampering events safely.

import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import {
  buildCorsHeaders,
  checkMemoryRateLimit,
  extractClientIp,
  hashIpAddress,
  isOriginAllowed,
  validateReportFlagRequest,
} from "../_shared/video-tokens.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const VIDEO_TOKEN_SECRET = Deno.env.get("VIDEO_TOKEN_SECRET") || "";
const ROOT_DOMAIN =
  Deno.env.get("ROOT_DOMAIN") ||
  Deno.env.get("VITE_ROOT_DOMAIN") ||
  "abrainoconscious.com";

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
    const ipRate = checkMemoryRateLimit(`rf:ip:${ipHash}`, 20, 5 * 60_000);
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

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: "invalid_json" }, 400, corsHeaders);
    }

    const val = validateReportFlagRequest(body);
    if (!val.success) {
      return jsonResponse({ error: val.error, details: val.details }, 400, corsHeaders);
    }

    const { type, severity, evidence, video_id, session_id } = val.data;

    // Client endpoint is strictly restricted to watermark_tampering events
    if (type !== "watermark_tampering") {
      return jsonResponse(
        { error: "invalid_flag_type", message: "Only watermark_tampering reports are accepted." },
        400,
        corsHeaders
      );
    }

    const rateKey = session_id ? `rf:s:${user.id}:${session_id}` : `rf:u:${user.id}`;
    const userRate = checkMemoryRateLimit(rateKey, 10, 5 * 60_000);
    if (!userRate.allowed) {
      return jsonResponse({ error: "rate_limited" }, 429, {
        ...corsHeaders,
        "Retry-After": String(userRate.retryAfterSeconds),
      });
    }

    const supabaseUser = createClient(
      SUPABASE_URL,
      SUPABASE_ANON_KEY || SUPABASE_SERVICE_ROLE_KEY,
      {
        global: { headers: { Authorization: `Bearer ${jwt}` } },
        auth: { persistSession: false, autoRefreshToken: false },
      }
    );

    const { data, error } = await supabaseUser.rpc("report_piracy_flag", {
      p_type: type,
      p_severity: severity || "high",
      p_evidence: evidence || {},
      p_video_id: video_id ?? null,
      p_session_id: session_id ?? null,
    });

    if (error) {
      console.error("[report-flag] report_piracy_flag failed:", error.message);
      return jsonResponse({ error: "report_flag_failed" }, 500, corsHeaders);
    }

    return jsonResponse({ ok: true, flag: data }, 200, corsHeaders);
  } catch (err: unknown) {
    console.error("[report-flag] Unexpected error:", err instanceof Error ? err.message : err);
    return jsonResponse({ error: "internal_error" }, 500, corsHeaders);
  }
});
