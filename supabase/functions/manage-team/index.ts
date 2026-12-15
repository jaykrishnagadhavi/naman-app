import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "npm:@supabase/supabase-js@2.39.0";
import { buildTeamCorsHeaders, isAllowedTeamOrigin } from "../_shared/team-cors.ts";
import {
  TeamStrongPasswordSchema,
  TeamActionSchema as ActionSchema,
  resolveAdminRedirectOrigin,
} from "../_shared/team-validation.ts";

// Environment Configuration
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const ROOT_DOMAIN =
  Deno.env.get("ROOT_DOMAIN") ||
  Deno.env.get("VITE_ROOT_DOMAIN") ||
  "abrainoconscious.com";
const ADMIN_APP_URL = (Deno.env.get("ADMIN_APP_URL") || "").trim().replace(/\/$/, "");

// In-Memory Rate Limiting: 60 requests per minute per caller
interface RateLimitEntry {
  count: number;
  resetAt: number;
}
const rateLimits = new Map<string, RateLimitEntry>();

function isRateLimited(identifier: string, limit = 60, windowMs = 60000): boolean {
  const now = Date.now();
  if (rateLimits.size > 5000) {
    for (const [k, v] of rateLimits.entries()) {
      if (v.resetAt <= now) rateLimits.delete(k);
    }
  }
  const entry = rateLimits.get(identifier);

  if (!entry || entry.resetAt <= now) {
    rateLimits.set(identifier, { count: 1, resetAt: now + windowMs });
    return false;
  }

  if (entry.count >= limit) {
    return true;
  }

  entry.count += 1;
  return false;
}

interface ListedAuthUser {
  id: string;
  email?: string;
  email_confirmed_at?: string | null;
  confirmed_at?: string | null;
  last_sign_in_at?: string | null;
  invited_at?: string | null;
  banned_until?: string | null;
  app_metadata?: Record<string, unknown>;
  user_metadata?: Record<string, unknown>;
}

async function listAllAuthUsers(
  supabase: {
    auth: {
      admin: {
        listUsers: (params: { page: number; perPage: number }) => Promise<{
          data: { users?: ListedAuthUser[] } | null;
          error: unknown;
        }>;
      };
    };
  },
): Promise<ListedAuthUser[]> {
  const users: ListedAuthUser[] = [];
  const perPage = 1000;
  for (let page = 1; page <= 25; page++) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage });
    if (error) throw error;
    const batch = (data?.users || []) as ListedAuthUser[];
    users.push(...batch);
    if (batch.length < perPage) break;
  }
  return users;
}

