import { z } from "https://esm.sh/zod@3.22.4";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import { isAllowedTeamOrigin } from "./team-cors.ts";

export type RazorpayMode = "test" | "live";

export interface RazorpayRuntimeConfig {
  paymentsEnabled: boolean;
  mode: RazorpayMode;
  keyId: string;
  keySecret: string;
  webhookSecret: string;
  cronSecret: string;
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceRoleKey: string;
  rootDomain: string;
}

export interface GatewayPayment {
  id: string;
  order_id: string | null;
  amount: number;
  currency: string;
  status: string;
  method?: string | null;
  amount_refunded?: number | null;
  fee?: number | null;
  tax?: number | null;
  error_code?: string | null;
  error_description?: string | null;
  created_at?: number | null;
  captured?: boolean | null;
}

export interface GatewayOrder {
  id: string;
  amount: number;
  amount_paid?: number | null;
  amount_due?: number | null;
  currency: string;
  receipt?: string | null;
  status: string;
}

export type RazorpayFeeBearer = "merchant" | "customer";

export interface GatewayRefund {
  id: string;
  payment_id: string;
  amount: number;
  currency?: string;
  status: string;
  speed_processed?: string | null;
  created_at?: number | null;
}

export interface GatewayDispute {
  id: string;
  payment_id: string;
  amount?: number | null;
  currency?: string | null;
  status: string;
  phase?: string | null;
  reason_code?: string | null;
  respond_by?: number | null;
  created_at?: number | null;
}

export function buildPaymentCorsHeaders(
  origin: string | null,
  rawRootDomain?: string,
): Record<string, string> {
  const allowed = isAllowedTeamOrigin(origin, rawRootDomain);
  const headers: Record<string, string> = {
    "Access-Control-Allow-Headers":
      "authorization, x-client-info, apikey, content-type, x-idempotency-key",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "Vary": "Origin",
  };
  if (allowed && origin) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

export function inferModeFromKeyId(keyId: string): RazorpayMode | null {
  const clean = keyId.trim();
  if (clean.startsWith("rzp_test_")) return "test";
  if (clean.startsWith("rzp_live_")) return "live";
  return null;
}

export function loadRazorpayRuntimeConfig(
  envGet: (name: string) => string | undefined = (n) => Deno.env.get(n),
  options?: { requirePaymentsEnabled?: boolean },
): { ok: true; config: RazorpayRuntimeConfig } | { ok: false; code: string; message: string } {
  const requirePaymentsEnabled = options?.requirePaymentsEnabled ?? true;
  const paymentsEnabled = (envGet("PAYMENTS_ENABLED") ?? "").trim().toLowerCase() === "true";
  const rawMode = (envGet("RAZORPAY_MODE") ?? "test").trim().toLowerCase();
  if (rawMode !== "test" && rawMode !== "live") {
    return {
      ok: false,
      code: "INVALID_RAZORPAY_MODE",
      message: "Server payment mode configuration is invalid.",
    };
  }
  const mode: RazorpayMode = rawMode;

  const keyId = (envGet("RAZORPAY_KEY_ID") ?? "").trim();
  const keySecret = (envGet("RAZORPAY_KEY_SECRET") ?? "").trim();
  const webhookSecret = (envGet("RAZORPAY_WEBHOOK_SECRET") ?? "").trim();
  const cronSecret = (envGet("RECONCILE_CRON_SECRET") ?? "").trim();
  const supabaseUrl = (envGet("SUPABASE_URL") ?? "").trim();
  const supabaseAnonKey = (envGet("SUPABASE_ANON_KEY") ?? "").trim();
  const supabaseServiceRoleKey = (envGet("SUPABASE_SERVICE_ROLE_KEY") ?? "").trim();
  const rootDomain = (envGet("ROOT_DOMAIN") ?? "abrainoconscious.com").trim();

  if (requirePaymentsEnabled && !paymentsEnabled) {
    return {
      ok: false,
      code: "PAYMENTS_DISABLED",
      message: "Online payments are currently disabled on this server.",
    };
  }

  if (!supabaseUrl || !supabaseServiceRoleKey) {
    return {
      ok: false,
      code: "SERVER_MISCONFIGURED",
      message: "Supabase service credentials are not configured.",
    };
  }

  if (!keyId || !keySecret || keyId.includes("replace") || keySecret.includes("replace")) {
    return {
      ok: false,
      code: "RAZORPAY_NOT_CONFIGURED",
      message: "Razorpay gateway credentials are not configured.",
    };
  }

  const keyMode = inferModeFromKeyId(keyId);
  if (!keyMode || keyMode !== mode) {
    return {
      ok: false,
      code: "MODE_KEY_MISMATCH",
      message: `Razorpay key prefix does not match configured mode (${mode}).`,
    };
  }

  return {
    ok: true,
    config: {
      paymentsEnabled,
      mode,
      keyId,
      keySecret,
      webhookSecret,
      cronSecret,
      supabaseUrl,
      supabaseAnonKey,
      supabaseServiceRoleKey,
      rootDomain,
    },
  };
}

export interface CallerAuthUser {
  id: string;
  email?: string | null;
  email_confirmed_at?: string | null;
  confirmed_at?: string | null;
}

export interface CallerAuthProfile {
  id: string;
  full_name?: string | null;
  email?: string | null;
  phone?: string | null;
  role?: string | null;
  is_blocked?: boolean | null;
  must_change_password?: boolean | null;
}

// deno-lint-ignore no-explicit-any
export type PaymentAdminClient = any;

export function extractBearerJwt(authHeader: string | null): string | null {
  if (!authHeader) return null;
  const match = authHeader.trim().match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const jwt = match[1].trim();
  if (!jwt || jwt === "undefined" || jwt === "null") return null;
  // Require standard JWS compact serialization (header.payload.signature)
  if (jwt.split(".").length !== 3) return null;
  return jwt;
}

/**
 * Authenticates an Edge Function caller via explicit `adminClient.auth.getUser(jwt)`.
 * Calling `auth.getUser()` with no argument reads local client storage (which is empty in
 * stateless Deno workers) and fails with AuthSessionMissingError even for valid Bearer JWTs.
 */
export async function authenticatePaymentCaller(params: {
  req: Request;
  config: RazorpayRuntimeConfig;
  corsHeaders: Record<string, string>;
  requireEmailConfirmed?: boolean;
  requireAdmin?: boolean;
  missingTokenMessage?: string;
  invalidSessionMessage?: string;
  blockedMessage?: string;
  forbiddenMessage?: string;
  adminClientOverride?: PaymentAdminClient;
}): Promise<
  | {
      ok: true;
      adminClient: PaymentAdminClient;
      user: CallerAuthUser;
      profile: CallerAuthProfile;
    }
  | { ok: false; response: Response }
> {
  const {
    req,
    config,
    corsHeaders,
    requireEmailConfirmed = false,
    requireAdmin = false,
    missingTokenMessage = "Authentication required.",
    invalidSessionMessage = "Your session has expired. Please sign in again.",
    blockedMessage = "Account unavailable or suspended.",
    forbiddenMessage = "You do not have permission to perform this action.",
    adminClientOverride,
  } = params;

  const jsonErr = (errorCode: string, message: string, status: number) => ({
    ok: false as const,
    response: new Response(
      JSON.stringify({ ok: false, error: errorCode, message }),
      { status, headers: corsHeaders },
    ),
  });

  const jwt = extractBearerJwt(req.headers.get("Authorization"));
  if (!jwt) {
    return jsonErr("UNAUTHORIZED", missingTokenMessage, 401);
  }

  const adminClient: PaymentAdminClient =
    adminClientOverride ??
    createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

  const { data: userRes, error: authErr } = await adminClient.auth.getUser(jwt);
  if (authErr || !userRes?.user?.id) {
    return jsonErr("UNAUTHORIZED", invalidSessionMessage, 401);
  }
  const user = userRes.user as CallerAuthUser;

  if (requireEmailConfirmed && !user.email_confirmed_at && !user.confirmed_at) {
    return jsonErr(
      "EMAIL_NOT_VERIFIED",
      "Please verify your email address before completing checkout.",
      403,
    );
  }

  const { data: profile, error: profErr } = await adminClient
    .from("profiles")
    .select("id, full_name, email, phone, role, is_blocked, must_change_password")
    .eq("id", user.id)
    .maybeSingle();

  if (profErr || !profile) {
    return jsonErr(
      requireAdmin ? "FORBIDDEN" : "PROFILE_NOT_FOUND",
      requireAdmin ? forbiddenMessage : "Student profile could not be loaded.",
      403,
    );
  }

  if (profile.is_blocked) {
    return jsonErr("ACCOUNT_BLOCKED", blockedMessage, 403);
  }

  if (requireAdmin && (profile.role !== "admin" || Boolean(profile.must_change_password))) {
    return jsonErr("FORBIDDEN", forbiddenMessage, 403);
  }

  return {
    ok: true,
    adminClient,
    user,
    profile: profile as CallerAuthProfile,
  };
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  const bytes = new Uint8Array(sigBuf);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

export async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  const bytes = new Uint8Array(buf);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

/**
 * Constant-time hex signature comparison. Avoids early-exit string equality checks.
 */
export function timingSafeEqualHex(expectedHex: string, actualHex: string): boolean {
  const a = expectedHex.trim().toLowerCase();
  const b = actualHex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(a) || !/^[0-9a-f]{64}$/.test(b)) {
    return false;
  }
  const enc = new TextEncoder();
  const aBytes = enc.encode(a);
  const bBytes = enc.encode(b);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < aBytes.length; i++) {
    diff |= aBytes[i] ^ bBytes[i];
  }
  return diff === 0;
}

export async function verifyRazorpayCheckoutSignature(params: {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
  keySecret: string;
}): Promise<boolean> {
  if (
    !params.razorpayOrderId ||
    !params.razorpayPaymentId ||
    !params.razorpaySignature ||
    !params.keySecret
  ) {
    return false;
  }
  const expected = await hmacSha256Hex(
    params.keySecret,
    `${params.razorpayOrderId}|${params.razorpayPaymentId}`,
  );
  return timingSafeEqualHex(expected, params.razorpaySignature);
}

