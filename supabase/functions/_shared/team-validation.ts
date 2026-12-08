import { z } from "https://esm.sh/zod@3.22.4";
import { isAllowedTeamOrigin } from "./team-cors.ts";

export const TEAM_PASSWORD_MIN_LENGTH = 12;

export const TeamStrongPasswordSchema = z
  .string()
  .min(TEAM_PASSWORD_MIN_LENGTH, `Password must be at least ${TEAM_PASSWORD_MIN_LENGTH} characters long`)
  .regex(/[A-Z]/, "Password must include at least one uppercase letter")
  .regex(/[a-z]/, "Password must include at least one lowercase letter")
  .regex(/[0-9]/, "Password must include at least one number")
  .regex(/[^a-zA-Z0-9]/, "Password must include at least one special character");

export function resolveAdminRedirectOrigin(
  origin: string | null,
  rootDomain = "abrainoconscious.com",
  adminAppUrl = "",
): string {
  if (origin && isAllowedTeamOrigin(origin, rootDomain)) {
    return origin.replace(/\/$/, "");
  }
  const cleanOverride = adminAppUrl.trim().replace(/\/$/, "");
  if (cleanOverride) return cleanOverride;
  return `https://admin.${rootDomain}`;
}

export const TeamActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("list_team"),
  }),
  z.object({
    action: z.literal("add_member"),
    email: z.string().trim().email(),
    role: z.enum(["admin", "staff"]),
    full_name: z.string().trim().min(2).max(100).optional(),
  }),
  z.object({
    action: z.literal("create_member"),
    full_name: z.string().trim().min(2, "Full name must be at least 2 characters").max(100),
    email: z.string().trim().email("Please enter a valid email address"),
    role: z.enum(["admin", "staff"]),
    creation_mode: z.enum(["invite", "temp_password"]),
    temporary_password: z.string().optional(),
    require_password_change: z.boolean().optional().default(true),
    allow_existing_promotion: z.boolean().optional().default(false),
  }),
  z.object({
    action: z.literal("update_member"),
    user_id: z.string().uuid(),
    full_name: z.string().trim().min(2).max(100),
    role: z.enum(["admin", "staff"]),
  }),
  z.object({
    action: z.literal("change_role"),
    user_id: z.string().uuid(),
    new_role: z.enum(["admin", "staff", "student"]),
  }),
  z.object({
    action: z.literal("block_member"),
    user_id: z.string().uuid(),
    reason: z.string().trim().max(300).optional(),
  }),
  z.object({
    action: z.literal("unblock_member"),
    user_id: z.string().uuid(),
  }),
  z.object({
    action: z.literal("send_password_reset"),
    user_id: z.string().uuid(),
  }),
  z.object({
    action: z.literal("reset_temp_password"),
    user_id: z.string().uuid(),
    temporary_password: TeamStrongPasswordSchema,
    require_password_change: z.boolean().optional().default(true),
  }),
  z.object({
    action: z.literal("resend_invite"),
    user_id: z.string().uuid(),
  }),
  z.object({
    action: z.literal("remove_member"),
    user_id: z.string().uuid(),
    block_account: z.boolean().optional().default(false),
  }),
]);
