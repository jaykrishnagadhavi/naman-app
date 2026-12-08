// supabase/functions/admin-preview-token/index.ts
// Mints short-lived (15 min) preview tokens for admin and staff.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import {
  buildCorsHeaders,
  createPreviewToken,
  isOriginAllowed,
  isRoleAllowed,
  validatePreviewRequest,
} from "../_shared/video-tokens.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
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

serve(async (req) => {
  const origin = req.headers.get("origin");
  const corsHeaders = buildCorsHeaders(origin, ROOT_DOMAIN);

  if (req.method === "OPTIONS") {
    if (origin && !isOriginAllowed(origin, ROOT_DOMAIN)) {
      return new Response("Forbidden origin", { status: 403, headers: corsHeaders });
    }
    return new Response("ok", { headers: corsHeaders });
  }

  if (origin && !isOriginAllowed(origin, ROOT_DOMAIN)) {
    return jsonResponse({ error: "Origin not allowed" }, 403, corsHeaders);
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405, corsHeaders);
  }

  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !VIDEO_TOKEN_SECRET) {
    return jsonResponse({ error: "Service misconfigured" }, 500, corsHeaders);
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Authorization header required" }), {
        status: 401,
        headers: corsHeaders,
      });
    }

    const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false },
    });

    const jwt = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (!jwt) {
      return jsonResponse({ error: "Invalid session token" }, 401, corsHeaders);
    }
    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(jwt);

    if (authError || !user) {
      return jsonResponse({ error: "Invalid session token" }, 401, corsHeaders);
    }

    // Role verification
    const { data: profile, error: profileError } = await supabaseAdmin
      .from("profiles")
      .select("role, is_blocked")
      .eq("id", user.id)
      .single();

    if (profileError || !profile || !isRoleAllowed(profile.role, profile.is_blocked)) {
      return jsonResponse(
        { error: "Unauthorized: administrator or staff role required" },
        403,
        corsHeaders
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload" }, 400, corsHeaders);
    }
    const validation = validatePreviewRequest(rawBody);

    if (!validation.success) {
      return new Response(
        JSON.stringify({ error: validation.error, details: validation.details }),
        { status: 400, headers: corsHeaders }
      );
    }

    const { video_id } = validation.data;

    // Verify video status is ready
    const { data: video, error: videoError } = await supabaseAdmin
      .from("videos")
      .select("id, status")
      .eq("id", video_id)
      .single();

    if (videoError || !video) {
      return new Response(JSON.stringify({ error: "Video not found" }), {
        status: 404,
        headers: corsHeaders,
      });
    }

    if (video.status !== "ready") {
      return new Response(
        JSON.stringify({ error: `Video is not ready for preview (current status: ${video.status})` }),
        { status: 400, headers: corsHeaders }
      );
    }

    // Mint short-lived preview token (15 mins)
    const expiresAt = Math.floor(Date.now() / 1000) + 15 * 60;
    const token = await createPreviewToken(
      {
        video_id: video.id,
        user_id: user.id,
        role: profile.role,
        expires_at: expiresAt,
      },
      VIDEO_TOKEN_SECRET
    );

    return jsonResponse(
      {
        token,
        video_id: video.id,
        expires_at: expiresAt,
      },
      200,
      corsHeaders
    );
  } catch (err: unknown) {
    console.error("[admin-preview-token] Internal error:", err instanceof Error ? err.message : err);
    return jsonResponse(
      { error: "Internal server error" },
      500,
      corsHeaders
    );
  }
});