export async function verifyRazorpayWebhookSignature(params: {
  rawBody: string;
  signatureHeader: string | null;
  webhookSecret: string;
}): Promise<boolean> {
  if (!params.rawBody || !params.signatureHeader || !params.webhookSecret) {
    return false;
  }
  const expected = await hmacSha256Hex(params.webhookSecret, params.rawBody);
  return timingSafeEqualHex(expected, params.signatureHeader);
}

/**
 * Verifies dedicated scheduled cron secret in constant time without leaking expected secret length.
 */
export async function verifyScheduledCronSecret(
  providedSecret: string | null,
  configuredSecret: string,
): Promise<{ ok: true } | { ok: false; status: number; code: string; message: string }> {
  const cleanConfigured = configuredSecret.trim();
  if (!cleanConfigured || cleanConfigured.length < 32 || cleanConfigured.includes("replace")) {
    return {
      ok: false,
      status: 503,
      code: "CRON_SECRET_NOT_CONFIGURED",
      message: "Scheduled reconciliation secret is not configured.",
    };
  }
  const cleanProvided = (providedSecret ?? "").trim();
  if (!cleanProvided) {
    return {
      ok: false,
      status: 401,
      code: "UNAUTHORIZED",
      message: "Missing scheduler authorization secret.",
    };
  }

  const [expectedDigest, actualDigest] = await Promise.all([
    sha256Hex(cleanConfigured),
    sha256Hex(cleanProvided),
  ]);
  if (!timingSafeEqualHex(expectedDigest, actualDigest)) {
    return {
      ok: false,
      status: 401,
      code: "UNAUTHORIZED",
      message: "Invalid scheduler authorization secret.",
    };
  }
  return { ok: true };
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const CreateOrderRequestSchema = z
  .object({
    item_type: z.enum(["program", "bundle"]).default("program"),
    item_id: z.string().regex(UUID_REGEX, "Valid program or bundle ID is required"),
    coupon_code: z
      .string()
      .trim()
      .max(64, "Coupon code is too long")
      .optional()
      .nullable(),
    idempotency_key: z
      .string()
      .trim()
      .min(8)
      .max(128)
      .regex(/^[A-Za-z0-9_.:-]+$/, "Invalid idempotency key format")
      .optional(),
  })
  .strict();

export const VerifyPaymentRequestSchema = z
  .object({
    order_id: z.string().regex(UUID_REGEX, "Valid internal order ID is required"),
    razorpay_order_id: z
      .string()
      .trim()
      .regex(/^order_[A-Za-z0-9]{6,40}$/, "Invalid Razorpay order ID"),
    razorpay_payment_id: z
      .string()
      .trim()
      .regex(/^pay_[A-Za-z0-9]{6,40}$/, "Invalid Razorpay payment ID"),
    razorpay_signature: z
      .string()
      .trim()
      .regex(/^[0-9a-f]{64}$/i, "Invalid Razorpay signature format"),
  })
  .strict();

export const CreateRefundRequestSchema = z
  .object({
    order_id: z.string().regex(UUID_REGEX, "Valid internal order ID is required"),
    payment_id: z.string().regex(UUID_REGEX, "Valid payment ID is required").optional(),
    amount_paise: z.number().int().positive().max(100_000_000),
    reason: z.string().trim().min(5, "Refund reason must be at least 5 characters").max(500),
    confirm: z.literal(true, {
      errorMap: () => ({ message: "Explicit refund confirmation is required" }),
    }),
    idempotency_key: z
      .string()
      .trim()
      .min(8)
      .max(128)
      .regex(/^[A-Za-z0-9_.:-]+$/, "Invalid idempotency key")
      .optional(),
  })
  .strict();

export const ReconcileOrdersRequestSchema = z
  .object({
    order_id: z.string().regex(UUID_REGEX, "Valid order ID is required").optional(),
    limit: z.number().int().min(1).max(25).optional(),
  })
  .strict();

export function sanitizeGatewayPaymentForStorage(
  payment: Partial<GatewayPayment> | Record<string, unknown>,
  verifiedVia: string,
  extraMeta?: {
    feeBearer?: RazorpayFeeBearer;
    gatewayOrder?: GatewayOrder | null;
    expectedOrderAmountPaise?: number;
  },
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    verified_via: verifiedVia,
    id: payment.id ?? null,
    order_id: payment.order_id ?? null,
    status: payment.status ?? null,
    method: payment.method ?? null,
    currency: payment.currency ?? null,
    amount: payment.amount ?? null,
    amount_refunded: payment.amount_refunded ?? 0,
    fee: payment.fee ?? null,
    tax: payment.tax ?? null,
    captured: payment.captured ?? null,
    error_code: payment.error_code ?? null,
    error_description: payment.error_description ?? null,
    created_at: payment.created_at ?? null,
  };
  if (extraMeta?.feeBearer) {
    base.fee_bearer = extraMeta.feeBearer;
  }
  if (extraMeta?.expectedOrderAmountPaise !== undefined) {
    base.order_amount_paise = extraMeta.expectedOrderAmountPaise;
  }
  if (extraMeta?.gatewayOrder) {
    base.gateway_order_amount = extraMeta.gatewayOrder.amount ?? null;
    base.gateway_order_amount_paid = extraMeta.gatewayOrder.amount_paid ?? null;
    base.gateway_order_status = extraMeta.gatewayOrder.status ?? null;
  }
  return base;
}

export function validateCapturedGatewayPayment(params: {
  gatewayPayment: GatewayPayment;
  gatewayOrder?: GatewayOrder | null;
  expectedRazorpayOrderId: string;
  expectedInternalOrderId?: string;
  expectedAmountPaise: number;
}):
  | {
      ok: true;
      feeBearer: RazorpayFeeBearer;
      orderAmountPaise: number;
      capturedAmountPaise: number;
      gatewayFeePaise: number;
    }
  | { ok: false; code: string; status: number; message: string } {
  const {
    gatewayPayment,
    gatewayOrder,
    expectedRazorpayOrderId,
    expectedInternalOrderId,
    expectedAmountPaise,
  } = params;

  if (!gatewayPayment || !gatewayPayment.id) {
    return {
      ok: false,
      code: "PAYMENT_NOT_FOUND",
      status: 404,
      message: "Payment record could not be located at Razorpay.",
    };
  }

  if (gatewayPayment.order_id !== expectedRazorpayOrderId) {
    return {
      ok: false,
      code: "ORDER_MISMATCH",
      status: 400,
      message: "Payment does not belong to the expected Razorpay order.",
    };
  }

  // Defense-in-depth cross-app isolation when multiple apps share a Razorpay account:
  // `create-order` always sets `notes.internal_order_id = createdOrder.id`.
  const gatewayOrderNotes = (gatewayOrder as (GatewayOrder & { notes?: Record<string, unknown> }) | null | undefined)?.notes;
  if (
    expectedInternalOrderId &&
    gatewayOrderNotes?.internal_order_id &&
    String(gatewayOrderNotes.internal_order_id) !== expectedInternalOrderId
  ) {
    return {
      ok: false,
      code: "ORDER_MISMATCH",
      status: 400,
      message: "Razorpay order belongs to a different application order.",
    };
  }

  if ((gatewayPayment.currency ?? "").toUpperCase() !== "INR") {
    return {
      ok: false,
      code: "CURRENCY_MISMATCH",
      status: 400,
      message: "Payment currency must be INR.",
    };
  }

  if (gatewayPayment.status === "authorized") {
    return {
      ok: false,
      code: "PAYMENT_PENDING_CAPTURE",
      status: 202,
      message:
        "Payment is authorized but not yet captured. Access will unlock automatically once capture completes.",
    };
  }

  if (gatewayPayment.status !== "captured") {
    return {
      ok: false,
      code: "PAYMENT_NOT_CAPTURED",
      status: 400,
      message: `Payment is in '${gatewayPayment.status}' state and cannot unlock course access.`,
    };
  }

  if (gatewayPayment.captured === false) {
    return {
      ok: false,
      code: "PAYMENT_NOT_CAPTURED",
      status: 400,
      message: "Payment is not marked as captured by Razorpay.",
    };
  }

  if (Number(gatewayPayment.amount_refunded ?? 0) > 0) {
    return {
      ok: false,
      code: "PAYMENT_REFUNDED",
      status: 409,
      message: "This payment has already been refunded or partially reversed.",
    };
  }

  if (!Number.isInteger(gatewayPayment.amount) || gatewayPayment.amount <= 0) {
    return {
      ok: false,
      code: "AMOUNT_MISMATCH",
      status: 400,
      message: "Captured payment amount is invalid.",
    };
  }

  const feePaise = gatewayPayment.fee ?? 0;

  if (gatewayPayment.amount === expectedAmountPaise) {
    if (
      gatewayOrder &&
      (gatewayOrder.id !== expectedRazorpayOrderId ||
        (gatewayOrder.currency ?? "").toUpperCase() !== "INR" ||
        !Number.isInteger(gatewayOrder.amount) ||
        gatewayOrder.amount !== expectedAmountPaise)
    ) {
      return {
        ok: false,
        code: "AMOUNT_MISMATCH",
        status: 400,
        message: "Razorpay order details do not match the expected order total.",
      };
    }

    return {
      ok: true,
      feeBearer: "merchant",
      orderAmountPaise: expectedAmountPaise,
      capturedAmountPaise: gatewayPayment.amount,
      gatewayFeePaise: Number.isInteger(feePaise) ? feePaise : 0,
    };
  }

  // Exact Customer-Fee-Bearer (Convenience Fee) verification — zero arbitrary tolerances:
  // Both the authoritative Razorpay Order (`status='paid'`, `amount === expectedAmountPaise`,
  // `amount_paid === expectedAmountPaise`, `amount_due === 0`) and exact integer equality
  // `payment.amount === expectedAmountPaise + payment.fee` must hold to the single paise.
  const validFeeAndTax =
    typeof gatewayPayment.fee === "number" &&
    Number.isInteger(gatewayPayment.fee) &&
    gatewayPayment.fee > 0 &&
    (gatewayPayment.tax == null ||
      (typeof gatewayPayment.tax === "number" &&
        Number.isInteger(gatewayPayment.tax) &&
        gatewayPayment.tax >= 0 &&
        gatewayPayment.tax <= gatewayPayment.fee));

  const validPaidGatewayOrder =
    gatewayOrder != null &&
    gatewayOrder.id === expectedRazorpayOrderId &&
    (gatewayOrder.currency ?? "").toUpperCase() === "INR" &&
    gatewayOrder.status === "paid" &&
    Number.isInteger(gatewayOrder.amount) &&
    gatewayOrder.amount === expectedAmountPaise &&
    Number.isInteger(gatewayOrder.amount_paid) &&
    gatewayOrder.amount_paid === expectedAmountPaise &&
    Number(gatewayOrder.amount_due ?? 0) === 0;

  if (
    validFeeAndTax &&
    validPaidGatewayOrder &&
    gatewayPayment.amount === expectedAmountPaise + gatewayPayment.fee!
  ) {
    return {
      ok: true,
      feeBearer: "customer",
      orderAmountPaise: expectedAmountPaise,
      capturedAmountPaise: gatewayPayment.amount,
      gatewayFeePaise: gatewayPayment.fee!,
    };
  }

  return {
    ok: false,
    code: "AMOUNT_MISMATCH",
    status: 400,
    message: "Captured payment amount does not match the order total.",
  };
}

