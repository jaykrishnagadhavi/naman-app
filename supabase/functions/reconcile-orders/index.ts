import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import { checkMemoryRateLimit } from "../_shared/video-tokens.ts";
import { isAllowedTeamOrigin } from "../_shared/team-cors.ts";
import {
  authenticatePaymentCaller,
  buildPaymentCorsHeaders,
  loadRazorpayRuntimeConfig,
  ReconcileOrdersRequestSchema,
  reconcileSingleOrder,
  runPaymentReconciliationBatch,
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

  // Recovery & status reconciliation remain available even when new checkouts are paused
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
    invalidSessionMessage: "Session invalid.",
    blockedMessage: "Account is unavailable.",
  });
  if (!callerRes.ok) {
    return callerRes.response;
  }
  const { adminClient, user: caller, profile } = callerRes;

  const rl = checkMemoryRateLimit(`reconcile-orders:${caller.id}`, 10, 60_000);
  if (!rl.allowed) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "RATE_LIMITED",
        message: `Please wait ${rl.retryAfterSeconds}s before checking payment status again.`,
      }),
      { status: 429, headers: { ...corsHeaders, "Retry-After": String(rl.retryAfterSeconds) } },
    );
  }

  const isAdmin = profile.role === "admin" && !profile.must_change_password;

  let bodyJson: unknown = {};
  try {
    const raw = await req.text();
    if (raw.trim()) bodyJson = JSON.parse(raw);
  } catch {
    return new Response(
      JSON.stringify({ ok: false, error: "INVALID_JSON", message: "Invalid JSON payload." }),
      { status: 400, headers: corsHeaders },
    );
  }

  const parsed = ReconcileOrdersRequestSchema.safeParse(bodyJson);
  if (!parsed.success) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message || "Invalid reconciliation request.",
      }),
      { status: 400, headers: corsHeaders },
    );
  }

  const { order_id, limit = 15 } = parsed.data;
  if (!isAdmin && !order_id) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "FORBIDDEN",
        message: "Specify your order_id to check payment status.",
      }),
      { status: 403, headers: corsHeaders },
    );
  }

  // Admin batch reconciliation uses the full scheduled coordinator (orders + refunds + disputes + health log)
  if (isAdmin && !order_id) {
    try {
      const batch = await runPaymentReconciliationBatch({
        adminClient,
        config,
        triggerSource: "manual",
        triggeredBy: caller.id,
        limit,
        ignoreBackoff: true,
      });

      if (batch.reason === "PAYMENT_MODE_MISMATCH") {
        return new Response(
          JSON.stringify({
            ok: false,
            error: "PAYMENT_MODE_MISMATCH",
            message: batch.disputes_api_message || "Platform Razorpay mode does not match Edge Function mode.",
          }),
          { status: 503, headers: corsHeaders },
        );
      }

      return new Response(JSON.stringify({ ...batch, mode: "batch" }), { status: 200, headers: corsHeaders });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Manual batch reconciliation failed.";
      return new Response(
        JSON.stringify({ ok: false, error: "RECONCILIATION_FAILED", message }),
        { status: 500, headers: corsHeaders },
      );
    }
  }

  // Enforce strict test/live mode match for single-order checks too
  const { data: settings } = await adminClient
    .from("site_settings")
    .select("razorpay_mode")
    .eq("id", true)
    .maybeSingle();

  if (settings?.razorpay_mode && settings.razorpay_mode !== config.mode) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "PAYMENT_MODE_MISMATCH",
        message: "Payment gateway mode mismatch between server and database settings.",
      }),
      { status: 503, headers: corsHeaders },
    );
  }

  let ordersQuery = adminClient
    .from("orders")
    .select("*")
    .eq("razorpay_mode", config.mode)
    .not("razorpay_order_id", "is", null)
    .eq("id", order_id!)
    .limit(1);

  const { data: orders, error: fetchErr } = await ordersQuery;
  if (fetchErr) {
    return new Response(
      JSON.stringify({ ok: false, error: "QUERY_FAILED", message: "Failed to load order for reconciliation." }),
      { status: 500, headers: corsHeaders },
    );
  }

  if (!orders || orders.length === 0) {
    return new Response(
      JSON.stringify({ ok: false, error: "ORDER_NOT_FOUND", message: "Matching order not found in active mode." }),
      { status: 404, headers: corsHeaders },
    );
  }

  if (!isAdmin && orders[0].user_id !== caller.id) {
    return new Response(
      JSON.stringify({ ok: false, error: "FORBIDDEN", message: "Order does not belong to you." }),
      { status: 403, headers: corsHeaders },
    );
  }

  const singleResult = await reconcileSingleOrder({
    adminClient,
    order: orders[0],
    config,
    verifiedVia: "reconcile",
  });

  return new Response(
    JSON.stringify({
      ok: true,
      checked: 1,
      refunds_reconciled: 0,
      results: [singleResult],
    }),
    { status: 200, headers: corsHeaders },
  );
});
