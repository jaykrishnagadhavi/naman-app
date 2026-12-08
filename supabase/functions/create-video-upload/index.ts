// supabase/functions/create-video-upload/index.ts
// Issues signed upload tokens and tus upload endpoints for admin/staff.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import {
  buildCorsHeaders,
  createUploadToken,
  isOriginAllowed,
  isRoleAllowed,
  utf8ToBase64,
  validateUploadRequest,
} from "../_shared/video-tokens.ts";

// Environment Configuration
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const VIDEO_TOKEN_SECRET = Deno.env.get("VIDEO_TOKEN_SECRET") || "";
const VIDEO_DOMAIN = Deno.env.get("VITE_VIDEO_DOMAIN") || Deno.env.get("VIDEO_DOMAIN") || "http://localhost:8090";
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
  const corsHeaders = buildCorsHeaders(origin, ROOT_DOMAIN, ["upload-token"]);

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
    // 1. Verify User Authentication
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

    // 2. Verify Role (Admin or Staff)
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

    // 3. Validate Request Payload
    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload" }, 400, corsHeaders);
    }
    const validation = validateUploadRequest(rawBody);

    if (!validation.success) {
      return new Response(
        JSON.stringify({
          error: validation.error,
          details: validation.details,
        }),
        { status: 400, headers: corsHeaders }
      );
    }

    const { lesson_id, video_id, filename, size } = validation.data;

    let targetVideoId: string;

    if (video_id) {
      // Re-issuing token for existing video row (e.g. resume or refreshed token)
      const { data: existingVideo, error: videoCheckError } = await supabaseAdmin
        .from("videos")
        .select("id, status")
        .eq("id", video_id)
        .single();

      if (videoCheckError || !existingVideo) {
        return jsonResponse(
          { error: "Video record not found for re-issuing upload token" },
          404,
          corsHeaders
        );
      }
      if (existingVideo.status !== "uploading") {
        return jsonResponse(
          { error: "Upload token can only be refreshed while video status is uploading" },
          409,
          corsHeaders
        );
      }
      targetVideoId = existingVideo.id;
    } else {
      // 4. Create videos table record with status 'uploading'
      const { data: videoRow, error: insertError } = await supabaseAdmin
        .from("videos")
        .insert({
          lesson_id: lesson_id || null,
          original_filename: filename,
          size_bytes: size,
          status: "uploading",
          progress: 0,
        })
        .select("id, status")
        .single();

      if (insertError || !videoRow) {
        console.error("Error creating video record:", insertError);
        return new Response(
          JSON.stringify({ error: "Failed to create video record in database" }),
          { status: 500, headers: corsHeaders }
        );
      }
      targetVideoId = videoRow.id;
    }

    // 5. Generate HMAC-signed upload token valid for 4 hours
    const tokenExpiresAt = Math.floor(Date.now() / 1000) + 4 * 3600;
    const uploadToken = await createUploadToken(
      {
        video_id: targetVideoId,
        user_id: user.id,
        allowed_size: size,
        expires_at: tokenExpiresAt,
      },
      VIDEO_TOKEN_SECRET
    );

    // 6. Build response
    const tusEndpoint = `${VIDEO_DOMAIN}/files/`;

    return jsonResponse(
      {
        video_id: targetVideoId,
        upload_url: tusEndpoint,
        token: uploadToken,
        expires_at: tokenExpiresAt,
        headers: {
          "Upload-Token": uploadToken,
          "Upload-Length": String(size),
          "Upload-Metadata": `filename ${utf8ToBase64(filename)},video_id ${utf8ToBase64(targetVideoId)},token ${utf8ToBase64(uploadToken)}`,
        },
      },
      200,
      corsHeaders
    );
  } catch (err: unknown) {
    console.error("Internal Server Error in create-video-upload:", err instanceof Error ? err.message : err);
    return jsonResponse(
      { error: "Internal server error" },
      500,
      corsHeaders
    );
  }
});