if (import.meta.main) {
  serve(async (req: Request) => {
    const origin = req.headers.get("Origin");
    const corsHeaders = buildTeamCorsHeaders(origin, ROOT_DOMAIN);

    if (!isAllowedTeamOrigin(origin, ROOT_DOMAIN)) {
      return new Response(
        JSON.stringify({ ok: false, error: "ORIGIN_FORBIDDEN", message: "Origin not allowed" }),
        { status: 403, headers: corsHeaders },
      );
    }

    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (req.method !== "POST") {
      return new Response(
        JSON.stringify({ ok: false, error: "METHOD_NOT_ALLOWED", message: "Only POST requests are permitted" }),
        { status: 405, headers: corsHeaders },
      );
    }

    const clientIp =
      req.headers.get("cf-connecting-ip")?.trim() ||
      req.headers.get("x-real-ip")?.trim() ||
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      "unknown-ip";
    if (isRateLimited(clientIp, 60, 60000)) {
      return new Response(
        JSON.stringify({ ok: false, error: "RATE_LIMITED", message: "Too many requests. Please slow down." }),
        { status: 429, headers: corsHeaders },
      );
    }

    const jsonResponse = (body: Record<string, unknown>, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: corsHeaders });

    try {
      const authHeader = req.headers.get("Authorization");
      if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return jsonResponse(
          { ok: false, error: "UNAUTHORIZED", message: "Missing or malformed Authorization header" },
          401,
        );
      }

      const jwt = authHeader.replace("Bearer ", "").trim();

      const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
        auth: { autoRefreshToken: false, persistSession: false },
      });

      const supabaseMailer = createClient(
        SUPABASE_URL,
        SUPABASE_ANON_KEY || SUPABASE_SERVICE_ROLE_KEY,
        {
          auth: { autoRefreshToken: false, persistSession: false },
        },
      );

      const supabaseCaller = createClient(
        SUPABASE_URL,
        SUPABASE_ANON_KEY || SUPABASE_SERVICE_ROLE_KEY,
        {
          global: { headers: { Authorization: authHeader } },
          auth: { autoRefreshToken: false, persistSession: false },
        },
      );

      const { data: userData, error: userError } = await supabase.auth.getUser(jwt);
      if (userError || !userData?.user) {
        return jsonResponse(
          { ok: false, error: "UNAUTHORIZED", message: "Invalid or expired session token" },
          401,
        );
      }

      const caller = userData.user;

      const { data: callerProfile, error: profileError } = await supabase
        .from("profiles")
        .select("id, role, is_blocked, must_change_password, full_name")
        .eq("id", caller.id)
        .maybeSingle();

      if (profileError || !callerProfile) {
        return jsonResponse(
          { ok: false, error: "FORBIDDEN", message: "Caller profile could not be verified" },
          403,
        );
      }

      if (callerProfile.is_blocked) {
        return jsonResponse(
          {
            ok: false,
            error: "ACCOUNT_SUSPENDED",
            message: "Your studio account has been suspended or revoked.",
          },
          403,
        );
      }

      if (callerProfile.must_change_password) {
        return jsonResponse(
          {
            ok: false,
            error: "PASSWORD_CHANGE_REQUIRED",
            message: "You must update your temporary password before managing team members.",
          },
          403,
        );
      }

      if (callerProfile.role !== "admin") {
        return jsonResponse(
          {
            ok: false,
            error: "ACCESS_DENIED",
            message: "Only unblocked administrators can perform team management actions.",
          },
          403,
        );
      }

      let rawBody: unknown;
      try {
        rawBody = await req.json();
      } catch {
        return jsonResponse(
          { ok: false, error: "INVALID_JSON", message: "Request body is not valid JSON" },
          400,
        );
      }

      const parsed = ActionSchema.safeParse(rawBody);
      if (!parsed.success) {
        return jsonResponse(
          {
            ok: false,
            error: "VALIDATION_ERROR",
            message: parsed.error.issues[0]?.message || "Invalid action parameters",
            details: parsed.error.issues,
          },
          400,
        );
      }

      const payload = parsed.data;
      const adminOrigin = resolveAdminRedirectOrigin(origin, ROOT_DOMAIN, ADMIN_APP_URL);

      // Never log passwords or raw auth tokens
      console.log(`[manage-team] action=${payload.action} actor=${caller.id}`);

      const countActiveAdmins = async (): Promise<number> => {
        const { count, error } = await supabase
          .from("profiles")
          .select("id", { count: "exact", head: true })
          .eq("role", "admin")
          .eq("is_blocked", false)
          .eq("must_change_password", false);

        if (error) throw error;
        return count || 0;
      };

      const forceTerminateSessions = async (targetUserId: string) => {
        try {
          await supabaseCaller.rpc("admin_force_signout", { p_user_id: targetUserId });
        } catch (rpcErr) {
          console.error("admin_force_signout failed:", rpcErr instanceof Error ? rpcErr.message : rpcErr);
        }
      };

      const recordAudit = async (
        actionName: string,
        entityId: string,
        entityName: string,
        diff: Record<string, unknown>,
      ) => {
        const { error: auditErr } = await supabase.rpc("log_admin_audit", {
          p_action: actionName,
          p_entity: "profiles",
          p_entity_id: entityId,
          p_entity_name: entityName,
          p_diff: diff,
          p_actor_id: caller.id,
        });
        if (auditErr) {
          console.error(`Failed to record ${actionName} audit log:`, auditErr.message);
        }
      };

      switch (payload.action) {
        // ---------------------------------------------------------------------
        // List Team
        // ---------------------------------------------------------------------
        case "list_team": {
          const { data: teamProfiles, error: teamErr } = await supabase
            .from("profiles")
            .select(
              "id, full_name, role, avatar_url, created_at, last_seen_at, is_blocked, blocked_at, blocked_reason, must_change_password, temp_password_issued_at, password_changed_at, invited_at",
            )
            .in("role", ["admin", "staff"])
            .order("created_at", { ascending: true });

          if (teamErr) throw teamErr;

          const authUsers = await listAllAuthUsers(supabase);
          const authMap = new Map(authUsers.map((u) => [u.id, u]));

          const team = (teamProfiles || []).map((p: {
            id: string;
            full_name?: string | null;
            role?: string;
            avatar_url?: string | null;
            is_blocked?: boolean;
            blocked_at?: string | null;
            blocked_reason?: string | null;
            must_change_password?: boolean;
            temp_password_issued_at?: string | null;
            password_changed_at?: string | null;
            invited_at?: string | null;
            created_at?: string | null;
            last_seen_at?: string | null;
          }) => {
            const authUser = authMap.get(p.id);
            const emailConfirmedAt = authUser?.email_confirmed_at || authUser?.confirmed_at || null;
            const providers = Array.isArray(authUser?.app_metadata?.providers)
              ? authUser?.app_metadata?.providers
              : authUser?.app_metadata?.provider
              ? [String(authUser.app_metadata.provider)]
              : [];

            return {
              id: p.id,
              full_name: p.full_name || (authUser?.user_metadata?.full_name as string | undefined) || null,
              email: authUser?.email || null,
              role: p.role,
              avatar_url: p.avatar_url,
              is_blocked: p.is_blocked,
              blocked_at: p.blocked_at,
              blocked_reason: p.blocked_reason,
              must_change_password: p.must_change_password,
              temp_password_issued_at: p.temp_password_issued_at,
              password_changed_at: p.password_changed_at,
              invited_at: p.invited_at,
              email_confirmed_at: emailConfirmedAt,
              is_email_verified: Boolean(emailConfirmedAt),
              providers,
              created_at: p.created_at,
              last_seen_at: p.last_seen_at || authUser?.last_sign_in_at || null,
              is_current_user: p.id === caller.id,
            };
          });

          return jsonResponse({ ok: true, team });
        }

        // ---------------------------------------------------------------------
        // Create Member (Invite Email OR Temp Password with Verification)
        // Also handles legacy add_member payloads safely via invite flow.
        // ---------------------------------------------------------------------
        case "add_member":
        case "create_member": {
          const cleanEmail = payload.email.trim().toLowerCase();
          const role = payload.role;
          const isLegacyAdd = payload.action === "add_member";
          const creationMode = isLegacyAdd ? "invite" : payload.creation_mode;
          const cleanName = (payload.full_name || cleanEmail.split("@")[0] || "Team Member").trim();
          const requirePasswordChange = isLegacyAdd ? true : payload.require_password_change !== false;
          const allowExistingPromotion = isLegacyAdd ? true : payload.allow_existing_promotion === true;

          if (creationMode === "temp_password") {
            const rawTempPw = payload.action === "create_member" ? (payload.temporary_password || "") : "";
            const pwCheck = TeamStrongPasswordSchema.safeParse(rawTempPw);
            if (!pwCheck.success) {
              return jsonResponse(
                {
                  ok: false,
                  error: "WEAK_PASSWORD",
                  message: pwCheck.error.issues[0]?.message || "Temporary password does not meet policy requirements.",
                },
                400,
              );
            }
          }

          const allUsers = await listAllAuthUsers(supabase);
          const existingUser = allUsers.find(
            (u) => u.email && u.email.trim().toLowerCase() === cleanEmail,
          );

          if (existingUser) {
            const { data: existingProfile, error: existingErr } = await supabase
              .from("profiles")
              .select("id, role, full_name, is_blocked")
              .eq("id", existingUser.id)
              .maybeSingle();

            if (existingErr) throw existingErr;

            if (existingProfile && (existingProfile.role === "admin" || existingProfile.role === "staff")) {
              return jsonResponse(
                {
                  ok: false,
                  error: "EXISTING_TEAM_MEMBER",
                  message:
                    "A studio member with this email already exists. Use Edit, Block/Unblock, or Reset Temp Password on their row instead.",
                },
                409,
              );
            }

            if (!allowExistingPromotion) {
              return jsonResponse(
                {
                  ok: false,
                  error: "EXISTING_USER_PROMOTABLE",
                  existing_role: existingProfile?.role || "student",
                  email_verified: Boolean(existingUser.email_confirmed_at || existingUser.confirmed_at),
                  message:
                    "An existing student account already uses this email. Confirm promoting this existing user without overwriting their password.",
                },
                409,
              );
            }

            // Promote existing user WITHOUT overwriting their password or duplicating their profile
            const now = new Date().toISOString();
            const previousRole = existingProfile?.role || "none";

            if (!existingProfile) {
              const { error: insErr } = await supabase.from("profiles").insert({
                id: existingUser.id,
                email: cleanEmail,
                full_name: cleanName,
                role,
                is_blocked: false,
                must_change_password: false,
              });
              if (insErr) throw insErr;
            } else {
              const { error: updErr } = await supabase
                .from("profiles")
                .update({
                  role,
                  full_name: existingProfile.full_name?.trim() ? existingProfile.full_name : cleanName,
                  is_blocked: false,
                  blocked_at: null,
                  blocked_reason: null,
                  updated_at: now,
                })
                .eq("id", existingUser.id);
              if (updErr) throw updErr;
            }

            await supabase.auth.admin.updateUserById(existingUser.id, { ban_duration: "none" });

            await recordAudit("team.promote_existing", existingUser.id, cleanEmail, {
              email: cleanEmail,
              previous_role: previousRole,
              new_role: role,
              password_preserved: true,
            });

            return jsonResponse({
              ok: true,
              promoted_existing: true,
              verification_sent: false,
              member: {
                id: existingUser.id,
                email: cleanEmail,
                full_name: existingProfile?.full_name || cleanName,
                role,
                was_created: false,
                must_change_password: false,
              },
              message: `Promoted existing account ${cleanEmail} to ${role} without modifying their existing password.`,
            });
          }

          // Brand-new account provisioning
          const now = new Date().toISOString();
          let targetUserId: string;
          let verificationSent = false;
          let warningMessage: string | null = null;

          if (creationMode === "invite") {
            const { data: inviteData, error: inviteErr } = await supabase.auth.admin.inviteUserByEmail(
              cleanEmail,
              {
                data: { full_name: cleanName },
                redirectTo: `${adminOrigin}/auth/callback?type=invite`,
              },
            );

            if (inviteErr || !inviteData?.user) {
              return jsonResponse(
                {
                  ok: false,
                  error: "INVITE_FAILED",
                  message: inviteErr?.message || "Failed to send team invitation email.",
                },
                500,
              );
            }

            targetUserId = inviteData.user.id;
            verificationSent = true;

            const { error: profErr } = await supabase.from("profiles").upsert({
              id: targetUserId,
              email: cleanEmail,
              full_name: cleanName,
              role,
              is_blocked: false,
              must_change_password: true,
              invited_at: now,
              updated_at: now,
            });
            if (profErr) throw profErr;

            await recordAudit("team.invite_member", targetUserId, cleanEmail, {
              email: cleanEmail,
              role,
              creation_mode: "invite",
              invite_sent: true,
            });

            return jsonResponse({
              ok: true,
              creation_mode: "invite",
              verification_sent: true,
              member: {
                id: targetUserId,
                email: cleanEmail,
                full_name: cleanName,
                role,
                was_created: true,
                must_change_password: true,
              },
              message: `Invitation email sent to ${cleanEmail}. Member must accept the invite link and set their password to activate ${role} access.`,
            });
          }

          // Creation Mode: Temporary Password + Server Email Verification
          const tempPw = payload.action === "create_member" ? (payload.temporary_password || "") : "";
          const { data: createdData, error: createErr } = await supabase.auth.admin.createUser({
            email: cleanEmail,
            password: tempPw,
            email_confirm: false,
            user_metadata: { full_name: cleanName },
          });

          if (createErr || !createdData?.user) {
            return jsonResponse(
              {
                ok: false,
                error: "CREATE_USER_FAILED",
                message: createErr?.message || "Failed to create team account.",
              },
              500,
            );
          }

          targetUserId = createdData.user.id;

          const { error: profErr } = await supabase.from("profiles").upsert({
            id: targetUserId,
            email: cleanEmail,
            full_name: cleanName,
            role,
            is_blocked: false,
            must_change_password: requirePasswordChange,
            temp_password_issued_at: now,
            updated_at: now,
          });
          if (profErr) throw profErr;

          // Dispatch server email verification without embedding temporary password in any email/log
          const { error: resendErr } = await supabaseMailer.auth.resend({
            type: "signup",
            email: cleanEmail,
            options: {
              emailRedirectTo: `${adminOrigin}/auth/callback`,
            },
          });

          if (!resendErr) {
            verificationSent = true;
          } else {
            warningMessage = `Account created, but verification email failed to dispatch (${resendErr.message}). Use Resend Verification on the member row.`;
          }

          await recordAudit("team.create_member", targetUserId, cleanEmail, {
            email: cleanEmail,
            role,
            creation_mode: "temp_password",
            require_password_change: requirePasswordChange,
            verification_sent: verificationSent,
          });

          return jsonResponse({
            ok: true,
            creation_mode: "temp_password",
            verification_sent: verificationSent,
            warning: warningMessage,
            member: {
              id: targetUserId,
              email: cleanEmail,
              full_name: cleanName,
              role,
              was_created: true,
              must_change_password: requirePasswordChange,
            },
            message: verificationSent
              ? `Created ${cleanEmail} as ${role} and dispatched email verification. Share the temporary password via a secure channel.`
              : warningMessage || `Created ${cleanEmail} as ${role}.`,
          });
        }

        // ---------------------------------------------------------------------
        // Update Member Details / Role
        // ---------------------------------------------------------------------
        case "update_member": {
          const { user_id, full_name, role } = payload;

          const { data: targetProfile, error: targetErr } = await supabase
            .from("profiles")
            .select("id, role, full_name, email, is_blocked, must_change_password")
            .eq("id", user_id)
            .maybeSingle();

          if (targetErr || !targetProfile) {
            return jsonResponse(
              { ok: false, error: "USER_NOT_FOUND", message: "Target team member profile not found." },
              404,
            );
          }

          if (caller.id === user_id && role !== targetProfile.role) {
            return jsonResponse(
              { ok: false, error: "SELF_ROLE_CHANGE_BLOCKED", message: "You cannot modify your own role." },
              400,
            );
          }

          if (
            targetProfile.role === "admin" &&
            role !== "admin" &&
            !targetProfile.is_blocked &&
            !targetProfile.must_change_password
          ) {
            const activeAdmins = await countActiveAdmins();
            if (activeAdmins <= 1) {
              return jsonResponse(
                {
                  ok: false,
                  error: "LAST_ADMIN_PROTECTED",
                  message: "Cannot demote or remove the last active administrator.",
                },
                400,
              );
            }
          }

          const { error: updateErr } = await supabase
            .from("profiles")
            .update({
              full_name: full_name.trim(),
              role,
              updated_at: new Date().toISOString(),
            })
            .eq("id", user_id);

          if (updateErr) throw updateErr;

          await recordAudit(
            "team.update_member",
            user_id,
            full_name.trim() || targetProfile.email || user_id,
            {
              previous_name: targetProfile.full_name,
              new_name: full_name.trim(),
              previous_role: targetProfile.role,
              new_role: role,
            },
          );

          return jsonResponse({
            ok: true,
            user_id,
            full_name: full_name.trim(),
            role,
            message: "Team member details updated successfully.",
          });
        }

        // ---------------------------------------------------------------------
        // Change Role (Preserved endpoint)
        // ---------------------------------------------------------------------
        case "change_role": {
          const { user_id, new_role } = payload;

          if (caller.id === user_id) {
            return jsonResponse(
              { ok: false, error: "SELF_ROLE_CHANGE_BLOCKED", message: "You cannot modify your own role." },
              400,
            );
          }

          const { data: targetProfile, error: targetErr } = await supabase
            .from("profiles")
            .select("id, role, full_name, email, is_blocked, must_change_password")
            .eq("id", user_id)
            .maybeSingle();

          if (targetErr || !targetProfile) {
            return jsonResponse(
              { ok: false, error: "USER_NOT_FOUND", message: "Target team member profile not found" },
              404,
            );
          }

          if (
            targetProfile.role === "admin" &&
            new_role !== "admin" &&
            !targetProfile.is_blocked &&
            !targetProfile.must_change_password
          ) {
            const activeAdmins = await countActiveAdmins();
            if (activeAdmins <= 1) {
              return jsonResponse(
                {
                  ok: false,
                  error: "LAST_ADMIN_PROTECTED",
                  message: "Cannot demote or remove the last remaining administrator.",
                },
                400,
              );
            }
          }

          const { error: updateErr } = await supabase
            .from("profiles")
            .update({ role: new_role, updated_at: new Date().toISOString() })
            .eq("id", user_id);

          if (updateErr) throw updateErr;

          if (new_role === "student") {
            await forceTerminateSessions(user_id);
          }

          await recordAudit(
            "team.change_role",
            user_id,
            targetProfile.full_name || targetProfile.email || user_id,
            {
              target_name: targetProfile.full_name,
              previous_role: targetProfile.role,
              new_role,
            },
          );

          return jsonResponse({
            ok: true,
            user_id,
            previous_role: targetProfile.role,
            new_role,
            message: `Role updated to ${new_role} successfully.`,
          });
        }

        // ---------------------------------------------------------------------
        // Block / Suspend Member Across Email & Google OAuth
        // ---------------------------------------------------------------------
        case "block_member": {
          const { user_id, reason } = payload;

          if (caller.id === user_id) {
            return jsonResponse(
              { ok: false, error: "SELF_BLOCK_BLOCKED", message: "You cannot suspend your own account." },
              400,
            );
          }

          const { data: targetProfile, error: targetErr } = await supabase
            .from("profiles")
            .select("id, role, full_name, email, is_blocked, must_change_password")
            .eq("id", user_id)
            .maybeSingle();

          if (targetErr || !targetProfile) {
            return jsonResponse(
              { ok: false, error: "USER_NOT_FOUND", message: "Target team member not found." },
              404,
            );
          }

          if (
            targetProfile.role === "admin" &&
            !targetProfile.is_blocked &&
            !targetProfile.must_change_password
          ) {
            const activeAdmins = await countActiveAdmins();
            if (activeAdmins <= 1) {
              return jsonResponse(
                {
                  ok: false,
                  error: "LAST_ADMIN_PROTECTED",
                  message: "Cannot suspend or block the last active administrator.",
                },
                400,
              );
            }
          }

          const cleanReason = reason?.trim() || "Suspended by administrator";
          const now = new Date().toISOString();

          const { error: blockErr } = await supabase
            .from("profiles")
            .update({
              is_blocked: true,
              blocked_at: now,
              blocked_reason: cleanReason,
              updated_at: now,
            })
            .eq("id", user_id);

          if (blockErr) throw blockErr;

          await supabase.auth.admin.updateUserById(user_id, { ban_duration: "876000h" });
          await forceTerminateSessions(user_id);

          await recordAudit(
            "team.block_member",
            user_id,
            targetProfile.full_name || targetProfile.email || user_id,
            {
              email: targetProfile.email,
              role: targetProfile.role,
              reason: cleanReason,
            },
          );

          return jsonResponse({
            ok: true,
            user_id,
            is_blocked: true,
            message: `Suspended ${targetProfile.email || "team member"} and revoked active sessions.`,
          });
        }

        // ---------------------------------------------------------------------
        // Unblock Member
        // ---------------------------------------------------------------------
        case "unblock_member": {
          const { user_id } = payload;

          const { data: targetProfile, error: targetErr } = await supabase
            .from("profiles")
            .select("id, role, full_name, email, is_blocked")
            .eq("id", user_id)
            .maybeSingle();

          if (targetErr || !targetProfile) {
            return jsonResponse(
              { ok: false, error: "USER_NOT_FOUND", message: "Target team member not found." },
              404,
            );
          }

          const { error: unblockErr } = await supabase
            .from("profiles")
            .update({
              is_blocked: false,
              blocked_at: null,
              blocked_reason: null,
              updated_at: new Date().toISOString(),
            })
            .eq("id", user_id);

          if (unblockErr) throw unblockErr;

          await supabase.auth.admin.updateUserById(user_id, { ban_duration: "none" });

          await recordAudit(
            "team.unblock_member",
            user_id,
            targetProfile.full_name || targetProfile.email || user_id,
            {
              email: targetProfile.email,
              role: targetProfile.role,
            },
          );

          return jsonResponse({
            ok: true,
            user_id,
            is_blocked: false,
            message: `Restored studio access for ${targetProfile.email || "team member"}.`,
          });
        }

        // ---------------------------------------------------------------------
        // Send Password Reset Email (Admin does not set password)
        // ---------------------------------------------------------------------
        case "send_password_reset": {
          const { user_id } = payload;

          const { data: authUserRes, error: authErr } = await supabase.auth.admin.getUserById(user_id);
          const targetEmail = authUserRes?.user?.email?.trim().toLowerCase();
          if (authErr || !targetEmail) {
            return jsonResponse(
              { ok: false, error: "USER_NOT_FOUND", message: "Could not locate email address for this member." },
              404,
            );
          }

          const { error: resetErr } = await supabaseMailer.auth.resetPasswordForEmail(targetEmail, {
            redirectTo: `${adminOrigin}/reset-password`,
          });

          if (resetErr) {
            return jsonResponse(
              { ok: false, error: "RESET_DISPATCH_FAILED", message: resetErr.message },
              400,
            );
          }

          await recordAudit("team.send_password_reset", user_id, targetEmail, {
            email: targetEmail,
          });

          return jsonResponse({
            ok: true,
            user_id,
            message: `Password reset email dispatched to ${targetEmail}.`,
          });
        }

        // ---------------------------------------------------------------------
        // Reset Temporary Password (Forces First-Login Password Change)
        // ---------------------------------------------------------------------
        case "reset_temp_password": {
          const { user_id, temporary_password, require_password_change } = payload;

          if (caller.id === user_id) {
            return jsonResponse(
              {
                ok: false,
                error: "SELF_TEMP_RESET_BLOCKED",
                message: "Use Settings -> Security to change your own studio password.",
              },
              400,
            );
          }

          const { data: targetProfile, error: targetErr } = await supabase
            .from("profiles")
            .select("id, full_name, email, role")
            .eq("id", user_id)
            .maybeSingle();

          if (targetErr || !targetProfile) {
            return jsonResponse(
              { ok: false, error: "USER_NOT_FOUND", message: "Target team member not found." },
              404,
            );
          }

          const { error: updateAuthErr } = await supabase.auth.admin.updateUserById(user_id, {
            password: temporary_password,
          });
          if (updateAuthErr) {
            return jsonResponse(
              { ok: false, error: "RESET_PASSWORD_FAILED", message: updateAuthErr.message },
              400,
            );
          }

          // Re-stamp forced password change AFTER updateUserById (trigger on auth.users fires synchronously above)
          const enforceChange = require_password_change !== false;
          const now = new Date().toISOString();
          const { error: profileUpdErr } = await supabase
            .from("profiles")
            .update({
              must_change_password: enforceChange,
              temp_password_issued_at: now,
              updated_at: now,
            })
            .eq("id", user_id);

          if (profileUpdErr) throw profileUpdErr;

          await forceTerminateSessions(user_id);

          await recordAudit(
            "team.reset_temp_password",
            user_id,
            targetProfile.full_name || targetProfile.email || user_id,
            {
              email: targetProfile.email,
              require_password_change: enforceChange,
              terminated_sessions: true,
            },
          );

          return jsonResponse({
            ok: true,
            user_id,
            must_change_password: enforceChange,
            message: `Temporary password set for ${targetProfile.email || "team member"} and active sessions revoked.`,
          });
        }

        // ---------------------------------------------------------------------
        // Resend Verification / Invite Link
        // ---------------------------------------------------------------------
        case "resend_invite": {
          const { user_id } = payload;

          const { data: authUserRes, error: authErr } = await supabase.auth.admin.getUserById(user_id);
          const targetUser = authUserRes?.user;
          const targetEmail = targetUser?.email?.trim().toLowerCase();

          if (authErr || !targetUser || !targetEmail) {
            return jsonResponse(
              { ok: false, error: "USER_NOT_FOUND", message: "Team member auth record not found." },
              404,
            );
          }

          if (targetUser.email_confirmed_at || targetUser.confirmed_at) {
            return jsonResponse(
              {
                ok: false,
                error: "ALREADY_VERIFIED",
                message: "This account email is already verified. Send a password reset email instead.",
              },
              400,
            );
          }

          const { error: resendErr } = await supabaseMailer.auth.resend({
            type: "signup",
            email: targetEmail,
            options: {
              emailRedirectTo: `${adminOrigin}/auth/callback`,
            },
          });

          if (resendErr) {
            // Fallback to inviteUserByEmail when signup confirmation resend rejects invite-created records
            const { error: inviteErr } = await supabase.auth.admin.inviteUserByEmail(targetEmail, {
              redirectTo: `${adminOrigin}/auth/callback?type=invite`,
            });
            if (inviteErr) {
              return jsonResponse(
                { ok: false, error: "RESEND_FAILED", message: inviteErr.message || resendErr.message },
                400,
              );
            }
          }

          const now = new Date().toISOString();
          await supabase
            .from("profiles")
            .update({ invited_at: now, updated_at: now })
            .eq("id", user_id);

          await recordAudit("team.resend_invite", user_id, targetEmail, {
            email: targetEmail,
          });

          return jsonResponse({
            ok: true,
            user_id,
            message: `Verification email re-sent to ${targetEmail}.`,
          });
        }

        // ---------------------------------------------------------------------
        // Remove Member (Revokes team role, returns account to student, kills sessions)
        // ---------------------------------------------------------------------
        case "remove_member": {
          const { user_id, block_account } = payload;

          if (caller.id === user_id) {
            return jsonResponse(
              {
                ok: false,
                error: "SELF_REMOVAL_BLOCKED",
                message: "You cannot remove yourself from the team.",
              },
              400,
            );
          }

          const { data: targetProfile, error: targetErr } = await supabase
            .from("profiles")
            .select("id, role, full_name, email, is_blocked, must_change_password")
            .eq("id", user_id)
            .maybeSingle();

          if (targetErr || !targetProfile) {
            return jsonResponse(
              { ok: false, error: "USER_NOT_FOUND", message: "Target team member not found" },
              404,
            );
          }

          if (
            targetProfile.role === "admin" &&
            !targetProfile.is_blocked &&
            !targetProfile.must_change_password
          ) {
            const activeAdmins = await countActiveAdmins();
            if (activeAdmins <= 1) {
              return jsonResponse(
                {
                  ok: false,
                  error: "LAST_ADMIN_PROTECTED",
                  message: "Cannot demote or remove the last remaining administrator.",
                },
                400,
              );
            }
          }

          const now = new Date().toISOString();
          const updateData: Record<string, unknown> = {
            role: "student",
            must_change_password: false,
            updated_at: now,
          };
          if (block_account) {
            updateData.is_blocked = true;
            updateData.blocked_at = now;
            updateData.blocked_reason = "Access revoked when removed from team";
          }

          const { error: demoteErr } = await supabase
            .from("profiles")
            .update(updateData)
            .eq("id", user_id);

          if (demoteErr) throw demoteErr;

          if (block_account) {
            await supabase.auth.admin.updateUserById(user_id, { ban_duration: "876000h" });
          }

          await forceTerminateSessions(user_id);

          await recordAudit(
            "team.remove_member",
            user_id,
            targetProfile.full_name || targetProfile.email || user_id,
            {
              target_name: targetProfile.full_name,
              previous_role: targetProfile.role,
              new_role: "student",
              blocked_account: Boolean(block_account),
            },
          );

          return jsonResponse({
            ok: true,
            user_id,
            previous_role: targetProfile.role,
            new_role: "student",
            message: block_account
              ? "Team access revoked, account suspended, and sessions terminated."
              : "Team member removed. Studio permissions revoked cleanly.",
          });
        }
      }
    } catch (err: unknown) {
      console.error("[manage-team] Unexpected error:", err instanceof Error ? err.message : err);
      return new Response(
        JSON.stringify({
          ok: false,
          error: "INTERNAL_ERROR",
          message: "An unexpected error occurred while processing the team management request.",
        }),
        { status: 500, headers: corsHeaders },
      );
    }
  });
}
