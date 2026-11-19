// supabase/functions/video-tokens.test.ts
// Comprehensive Deno test suite for video upload & preview tokens.
// Uses pinned @std/assert, fake test secrets, and Web Crypto verification.

import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import {
  base64urlDecode,
  base64urlDecodeJson,
  base64urlDecodeText,
  base64urlEncode,
  createPreviewToken,
  createUploadToken,
  isRoleAllowed,
  MAX_UPLOAD_BYTES,
  validatePreviewRequest,
  validateUploadRequest,
  verifyPreviewToken,
  verifyUploadToken,
} from "./_shared/video-tokens.ts";
import {
  verifyPreviewToken as verifyPreviewTokenNode,
  verifyUploadToken as verifyUploadTokenNode,
} from "../../services/video/src/crypto.ts";

const FAKE_SECRET = "obviously-fake-test-secret-for-video-tokens-32chars";
const WRONG_SECRET = "obviously-fake-wrong-secret-for-tokens-32chars";
const TEST_VIDEO_ID = "00000000-0000-0000-0000-000000000001";
const OTHER_VIDEO_ID = "99999999-9999-9999-9999-999999999999";
const TEST_USER_ID = "11111111-1111-1111-1111-111111111111";

// ============================================================================
// 1. Base64URL Helpers (no atob in test decode assertions)
// ============================================================================

Deno.test("Base64URL - Encodes and decodes arbitrary strings and JSON without atob", () => {
  const original = "Hello World! Special characters: +/= & unicode 🚀";
  const encoded = base64urlEncode(original);

  assertEquals(encoded.includes("="), false, "Padding must be stripped");
  assertEquals(encoded.includes("+"), false, "Plus must be replaced with hyphen");
  assertEquals(encoded.includes("/"), false, "Slash must be replaced with underscore");

  const decoded = base64urlDecodeText(encoded);
  assertEquals(decoded, original);

  const payloadObj = { foo: "bar", num: 42, flag: true };
  const encodedJson = base64urlEncode(JSON.stringify(payloadObj));
  const decodedObj = base64urlDecodeJson<{ foo: string; num: number; flag: boolean }>(encodedJson);
  assertEquals(decodedObj.foo, "bar");
  assertEquals(decodedObj.num, 42);
  assertEquals(decodedObj.flag, true);
});

// ============================================================================
// 2. Upload Token - Creation & Verification
// ============================================================================

Deno.test("Upload Token - Signs valid token and decodes with base64url helper", async () => {
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  const token = await createUploadToken(
    {
      video_id: TEST_VIDEO_ID,
      user_id: TEST_USER_ID,
      allowed_size: 500 * 1024 * 1024,
      expires_at: expiresAt,
    },
    FAKE_SECRET
  );

  const parts = token.split(".");
  assertEquals(parts.length, 3, "Token must have exactly 3 parts");

  // Decoded with base64url helper, never raw atob
  const header = base64urlDecodeJson<{ alg: string; typ: string }>(parts[0]);
  assertEquals(header.alg, "HS256");
  assertEquals(header.typ, "JWT");

  const payload = base64urlDecodeJson<{
    video_id: string;
    user_id: string;
    allowed_size: number;
    expires_at: number;
  }>(parts[1]);
  assertEquals(payload.video_id, TEST_VIDEO_ID);
  assertEquals(payload.user_id, TEST_USER_ID);
  assertEquals(payload.allowed_size, 500 * 1024 * 1024);
  assertEquals(payload.expires_at, expiresAt);

  // Verifier confirms validity
  const verified = await verifyUploadToken(token, FAKE_SECRET, TEST_VIDEO_ID);
  assertEquals(verified.video_id, TEST_VIDEO_ID);
  assertEquals(verified.allowed_size, 500 * 1024 * 1024);
});

// ============================================================================
// 3. Upload Token - Rejection Cases
// ============================================================================