export function findCapturedPaymentAttempt(
  payments: GatewayPayment[],
  expectedOrderAmountPaise: number,
): GatewayPayment | null {
  return (
    payments.find((p) => {
      if (
        p.status !== "captured" ||
        p.captured === false ||
        (p.currency || "").toUpperCase() !== "INR" ||
        Number(p.amount_refunded ?? 0) !== 0 ||
        !Number.isInteger(p.amount)
      ) {
        return false;
      }
      if (p.amount === expectedOrderAmountPaise) return true;
      return (
        typeof p.fee === "number" &&
        Number.isInteger(p.fee) &&
        p.fee > 0 &&
        p.amount === expectedOrderAmountPaise + p.fee
      );
    }) ?? null
  );
}

export function findRefundedOrReversedAttempt(payments: GatewayPayment[]): GatewayPayment | null {
  return (
    payments.find(
      (p) =>
        p.status === "refunded" ||
        (p.status === "captured" && Number(p.amount_refunded ?? 0) > 0),
    ) ?? null
  );
}

function buildRazorpayAuthHeader(keyId: string, keySecret: string): string {
  return `Basic ${btoa(`${keyId}:${keySecret}`)}`;
}

function parseRazorpayErrorDescription(errText: string, fallback: string): string {
  try {
    const parsed = JSON.parse(errText);
    if (parsed?.error?.description) {
      return String(parsed.error.description);
    }
    if (parsed?.error?.code) {
      return `${fallback} (${String(parsed.error.code)})`;
    }
  } catch {
    // keep sanitized fallback
  }
  return fallback;
}

export async function fetchRazorpayJson<T>(params: {
  url: string;
  keyId: string;
  keySecret: string;
  method?: "GET" | "POST";
  body?: string;
  extraHeaders?: Record<string, string>;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  fetchFn?: typeof fetch;
  errorLabel: string;
}): Promise<
  | { ok: true; data: T }
  | { ok: false; status: number; retryable: boolean; errorCode?: string; message: string }
> {
  const fetchFn = params.fetchFn ?? fetch;
  const method = params.method ?? "GET";
  const timeoutMs = params.timeoutMs ?? 8000;
  // Retry idempotent GET requests on 429/5xx/timeouts; never blind-retry non-idempotent POST
  const maxRetries = method === "GET" ? (params.maxRetries ?? 2) : 0;
  const baseDelayMs = params.retryDelayMs ?? 350;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = timeoutMs > 0 ? setTimeout(() => controller.abort("timeout"), timeoutMs) : null;
    try {
      const resp = await fetchFn(params.url, {
        method,
        headers: {
          Authorization: buildRazorpayAuthHeader(params.keyId, params.keySecret),
          ...(params.extraHeaders ?? {}),
        },
        body: params.body,
        signal: controller.signal,
      });
      if (timer) clearTimeout(timer);

      if (resp.ok) {
        const data = (await resp.json()) as T;
        return { ok: true, data };
      }

      const retryable = resp.status === 429 || resp.status >= 500;
      const errText = await resp.text().catch(() => "");
      let errorCode: string | undefined;
      try {
        const parsed = JSON.parse(errText);
        if (parsed?.error?.code) errorCode = String(parsed.error.code);
      } catch {
        // ignore JSON parse failure
      }
      const message = parseRazorpayErrorDescription(
        errText,
        `${params.errorLabel} (${resp.status}).`,
      );

      if (retryable && attempt < maxRetries) {
        if (baseDelayMs > 0) {
          const retryAfterHdr = Number(resp.headers.get("Retry-After") || "0");
          const waitMs =
            Number.isFinite(retryAfterHdr) && retryAfterHdr > 0
              ? Math.min(2000, retryAfterHdr * 1000)
              : Math.min(2000, baseDelayMs * (attempt + 1));
          await new Promise((r) => setTimeout(r, waitMs));
        }
        continue;
      }

      return { ok: false, status: resp.status, retryable, errorCode, message };
    } catch (err) {
      if (timer) clearTimeout(timer);
      const isTimeout = err instanceof DOMException && err.name === "AbortError";
      const message = isTimeout
        ? `${params.errorLabel} timed out.`
        : `${params.errorLabel} network error.`;
      if (attempt < maxRetries) {
        if (baseDelayMs > 0) {
          await new Promise((r) => setTimeout(r, Math.min(2000, baseDelayMs * (attempt + 1))));
        }
        continue;
      }
      return { ok: false, status: 502, retryable: true, message };
    }
  }

  return {
    ok: false,
    status: 502,
    retryable: true,
    message: `${params.errorLabel} unavailable after retries.`,
  };
}

export async function createGatewayOrder(params: {
  keyId: string;
  keySecret: string;
  amountPaise: number;
  receipt: string;
  notes: Record<string, string>;
  fetchFn?: typeof fetch;
}): Promise<{ ok: true; order: GatewayOrder } | { ok: false; status: number; message: string }> {
  const res = await fetchRazorpayJson<GatewayOrder>({
    url: "https://api.razorpay.com/v1/orders",
    keyId: params.keyId,
    keySecret: params.keySecret,
    method: "POST",
    extraHeaders: { "Content-Type": "application/json" },
    body: JSON.stringify({
      amount: params.amountPaise,
      currency: "INR",
      receipt: params.receipt.slice(0, 40),
      payment_capture: 1,
      notes: params.notes,
    }),
    timeoutMs: 10000,
    fetchFn: params.fetchFn,
    errorLabel: "Razorpay order creation failed",
  });
  return res.ok ? { ok: true, order: res.data } : { ok: false, status: res.status, message: res.message };
}

export async function fetchGatewayPayment(params: {
  keyId: string;
  keySecret: string;
  paymentId: string;
  fetchFn?: typeof fetch;
  retryDelayMs?: number;
}): Promise<{ ok: true; payment: GatewayPayment } | { ok: false; status: number; retryable?: boolean; message: string }> {
  const res = await fetchRazorpayJson<GatewayPayment>({
    url: `https://api.razorpay.com/v1/payments/${encodeURIComponent(params.paymentId)}`,
    keyId: params.keyId,
    keySecret: params.keySecret,
    method: "GET",
    fetchFn: params.fetchFn,
    retryDelayMs: params.retryDelayMs,
    errorLabel: "Unable to verify payment status with Razorpay",
  });
  return res.ok
    ? { ok: true, payment: res.data }
    : { ok: false, status: res.status, retryable: res.retryable, message: res.message };
}

export async function fetchGatewayOrder(params: {
  keyId: string;
  keySecret: string;
  razorpayOrderId: string;
  fetchFn?: typeof fetch;
  retryDelayMs?: number;
}): Promise<{ ok: true; order: GatewayOrder } | { ok: false; status: number; retryable?: boolean; message: string }> {
  const res = await fetchRazorpayJson<GatewayOrder>({
    url: `https://api.razorpay.com/v1/orders/${encodeURIComponent(params.razorpayOrderId)}`,
    keyId: params.keyId,
    keySecret: params.keySecret,
    method: "GET",
    fetchFn: params.fetchFn,
    retryDelayMs: params.retryDelayMs,
    errorLabel: "Unable to fetch Razorpay order status",
  });
  return res.ok
    ? { ok: true, order: res.data }
    : { ok: false, status: res.status, retryable: res.retryable, message: res.message };
}

export async function fetchGatewayOrderPayments(params: {
  keyId: string;
  keySecret: string;
  razorpayOrderId: string;
  fetchFn?: typeof fetch;
  retryDelayMs?: number;
}): Promise<{ ok: true; payments: GatewayPayment[] } | { ok: false; status: number; retryable?: boolean; message: string }> {
  const pageSize = 100;
  const maxPages = 5;
  const allPayments: GatewayPayment[] = [];
  for (let page = 0; page < maxPages; page++) {
    const skip = page * pageSize;
    const qs = skip > 0 ? `?count=${pageSize}&skip=${skip}` : `?count=${pageSize}`;
    const res = await fetchRazorpayJson<{ items?: GatewayPayment[]; has_more?: boolean }>({
      url: `https://api.razorpay.com/v1/orders/${encodeURIComponent(params.razorpayOrderId)}/payments${qs}`,
      keyId: params.keyId,
      keySecret: params.keySecret,
      method: "GET",
      fetchFn: params.fetchFn,
      retryDelayMs: params.retryDelayMs,
      errorLabel: "Unable to fetch Razorpay order attempts",
    });
    if (!res.ok) {
      return { ok: false, status: res.status, retryable: res.retryable, message: res.message };
    }
    const items = Array.isArray(res.data?.items) ? res.data.items : [];
    allPayments.push(...items);
    if (!res.data?.has_more && items.length < pageSize) break;
  }
  return { ok: true, payments: allPayments };
}

