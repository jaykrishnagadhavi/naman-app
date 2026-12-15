import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import { checkMemoryRateLimit } from "../_shared/video-tokens.ts";
import { isAllowedTeamOrigin } from "../_shared/team-cors.ts";
import {
  authenticatePaymentCaller,
  buildPaymentCorsHeaders,
  fetchGatewayPayment,
  loadRazorpayRuntimeConfig,
  verifyAndFulfillCapturedOrderPayment,
  VerifyPaymentRequestSchema,
  verifyRazorpayCheckoutSignature,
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

  // Already-initiated payments still verify cleanly even if new-purchase kill switch is toggled off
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
    missingTokenMessage: "Authentication required.",
    invalidSessionMessage: "Session invalid or expired.",
    blockedMessage: "Account unavailable or suspended.",
  });
  if (!callerRes.ok) {
    return callerRes.response;
  }
  const { adminClient, user } = callerRes;

  const rl = checkMemoryRateLimit(`verify-payment:${user.id}`, 20, 60_000);
  if (!rl.allowed) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "RATE_LIMITED",
        message: `Too many verification requests. Retry in ${rl.retryAfterSeconds}s.`,
      }),
      { status: 429, headers: { ...corsHeaders, "Retry-After": String(rl.retryAfterSeconds) } },
    );
  }

  let bodyJson: unknown;
  try {
    bodyJson = await req.json();
  } catch {
    return new Response(
      JSON.stringify({ ok: false, error: "INVALID_JSON", message: "Malformed request payload." }),
      { status: 400, headers: corsHeaders },
    );
  }

  const parsed = VerifyPaymentRequestSchema.safeParse(bodyJson);
  if (!parsed.success) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message || "Invalid payment confirmation fields.",
      }),
      { status: 400, headers: corsHeaders },
    );
  }

  const { order_id, razorpay_order_id, razorpay_payment_id, razorpay_signature } = parsed.data;

  const { data: order, error: orderErr } = await adminClient
    .from("orders")
    .select("*")
    .eq("id", order_id)
    .maybeSingle();

  if (orderErr || !order) {
    return new Response(
      JSON.stringify({ ok: false, error: "ORDER_NOT_FOUND", message: "Order not found." }),
      { status: 404, headers: corsHeaders },
    );
  }

  if (order.user_id !== user.id) {
    return new Response(
      JSON.stringify({ ok: false, error: "FORBIDDEN_ORDER", message: "Order does not belong to current account." }),
      { status: 403, headers: corsHeaders },
    );
  }

  if (order.razorpay_mode !== config.mode) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "MODE_MISMATCH",
        message: "Order belongs to a different payment mode and cannot be verified here.",
      }),
      { status: 409, headers: corsHeaders },
    );
  }

  if (!order.razorpay_order_id || order.razorpay_order_id !== razorpay_order_id) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "ORDER_MISMATCH",
        message: "Razorpay order reference does not match your checkout order.",
      }),
      { status: 400, headers: corsHeaders },
    );
  }

  if (order.status === "refunded") {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "ORDER_REFUNDED",
        message: "This order has already been refunded.",
      }),
      { status: 409, headers: corsHeaders },
    );
  }

  if (order.status === "paid" && order.fulfillment_status === "fulfilled") {
    return new Response(
      JSON.stringify({
        ok: true,
        verified: true,
        already_fulfilled: true,
        order_id: order.id,
        order_amount_paise: order.amount_paise,
        status: "paid",
      }),
      { status: 200, headers: corsHeaders },
    );
  }

  // Constant-time HMAC-SHA256 verification before fetching or granting anything
  const sigValid = await verifyRazorpayCheckoutSignature({
    razorpayOrderId: order.razorpay_order_id,
    razorpayPaymentId: razorpay_payment_id,
    razorpaySignature: razorpay_signature,
    keySecret: config.keySecret,
  });

  if (!sigValid) {
    await adminClient.rpc("write_audit", {
      actor: user.id,
      action: "payment.signature_invalid",
      entity: "orders",
      entity_id: order.id,
      entity_name: "Payment Signature Check",
      diff: { razorpay_order_id, razorpay_payment_id },
    });

    return new Response(
      JSON.stringify({
        ok: false,
        error: "INVALID_SIGNATURE",
        message: "Payment signature verification failed.",
      }),
      { status: 400, headers: corsHeaders },
    );
  }

  // Authoritatively fetch payment status from Razorpay API (never trust callback alone)
  const gatewayRes = await fetchGatewayPayment({
    keyId: config.keyId,
    keySecret: config.keySecret,
    paymentId: razorpay_payment_id,
  });

  if (!gatewayRes.ok) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "GATEWAY_VERIFY_UNAVAILABLE",
        message: "Could not verify payment status with Razorpay yet. Use Check Status if money was debited.",
      }),
      { status: 502, headers: corsHeaders },
    );
  }

  const result = await verifyAndFulfillCapturedOrderPayment({
    adminClient,
    order,
    gatewayPayment: gatewayRes.payment,
    razorpaySignature: razorpay_signature,
    verifiedVia: "callback",
    keyId: config.keyId,
    keySecret: config.keySecret,
  });

  if (!result.ok) {
    return new Response(
      JSON.stringify({
        ok: false,
        pending_capture: result.code === "PAYMENT_PENDING_CAPTURE",
        error: result.code,
        message: result.message,
      }),
      { status: result.status, headers: corsHeaders },
    );
  }

  return new Response(
    JSON.stringify({
      ok: true,
      verified: true,
      order_id: order.id,
      order_amount_paise: result.orderAmountPaise,
      captured_amount_paise: result.capturedAmountPaise,
      gateway_fee_paise: result.gatewayFeePaise,
      status: "paid",
      fulfillment_status: "fulfilled",
      program_id: order.program_id,
      bundle_id: order.bundle_id,
    }),
    { status: 200, headers: corsHeaders },
  );
});