Deno.test("Upload Token - Rejects tampered signature", async () => {
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  const token = await createUploadToken(
    {
      video_id: TEST_VIDEO_ID,
      user_id: TEST_USER_ID,
      allowed_size: 500 * 1024 * 1024,
      expires_at: expiresAt,
    },
    FAKE_SECRET
  );

  const parts = token.split(".");
  // Tamper last character of signature
  const lastChar = parts[2].slice(-1);
  const replacementChar = lastChar === "a" ? "b" : "a";
  const tampered = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -1)}${replacementChar}`;

  await assertRejects(
    async () => await verifyUploadToken(tampered, FAKE_SECRET),
    Error,
    "Invalid token signature"
  );
});

Deno.test("Upload Token - Rejects tampered payload", async () => {
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  const token = await createUploadToken(
    {
      video_id: TEST_VIDEO_ID,
      user_id: TEST_USER_ID,
      allowed_size: 500 * 1024 * 1024,
      expires_at: expiresAt,
    },
    FAKE_SECRET
  );

  const parts = token.split(".");
  // Tamper payload to increase allowed size to 10 GB
  const forgedPayload = {
    video_id: TEST_VIDEO_ID,
    user_id: TEST_USER_ID,
    allowed_size: 10 * 1024 * 1024 * 1024,
    expires_at: expiresAt,
  };
  const forgedPayloadBase64 = base64urlEncode(JSON.stringify(forgedPayload));
  const tampered = `${parts[0]}.${forgedPayloadBase64}.${parts[2]}`;

  await assertRejects(
    async () => await verifyUploadToken(tampered, FAKE_SECRET),
    Error,
    "Invalid token signature"
  );
});

Deno.test("Upload Token - Rejects expired token", async () => {
  const expiredTime = Math.floor(Date.now() / 1000) - 300; // 5 minutes ago
  const token = await createUploadToken(
    {
      video_id: TEST_VIDEO_ID,
      user_id: TEST_USER_ID,
      allowed_size: 1024,
      expires_at: expiredTime,
    },
    FAKE_SECRET
  );

  await assertRejects(
    async () => await verifyUploadToken(token, FAKE_SECRET),
    Error,
    "Token has expired"
  );
});

Deno.test("Upload Token - Rejects wrong video id binding", async () => {
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  const token = await createUploadToken(
    {
      video_id: TEST_VIDEO_ID,
      user_id: TEST_USER_ID,
      allowed_size: 1024,
      expires_at: expiresAt,
    },
    FAKE_SECRET
  );

  await assertRejects(
    async () => await verifyUploadToken(token, FAKE_SECRET, OTHER_VIDEO_ID),
    Error,
    "Token not valid for this video"
  );
});

Deno.test("Upload Token - Rejects wrong secret", async () => {
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  const token = await createUploadToken(
    {
      video_id: TEST_VIDEO_ID,
      user_id: TEST_USER_ID,
      allowed_size: 1024,
      expires_at: expiresAt,
    },
    FAKE_SECRET
  );

  await assertRejects(
    async () => await verifyUploadToken(token, WRONG_SECRET),
    Error,
    "Invalid token signature"
  );
});

Deno.test("Upload Token - Rejects malformed or empty tokens", async () => {
  await assertRejects(async () => await verifyUploadToken("", FAKE_SECRET), Error, "Malformed token");
  await assertRejects(async () => await verifyUploadToken("invalid-token", FAKE_SECRET), Error, "Malformed token");
  await assertRejects(async () => await verifyUploadToken("part1.part2", FAKE_SECRET), Error, "Malformed token");
  await assertRejects(async () => await verifyUploadToken("p1.p2.p3.p4", FAKE_SECRET), Error, "Malformed token");
  await assertRejects(async () => await verifyUploadToken("header..signature", FAKE_SECRET), Error, "Malformed token");
});

// ============================================================================
// 4. Preview Token - Admin, Staff Allowed & Student Rejected
// ============================================================================

Deno.test("Preview Token - Generates and verifies valid token for admin", async () => {
  const expiresAt = Math.floor(Date.now() / 1000) + 900;
  const token = await createPreviewToken(
    {
      video_id: TEST_VIDEO_ID,
      user_id: TEST_USER_ID,
      role: "admin",
      expires_at: expiresAt,
    },
    FAKE_SECRET
  );

  const payload = await verifyPreviewToken(token, FAKE_SECRET, TEST_VIDEO_ID);
  assertEquals(payload.role, "admin");
  assertEquals(payload.video_id, TEST_VIDEO_ID);
});

Deno.test("Preview Token - Generates and verifies valid token for staff", async () => {
  const expiresAt = Math.floor(Date.now() / 1000) + 900;
  const token = await createPreviewToken(
    {
      video_id: TEST_VIDEO_ID,
      user_id: TEST_USER_ID,
      role: "staff",
      expires_at: expiresAt,
    },
    FAKE_SECRET
  );

  const payload = await verifyPreviewToken(token, FAKE_SECRET, TEST_VIDEO_ID);
  assertEquals(payload.role, "staff");
});

Deno.test("Preview Token - Rejects student role", async () => {
  const expiresAt = Math.floor(Date.now() / 1000) + 900;
  const token = await createPreviewToken(
    {
      video_id: TEST_VIDEO_ID,
      user_id: TEST_USER_ID,
      role: "student",
      expires_at: expiresAt,
    },
    FAKE_SECRET
  );

  await assertRejects(
    async () => await verifyPreviewToken(token, FAKE_SECRET),
    Error,
    "Unauthorized role for preview token"
  );
});

Deno.test("Preview Token - Rejects unknown or empty role", async () => {
  const expiresAt = Math.floor(Date.now() / 1000) + 900;
  const token = await createPreviewToken(
    {
      video_id: TEST_VIDEO_ID,
      user_id: TEST_USER_ID,
      role: "guest",
      expires_at: expiresAt,
    },
    FAKE_SECRET
  );

  await assertRejects(
    async () => await verifyPreviewToken(token, FAKE_SECRET),
    Error,
    "Unauthorized role for preview token"
  );
});

Deno.test("Preview Token - Rejects expired preview token", async () => {
  const expiredTime = Math.floor(Date.now() / 1000) - 60;
  const token = await createPreviewToken(
    {
      video_id: TEST_VIDEO_ID,
      user_id: TEST_USER_ID,
      role: "admin",
      expires_at: expiredTime,
    },
    FAKE_SECRET
  );

  await assertRejects(
    async () => await verifyPreviewToken(token, FAKE_SECRET),
    Error,
    "Token has expired"
  );
});

Deno.test("Preview Token - Rejects wrong video id binding", async () => {
  const expiresAt = Math.floor(Date.now() / 1000) + 900;
  const token = await createPreviewToken(
    {
      video_id: TEST_VIDEO_ID,
      user_id: TEST_USER_ID,
      role: "admin",
      expires_at: expiresAt,
    },
    FAKE_SECRET
  );

  await assertRejects(
    async () => await verifyPreviewToken(token, FAKE_SECRET, OTHER_VIDEO_ID),
    Error,
    "Token not valid for this video"
  );
});

// ============================================================================
// 5. Role Helper Authorization Tests (isRoleAllowed)
// ============================================================================

Deno.test("Role Authorization - admin and staff allowed, student and blocked rejected", () => {
  assertEquals(isRoleAllowed("admin", false), true, "Active admin must be allowed");
  assertEquals(isRoleAllowed("staff", false), true, "Active staff must be allowed");
  assertEquals(isRoleAllowed("student", false), false, "Student must be rejected");
  assertEquals(isRoleAllowed("guest", false), false, "Guest must be rejected");
  assertEquals(isRoleAllowed(null, false), false, "Null role must be rejected");
  assertEquals(isRoleAllowed(undefined, false), false, "Undefined role must be rejected");

  // Blocked users rejected even if admin or staff
  assertEquals(isRoleAllowed("admin", true), false, "Blocked admin must be rejected");
  assertEquals(isRoleAllowed("staff", true), false, "Blocked staff must be rejected");
});

// ============================================================================
// 6. Request Payload Validation Tests (Upload & Preview)
// ============================================================================

Deno.test("Upload Request Validation - Valid payload passes", () => {
  const valid = {
    lesson_id: "00000000-0000-0000-0000-000000000001",
    filename: "lesson1.mp4",
    size: 1048576,
    mime: "video/mp4",
  };
  const result = validateUploadRequest(valid);
  assertEquals(result.success, true);
  if (result.success) {
    assertEquals(result.data.filename, "lesson1.mp4");
    assertEquals(result.data.size, 1048576);
  }
});

Deno.test("Upload Request Validation - Rejects size above 10 GB limit", () => {
  const tooLarge = {
    filename: "giant.mp4",
    size: MAX_UPLOAD_BYTES + 1,
    mime: "video/mp4",
  };
  const result = validateUploadRequest(tooLarge);
  assertEquals(result.success, false);
  if (!result.success) {
    assertEquals(result.details?.size !== undefined, true);
  }
});

Deno.test("Upload Request Validation - Rejects non-positive or non-integer size", () => {
  assertEquals(validateUploadRequest({ filename: "a.mp4", size: 0, mime: "video/mp4" }).success, false);
  assertEquals(validateUploadRequest({ filename: "a.mp4", size: -100, mime: "video/mp4" }).success, false);
  assertEquals(validateUploadRequest({ filename: "a.mp4", size: 100.5, mime: "video/mp4" }).success, false);
});

Deno.test("Upload Request Validation - Rejects missing or empty fields", () => {
  assertEquals(validateUploadRequest({ size: 100, mime: "video/mp4" }).success, false, "Missing filename");
  assertEquals(validateUploadRequest({ filename: "  ", size: 100, mime: "video/mp4" }).success, false, "Empty filename");
  assertEquals(validateUploadRequest({ filename: "a.mp4", size: 100 }).success, false, "Missing mime");
  assertEquals(validateUploadRequest({ filename: "a.mp4", size: 100, mime: "  " }).success, false, "Empty mime");
  assertEquals(validateUploadRequest(null).success, false, "Null body");
});

Deno.test("Upload Request Validation - Rejects invalid UUID for lesson_id", () => {
  const invalidUuid = {
    lesson_id: "not-a-valid-uuid",
    filename: "a.mp4",
    size: 100,
    mime: "video/mp4",
  };
  const result = validateUploadRequest(invalidUuid);
  assertEquals(result.success, false);
  if (!result.success) {
    assertEquals(result.details?.lesson_id !== undefined, true);
  }
});

Deno.test("Preview Request Validation - Validates UUID video_id", () => {
  const valid = { video_id: TEST_VIDEO_ID };
  assertEquals(validatePreviewRequest(valid).success, true);

  assertEquals(validatePreviewRequest({ video_id: "invalid-uuid" }).success, false);
  assertEquals(validatePreviewRequest({}).success, false);
  assertEquals(validatePreviewRequest(null).success, false);
});

// ============================================================================
// 7. Cross-Check: Edge Function helper tokens verified in services/video verifier
// ============================================================================

Deno.test("Cross-Check - Node services/video verifier validates Edge Function upload token", async () => {
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  const token = await createUploadToken(
    {
      video_id: TEST_VIDEO_ID,
      user_id: TEST_USER_ID,
      allowed_size: 104857600,
      expires_at: expiresAt,
    },
    FAKE_SECRET
  );

  const payload = verifyUploadTokenNode(token, FAKE_SECRET, TEST_VIDEO_ID);
  assertEquals(payload.video_id, TEST_VIDEO_ID);
  assertEquals(payload.user_id, TEST_USER_ID);
  assertEquals(payload.allowed_size, 104857600);
  assertEquals(payload.expires_at, expiresAt);
});

Deno.test("Cross-Check - Node services/video verifier validates Edge Function preview token", async () => {
  const expiresAt = Math.floor(Date.now() / 1000) + 900;
  const token = await createPreviewToken(
    {
      video_id: TEST_VIDEO_ID,
      user_id: TEST_USER_ID,
      role: "admin",
      expires_at: expiresAt,
    },
    FAKE_SECRET
  );

  const payload = verifyPreviewTokenNode(token, FAKE_SECRET, TEST_VIDEO_ID);
  assertEquals(payload.video_id, TEST_VIDEO_ID);
  assertEquals(payload.role, "admin");
});

Deno.test("Cross-Check - Node services/video verifier rejects tampered Edge Function token", async () => {
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  const token = await createUploadToken(
    {
      video_id: TEST_VIDEO_ID,
      user_id: TEST_USER_ID,
      allowed_size: 104857600,
      expires_at: expiresAt,
    },
    FAKE_SECRET
  );

  const parts = token.split(".");
  const tampered = `${parts[0]}.${parts[1]}.tamperedSignature`;
  assertThrows(() => verifyUploadTokenNode(tampered, FAKE_SECRET, TEST_VIDEO_ID), Error, "Invalid token signature");
});

Deno.test("Cross-Check - Node services/video verifier rejects expired Edge Function token", async () => {
  const pastTime = Math.floor(Date.now() / 1000) - 100;
  const token = await createUploadToken(
    {
      video_id: TEST_VIDEO_ID,
      user_id: TEST_USER_ID,
      allowed_size: 104857600,
      expires_at: pastTime,
    },
    FAKE_SECRET
  );

  assertThrows(() => verifyUploadTokenNode(token, FAKE_SECRET, TEST_VIDEO_ID), Error, "Token has expired");
});

Deno.test("Cross-Check - Node services/video verifier rejects wrong video id binding", async () => {
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  const token = await createUploadToken(
    {
      video_id: TEST_VIDEO_ID,
      user_id: TEST_USER_ID,
      allowed_size: 104857600,
      expires_at: expiresAt,
    },
    FAKE_SECRET
  );

  assertThrows(() => verifyUploadTokenNode(token, FAKE_SECRET, OTHER_VIDEO_ID), Error, "Token not valid for this video");
});

Deno.test("Cross-Check - Node services/video verifier rejects wrong secret", async () => {
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  const token = await createUploadToken(
    {
      video_id: TEST_VIDEO_ID,
      user_id: TEST_USER_ID,
      allowed_size: 104857600,
      expires_at: expiresAt,
    },
    FAKE_SECRET
  );

  assertThrows(() => verifyUploadTokenNode(token, WRONG_SECRET, TEST_VIDEO_ID), Error, "Invalid token signature");
});

