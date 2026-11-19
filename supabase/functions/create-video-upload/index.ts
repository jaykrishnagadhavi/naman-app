// supabase/functions/create-video-upload/index.ts
// Issues signed upload tokens and tus upload endpoints for admin/staff.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import {
  createUploadToken,
  isRoleAllowed,
  MAX_UPLOAD_BYTES,
  validateUploadRequest,
} from "../_shared/video-tokens.ts";

// Environment Configuration
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const VIDEO_TOKEN_SECRET = Deno.env.get("VIDEO_TOKEN_SECRET") || "fallback-secret-for-tests-only-min-32-chars";
const VIDEO_DOMAIN = Deno.env.get("VITE_VIDEO_DOMAIN") || Deno.env.get("VIDEO_DOMAIN") || "http://localhost:8090";
const ROOT_DOMAIN = Deno.env.get("VITE_ROOT_DOMAIN") || "abrainoconscious.com";

// CORS Origin Validation
function getCorsHeaders(origin: string | null): HeadersInit {
  const isAllowed =
    !origin ||
    origin.includes("localhost") ||
    origin.includes("127.0.0.1") ||
    (ROOT_DOMAIN && origin.endsWith(ROOT_DOMAIN));

  return {
    "Access-Control-Allow-Origin": isAllowed && origin ? origin : "*",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, upload-token",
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

    const jwt = authHeader.replace("Bearer ", "").trim();
    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(jwt);

    if (authError || !user) {
      return new Response(JSON.stringify({ error: "Invalid session token" }), {
        status: 401,
        headers: corsHeaders,
      });
    }

    // 2. Verify Role (Admin or Staff)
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

    // 3. Validate Request Payload
    const rawBody = await req.json();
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
        return new Response(
          JSON.stringify({ error: "Video record not found for re-issuing upload token" }),
          { status: 404, headers: corsHeaders }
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

    return new Response(
      JSON.stringify({
        video_id: targetVideoId,
        upload_url: tusEndpoint,
        token: uploadToken,
        expires_at: tokenExpiresAt,
        headers: {
          "Upload-Token": uploadToken,
          "Upload-Length": String(size),
          "Upload-Metadata": `filename ${btoa(filename)},video_id ${btoa(targetVideoId)},token ${btoa(uploadToken)}`,
        },
      }),
      { status: 200, headers: corsHeaders }
    );
  } catch (err: any) {
    console.error("Internal Server Error in create-video-upload:", err);
    return new Response(
      JSON.stringify({ error: err.message || "Internal server error" }),
      { status: 500, headers: corsHeaders }
    );
  }
});
