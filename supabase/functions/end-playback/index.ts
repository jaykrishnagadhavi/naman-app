// Step 11 (Lean Version) End Playback Edge Function
// Accepts standard fetch POST (Bearer JWT) AND navigator.sendBeacon (text/plain JSON + access_token).

import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import {
  buildCorsHeaders,
  isOriginAllowed,
  validateEndPlaybackRequest,
} from "../_shared/video-tokens.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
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

  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return jsonResponse({ error: "server_misconfigured" }, 500, corsHeaders);
  }

  try {
    // Parse JSON from either application/json or navigator.sendBeacon text/plain
    const rawBody = await req.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return jsonResponse({ error: "invalid_json" }, 400, corsHeaders);
    }

    const val = validateEndPlaybackRequest(parsed);
    if (!val.success) {
      return jsonResponse({ error: val.error, details: val.details }, 400, corsHeaders);
    }

    const { session_id, position_seconds, reason, access_token } = val.data;
    const authHeader = req.headers.get("Authorization") || "";
    const jwt = authHeader.replace(/^Bearer\s+/i, "").trim() || access_token || "";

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

    const supabaseUser = createClient(
      SUPABASE_URL,
      SUPABASE_ANON_KEY || SUPABASE_SERVICE_ROLE_KEY,
      {
        global: { headers: { Authorization: `Bearer ${jwt}` } },
        auth: { persistSession: false, autoRefreshToken: false },
      }
    );

    const { data, error } = await supabaseUser.rpc("end_video_session", {
      p_session_id: session_id,
      p_end_reason: reason || "user_closed",
      p_position_seconds: position_seconds ?? null,
    });

    if (error) {
      console.error("[end-playback] end_session_failed:", error.message);
      return jsonResponse({ error: "end_session_failed" }, 500, corsHeaders);
    }

    return jsonResponse({ ok: true, result: data }, 200, corsHeaders);
  } catch (err: unknown) {
    console.error("[end-playback] Unexpected error:", err instanceof Error ? err.message : err);
    return jsonResponse({ error: "internal_error" }, 500, corsHeaders);
  }
});
