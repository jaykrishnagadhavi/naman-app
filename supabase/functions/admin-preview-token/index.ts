// supabase/functions/admin-preview-token/index.ts
// Mints short-lived (15 min) preview tokens for admin and staff.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import {
  createPreviewToken,
  isRoleAllowed,
  validatePreviewRequest,
} from "../_shared/video-tokens.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const VIDEO_TOKEN_SECRET = Deno.env.get("VIDEO_TOKEN_SECRET") || "fallback-secret-for-tests-only-min-32-chars";
const ROOT_DOMAIN = Deno.env.get("VITE_ROOT_DOMAIN") || "abrainoconscious.com";

function getCorsHeaders(origin: string | null): HeadersInit {
  const isAllowed =
    !origin ||
    origin.includes("localhost") ||
    origin.includes("127.0.0.1") ||
    (ROOT_DOMAIN && origin.endsWith(ROOT_DOMAIN));

  return {
    "Access-Control-Allow-Origin": isAllowed && origin ? origin : "*",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json",
  };
}

serve(async (req) => {
  const origin = req.headers.get("origin");
  const corsHeaders = getCorsHeaders(origin);

  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: corsHeaders,
    });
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

    const jwt = authHeader.replace("Bearer ", "").trim();
    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(jwt);

    if (authError || !user) {
      return new Response(JSON.stringify({ error: "Invalid session token" }), {
        status: 401,
        headers: corsHeaders,
      });
    }

    // Role verification
    const { data: profile, error: profileError } = await supabaseAdmin
      .from("profiles")
      .select("role, is_blocked")
      .eq("id", user.id)
      .single();

    if (profileError || !profile || !isRoleAllowed(profile.role, profile.is_blocked)) {
      return new Response(
        JSON.stringify({ error: "Unauthorized: administrator or staff role required" }),
        { status: 403, headers: corsHeaders }
      );
    }

    const rawBody = await req.json();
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

    return new Response(
      JSON.stringify({
        token,
        video_id: video.id,
        expires_at: expiresAt,
      }),
      { status: 200, headers: corsHeaders }
    );
  } catch (err: any) {
    return new Response(
      JSON.stringify({ error: err.message || "Internal server error" }),
      { status: 500, headers: corsHeaders }
    );
  }
});