export async function createGatewayRefund(params: {
  keyId: string;
  keySecret: string;
  paymentId: string;
  amountPaise: number;
  idempotencyKey: string;
  notes: Record<string, string>;
  fetchFn?: typeof fetch;
}): Promise<{ ok: true; refund: GatewayRefund } | { ok: false; status: number; message: string }> {
  const res = await fetchRazorpayJson<GatewayRefund>({
    url: `https://api.razorpay.com/v1/payments/${encodeURIComponent(params.paymentId)}/refund`,
    keyId: params.keyId,
    keySecret: params.keySecret,
    method: "POST",
    extraHeaders: {
      "Content-Type": "application/json",
      "X-Razorpay-Idempotency": params.idempotencyKey,
    },
    body: JSON.stringify({
      amount: params.amountPaise,
      speed: "normal",
      notes: params.notes,
    }),
    timeoutMs: 10000,
    fetchFn: params.fetchFn,
    errorLabel: "Razorpay refund request failed",
  });
  return res.ok ? { ok: true, refund: res.data } : { ok: false, status: res.status, message: res.message };
}

export async function fetchGatewayRefund(params: {
  keyId: string;
  keySecret: string;
  paymentId: string;
  refundId: string;
  fetchFn?: typeof fetch;
  retryDelayMs?: number;
}): Promise<{ ok: true; refund: GatewayRefund } | { ok: false; status: number; retryable?: boolean; message: string }> {
  const res = await fetchRazorpayJson<GatewayRefund>({
    url: `https://api.razorpay.com/v1/payments/${encodeURIComponent(params.paymentId)}/refunds/${encodeURIComponent(params.refundId)}`,
    keyId: params.keyId,
    keySecret: params.keySecret,
    method: "GET",
    fetchFn: params.fetchFn,
    retryDelayMs: params.retryDelayMs,
    errorLabel: "Unable to fetch refund status",
  });
  return res.ok
    ? { ok: true, refund: res.data }
    : { ok: false, status: res.status, retryable: res.retryable, message: res.message };
}

export async function fetchGatewayPaymentRefunds(params: {
  keyId: string;
  keySecret: string;
  paymentId: string;
  fetchFn?: typeof fetch;
  retryDelayMs?: number;
}): Promise<{ ok: true; refunds: GatewayRefund[] } | { ok: false; status: number; retryable?: boolean; message: string }> {
  const pageSize = 100;
  const maxPages = 5;
  const allRefunds: GatewayRefund[] = [];
  for (let page = 0; page < maxPages; page++) {
    const skip = page * pageSize;
    const qs = skip > 0 ? `?count=${pageSize}&skip=${skip}` : `?count=${pageSize}`;
    const res = await fetchRazorpayJson<{ items?: GatewayRefund[]; has_more?: boolean }>({
      url: `https://api.razorpay.com/v1/payments/${encodeURIComponent(params.paymentId)}/refunds${qs}`,
      keyId: params.keyId,
      keySecret: params.keySecret,
      method: "GET",
      fetchFn: params.fetchFn,
      retryDelayMs: params.retryDelayMs,
      errorLabel: "Unable to list refunds for Razorpay payment",
    });
    if (!res.ok) {
      return { ok: false, status: res.status, retryable: res.retryable, message: res.message };
    }
    const items = Array.isArray(res.data?.items) ? res.data.items : [];
    allRefunds.push(...items);
    if (!res.data?.has_more && items.length < pageSize) break;
  }
  return { ok: true, refunds: allRefunds };
}

export async function fetchGatewayDisputes(params: {
  keyId: string;
  keySecret: string;
  count?: number;
  maxPages?: number;
  fetchFn?: typeof fetch;
  retryDelayMs?: number;
}): Promise<
  | { ok: true; disputes: GatewayDispute[] }
  | { ok: false; unsupported: boolean; status: number; message: string }
> {
  const pageSize = Math.min(Math.max(1, params.count ?? 25), 50);
  const maxPages = Math.min(Math.max(1, params.maxPages ?? 5), 10);
  const allDisputes: GatewayDispute[] = [];

  for (let page = 0; page < maxPages; page++) {
    const skip = page * pageSize;
    const qs = skip > 0 ? `?count=${pageSize}&skip=${skip}` : `?count=${pageSize}`;
    const res = await fetchRazorpayJson<{ items?: GatewayDispute[]; entity?: string; has_more?: boolean }>({
      url: `https://api.razorpay.com/v1/disputes${qs}`,
      keyId: params.keyId,
      keySecret: params.keySecret,
      method: "GET",
      fetchFn: params.fetchFn,
      retryDelayMs: params.retryDelayMs,
      errorLabel: "Unable to fetch Razorpay disputes",
    });
    if (!res.ok) {
      const unsupported =
        !res.retryable &&
        (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404);
      return {
        ok: false,
        unsupported,
        status: res.status,
        message: res.message,
      };
    }
    const items = Array.isArray(res.data?.items) ? res.data.items : [];
    allDisputes.push(...items);
    if (!res.data?.has_more && items.length < pageSize) break;
  }

  return { ok: true, disputes: allDisputes };
}

/**
 * Shared atomic fulfillment invocation reused across verify-payment, webhook, and reconciliation.
 */
export async function fulfillOrderWithGatewayPayment(params: {
  // deno-lint-ignore no-explicit-any
  adminClient: any;
  orderId: string;
  gatewayPayment: GatewayPayment;
  gatewayOrder?: GatewayOrder | null;
  feeBearer?: RazorpayFeeBearer;
  expectedOrderAmountPaise?: number;
  razorpaySignature?: string | null;
  verifiedVia: "callback" | "webhook" | "reconcile";
}): Promise<{ ok: true; enrollment: unknown } | { ok: false; code: string; message: string }> {
  const {
    adminClient,
    orderId,
    gatewayPayment,
    gatewayOrder,
    feeBearer,
    expectedOrderAmountPaise,
    razorpaySignature,
    verifiedVia,
  } = params;
  const sanitized = sanitizeGatewayPaymentForStorage(gatewayPayment, verifiedVia, {
    feeBearer,
    gatewayOrder,
    expectedOrderAmountPaise,
  });

  const { data, error } = await adminClient.rpc("grant_enrollment", {
    p_order_id: orderId,
    p_razorpay_payment_id: gatewayPayment.id,
    p_razorpay_signature: razorpaySignature ?? null,
    p_amount_paise: gatewayPayment.amount,
    p_method: gatewayPayment.method ?? "razorpay",
    p_raw_payload: sanitized,
  });

  if (error) {
    return {
      ok: false,
      code: error.code || "FULFILLMENT_FAILED",
      message: error.message || "Unable to fulfill enrollment for verified payment.",
    };
  }

  return { ok: true, enrollment: data };
}

/**
 * Shared gateway validation + fulfillment helper used across verify-payment, webhook, and reconciliation.
 * Ensures Customer-Fee-Bearer convenience fee charges are cross-checked against Razorpay's authoritative
 * Order API (`GET /v1/orders/{id}`) with zero tolerances.
 */
export async function verifyAndFulfillCapturedOrderPayment(params: {
  // deno-lint-ignore no-explicit-any
  adminClient: any;
  order: {
    id: string;
    razorpay_order_id: string | null;
    amount_paise: number;
  };
  gatewayPayment: GatewayPayment;
  razorpaySignature?: string | null;
  verifiedVia: "callback" | "webhook" | "reconcile";
  keyId: string;
  keySecret: string;
  fetchFn?: typeof fetch;
  retryDelayMs?: number;
}): Promise<
  | {
      ok: true;
      enrollment: unknown;
      feeBearer: RazorpayFeeBearer;
      orderAmountPaise: number;
      capturedAmountPaise: number;
      gatewayFeePaise: number;
    }
  | {
      ok: false;
      code: string;
      status: number;
      message: string;
    }
> {
  const {
    adminClient,
    order,
    gatewayPayment,
    razorpaySignature,
    verifiedVia,
    keyId,
    keySecret,
    fetchFn,
    retryDelayMs,
  } = params;

  if (!order.razorpay_order_id) {
    return {
      ok: false,
      code: "ORDER_MISMATCH",
      status: 400,
      message: "Order is missing its Razorpay order reference.",
    };
  }

  let gatewayOrder: GatewayOrder | null = null;
  if (gatewayPayment.status === "captured" && gatewayPayment.amount !== order.amount_paise) {
    const orderRes = await fetchGatewayOrder({
      keyId,
      keySecret,
      razorpayOrderId: order.razorpay_order_id,
      fetchFn,
      retryDelayMs,
    });
    if (!orderRes.ok) {
      return {
        ok: false,
        code: "GATEWAY_VERIFY_UNAVAILABLE",
        status: 502,
        message: "Could not confirm Razorpay order totals yet. Please retry status check shortly.",
      };
    }
    gatewayOrder = orderRes.order;
  }

  const validation = validateCapturedGatewayPayment({
    gatewayPayment,
    gatewayOrder,
    expectedRazorpayOrderId: order.razorpay_order_id,
    expectedInternalOrderId: order.id,
    expectedAmountPaise: order.amount_paise,
  });

  if (!validation.ok) {
    return validation;
  }

  const fulfilled = await fulfillOrderWithGatewayPayment({
    adminClient,
    orderId: order.id,
    gatewayPayment,
    gatewayOrder,
    feeBearer: validation.feeBearer,
    expectedOrderAmountPaise: order.amount_paise,
    razorpaySignature,
    verifiedVia,
  });

  if (!fulfilled.ok) {
    return {
      ok: false,
      code: fulfilled.code,
      status: 409,
      message: fulfilled.message,
    };
  }

  return {
    ok: true,
    enrollment: fulfilled.enrollment,
    feeBearer: validation.feeBearer,
    orderAmountPaise: validation.orderAmountPaise,
    capturedAmountPaise: validation.capturedAmountPaise,
    gatewayFeePaise: validation.gatewayFeePaise,
  };
}

