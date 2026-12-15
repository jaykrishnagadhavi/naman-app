import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import { checkMemoryRateLimit } from "../_shared/video-tokens.ts";
import { isAllowedTeamOrigin } from "../_shared/team-cors.ts";
import {
  authenticatePaymentCaller,
  buildPaymentCorsHeaders,
  createGatewayOrder,
  CreateOrderRequestSchema,
  loadRazorpayRuntimeConfig,
} from "../_shared/razorpay.ts";

const FORBIDDEN_CLIENT_FIELDS = [
  "amount",
  "amount_paise",
  "price_paise",
  "subtotal_paise",
  "discount_paise",
  "gst_paise",
  "currency",
  "user_id",
  "status",
  "razorpay_mode",
];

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

  const runtime = loadRazorpayRuntimeConfig();
  if (!runtime.ok) {
    const status = runtime.code === "PAYMENTS_DISABLED" ? 403 : 503;
    return new Response(
      JSON.stringify({ ok: false, error: runtime.code, message: runtime.message }),
      { status, headers: corsHeaders },
    );
  }
  const { config } = runtime;

  const callerRes = await authenticatePaymentCaller({
    req,
    config,
    corsHeaders,
    requireEmailConfirmed: true,
    missingTokenMessage: "Please sign in to continue checkout.",
    invalidSessionMessage: "Your session has expired. Please sign in again.",
    blockedMessage: "Your account is suspended and cannot initiate purchases.",
  });
  if (!callerRes.ok) {
    return callerRes.response;
  }
  const { adminClient, user, profile } = callerRes;

  const rl = checkMemoryRateLimit(`create-order:${user.id}`, 15, 60_000);
  if (!rl.allowed) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "RATE_LIMITED",
        message: `Too many checkout attempts. Please wait ${rl.retryAfterSeconds} seconds.`,
      }),
      {
        status: 429,
        headers: { ...corsHeaders, "Retry-After": String(rl.retryAfterSeconds) },
      },
    );
  }

  // deno-lint-ignore no-explicit-any
  let rawJson: any;
  try {
    rawJson = await req.json();
  } catch {
    return new Response(
      JSON.stringify({ ok: false, error: "INVALID_JSON", message: "Invalid checkout request body." }),
      { status: 400, headers: corsHeaders },
    );
  }

  if (rawJson && typeof rawJson === "object") {
    for (const forbidden of FORBIDDEN_CLIENT_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(rawJson, forbidden)) {
        return new Response(
          JSON.stringify({
            ok: false,
            error: "CLIENT_FINANCIAL_OVERRIDE_REJECTED",
            message: "Pricing, discounts, and account identity are verified strictly server-side.",
          }),
          { status: 400, headers: corsHeaders },
        );
      }
    }
  }

  const parsed = CreateOrderRequestSchema.safeParse(rawJson);
  if (!parsed.success) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message || "Invalid checkout parameters.",
      }),
      { status: 400, headers: corsHeaders },
    );
  }

  const { item_type, item_id, coupon_code } = parsed.data;
  const headerIdemKey = req.headers.get("x-idempotency-key")?.trim();
  const idempotencyKey = parsed.data.idempotency_key || headerIdemKey || null;

  const { data: settings } = await adminClient
    .from("site_settings")
    .select("payments_enabled, razorpay_mode, gst_enabled, gst_rate_percent")
    .eq("id", true)
    .maybeSingle();

  if (!settings?.payments_enabled) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "PAYMENTS_DISABLED",
        message: "Online payments are temporarily paused by the administrator.",
      }),
      { status: 403, headers: corsHeaders },
    );
  }

  if (settings.razorpay_mode !== config.mode) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "PAYMENT_MODE_MISMATCH",
        message: "Payment gateway mode does not match platform configuration. Contact support.",
      }),
      { status: 503, headers: corsHeaders },
    );
  }

  // Resolve item, eligibility, and snapshot purely from database
  let subtotalPaise = 0;
  let itemTitle = "";
  let itemSnapshot: Record<string, unknown> = {};
  let includedProgramIds: string[] = [];

  if (item_type === "program") {
    const { data: prog } = await adminClient
      .from("programs")
      .select("id, title, slug, type, status, price_paise, enrollment_deadline, max_seats, deleted_at")
      .eq("id", item_id)
      .is("deleted_at", null)
      .maybeSingle();

    if (!prog || !["published", "live"].includes(prog.status)) {
      return new Response(
        JSON.stringify({ ok: false, error: "PROGRAM_UNAVAILABLE", message: "Program is unavailable for enrollment." }),
        { status: 404, headers: corsHeaders },
      );
    }

    if (prog.enrollment_deadline && new Date(prog.enrollment_deadline).getTime() < Date.now()) {
      return new Response(
        JSON.stringify({ ok: false, error: "DEADLINE_PASSED", message: "Enrollment deadline for this cohort has passed." }),
        { status: 409, headers: corsHeaders },
      );
    }

    if (!prog.price_paise || prog.price_paise <= 0) {
      return new Response(
        JSON.stringify({
          ok: false,
          error: "FREE_PROGRAM",
          message: "This program is free. Please use instant free enrollment.",
        }),
        { status: 400, headers: corsHeaders },
      );
    }

    const { data: existingEnr } = await adminClient
      .from("enrollments")
      .select("id, status, access_until")
      .eq("user_id", user.id)
      .eq("program_id", prog.id)
      .maybeSingle();

    if (
      existingEnr?.status === "active" &&
      (!existingEnr.access_until || new Date(existingEnr.access_until).getTime() > Date.now())
    ) {
      return new Response(
        JSON.stringify({ ok: false, error: "ALREADY_ENROLLED", message: "You are already enrolled in this program." }),
        { status: 409, headers: corsHeaders },
      );
    }

    if (existingEnr?.status === "revoked") {
      return new Response(
        JSON.stringify({
          ok: false,
          error: "ACCESS_REVOKED",
          message: "Your enrollment for this program was revoked by an administrator.",
        }),
        { status: 403, headers: corsHeaders },
      );
    }

    if (prog.max_seats !== null) {
      const { count } = await adminClient
        .from("enrollments")
        .select("*", { count: "exact", head: true })
        .eq("program_id", prog.id)
        .eq("status", "active");
      if ((count ?? 0) >= prog.max_seats) {
        return new Response(
          JSON.stringify({ ok: false, error: "COHORT_FULL", message: "Cohort capacity has been reached." }),
          { status: 409, headers: corsHeaders },
        );
      }
    }

    subtotalPaise = prog.price_paise;
    itemTitle = prog.title;
    includedProgramIds = [prog.id];
    itemSnapshot = {
      type: "program",
      id: prog.id,
      slug: prog.slug,
      title: prog.title,
      price_paise: prog.price_paise,
    };
  } else {
    const { data: bundle } = await adminClient
      .from("bundles")
      .select("id, title, slug, price_paise, is_published, status")
      .eq("id", item_id)
      .maybeSingle();

    if (!bundle || !bundle.is_published || bundle.status === "draft") {
      return new Response(
        JSON.stringify({ ok: false, error: "BUNDLE_UNAVAILABLE", message: "Bundle is not currently available." }),
        { status: 404, headers: corsHeaders },
      );
    }

    if (!bundle.price_paise || bundle.price_paise <= 0) {
      return new Response(
        JSON.stringify({ ok: false, error: "INVALID_BUNDLE_PRICE", message: "Bundle price is invalid for checkout." }),
        { status: 400, headers: corsHeaders },
      );
    }

    const { data: bundleItems } = await adminClient
      .from("bundle_items")
      .select("program_id, programs(id, title, slug, status, deleted_at)")
      .eq("bundle_id", bundle.id);

    // deno-lint-ignore no-explicit-any
    const validItems = (bundleItems || []).filter((bi: any) => bi.programs && !bi.programs.deleted_at);
    if (validItems.length === 0) {
      return new Response(
        JSON.stringify({ ok: false, error: "EMPTY_BUNDLE", message: "Bundle has no active courses." }),
        { status: 400, headers: corsHeaders },
      );
    }

    // deno-lint-ignore no-explicit-any
    includedProgramIds = validItems.map((bi: any) => bi.program_id as string);

    const { data: existingBundleEnrs } = await adminClient
      .from("enrollments")
      .select("program_id, status, access_until")
      .eq("user_id", user.id)
      .in("program_id", includedProgramIds);

    const activeCount = (existingBundleEnrs || []).filter(
      (e: { status: string; access_until: string | null }) =>
        e.status === "active" && (!e.access_until || new Date(e.access_until).getTime() > Date.now()),
    ).length;

    if (activeCount >= includedProgramIds.length) {
      return new Response(
        JSON.stringify({
          ok: false,
          error: "ALREADY_ENROLLED",
          message: "You are already enrolled in every course included in this bundle.",
        }),
        { status: 409, headers: corsHeaders },
      );
    }

    subtotalPaise = bundle.price_paise;
    itemTitle = bundle.title;
    itemSnapshot = {
      type: "bundle",
      id: bundle.id,
      slug: bundle.slug,
      title: bundle.title,
      price_paise: bundle.price_paise,
      // deno-lint-ignore no-explicit-any
      items: validItems.map((bi: any) => ({
        program_id: bi.program_id,
        title: bi.programs.title,
        slug: bi.programs.slug,
      })),
    };
  }

  // Validate coupon server-side if submitted
  let couponId: string | null = null;
  let discountPaise = 0;
  let gstPaise = 0;
  const gstRatePercent = settings.gst_enabled ? Number(settings.gst_rate_percent || 0) : 0;
  let payablePaise = subtotalPaise;

  const cleanCoupon = coupon_code?.trim();
  if (cleanCoupon) {
    const { data: couponRes, error: couponErr } = await adminClient.rpc("validate_coupon", {
      p_code: cleanCoupon,
      p_program_id: item_type === "program" ? item_id : null,
      p_user_id: user.id,
      p_bundle_id: item_type === "bundle" ? item_id : null,
    });

    if (couponErr || !couponRes?.valid) {
      return new Response(
        JSON.stringify({
          ok: false,
          error: couponRes?.error_code || "COUPON_INVALID",
          message: couponRes?.message || couponErr?.message || "Invalid coupon code.",
        }),
        { status: 400, headers: corsHeaders },
      );
    }

    couponId = couponRes.coupon_id as string;
    discountPaise = Number(couponRes.discount_paise || 0);
    gstPaise = Number(couponRes.gst_paise || 0);
    payablePaise = Number(couponRes.payable_paise ?? (Math.max(0, subtotalPaise - discountPaise) + gstPaise));
  } else {
    gstPaise =
      settings.gst_enabled && subtotalPaise > 0 && gstRatePercent > 0
        ? Math.round((subtotalPaise * gstRatePercent) / 100)
        : 0;
    payablePaise = subtotalPaise + gstPaise;
  }

  const taxablePaise = Math.max(0, subtotalPaise - discountPaise);
  itemSnapshot = {
    ...itemSnapshot,
    currency: "INR",
    subtotal_paise: subtotalPaise,
    discount_paise: discountPaise,
    taxable_paise: taxablePaise,
    gst_paise: gstPaise,
    gst_rate_percent: gstRatePercent,
    payable_paise: payablePaise,
    coupon_code: cleanCoupon ? cleanCoupon.toUpperCase() : null,
    snapshot_created_at: new Date().toISOString(),
  };

  // Check idempotency key OR recent identical unpaid open order (dedupes rapid double clicks / retries)
  if (idempotencyKey) {
    const { data: existingIdemOrder } = await adminClient
      .from("orders")
      .select("*")
      .eq("user_id", user.id)
      .eq("idempotency_key", idempotencyKey)
      .maybeSingle();

    if (existingIdemOrder) {
      if (existingIdemOrder.status === "paid") {
        return new Response(
          JSON.stringify({
            ok: true,
            already_paid: true,
            enrolled: true,
            order_id: existingIdemOrder.id,
          }),
          { status: 200, headers: corsHeaders },
        );
      }

      if (
        existingIdemOrder.status === "created" &&
        existingIdemOrder.razorpay_order_id &&
        existingIdemOrder.razorpay_mode === config.mode &&
        existingIdemOrder.subtotal_paise === subtotalPaise &&
        existingIdemOrder.discount_paise === discountPaise &&
        existingIdemOrder.gst_paise === gstPaise &&
        Number(existingIdemOrder.gst_rate_percent || 0) === gstRatePercent &&
        existingIdemOrder.amount_paise === payablePaise
      ) {
        return new Response(
          JSON.stringify({
            ok: true,
            reused: true,
            free_via_coupon: false,
            order_id: existingIdemOrder.id,
            razorpay_order_id: existingIdemOrder.razorpay_order_id,
            key_id: config.keyId,
            razorpay_mode: config.mode,
            amount_paise: existingIdemOrder.amount_paise,
            subtotal_paise: existingIdemOrder.subtotal_paise,
            discount_paise: existingIdemOrder.discount_paise,
            gst_paise: existingIdemOrder.gst_paise,
            gst_rate_percent: Number(existingIdemOrder.gst_rate_percent || 0),
            currency: "INR",
            item_type,
            item_title: itemTitle,
            prefill: {
              name: profile.full_name || "",
              email: profile.email || user.email || "",
            },
          }),
          { status: 200, headers: corsHeaders },
        );
      }
    }
  }

  if (payablePaise > 0) {
    const thirtyMinsAgo = new Date(Date.now() - 30 * 60_000).toISOString();
    let openQuery = adminClient
      .from("orders")
      .select("*")
      .eq("user_id", user.id)
      .eq("status", "created")
      .eq("razorpay_mode", config.mode)
      .eq("subtotal_paise", subtotalPaise)
      .eq("discount_paise", discountPaise)
      .eq("gst_paise", gstPaise)
      .eq("gst_rate_percent", gstRatePercent)
      .eq("amount_paise", payablePaise)
      .not("razorpay_order_id", "is", null)
      .gte("created_at", thirtyMinsAgo)
      .order("created_at", { ascending: false })
      .limit(1);

    openQuery =
      item_type === "program"
        ? openQuery.eq("program_id", item_id)
        : openQuery.eq("bundle_id", item_id);

    openQuery = couponId ? openQuery.eq("coupon_id", couponId) : openQuery.is("coupon_id", null);

    const { data: openOrders } = await openQuery;
    const reusable = openOrders?.[0];
    if (reusable) {
      return new Response(
        JSON.stringify({
          ok: true,
          reused: true,
          free_via_coupon: false,
          order_id: reusable.id,
          razorpay_order_id: reusable.razorpay_order_id,
          key_id: config.keyId,
          razorpay_mode: config.mode,
          amount_paise: reusable.amount_paise,
          subtotal_paise: reusable.subtotal_paise,
          discount_paise: reusable.discount_paise,
          gst_paise: reusable.gst_paise,
          gst_rate_percent: Number(reusable.gst_rate_percent || 0),
          currency: "INR",
          item_type,
          item_title: itemTitle,
          prefill: {
            name: profile.full_name || "",
            email: profile.email || user.email || "",
          },
        }),
        { status: 200, headers: corsHeaders },
      );
    }
  }

  const orderId = crypto.randomUUID();
  const receipt = `abc_${orderId.replace(/-/g, "").slice(0, 24)}`;
  const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();

  const { data: createdOrder, error: insertOrderErr } = await adminClient
    .from("orders")
    .insert({
      id: orderId,
      user_id: user.id,
      program_id: item_type === "program" ? item_id : null,
      bundle_id: item_type === "bundle" ? item_id : null,
      subtotal_paise: subtotalPaise,
      discount_paise: discountPaise,
      gst_paise: gstPaise,
      gst_rate_percent: gstRatePercent,
      amount_paise: payablePaise,
      currency: "INR",
      coupon_id: couponId,
      item_snapshot: itemSnapshot,
      receipt,
      idempotency_key: idempotencyKey,
      razorpay_mode: config.mode,
      status: "created",
      fulfillment_status: "pending",
      reconciliation_status: payablePaise === 0 ? "not_required" : "pending",
      expires_at: expiresAt,
    })
    .select("*")
    .single();

  if (insertOrderErr || !createdOrder) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "ORDER_CREATE_FAILED",
        message: "Unable to initialize checkout order.",
      }),
      { status: 500, headers: corsHeaders },
    );
  }

  // Zero-value order (100% coupon discount): fulfill atomically without creating ₹0 Razorpay order
  if (payablePaise === 0) {
    const { error: grantErr } = await adminClient.rpc("grant_enrollment", {
      p_order_id: createdOrder.id,
      p_razorpay_payment_id: null,
      p_razorpay_signature: null,
      p_amount_paise: 0,
      p_method: "coupon_free",
      p_raw_payload: { verified_via: "free_coupon" },
    });

    if (grantErr) {
      await adminClient
        .from("orders")
        .update({
          status: "failed",
          fulfillment_status: "failed",
          failure_reason: grantErr.message || "Zero-cost coupon fulfillment failed",
        })
        .eq("id", createdOrder.id);

      return new Response(
        JSON.stringify({
          ok: false,
          error: "FREE_COUPON_ENROLL_FAILED",
          message: grantErr.message || "Unable to complete 100% discounted enrollment.",
        }),
        { status: 400, headers: corsHeaders },
      );
    }

    return new Response(
      JSON.stringify({
        ok: true,
        free_via_coupon: true,
        enrolled: true,
        order_id: createdOrder.id,
        amount_paise: 0,
        subtotal_paise: subtotalPaise,
        discount_paise: discountPaise,
        gst_paise: 0,
        gst_rate_percent: gstRatePercent,
        currency: "INR",
        item_type,
        item_title: itemTitle,
      }),
      { status: 200, headers: corsHeaders },
    );
  }

  // Create Razorpay gateway order
  const gatewayRes = await createGatewayOrder({
    keyId: config.keyId,
    keySecret: config.keySecret,
    amountPaise: payablePaise,
    receipt,
    notes: {
      internal_order_id: createdOrder.id,
      item_type,
      item_id,
      user_id: user.id,
      mode: config.mode,
    },
  });

  if (!gatewayRes.ok) {
    await adminClient
      .from("orders")
      .update({
        status: "failed",
        fulfillment_status: "failed",
        failure_reason: gatewayRes.message,
      })
      .eq("id", createdOrder.id);

    return new Response(
      JSON.stringify({
        ok: false,
        error: "GATEWAY_ORDER_FAILED",
        message: "Could not reach Razorpay checkout. Please try again shortly.",
      }),
      { status: 502, headers: corsHeaders },
    );
  }

  const { error: updateErr } = await adminClient
    .from("orders")
    .update({ razorpay_order_id: gatewayRes.order.id })
    .eq("id", createdOrder.id);

  if (updateErr) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "ORDER_BIND_FAILED",
        message: "Unable to link Razorpay order reference.",
      }),
      { status: 500, headers: corsHeaders },
    );
  }

  return new Response(
    JSON.stringify({
      ok: true,
      free_via_coupon: false,
      order_id: createdOrder.id,
      razorpay_order_id: gatewayRes.order.id,
      key_id: config.keyId,
      razorpay_mode: config.mode,
      amount_paise: payablePaise,
      subtotal_paise: subtotalPaise,
      discount_paise: discountPaise,
      gst_paise: gstPaise,
      gst_rate_percent: gstRatePercent,
      currency: "INR",
      item_type,
      item_title: itemTitle,
      prefill: {
        name: profile.full_name || "",
        email: profile.email || user.email || "",
      },
    }),
    { status: 200, headers: corsHeaders },
  );
});
