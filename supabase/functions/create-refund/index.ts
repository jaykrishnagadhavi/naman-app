import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import { checkMemoryRateLimit } from "../_shared/video-tokens.ts";
import { isAllowedTeamOrigin } from "../_shared/team-cors.ts";
import {
  authenticatePaymentCaller,
  buildPaymentCorsHeaders,
  createGatewayRefund,
  CreateRefundRequestSchema,
  loadRazorpayRuntimeConfig,
} from "../_shared/razorpay.ts";

serve(async (req: Request) => {
  const origin = req.headers.get("Origin");
  const rootDomain = Deno.env.get("ROOT_DOMAIN") ?? "abrainoconscious.com";
  const corsHeaders = buildPaymentCorsHeaders(origin, rootDomain);

  if (!isAllowedTeamOrigin(origin, rootDomain)) {
    return new Response(
      JSON.stringify({ ok: false, error: "FORBIDDEN_ORIGIN", message: "Origin not permitted." }),
      { status: 403, headers: corsHeaders },
    );
  }

  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return new Response(
      JSON.stringify({ ok: false, error: "METHOD_NOT_ALLOWED", message: "Method not allowed." }),
      { status: 405, headers: corsHeaders },
    );
  }

  // Refunds remain permitted for previously paid orders even when new purchases are paused
  const runtime = loadRazorpayRuntimeConfig(undefined, { requirePaymentsEnabled: false });
  if (!runtime.ok) {
    return new Response(
      JSON.stringify({ ok: false, error: runtime.code, message: runtime.message }),
      { status: 503, headers: corsHeaders },
    );
  }
  const { config } = runtime;

  const callerRes = await authenticatePaymentCaller({
    req,
    config,
    corsHeaders,
    requireAdmin: true,
    missingTokenMessage: "Administrator authentication required.",
    invalidSessionMessage: "Invalid or expired session.",
    blockedMessage: "Only active administrators may issue payment refunds.",
    forbiddenMessage: "Only active administrators may issue payment refunds.",
  });
  if (!callerRes.ok) {
    return callerRes.response;
  }
  const { adminClient, user: caller } = callerRes;

  const rl = checkMemoryRateLimit(`create-refund:${caller.id}`, 8, 60_000);
  if (!rl.allowed) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "RATE_LIMITED",
        message: `Too many refund requests. Retry in ${rl.retryAfterSeconds}s.`,
      }),
      { status: 429, headers: { ...corsHeaders, "Retry-After": String(rl.retryAfterSeconds) } },
    );
  }

  let bodyJson: unknown;
  try {
    bodyJson = await req.json();
  } catch {
    return new Response(
      JSON.stringify({ ok: false, error: "INVALID_JSON", message: "Malformed refund request." }),
      { status: 400, headers: corsHeaders },
    );
  }

  const parsed = CreateRefundRequestSchema.safeParse(bodyJson);
  if (!parsed.success) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message || "Invalid refund parameters.",
      }),
      { status: 400, headers: corsHeaders },
    );
  }

  const { order_id, payment_id, amount_paise, reason } = parsed.data;
  const headerIdem = req.headers.get("x-idempotency-key")?.trim();
  const idempotencyKey =
    parsed.data.idempotency_key || headerIdem || `refund:${order_id}:${crypto.randomUUID()}`;

  const { data: settings } = await adminClient
    .from("site_settings")
    .select("razorpay_mode")
    .eq("id", true)
    .maybeSingle();

  if (!settings || settings.razorpay_mode !== config.mode) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "PAYMENT_MODE_MISMATCH",
        message: "Payment gateway mode does not match platform configuration.",
      }),
      { status: 503, headers: corsHeaders },
    );
  }

  // Dedupe exact repeated idempotency_key
  const { data: dupRefund } = await adminClient
    .from("payment_refunds")
    .select("*")
    .eq("idempotency_key", idempotencyKey)
    .maybeSingle();

  if (dupRefund) {
    return new Response(
      JSON.stringify({ ok: true, duplicate: true, refund: dupRefund }),
      { status: 200, headers: corsHeaders },
    );
  }

  const { data: order } = await adminClient
    .from("orders")
    .select("*")
    .eq("id", order_id)
    .maybeSingle();

  if (!order) {
    return new Response(
      JSON.stringify({ ok: false, error: "ORDER_NOT_FOUND", message: "Order not found." }),
      { status: 404, headers: corsHeaders },
    );
  }

  if (order.razorpay_mode !== config.mode) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "MODE_MISMATCH",
        message: `Order was recorded in '${order.razorpay_mode}' mode; current mode is '${config.mode}'.`,
      }),
      { status: 409, headers: corsHeaders },
    );
  }

  if (order.status === "refunded" || order.refund_status === "full") {
    return new Response(
      JSON.stringify({ ok: false, error: "ALREADY_REFUNDED", message: "Order is already fully refunded." }),
      { status: 409, headers: corsHeaders },
    );
  }

  let payQuery = adminClient
    .from("payments")
    .select("*")
    .eq("order_id", order.id)
    .in("status", ["captured", "partially_refunded"])
    .order("captured_at", { ascending: false })
    .limit(1);

  if (payment_id) {
    payQuery = payQuery.eq("id", payment_id);
  }

  const { data: payments } = await payQuery;
  const targetPayment = payments?.[0];
  if (!targetPayment || !targetPayment.razorpay_payment_id) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "NO_CAPTURED_PAYMENT",
        message: "No refundable Razorpay payment exists for this order.",
      }),
      { status: 400, headers: corsHeaders },
    );
  }

  const { data: activeRefunds } = await adminClient
    .from("payment_refunds")
    .select("amount_paise, status")
    .eq("payment_id", targetPayment.id)
    .in("status", ["pending", "processed"]);

  const reservedPaise = (activeRefunds || []).reduce(
    (sum: number, row: { amount_paise: number }) => sum + Number(row.amount_paise || 0),
    0,
  );
  const remainingPaise = Math.max(0, Number(targetPayment.amount_paise) - reservedPaise);

  if (remainingPaise <= 0 || amount_paise > remainingPaise) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "REFUND_EXCEEDS_REMAINING",
        message: `Maximum refundable amount remaining is ₹${(remainingPaise / 100).toFixed(2)}.`,
      }),
      { status: 400, headers: corsHeaders },
    );
  }

  const refundType = reservedPaise === 0 && amount_paise === targetPayment.amount_paise
    ? "full"
    : reservedPaise + amount_paise >= targetPayment.amount_paise
      ? "full"
      : "partial";

  const gatewayRes = await createGatewayRefund({
    keyId: config.keyId,
    keySecret: config.keySecret,
    paymentId: targetPayment.razorpay_payment_id,
    amountPaise: amount_paise,
    idempotencyKey,
    notes: {
      internal_order_id: order.id,
      initiated_by: caller.id,
      refund_type: refundType,
    },
  });

  if (!gatewayRes.ok) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "GATEWAY_REFUND_FAILED",
        message: gatewayRes.message,
      }),
      { status: 502, headers: corsHeaders },
    );
  }

  const mappedStatus =
    gatewayRes.refund.status === "processed"
      ? "processed"
      : gatewayRes.refund.status === "failed"
        ? "failed"
        : "pending";

  const { data: applyRes, error: applyErr } = await adminClient.rpc("apply_razorpay_refund", {
    p_order_id: order.id,
    p_payment_id: targetPayment.id,
    p_razorpay_refund_id: gatewayRes.refund.id,
    p_idempotency_key: idempotencyKey,
    p_amount_paise: amount_paise,
    p_refund_type: refundType,
    p_reason: reason,
    p_status: mappedStatus,
    p_initiated_by: caller.id,
    p_raw_payload: {
      id: gatewayRes.refund.id,
      payment_id: gatewayRes.refund.payment_id,
      amount: gatewayRes.refund.amount,
      status: gatewayRes.refund.status,
      speed_processed: gatewayRes.refund.speed_processed ?? null,
    },
    p_failure_reason: null,
  });

  if (applyErr) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "REFUND_LEDGER_ERROR",
        message: applyErr.message || "Refund sent to gateway, failed recording ledger state.",
      }),
      { status: 500, headers: corsHeaders },
    );
  }

  return new Response(
    JSON.stringify({
      ok: true,
      ...applyRes,
    }),
    { status: 200, headers: corsHeaders },
  );
});