export interface WebhookProcessResult {
  status: number;
  body: Record<string, unknown>;
}

/**
 * Signature-verified, idempotent, retry-safe webhook handler core.
 * Strictly validates X-Razorpay-Signature BEFORE parsing payload or mutating DB state.
 */
export async function handleRazorpayWebhook(params: {
  // deno-lint-ignore no-explicit-any
  adminClient: any;
  rawBody: string;
  signatureHeader: string | null;
  eventIdHeader: string | null;
  webhookSecret: string;
  keyId: string;
  keySecret: string;
  configuredMode: RazorpayMode;
  fetchFn?: typeof fetch;
}): Promise<WebhookProcessResult> {
  const {
    adminClient,
    rawBody,
    signatureHeader,
    eventIdHeader,
    webhookSecret,
    keyId,
    keySecret,
    configuredMode,
    fetchFn,
  } = params;

  if (!webhookSecret || webhookSecret.includes("replace")) {
    return {
      status: 503,
      body: { ok: false, error: "WEBHOOK_NOT_CONFIGURED", message: "Webhook secret is not configured." },
    };
  }

  const sigValid = await verifyRazorpayWebhookSignature({
    rawBody,
    signatureHeader,
    webhookSecret,
  });

  if (!sigValid) {
    return {
      status: 401,
      body: { ok: false, error: "INVALID_SIGNATURE", message: "Invalid webhook signature." },
    };
  }

  // deno-lint-ignore no-explicit-any
  let payload: any;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return {
      status: 400,
      body: { ok: false, error: "INVALID_JSON", message: "Malformed JSON webhook payload." },
    };
  }

  const eventName = typeof payload?.event === "string" ? payload.event : "unknown";
  const paymentEntity = payload?.payload?.payment?.entity;
  const orderEntity = payload?.payload?.order?.entity;
  const refundEntity = payload?.payload?.refund?.entity;
  const disputeEntity = payload?.payload?.dispute?.entity;

  const cleanEventIdHeader = eventIdHeader?.trim() || "";
  const derivedEventId =
    cleanEventIdHeader ||
    (await sha256Hex(`${eventName}:${rawBody}`));

  const { data: existingEvent } = await adminClient
    .from("webhook_events")
    .select("id, status, delivery_attempts")
    .eq("event_id", derivedEventId)
    .maybeSingle();

  if (existingEvent && (existingEvent.status === "processed" || existingEvent.status === "ignored")) {
    await adminClient
      .from("webhook_events")
      .update({ delivery_attempts: Number(existingEvent.delivery_attempts || 1) + 1 })
      .eq("id", existingEvent.id);

    return {
      status: 200,
      body: {
        ok: true,
        duplicate: true,
        event_id: derivedEventId,
        event: eventName,
      },
    };
  }

  const sanitizedEventPayload = {
    event: eventName,
    created_at: payload?.created_at ?? null,
    razorpay_order_id: orderEntity?.id ?? paymentEntity?.order_id ?? null,
    razorpay_payment_id: paymentEntity?.id ?? refundEntity?.payment_id ?? disputeEntity?.payment_id ?? null,
    razorpay_refund_id: refundEntity?.id ?? null,
    dispute_id: disputeEntity?.id ?? null,
    status:
      refundEntity?.status ??
      disputeEntity?.status ??
      paymentEntity?.status ??
      orderEntity?.status ??
      null,
  };

  let webhookRowId = existingEvent?.id as string | undefined;
  if (!webhookRowId) {
    const { data: insertedRow, error: insertErr } = await adminClient
      .from("webhook_events")
      .insert({
        provider: "razorpay",
        event_id: derivedEventId,
        event_name: eventName,
        razorpay_mode: configuredMode,
        status: "processing",
        related_payment_id: sanitizedEventPayload.razorpay_payment_id,
        payload: sanitizedEventPayload,
      })
      .select("id")
      .single();

    if (insertErr) {
      // Unique violation race from concurrent delivery
      if (insertErr.code === "23505") {
        return {
          status: 200,
          body: { ok: true, duplicate: true, event_id: derivedEventId, event: eventName },
        };
      }
      return {
        status: 500,
        body: { ok: false, error: "WEBHOOK_RECORD_FAILED", message: "Unable to record webhook event." },
      };
    }
    webhookRowId = insertedRow.id;
  } else {
    await adminClient
      .from("webhook_events")
      .update({
        status: "processing",
        delivery_attempts: Number(existingEvent.delivery_attempts || 1) + 1,
      })
      .eq("id", webhookRowId);
  }

  const markEventDone = async (
    status: "processed" | "ignored" | "failed",
    relatedOrderId: string | null,
    errMsg: string | null = null,
  ) => {
    await adminClient
      .from("webhook_events")
      .update({
        status,
        related_order_id: relatedOrderId,
        processed_at: status === "failed" ? null : new Date().toISOString(),
        error: errMsg,
      })
      .eq("id", webhookRowId);
  };

  try {
    // 1. Captured payments / Paid orders -> verify authoritatively with Razorpay REST API first
    if (eventName === "payment.captured" || eventName === "order.paid") {
      const rzpOrderId: string | null = orderEntity?.id ?? paymentEntity?.order_id ?? null;
      const rzpPaymentId: string | null = paymentEntity?.id ?? null;

      if (!rzpOrderId) {
        await markEventDone("ignored", null, "Missing Razorpay order ID in payload");
        return { status: 200, body: { ok: true, ignored: true, reason: "missing_order_id" } };
      }

      const { data: dbOrder } = await adminClient
        .from("orders")
        .select("*")
        .eq("razorpay_order_id", rzpOrderId)
        .maybeSingle();

      if (!dbOrder) {
        await markEventDone("ignored", null, "Order does not belong to this application");
        return { status: 200, body: { ok: true, ignored: true, reason: "unknown_order" } };
      }

      if (dbOrder.razorpay_mode !== configuredMode) {
        await markEventDone("ignored", dbOrder.id, `Mode mismatch (${dbOrder.razorpay_mode} != ${configuredMode})`);
        return { status: 200, body: { ok: true, ignored: true, reason: "mode_mismatch" } };
      }

      if (dbOrder.status === "refunded") {
        await markEventDone("ignored", dbOrder.id, "Order already refunded");
        return { status: 200, body: { ok: true, ignored: true, reason: "already_refunded" } };
      }

      let resolvedPayment: GatewayPayment | null = null;
      if (rzpPaymentId) {
        const fetched = await fetchGatewayPayment({
          keyId,
          keySecret,
          paymentId: rzpPaymentId,
          fetchFn,
        });
        if (!fetched.ok) {
          await markEventDone("failed", dbOrder.id, fetched.message);
          return { status: 502, body: { ok: false, error: "GATEWAY_FETCH_FAILED", message: fetched.message } };
        }
        resolvedPayment = fetched.payment;
      } else {
        const listRes = await fetchGatewayOrderPayments({
          keyId,
          keySecret,
          razorpayOrderId: rzpOrderId,
          fetchFn,
        });
        if (!listRes.ok) {
          await markEventDone("failed", dbOrder.id, listRes.message);
          return { status: 502, body: { ok: false, error: "GATEWAY_FETCH_FAILED", message: listRes.message } };
        }
        resolvedPayment = findCapturedPaymentAttempt(listRes.payments, dbOrder.amount_paise);
      }

      if (!resolvedPayment) {
        await markEventDone("ignored", dbOrder.id, "No captured gateway payment found for order");
        return { status: 200, body: { ok: true, ignored: true, reason: "no_captured_payment" } };
      }

      const verifiedAndFulfilled = await verifyAndFulfillCapturedOrderPayment({
        adminClient,
        order: dbOrder,
        gatewayPayment: resolvedPayment,
        verifiedVia: "webhook",
        keyId,
        keySecret,
        fetchFn,
      });

      if (!verifiedAndFulfilled.ok) {
        if (verifiedAndFulfilled.status >= 500) {
          await markEventDone("failed", dbOrder.id, verifiedAndFulfilled.message);
          return {
            status: verifiedAndFulfilled.status,
            body: { ok: false, error: verifiedAndFulfilled.code, message: verifiedAndFulfilled.message },
          };
        }
        await markEventDone("ignored", dbOrder.id, `${verifiedAndFulfilled.code}: ${verifiedAndFulfilled.message}`);
        return { status: 200, body: { ok: true, ignored: true, reason: verifiedAndFulfilled.code } };
      }

      await markEventDone("processed", dbOrder.id, null);
      return { status: 200, body: { ok: true, order_id: dbOrder.id, fulfilled: true } };
    }

    // 2. Failed payment attempt (NEVER downgrade an already-paid order!)
    if (eventName === "payment.failed") {
      const rzpOrderId: string | null = paymentEntity?.order_id ?? null;
      if (!rzpOrderId) {
        await markEventDone("ignored", null, "Missing order_id on payment.failed");
        return { status: 200, body: { ok: true, ignored: true } };
      }

      const { data: dbOrder } = await adminClient
        .from("orders")
        .select("id, razorpay_mode")
        .eq("razorpay_order_id", rzpOrderId)
        .maybeSingle();

      if (!dbOrder || dbOrder.razorpay_mode !== configuredMode) {
        await markEventDone("ignored", dbOrder?.id ?? null, "Order not found or mode mismatch");
        return { status: 200, body: { ok: true, ignored: true } };
      }

      const { data: failRes, error: failErr } = await adminClient.rpc("record_payment_failure", {
        p_order_id: dbOrder.id,
        p_razorpay_payment_id: paymentEntity?.id ?? null,
        p_error_code: paymentEntity?.error_code ?? null,
        p_error_description: paymentEntity?.error_description ?? null,
        p_raw_payload: paymentEntity ? sanitizeGatewayPaymentForStorage(paymentEntity, "webhook") : {},
      });

      if (failErr) {
        await markEventDone("failed", dbOrder.id, failErr.message);
        return { status: 500, body: { ok: false, error: "FAILURE_RECORD_ERROR" } };
      }

      await markEventDone(failRes?.ignored ? "ignored" : "processed", dbOrder.id, null);
      return { status: 200, body: { ok: true, order_id: dbOrder.id, ...(failRes || {}) } };
    }

    // 3. Refund lifecycle webhooks (refund.created, refund.processed, refund.failed)
    if (
      eventName === "refund.created" ||
      eventName === "refund.processed" ||
      eventName === "refund.failed"
    ) {
      const rzpPaymentId: string | null = refundEntity?.payment_id ?? paymentEntity?.id ?? null;
      const rzpRefundId: string | null = refundEntity?.id ?? null;
      if (!rzpPaymentId || !rzpRefundId) {
        await markEventDone("ignored", null, "Missing refund or payment ID");
        return { status: 200, body: { ok: true, ignored: true } };
      }

      const { data: dbPay } = await adminClient
        .from("payments")
        .select("id, order_id, amount_paise, razorpay_mode")
        .eq("razorpay_payment_id", rzpPaymentId)
        .maybeSingle();

      if (!dbPay || dbPay.razorpay_mode !== configuredMode) {
        await markEventDone("ignored", null, "Payment not found or mode mismatch");
        return { status: 200, body: { ok: true, ignored: true } };
      }

      const fetchedRefund = await fetchGatewayRefund({
        keyId,
        keySecret,
        paymentId: rzpPaymentId,
        refundId: rzpRefundId,
        fetchFn,
      });

      const authoritativeRefund = fetchedRefund.ok ? fetchedRefund.refund : refundEntity;
      const mappedStatus =
        authoritativeRefund.status === "processed"
          ? "processed"
          : authoritativeRefund.status === "failed"
            ? "failed"
            : "pending";
      const refundAmount = Number(authoritativeRefund.amount || refundEntity.amount || 0);
      if (refundAmount <= 0) {
        await markEventDone("ignored", dbPay.order_id, "Non-positive refund amount");
        return { status: 200, body: { ok: true, ignored: true } };
      }

      const refundType = refundAmount >= dbPay.amount_paise ? "full" : "partial";
      const { error: refundErr } = await adminClient.rpc("apply_razorpay_refund", {
        p_order_id: dbPay.order_id,
        p_payment_id: dbPay.id,
        p_razorpay_refund_id: rzpRefundId,
        p_idempotency_key: `webhook:${rzpRefundId}`,
        p_amount_paise: refundAmount,
        p_refund_type: refundType,
        p_reason: "Razorpay gateway refund update",
        p_status: mappedStatus,
        p_initiated_by: null,
        p_raw_payload: {
          id: authoritativeRefund.id,
          payment_id: rzpPaymentId,
          amount: refundAmount,
          status: authoritativeRefund.status,
          speed_processed: authoritativeRefund.speed_processed ?? null,
        },
        p_failure_reason: eventName === "refund.failed" ? "Refund failed at gateway" : null,
      });

      if (refundErr) {
        await markEventDone("failed", dbPay.order_id, refundErr.message);
        return { status: 500, body: { ok: false, error: "REFUND_APPLY_FAILED" } };
      }

      await markEventDone("processed", dbPay.order_id, null);
      return { status: 200, body: { ok: true, order_id: dbPay.order_id, refund_status: mappedStatus } };
    }

    // 4. Dispute events
    if (eventName.startsWith("payment.dispute.")) {
      const rzpPaymentId: string | null = disputeEntity?.payment_id ?? paymentEntity?.id ?? null;
      if (!rzpPaymentId) {
        await markEventDone("ignored", null, "Missing payment ID for dispute event");
        return { status: 200, body: { ok: true, ignored: true } };
      }

      const { data: dbPay } = await adminClient
        .from("payments")
        .select("id, order_id, razorpay_mode")
        .eq("razorpay_payment_id", rzpPaymentId)
        .maybeSingle();

      if (!dbPay || dbPay.razorpay_mode !== configuredMode) {
        await markEventDone("ignored", null, "Payment not found or mode mismatch for dispute");
        return { status: 200, body: { ok: true, ignored: true } };
      }

      const disputeState = eventName.replace("payment.dispute.", "");
      const { error: dispErr } = await adminClient.rpc("record_razorpay_dispute", {
        p_order_id: dbPay.order_id,
        p_payment_id: dbPay.id,
        p_dispute_status: disputeState,
        p_event_name: eventName,
        p_raw_payload: { dispute_id: disputeEntity?.id ?? null, status: disputeState },
        p_razorpay_dispute_id: disputeEntity?.id ?? null,
        p_razorpay_payment_id: rzpPaymentId,
        p_amount_paise: disputeEntity?.amount ? Number(disputeEntity.amount) : null,
        p_reason_code: disputeEntity?.reason_code ?? null,
        p_phase: disputeEntity?.phase ?? null,
      });

      if (dispErr) {
        await markEventDone("failed", dbPay.order_id, dispErr.message);
        return { status: 500, body: { ok: false, error: "DISPUTE_RECORD_FAILED" } };
      }

      await markEventDone("processed", dbPay.order_id, null);
      return { status: 200, body: { ok: true, order_id: dbPay.order_id, dispute_status: disputeState } };
    }

    await markEventDone("ignored", null, `Unhandled event type: ${eventName}`);
    return { status: 200, body: { ok: true, ignored: true, event: eventName } };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unhandled webhook processing error";
    await markEventDone("failed", null, message);
    return { status: 500, body: { ok: false, error: "WEBHOOK_PROCESSING_ERROR" } };
  }
}

