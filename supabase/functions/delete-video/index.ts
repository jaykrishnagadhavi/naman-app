import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import { z } from "https://esm.sh/zod@3.22.4";
import { buildCorsHeaders, isOriginAllowed } from "../_shared/video-tokens.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const VIDEO_DOMAIN = Deno.env.get("VITE_VIDEO_DOMAIN") || Deno.env.get("VIDEO_DOMAIN") || "http://localhost:8090";
const SERVICE_ROLE_TOKEN = Deno.env.get("SERVICE_ROLE_TOKEN") || "";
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

const RequestSchema = z.object({
  video_id: z.string().uuid("Invalid video UUID"),
  confirm: z.boolean().optional().default(false),
});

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

  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !SERVICE_ROLE_TOKEN) {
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

    // Role verification: permanent video & HLS purge requires administrator privileges
    const { data: profile, error: profileError } = await supabaseAdmin
      .from("profiles")
      .select("role, is_blocked")
      .eq("id", user.id)
      .single();

    if (profileError || !profile || profile.is_blocked || profile.role !== "admin") {
      return jsonResponse(
        { error: "Unauthorized: administrator role required" },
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
    const parseResult = RequestSchema.safeParse(rawBody);

    if (!parseResult.success) {
      return new Response(
        JSON.stringify({ error: "Invalid request payload", details: parseResult.error.flatten() }),
        { status: 400, headers: corsHeaders }
      );
    }

    const { video_id, confirm } = parseResult.data;

    // Check if video exists and is linked to a lesson
    const { data: video, error: videoError } = await supabaseAdmin
      .from("videos")
      .select("id, lesson_id, original_filename")
      .eq("id", video_id)
      .single();

    if (videoError || !video) {
      return new Response(JSON.stringify({ error: "Video not found" }), {
        status: 404,
        headers: corsHeaders,
      });
    }

    // Check student progress on attached lesson
    if (video.lesson_id && !confirm) {
      const { count } = await supabaseAdmin
        .from("lesson_progress")
        .select("id", { count: "exact", head: true })
        .eq("lesson_id", video.lesson_id);

      if (count && count > 0) {
        return new Response(
          JSON.stringify({
            error: "STUDENT_PROGRESS_EXISTS",
            message: `This video is attached to a lesson with ${count} student progress records. Deleting it will remove access. Pass confirm: true to proceed.`,
            progress_count: count,
          }),
          { status: 400, headers: corsHeaders }
        );
      }
    }

    // Call video-api ops endpoint to delete files from disk before purging DB records
    try {
      const opsUrl = `${VIDEO_DOMAIN.replace(/\/+$/, "")}/ops/delete-video`;
      const opsRes = await fetch(opsUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${SERVICE_ROLE_TOKEN}`,
        },
        body: JSON.stringify({ videoId: video_id }),
      });

      if (!opsRes.ok) {
        console.error(`[delete-video] Ops endpoint rejected deletion with status ${opsRes.status}`);
        return jsonResponse(
          { error: "Video storage deletion failed; database record preserved" },
          502,
          corsHeaders
        );
      }
    } catch (err: unknown) {
      console.error("[delete-video] Failed connecting to video-api ops endpoint:", err instanceof Error ? err.message : err);
      return jsonResponse(
        { error: "Video storage service unavailable; database record preserved" },
        502,
        corsHeaders
      );
    }

    // Remove DB references & keys
    await supabaseAdmin.from("video_keys").delete().eq("video_id", video_id);
    if (video.lesson_id) {
      await supabaseAdmin.from("lessons").update({ duration_seconds: 0 }).eq("id", video.lesson_id);
      await supabaseAdmin.from("lesson_media").update({ video_id: null }).eq("lesson_id", video.lesson_id);
    }
    await supabaseAdmin.from("videos").delete().eq("id", video_id);

    // Audit log via SECURITY DEFINER wrapper RPC
    const { error: auditErr } = await supabaseAdmin.rpc("log_admin_audit", {
      p_action: "delete_video",
      p_entity: "video",
      p_entity_id: video_id,
      p_entity_name: video.original_filename ?? null,
      p_diff: {
        filename: video.original_filename,
        lesson_id: video.lesson_id,
        forced: confirm,
      },
      p_actor_id: user.id,
    });
    if (auditErr) {
      console.error("Failed to record delete_video audit log:", auditErr);
    }

    return jsonResponse(
      {
        success: true,
        video_id,
        message: "Video deleted successfully",
      },
      200,
      corsHeaders
    );
  } catch (err: unknown) {
    console.error("[delete-video] Internal error:", err instanceof Error ? err.message : err);
    return jsonResponse(
      { error: "Internal server error" },
      500,
      corsHeaders
    );
  }
});

