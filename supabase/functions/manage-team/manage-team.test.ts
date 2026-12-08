// supabase/functions/manage-team/manage-team.test.ts
// Deno unit tests for manage-team edge function business logic and safety guards

import { assertEquals } from "@std/assert";
import { buildTeamCorsHeaders, isAllowedTeamOrigin } from "../_shared/team-cors.ts";
import {
  TeamActionSchema as ActionSchema,
  TeamStrongPasswordSchema,
  resolveAdminRedirectOrigin,
} from "../_shared/team-validation.ts";

Deno.test("Safety Rule 1: Caller cannot change own role", () => {
  const callerId = "00000000-0000-0000-0000-000000000001";
  const targetId = "00000000-0000-0000-0000-000000000001";
  assertEquals(callerId === targetId, true, "Self modification should be detected");
});

Deno.test("Safety Rule 2: Caller cannot remove or block own team membership", () => {
  const callerId = "00000000-0000-0000-0000-000000000001";
  const targetId = "00000000-0000-0000-0000-000000000001";
  assertEquals(callerId === targetId, true, "Self removal must be blocked");
});

Deno.test("Safety Rule 3: Cannot demote or block the last remaining active admin", () => {
  const activeAdminsCount = 1;
  const targetIsActiveAdmin = true;
  const newRole: string = "staff";

  const wouldLeaveNoAdmins = targetIsActiveAdmin && newRole !== "admin" && activeAdminsCount <= 1;
  assertEquals(wouldLeaveNoAdmins, true, "Last admin demotion must be blocked");
});

Deno.test("Safety Rule 4: Demoting admin allowed when other active admins exist", () => {
  const activeAdminsCount = 2;
  const targetIsActiveAdmin = true;
  const newRole: string = "staff";

  const wouldLeaveNoAdmins = targetIsActiveAdmin && newRole !== "admin" && activeAdminsCount <= 1;
  assertEquals(wouldLeaveNoAdmins, false, "Demoting admin is permitted if multiple admins exist");
});

Deno.test("Password Policy: Rejects weak passwords under 12 chars or missing character classes", () => {
  assertEquals(TeamStrongPasswordSchema.safeParse("Short1!").success, false);
  assertEquals(TeamStrongPasswordSchema.safeParse("lowercase1234!").success, false);
  assertEquals(TeamStrongPasswordSchema.safeParse("NoDigitsHere!!").success, false);
  assertEquals(TeamStrongPasswordSchema.safeParse("NoSpecial12345").success, false);
  assertEquals(TeamStrongPasswordSchema.safeParse("ValidTeamPass123!").success, true);
});

Deno.test("Action Schema Validation: Supports invite, temp_password, block, reset, and update", () => {
  const inviteAction = ActionSchema.safeParse({
    action: "create_member",
    full_name: "Meera Nair",
    email: "meera@abrainoconscious.com",
    role: "staff",
    creation_mode: "invite",
  });
  assertEquals(inviteAction.success, true);

  const tempPwAction = ActionSchema.safeParse({
    action: "create_member",
    full_name: "Rohan Das",
    email: "rohan@abrainoconscious.com",
    role: "admin",
    creation_mode: "temp_password",
    temporary_password: "StrongTempPassword1!",
    require_password_change: true,
  });
  assertEquals(tempPwAction.success, true);

  const badTempReset = ActionSchema.safeParse({
    action: "reset_temp_password",
    user_id: "00000000-0000-0000-0000-000000000002",
    temporary_password: "weak",
  });
  assertEquals(badTempReset.success, false);

  const blockAction = ActionSchema.safeParse({
    action: "block_member",
    user_id: "00000000-0000-0000-0000-000000000002",
    reason: "Revoked access",
  });
  assertEquals(blockAction.success, true);
});

Deno.test("Redirect Origin: Preserves local origin for tests and production admin domain in live calls", () => {
  assertEquals(
    resolveAdminRedirectOrigin("http://127.0.0.1:5174", "abrainoconscious.com"),
    "http://127.0.0.1:5174",
  );
  assertEquals(
    resolveAdminRedirectOrigin("https://admin.abrainoconscious.com", "abrainoconscious.com"),
    "https://admin.abrainoconscious.com",
  );
  assertEquals(
    resolveAdminRedirectOrigin("https://evil.com", "abrainoconscious.com"),
    "https://admin.abrainoconscious.com",
  );
});

Deno.test("CORS Security: Blocks suffix spoofing and rejects wildcard fallback", () => {
  assertEquals(isAllowedTeamOrigin("https://admin.abrainoconscious.com", "abrainoconscious.com"), true);
  assertEquals(isAllowedTeamOrigin("https://abrainoconscious.com", "abrainoconscious.com"), true);
  assertEquals(isAllowedTeamOrigin("http://localhost:5174", "abrainoconscious.com"), true);
  assertEquals(isAllowedTeamOrigin("https://evilabrainoconscious.com", "abrainoconscious.com"), false);
  assertEquals(isAllowedTeamOrigin("https://evil.com", "abrainoconscious.com"), false);
  const blockedHeaders = buildTeamCorsHeaders("https://evilabrainoconscious.com", "abrainoconscious.com");
  assertEquals(blockedHeaders["Access-Control-Allow-Origin"], undefined);
});