export function computeNextReconciliationAt(
  attempts: number,
  kind: "error" | "pending_capture" | "awaiting" | "failed_retry" | "terminal",
  orderCreatedAt?: string | null,
  nowMs: number = Date.now(),
): string | null {
  if (kind === "terminal") return null;
  let delaySec = 120;
  if (kind === "pending_capture") {
    delaySec = 120;
  } else if (kind === "error") {
    const schedule = [60, 180, 600, 1800, 3600];
    delaySec = schedule[Math.min(Math.max(0, attempts - 1), schedule.length - 1)];
  } else if (kind === "failed_retry") {
    const schedule = [600, 1800, 3600, 14400];
    delaySec = schedule[Math.min(Math.max(0, attempts - 1), schedule.length - 1)];
  } else {
    const createdMs = orderCreatedAt ? new Date(orderCreatedAt).getTime() : nowMs;
    const ageSec = Math.max(0, (nowMs - createdMs) / 1000);
    if (ageSec <= 15 * 60) delaySec = 120;
    else if (ageSec <= 2 * 3600) delaySec = 300;
    else delaySec = 1800;
  }
  return new Date(nowMs + delaySec * 1000).toISOString();
}

export interface ReconcileOrderItemResult {
  order_id: string;
  outcome:
    | "already_paid"
    | "fulfilled"
    | "pending_capture"
    | "failed"
    | "expired"
    | "awaiting_payment"
    | "amount_mismatch"
    | "refunded_before_fulfillment"
    | "fulfillment_error"
    | "gateway_error";
  message?: string;
  order_amount_paise?: number;
  captured_amount_paise?: number;
  gateway_fee_paise?: number | null;
}

/**
 * Reconciles a single order authoritatively via `GET /v1/orders/{id}/payments` + `GET /v1/orders/{id}`.
 * Releases any database reconciliation lock and updates next_reconciliation_at & error state.
 */
export async function reconcileSingleOrder(params: {
  adminClient: PaymentAdminClient;
  // deno-lint-ignore no-explicit-any
  order: any;
  config: RazorpayRuntimeConfig;
  verifiedVia?: "reconcile";
  fetchFn?: typeof fetch;
  retryDelayMs?: number;
}): Promise<ReconcileOrderItemResult> {
  const { adminClient, order, config, verifiedVia = "reconcile", fetchFn, retryDelayMs } = params;
  const attempts = Number(order.reconciliation_attempts || 1);

  if (order.status === "paid" && order.fulfillment_status === "fulfilled") {
    await adminClient.rpc("update_order_reconciliation_state", {
      p_order_id: order.id,
      p_reconciliation_status: "reconciled",
      p_next_reconciliation_at: null,
      p_clear_error: true,
    });
    return { order_id: order.id, outcome: "already_paid" };
  }

  if (order.status === "refunded") {
    await adminClient.rpc("update_order_reconciliation_state", {
      p_order_id: order.id,
      p_reconciliation_status: "reconciled",
      p_next_reconciliation_at: null,
      p_clear_error: true,
    });
    return { order_id: order.id, outcome: "refunded_before_fulfillment" };
  }

  const rzpAttempts = await fetchGatewayOrderPayments({
    keyId: config.keyId,
    keySecret: config.keySecret,
    razorpayOrderId: order.razorpay_order_id,
    fetchFn,
    retryDelayMs,
  });

  if (!rzpAttempts.ok) {
    await adminClient.rpc("update_order_reconciliation_state", {
      p_order_id: order.id,
      p_reconciliation_status: "pending",
      p_next_reconciliation_at: computeNextReconciliationAt(attempts, "error", order.created_at),
      p_last_error: rzpAttempts.message,
      p_clear_error: false,
    });
    return { order_id: order.id, outcome: "gateway_error", message: rzpAttempts.message };
  }

  const captured = findCapturedPaymentAttempt(rzpAttempts.payments, order.amount_paise);
  if (captured) {
    const ful = await verifyAndFulfillCapturedOrderPayment({
      adminClient,
      order,
      gatewayPayment: captured,
      verifiedVia,
      keyId: config.keyId,
      keySecret: config.keySecret,
      fetchFn,
      retryDelayMs,
    });
    if (ful.ok) {
      return {
        order_id: order.id,
        outcome: "fulfilled",
        order_amount_paise: ful.orderAmountPaise,
        captured_amount_paise: ful.capturedAmountPaise,
        gateway_fee_paise: ful.gatewayFeePaise,
      };
    }

    const isMismatch = ful.code === "AMOUNT_MISMATCH" || ful.code === "CURRENCY_MISMATCH" || ful.code === "ORDER_MISMATCH";
    const isTransient = ful.status >= 500;
    await adminClient.rpc("update_order_reconciliation_state", {
      p_order_id: order.id,
      p_reconciliation_status: isMismatch ? "mismatch" : isTransient ? "pending" : "failed",
      p_next_reconciliation_at: isTransient
        ? computeNextReconciliationAt(attempts, "error", order.created_at)
        : null,
      p_last_error: ful.message,
      p_clear_error: false,
    });
    return {
      order_id: order.id,
      outcome: isMismatch ? "amount_mismatch" : isTransient ? "gateway_error" : "fulfillment_error",
      message: ful.message,
    };
  }

  // Never fulfill an order whose only captured payment has already been refunded/reversed at Razorpay
  const refundedAttempt = findRefundedOrReversedAttempt(rzpAttempts.payments);
  if (refundedAttempt) {
    await adminClient.rpc("record_payment_failure", {
      p_order_id: order.id,
      p_razorpay_payment_id: refundedAttempt.id,
      p_error_code: "PAYMENT_REFUNDED_BEFORE_FULFILLMENT",
      p_error_description: "Gateway payment was refunded or reversed before course access activation.",
      p_raw_payload: sanitizeGatewayPaymentForStorage(refundedAttempt, verifiedVia),
    });
    await adminClient.rpc("update_order_reconciliation_state", {
      p_order_id: order.id,
      p_reconciliation_status: "reconciled",
      p_next_reconciliation_at: null,
      p_last_error: "Gateway payment was already refunded/reversed.",
      p_clear_error: false,
    });
    return {
      order_id: order.id,
      outcome: "refunded_before_fulfillment",
      message: "Payment was refunded at the gateway before course activation.",
    };
  }

  // Check if any captured payment exists that did NOT match order_amount or valid CFB fee
  const unvalidatedCaptured = rzpAttempts.payments.find(
    (p) => p.status === "captured" && Number(p.amount_refunded ?? 0) === 0,
  );
  if (unvalidatedCaptured) {
    const ful = await verifyAndFulfillCapturedOrderPayment({
      adminClient,
      order,
      gatewayPayment: unvalidatedCaptured,
      verifiedVia,
      keyId: config.keyId,
      keySecret: config.keySecret,
      fetchFn,
      retryDelayMs,
    });
    if (!ful.ok) {
      const isMismatch = ful.code === "AMOUNT_MISMATCH" || ful.code === "CURRENCY_MISMATCH" || ful.code === "ORDER_MISMATCH";
      await adminClient.rpc("update_order_reconciliation_state", {
        p_order_id: order.id,
        p_reconciliation_status: isMismatch ? "mismatch" : "failed",
        p_next_reconciliation_at: ful.status >= 500
          ? computeNextReconciliationAt(attempts, "error", order.created_at)
          : null,
        p_last_error: ful.message,
        p_clear_error: false,
      });
      return {
        order_id: order.id,
        outcome: isMismatch ? "amount_mismatch" : ful.status >= 500 ? "gateway_error" : "fulfillment_error",
        message: ful.message,
      };
    }
  }

  const authorizedPending = rzpAttempts.payments.find((p) => p.status === "authorized");
  if (authorizedPending) {
    await adminClient.rpc("update_order_reconciliation_state", {
      p_order_id: order.id,
      p_reconciliation_status: "pending",
      p_next_reconciliation_at: computeNextReconciliationAt(attempts, "pending_capture", order.created_at),
      p_clear_error: true,
    });
    return {
      order_id: order.id,
      outcome: "pending_capture",
      message: "Payment is authorized at bank/UPI and awaiting capture.",
    };
  }

  const failedAttempt = rzpAttempts.payments.find((p) => p.status === "failed");
  const isExpired = order.expires_at ? new Date(order.expires_at).getTime() < Date.now() : false;

  if (failedAttempt || (rzpAttempts.payments.length === 0 && isExpired)) {
    await adminClient.rpc("record_payment_failure", {
      p_order_id: order.id,
      p_razorpay_payment_id: failedAttempt?.id ?? null,
      p_error_code: failedAttempt?.error_code ?? (isExpired ? "ORDER_EXPIRED" : null),
      p_error_description:
        failedAttempt?.error_description ?? (isExpired ? "Checkout session expired without capture" : null),
      p_raw_payload: failedAttempt ? sanitizeGatewayPaymentForStorage(failedAttempt, verifiedVia) : {},
    });
    // Allow delayed UPI captures to be re-checked with backoff within the first 24 hours
    const withinRetryWindow =
      order.created_at &&
      Date.now() - new Date(order.created_at).getTime() < 24 * 3600 * 1000 &&
      attempts < 8;
    await adminClient.rpc("update_order_reconciliation_state", {
      p_order_id: order.id,
      p_reconciliation_status: "reconciled",
      p_next_reconciliation_at: withinRetryWindow
        ? computeNextReconciliationAt(attempts, "failed_retry", order.created_at)
        : null,
      p_clear_error: true,
    });
    return { order_id: order.id, outcome: failedAttempt ? "failed" : "expired" };
  }

  await adminClient.rpc("update_order_reconciliation_state", {
    p_order_id: order.id,
    p_reconciliation_status: "pending",
    p_next_reconciliation_at: computeNextReconciliationAt(attempts, "awaiting", order.created_at),
    p_clear_error: true,
  });
  return { order_id: order.id, outcome: "awaiting_payment" };
}

export interface ReconciliationBatchSummary {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  run_id?: string | null;
  checked: number;
  fulfilled: number;
  pending: number;
  failed: number;
  mismatch: number;
  refunds_checked: number;
  refunds_reconciled: number;
  refunds_revoked: number;
  disputes_checked: number;
  disputes_updated: number;
  disputes_api_status: "not_checked" | "supported" | "unsupported" | "error";
  disputes_api_message: string | null;
  api_errors_count: number;
  results: ReconcileOrderItemResult[];
}

/**
 * Shared full reconciliation coordinator executed by BOTH the 2-minute pg_cron Edge Function
 * (`reconcile-scheduled-payments`) and Admin Studio manual full-reconcile actions.
 * Runs safely even when `site_settings.payments_enabled` or `PAYMENTS_ENABLED` is false so in-flight
 * payments, refunds, and disputes still complete recovery.
 */
export async function runPaymentReconciliationBatch(params: {
  adminClient: PaymentAdminClient;
  config: RazorpayRuntimeConfig;
  triggerSource: "scheduled" | "manual" | "webhook_fallback";
  triggeredBy?: string | null;
  limit?: number;
  ignoreBackoff?: boolean;
  fetchFn?: typeof fetch;
  retryDelayMs?: number;
  maxRuntimeMs?: number;
}): Promise<ReconciliationBatchSummary> {
  const {
    adminClient,
    config,
    triggerSource,
    triggeredBy = null,
    limit = 15,
    ignoreBackoff = false,
    fetchFn,
    retryDelayMs,
    maxRuntimeMs = 40_000,
  } = params;
  const startedMs = Date.now();

  // Enforce strict test/live mode agreement with platform settings before touching any ledger row
  const { data: settings, error: settingsErr } = await adminClient
    .from("site_settings")
    .select("razorpay_mode, payments_enabled")
    .eq("id", true)
    .maybeSingle();

  if (settingsErr || !settings || settings.razorpay_mode !== config.mode) {
    return {
      ok: false,
      reason: "PAYMENT_MODE_MISMATCH",
      checked: 0,
      fulfilled: 0,
      pending: 0,
      failed: 0,
      mismatch: 0,
      refunds_checked: 0,
      refunds_reconciled: 0,
      refunds_revoked: 0,
      disputes_checked: 0,
      disputes_updated: 0,
      disputes_api_status: "not_checked",
      disputes_api_message: settingsErr?.message || "Platform razorpay_mode does not match Edge Function mode.",
      api_errors_count: 1,
      results: [],
    };
  }

  const { data: lockRes, error: lockErr } = await adminClient.rpc("start_payment_reconciliation_run", {
    p_trigger_source: triggerSource,
    p_razorpay_mode: config.mode,
    p_triggered_by: triggeredBy,
  });

  if (lockErr || !lockRes?.acquired) {
    return {
      ok: true,
      skipped: true,
      reason: lockRes?.reason || lockErr?.message || "already_running",
      run_id: lockRes?.active_run_id ?? null,
      checked: 0,
      fulfilled: 0,
      pending: 0,
      failed: 0,
      mismatch: 0,
      refunds_checked: 0,
      refunds_reconciled: 0,
      refunds_revoked: 0,
      disputes_checked: 0,
      disputes_updated: 0,
      disputes_api_status: "not_checked",
      disputes_api_message: null,
      api_errors_count: 0,
      results: [],
    };
  }

  const runId = lockRes.run_id as string;
  const results: ReconcileOrderItemResult[] = [];
  let fulfilled = 0;
  let pending = 0;
  let failed = 0;
  let mismatch = 0;
  let refundsChecked = 0;
  let refundsReconciled = 0;
  let refundsRevoked = 0;
  let disputesChecked = 0;
  let disputesUpdated = 0;
  let disputesApiStatus: "not_checked" | "supported" | "unsupported" | "error" = "not_checked";
  let disputesApiMessage: string | null = null;
  let apiErrorsCount = 0;
  const runErrors: string[] = [];

  try {
    // 1. Bounded order reconciliation batch using FOR UPDATE SKIP LOCKED
    const { data: claimedOrders, error: claimErr } = await adminClient.rpc(
      "claim_orders_for_reconciliation",
      {
        p_razorpay_mode: config.mode,
        p_limit: Math.min(Math.max(1, limit), 25),
        p_order_id: null,
        p_ignore_backoff: ignoreBackoff,
      },
    );

    if (claimErr) {
      apiErrorsCount++;
      runErrors.push(`Order claim failed: ${claimErr.message}`);
    }

    for (const order of claimedOrders || []) {
      if (Date.now() - startedMs > maxRuntimeMs) {
        await adminClient.rpc("update_order_reconciliation_state", {
          p_order_id: order.id,
          p_next_reconciliation_at: null,
          p_clear_error: false,
        });
        runErrors.push("Batch budget reached before finishing all claimed orders; remaining orders released cleanly.");
        break;
      }

      let itemRes: ReconcileOrderItemResult;
      try {
        itemRes = await reconcileSingleOrder({
          adminClient,
          order,
          config,
          verifiedVia: "reconcile",
          fetchFn,
          retryDelayMs,
        });
      } catch (orderErr) {
        const msg = orderErr instanceof Error ? orderErr.message : "Unhandled per-order reconciliation error";
        await adminClient.rpc("update_order_reconciliation_state", {
          p_order_id: order.id,
          p_reconciliation_status: "pending",
          p_next_reconciliation_at: computeNextReconciliationAt(
            Number(order.reconciliation_attempts || 1),
            "error",
            order.created_at,
          ),
          p_last_error: msg,
          p_clear_error: false,
        });
        itemRes = { order_id: order.id, outcome: "gateway_error", message: msg };
      }
      results.push(itemRes);
      if (itemRes.outcome === "fulfilled") fulfilled++;
      else if (itemRes.outcome === "pending_capture" || itemRes.outcome === "awaiting_payment") pending++;
      else if (itemRes.outcome === "amount_mismatch") mismatch++;
      else if (itemRes.outcome === "gateway_error") {
        apiErrorsCount++;
        if (itemRes.message) runErrors.push(`Order ${order.id}: ${itemRes.message}`);
      } else if (itemRes.outcome === "failed" || itemRes.outcome === "expired" || itemRes.outcome === "fulfillment_error") {
        failed++;
      }
    }

    // 2. Periodically sync refunds for BOTH pending in-app refunds AND Razorpay Dashboard-initiated refunds
    if (Date.now() - startedMs <= maxRuntimeMs) {
      const { data: claimedPayments, error: refClaimErr } = await adminClient.rpc(
        "claim_payments_for_refund_sync",
        {
          p_razorpay_mode: config.mode,
          p_limit: Math.min(Math.max(1, limit), 25),
        },
      );

      if (refClaimErr) {
        apiErrorsCount++;
        runErrors.push(`Refund claim failed: ${refClaimErr.message}`);
      }

      // deno-lint-ignore no-explicit-any
      for (const payRow of (claimedPayments || []) as any[]) {
        if (Date.now() - startedMs > maxRuntimeMs) break;
        if (!payRow.razorpay_payment_id || String(payRow.razorpay_payment_id).startsWith("pay_seed_")) {
          continue;
        }
        refundsChecked++;

        const rList = await fetchGatewayPaymentRefunds({
          keyId: config.keyId,
          keySecret: config.keySecret,
          paymentId: payRow.razorpay_payment_id,
          fetchFn,
          retryDelayMs,
        });
        if (!rList.ok) {
          apiErrorsCount++;
          runErrors.push(`Payment ${payRow.razorpay_payment_id} refunds: ${rList.message}`);
          continue;
        }

        // Check if gateway already marked payment refunded even if items array omits or matches cumulative
        for (const rzpRefund of rList.refunds) {
          const mappedStatus =
            rzpRefund.status === "processed"
              ? "processed"
              : rzpRefund.status === "failed"
                ? "failed"
                : "pending";
          const refundAmount = Number(rzpRefund.amount || 0);
          if (!rzpRefund.id || !Number.isInteger(refundAmount) || refundAmount <= 0) continue;

          const { data: existingRefundRow } = await adminClient
            .from("payment_refunds")
            .select("id, status, idempotency_key, initiated_by, reason")
            .eq("razorpay_refund_id", rzpRefund.id)
            .maybeSingle();

          const refundType = refundAmount >= Number(payRow.amount_paise) ? "full" : "partial";
          const { data: applyRes, error: applyErr } = await adminClient.rpc("apply_razorpay_refund", {
            p_order_id: payRow.order_id,
            p_payment_id: payRow.payment_id,
            p_razorpay_refund_id: rzpRefund.id,
            p_idempotency_key: existingRefundRow?.idempotency_key ?? `reconcile:${rzpRefund.id}`,
            p_amount_paise: refundAmount,
            p_refund_type: refundType,
            p_reason: existingRefundRow?.reason ?? "Razorpay refund synchronized via scheduled reconciliation",
            p_status: mappedStatus,
            p_initiated_by: existingRefundRow?.initiated_by ?? null,
            p_raw_payload: {
              id: rzpRefund.id,
              payment_id: payRow.razorpay_payment_id,
              amount: refundAmount,
              status: rzpRefund.status,
              speed_processed: rzpRefund.speed_processed ?? null,
              created_at: rzpRefund.created_at ?? null,
            },
            p_failure_reason: mappedStatus === "failed" ? "Refund failed at gateway" : null,
          });

          if (applyErr) {
            apiErrorsCount++;
            runErrors.push(`Refund ${rzpRefund.id}: ${applyErr.message}`);
            continue;
          }

          if (!existingRefundRow || existingRefundRow.status !== mappedStatus) {
            refundsReconciled++;
          }
          if (applyRes?.revoked_enrollments) {
            refundsRevoked += Number(applyRes.revoked_enrollments || 0);
          }
        }
      }
    }

    // 3. Poll Razorpay Disputes API gracefully & report account-level API limitations transparently
    if (Date.now() - startedMs <= maxRuntimeMs) {
      const dispRes = await fetchGatewayDisputes({
        keyId: config.keyId,
        keySecret: config.keySecret,
        count: 25,
        fetchFn,
        retryDelayMs,
      });

      if (dispRes.ok) {
        disputesApiStatus = "supported";
        for (const d of dispRes.disputes) {
          if (!d?.id || !d?.payment_id) continue;
          const { data: dbPay } = await adminClient
            .from("payments")
            .select("id, order_id, razorpay_mode")
            .eq("razorpay_payment_id", d.payment_id)
            .eq("razorpay_mode", config.mode)
            .maybeSingle();

          // Ignore disputes belonging to other applications or other modes on the same merchant account
          if (!dbPay) continue;
          disputesChecked++;

          const { data: recDisp, error: dispErr } = await adminClient.rpc("record_razorpay_dispute", {
            p_order_id: dbPay.order_id,
            p_payment_id: dbPay.id,
            p_dispute_status: d.status || "under_review",
            p_event_name: `dispute.reconciled.${d.status || "under_review"}`,
            p_raw_payload: {
              id: d.id,
              payment_id: d.payment_id,
              amount: d.amount ?? null,
              status: d.status,
              phase: d.phase ?? null,
              reason_code: d.reason_code ?? null,
            },
            p_razorpay_dispute_id: d.id,
            p_razorpay_payment_id: d.payment_id,
            p_amount_paise: d.amount ? Number(d.amount) : null,
            p_reason_code: d.reason_code ?? null,
            p_phase: d.phase ?? null,
            p_respond_by: d.respond_by ? new Date(Number(d.respond_by) * 1000).toISOString() : null,
            p_gateway_created_at: d.created_at ? new Date(Number(d.created_at) * 1000).toISOString() : null,
          });

          if (dispErr) {
            apiErrorsCount++;
            runErrors.push(`Dispute ${d.id}: ${dispErr.message}`);
          } else if (recDisp?.changed) {
            disputesUpdated++;
          }
        }
      } else if (dispRes.unsupported) {
        disputesApiStatus = "unsupported";
        disputesApiMessage =
          `Razorpay Disputes API unavailable for this account (${dispRes.status}: ${dispRes.message}). Monitor chargebacks directly in Razorpay Dashboard.`;
      } else {
        disputesApiStatus = "error";
        disputesApiMessage = dispRes.message;
        apiErrorsCount++;
        runErrors.push(`Disputes poll error: ${dispRes.message}`);
      }
    }

    const finalStatus = apiErrorsCount > 0 || mismatch > 0 ? "completed_with_errors" : "completed";
    await adminClient.rpc("complete_payment_reconciliation_run", {
      p_run_id: runId,
      p_status: finalStatus,
      p_orders_checked: results.length,
      p_orders_fulfilled: fulfilled,
      p_orders_pending: pending,
      p_orders_failed: failed,
      p_orders_mismatch: mismatch,
      p_refunds_checked: refundsChecked,
      p_refunds_updated: refundsReconciled,
      p_refunds_revoked: refundsRevoked,
      p_disputes_checked: disputesChecked,
      p_disputes_updated: disputesUpdated,
      p_disputes_api_status: disputesApiStatus,
      p_disputes_api_message: disputesApiMessage,
      p_api_errors_count: apiErrorsCount,
      p_error_summary: runErrors.length > 0 ? runErrors.slice(0, 5).join(" | ") : null,
      p_details: {
        trigger_source: triggerSource,
        payments_kill_switch_enabled: Boolean(settings.payments_enabled),
        webhook_mode: "optional",
      },
    });

    return {
      ok: true,
      run_id: runId,
      checked: results.length,
      fulfilled,
      pending,
      failed,
      mismatch,
      refunds_checked: refundsChecked,
      refunds_reconciled: refundsReconciled,
      refunds_revoked: refundsRevoked,
      disputes_checked: disputesChecked,
      disputes_updated: disputesUpdated,
      disputes_api_status: disputesApiStatus,
      disputes_api_message: disputesApiMessage,
      api_errors_count: apiErrorsCount,
      results,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Unhandled reconciliation batch failure";
    await adminClient.rpc("complete_payment_reconciliation_run", {
      p_run_id: runId,
      p_status: "failed",
      p_orders_checked: results.length,
      p_orders_fulfilled: fulfilled,
      p_orders_pending: pending,
      p_orders_failed: failed,
      p_orders_mismatch: mismatch,
      p_refunds_checked: refundsChecked,
      p_refunds_updated: refundsReconciled,
      p_refunds_revoked: refundsRevoked,
      p_disputes_checked: disputesChecked,
      p_disputes_updated: disputesUpdated,
      p_disputes_api_status: disputesApiStatus,
      p_disputes_api_message: disputesApiMessage,
      p_api_errors_count: apiErrorsCount + 1,
      p_error_summary: errMsg,
      p_details: { trigger_source: triggerSource },
    });
    throw err;
  }
}
