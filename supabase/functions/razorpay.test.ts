// Comprehensive Deno unit tests for Razorpay security helpers & webhook/fulfillment flows.
import { assertEquals } from "@std/assert";
import {
  authenticatePaymentCaller,
  computeNextReconciliationAt,
  CreateOrderRequestSchema,
  CreateRefundRequestSchema,
  extractBearerJwt,
  fetchGatewayDisputes,
  fetchGatewayPaymentRefunds,
  fetchRazorpayJson,
  findCapturedPaymentAttempt,
  findRefundedOrReversedAttempt,
  fulfillOrderWithGatewayPayment,
  handleRazorpayWebhook,
  hmacSha256Hex,
  inferModeFromKeyId,
  loadRazorpayRuntimeConfig,
  reconcileSingleOrder,
  runPaymentReconciliationBatch,
  sanitizeGatewayPaymentForStorage,
  timingSafeEqualHex,
  validateCapturedGatewayPayment,
  verifyAndFulfillCapturedOrderPayment,
  VerifyPaymentRequestSchema,
  verifyRazorpayCheckoutSignature,
  verifyRazorpayWebhookSignature,
  verifyScheduledCronSecret,
} from "./_shared/razorpay.ts";

const TEST_SECRET = "test_key_secret_for_hmac_verification_only_1234";
const TEST_WEBHOOK_SECRET = "test_webhook_secret_distinct_from_api_secret_5678";
const ORDER_UUID = "11111111-1111-1111-1111-111111111111";
const PAY_UUID = "22222222-2222-2222-2222-222222222222";
const PROG_UUID = "c1111111-1111-1111-1111-111111111111";

Deno.test("Razorpay Config: Enforces independent PAYMENTS_ENABLED & mode prefix matching", () => {
  const baseEnv = {
    PAYMENTS_ENABLED: "false",
    RAZORPAY_MODE: "test",
    RAZORPAY_KEY_ID: "rzp_test_1234567890",
    RAZORPAY_KEY_SECRET: TEST_SECRET,
    RAZORPAY_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    SUPABASE_URL: "http://127.0.0.1:54321",
    SUPABASE_ANON_KEY: "anon",
    SUPABASE_SERVICE_ROLE_KEY: "service",
  };

  const disabled = loadRazorpayRuntimeConfig((k) => baseEnv[k as keyof typeof baseEnv]);
  assertEquals(disabled.ok, false);
  if (!disabled.ok) assertEquals(disabled.code, "PAYMENTS_DISABLED");

  const mismatched = loadRazorpayRuntimeConfig((k) =>
    ({ ...baseEnv, PAYMENTS_ENABLED: "true", RAZORPAY_KEY_ID: "rzp_live_1234567890" })[
      k as keyof typeof baseEnv
    ]
  );
  assertEquals(mismatched.ok, false);
  if (!mismatched.ok) assertEquals(mismatched.code, "MODE_KEY_MISMATCH");

  const valid = loadRazorpayRuntimeConfig((k) =>
    ({ ...baseEnv, PAYMENTS_ENABLED: "true" })[k as keyof typeof baseEnv]
  );
  assertEquals(valid.ok, true);
  assertEquals(inferModeFromKeyId("rzp_test_ABC123"), "test");
  assertEquals(inferModeFromKeyId("rzp_live_ABC123"), "live");
  assertEquals(inferModeFromKeyId("invalid_key"), null);
});

Deno.test("Razorpay HMAC-SHA256 & Constant-Time Comparison: Accepts authentic & rejects forged signatures", async () => {
  const orderId = "order_Test12345678";
  const paymentId = "pay_Test87654321";
  const sig = await hmacSha256Hex(TEST_SECRET, `${orderId}|${paymentId}`);

  assertEquals(
    await verifyRazorpayCheckoutSignature({
      razorpayOrderId: orderId,
      razorpayPaymentId: paymentId,
      razorpaySignature: sig,
      keySecret: TEST_SECRET,
    }),
    true,
  );

  // Tampered single hex character
  const flipped = (sig[0] === "a" ? "b" : "a") + sig.slice(1);
  assertEquals(
    await verifyRazorpayCheckoutSignature({
      razorpayOrderId: orderId,
      razorpayPaymentId: paymentId,
      razorpaySignature: flipped,
      keySecret: TEST_SECRET,
    }),
    false,
  );

  // Wrong secret
  assertEquals(
    await verifyRazorpayCheckoutSignature({
      razorpayOrderId: orderId,
      razorpayPaymentId: paymentId,
      razorpaySignature: sig,
      keySecret: "wrong_secret_000000",
    }),
    false,
  );

  // Malformed hex rejected safely without exception
  assertEquals(timingSafeEqualHex(sig, "not-valid-hex"), false);
});

Deno.test("Razorpay Webhook Signature: Uses separate webhook secret over exact raw body", async () => {
  const rawBody = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: "pay_1" } } } });
  const webhookSig = await hmacSha256Hex(TEST_WEBHOOK_SECRET, rawBody);
  const apiKeySig = await hmacSha256Hex(TEST_SECRET, rawBody);

  assertEquals(
    await verifyRazorpayWebhookSignature({
      rawBody,
      signatureHeader: webhookSig,
      webhookSecret: TEST_WEBHOOK_SECRET,
    }),
    true,
  );

  // Key secret signature MUST NOT validate webhook
  assertEquals(
    await verifyRazorpayWebhookSignature({
      rawBody,
      signatureHeader: apiKeySig,
      webhookSecret: TEST_WEBHOOK_SECRET,
    }),
    false,
  );

  // Re-formatted JSON invalidates signature
  assertEquals(
    await verifyRazorpayWebhookSignature({
      rawBody: rawBody.replace(":", ": "),
      signatureHeader: webhookSig,
      webhookSecret: TEST_WEBHOOK_SECRET,
    }),
    false,
  );
});

Deno.test("Gateway Payment Verification: Rejects uncaptured authorized, wrong amount, wrong currency, wrong order, and refunded payments", () => {
  const basePayment = {
    id: "pay_Abc123456",
    order_id: "order_Xyz123456",
    amount: 299900,
    currency: "INR",
    status: "captured",
    amount_refunded: 0,
  };

  assertEquals(
    validateCapturedGatewayPayment({
      gatewayPayment: basePayment,
      expectedRazorpayOrderId: "order_Xyz123456",
      expectedAmountPaise: 299900,
    }).ok,
    true,
  );

  const authOnly = validateCapturedGatewayPayment({
    gatewayPayment: { ...basePayment, status: "authorized" },
    expectedRazorpayOrderId: "order_Xyz123456",
    expectedAmountPaise: 299900,
  });
  assertEquals(authOnly.ok, false);
  if (!authOnly.ok) assertEquals(authOnly.code, "PAYMENT_PENDING_CAPTURE");

  const wrongAmount = validateCapturedGatewayPayment({
    gatewayPayment: { ...basePayment, amount: 100 },
    expectedRazorpayOrderId: "order_Xyz123456",
    expectedAmountPaise: 299900,
  });
  assertEquals(wrongAmount.ok, false);
  if (!wrongAmount.ok) assertEquals(wrongAmount.code, "AMOUNT_MISMATCH");

  const wrongCurrency = validateCapturedGatewayPayment({
    gatewayPayment: { ...basePayment, currency: "USD" },
    expectedRazorpayOrderId: "order_Xyz123456",
    expectedAmountPaise: 299900,
  });
  assertEquals(wrongCurrency.ok, false);
  if (!wrongCurrency.ok) assertEquals(wrongCurrency.code, "CURRENCY_MISMATCH");

  const wrongOrder = validateCapturedGatewayPayment({
    gatewayPayment: { ...basePayment, order_id: "order_Other999" },
    expectedRazorpayOrderId: "order_Xyz123456",
    expectedAmountPaise: 299900,
  });
  assertEquals(wrongOrder.ok, false);
  if (!wrongOrder.ok) assertEquals(wrongOrder.code, "ORDER_MISMATCH");

  const refunded = validateCapturedGatewayPayment({
    gatewayPayment: { ...basePayment, amount_refunded: 299900 },
    expectedRazorpayOrderId: "order_Xyz123456",
    expectedAmountPaise: 299900,
  });
  assertEquals(refunded.ok, false);
  if (!refunded.ok) assertEquals(refunded.code, "PAYMENT_REFUNDED");
});

Deno.test("Request Schemas & Sanitization: Rejects extra financial fields & strips sensitive payment details", () => {
  const goodOrder = CreateOrderRequestSchema.safeParse({
    item_type: "program",
    item_id: PROG_UUID,
    coupon_code: "SAVE20",
  });
  assertEquals(goodOrder.success, true);

  const injectedPrice = CreateOrderRequestSchema.safeParse({
    item_type: "program",
    item_id: PROG_UUID,
    amount_paise: 100,
  });
  assertEquals(injectedPrice.success, false);

  const badVerify = VerifyPaymentRequestSchema.safeParse({
    order_id: ORDER_UUID,
    razorpay_order_id: "forged",
    razorpay_payment_id: "pay_Valid12345",
    razorpay_signature: "a".repeat(64),
  });
  assertEquals(badVerify.success, false);

  const unconfirmedRefund = CreateRefundRequestSchema.safeParse({
    order_id: ORDER_UUID,
    amount_paise: 50000,
    reason: "Customer requested cancellation",
    confirm: false,
  });
  assertEquals(unconfirmedRefund.success, false);

  const sanitized = sanitizeGatewayPaymentForStorage(
    {
      id: "pay_1234567",
      order_id: "order_1234567",
      status: "captured",
      method: "card",
      currency: "INR",
      amount: 10000,
      fee: 236,
      tax: 36,
      // simulate sensitive nested fields that must NEVER be saved
      card: { last4: "4242", cvv: "999" },
      vpa: "user@okaxis",
    } as Record<string, unknown>,
    "callback",
  );
  assertEquals("card" in sanitized, false);
  assertEquals("vpa" in sanitized, false);
  assertEquals(sanitized.fee, 236);
});

// Lightweight stateful mock Supabase admin client for webhook & fulfillment flow tests
function createMockAdminClient() {
  const webhookEvents: Array<Record<string, unknown>> = [];
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const orders: Array<Record<string, unknown>> = [
    {
      id: ORDER_UUID,
      user_id: "33333333-3333-3333-3333-333333333333",
      program_id: PROG_UUID,
      razorpay_order_id: "order_MockRzp12345",
      amount_paise: 299900,
      currency: "INR",
      razorpay_mode: "test",
      status: "created",
      fulfillment_status: "pending",
    },
  ];
  const payments: Array<Record<string, unknown>> = [
    {
      id: PAY_UUID,
      order_id: ORDER_UUID,
      razorpay_payment_id: "pay_MockRzp12345",
      amount_paise: 299900,
      razorpay_mode: "test",
    },
  ];

  function buildTableChain(table: string) {
    // deno-lint-ignore no-explicit-any
    let filterCol: string | null = null;
    let filterVal: unknown = null;
    // deno-lint-ignore no-explicit-any
    let pendingInsert: Record<string, unknown> | null = null;
    let pendingUpdate: Record<string, unknown> | null = null;

    const getStore = () => {
      if (table === "webhook_events") return webhookEvents;
      if (table === "orders") return orders;
      if (table === "payments") return payments;
      return [];
    };

    const chain = {
      select: (_cols: string) => chain,
      eq: (col: string, val: unknown) => {
        filterCol = col;
        filterVal = val;
        if (pendingUpdate) {
          for (const row of getStore()) {
            if (row[col] === val) Object.assign(row, pendingUpdate);
          }
          return Promise.resolve({ data: null, error: null });
        }
        return chain;
      },
      maybeSingle: () => {
        const match = getStore().find((r) => (filterCol ? r[filterCol] === filterVal : true)) ?? null;
        return Promise.resolve({ data: match, error: null });
      },
      single: () => {
        if (pendingInsert) {
          const dup = getStore().find((r) => r.event_id && r.event_id === pendingInsert!.event_id);
          if (dup) {
            return Promise.resolve({ data: null, error: { code: "23505" } });
          }
          const created = { id: `we_${webhookEvents.length + 1}`, delivery_attempts: 1, ...pendingInsert };
          getStore().push(created);
          return Promise.resolve({ data: created, error: null });
        }
        const match = getStore().find((r) => (filterCol ? r[filterCol] === filterVal : true)) ?? null;
        return Promise.resolve({ data: match, error: null });
      },
      insert: (row: Record<string, unknown>) => {
        pendingInsert = row;
        return chain;
      },
      update: (patch: Record<string, unknown>) => {
        pendingUpdate = patch;
        return chain;
      },
    };
    return chain;
  }

  return {
    state: { webhookEvents, rpcCalls, orders },
    from: (table: string) => buildTableChain(table),
    rpc: (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      if (fn === "grant_enrollment") {
        orders[0].status = "paid";
        orders[0].fulfillment_status = "fulfilled";
        return Promise.resolve({ data: { id: "enr_1", status: "active" }, error: null });
      }
      if (fn === "record_payment_failure") {
        if (orders[0].status === "paid") {
          return Promise.resolve({ data: { ok: true, ignored: true, reason: "already_paid_not_downgraded" }, error: null });
        }
        orders[0].status = "failed";
        return Promise.resolve({ data: { ok: true, ignored: false }, error: null });
      }
      return Promise.resolve({ data: { ok: true }, error: null });
    },
  };
}

Deno.test("Webhook Pipeline: Signature rejection, capture verification, dedupe, and late failure non-downgrade", async () => {
  const mockAdmin = createMockAdminClient();

  // 1. Invalid signature rejected before parsing
  const badRes = await handleRazorpayWebhook({
    adminClient: mockAdmin,
    rawBody: "{not-checked}",
    signatureHeader: "f".repeat(64),
    eventIdHeader: "evt_bad",
    webhookSecret: TEST_WEBHOOK_SECRET,
    keyId: "rzp_test_mock",
    keySecret: TEST_SECRET,
    configuredMode: "test",
  });
  assertEquals(badRes.status, 401);
  assertEquals(mockAdmin.state.webhookEvents.length, 0);

  // 2. Valid payment.captured webhook verifies against mocked Razorpay API & fulfills
  const capturePayload = JSON.stringify({
    event: "payment.captured",
    created_at: 1730000000,
    payload: {
      payment: {
        entity: {
          id: "pay_MockRzp12345",
          order_id: "order_MockRzp12345",
          amount: 299900,
          currency: "INR",
          status: "captured",
        },
      },
    },
  });
  const captureSig = await hmacSha256Hex(TEST_WEBHOOK_SECRET, capturePayload);

  const mockFetch = ((url: string | URL | Request) => {
    const u = String(url);
    if (u.includes("/v1/payments/pay_MockRzp12345")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: "pay_MockRzp12345",
            order_id: "order_MockRzp12345",
            amount: 299900,
            currency: "INR",
            status: "captured",
            method: "upi",
            amount_refunded: 0,
            fee: 708,
            tax: 108,
          }),
          { status: 200 },
        ),
      );
    }
    return Promise.resolve(new Response("{}", { status: 404 }));
  }) as typeof fetch;

  const okRes = await handleRazorpayWebhook({
    adminClient: mockAdmin,
    rawBody: capturePayload,
    signatureHeader: captureSig,
    eventIdHeader: "evt_cap_001",
    webhookSecret: TEST_WEBHOOK_SECRET,
    keyId: "rzp_test_mock",
    keySecret: TEST_SECRET,
    configuredMode: "test",
    fetchFn: mockFetch,
  });
  assertEquals(okRes.status, 200);
  assertEquals(okRes.body.fulfilled, true);
  assertEquals(mockAdmin.state.orders[0].status, "paid");

  // 3. Duplicate event delivery is deduplicated
  const dupRes = await handleRazorpayWebhook({
    adminClient: mockAdmin,
    rawBody: capturePayload,
    signatureHeader: captureSig,
    eventIdHeader: "evt_cap_001",
    webhookSecret: TEST_WEBHOOK_SECRET,
    keyId: "rzp_test_mock",
    keySecret: TEST_SECRET,
    configuredMode: "test",
    fetchFn: mockFetch,
  });
  assertEquals(dupRes.status, 200);
  assertEquals(dupRes.body.duplicate, true);
  assertEquals(mockAdmin.state.rpcCalls.filter((c) => c.fn === "grant_enrollment").length, 1);

  // 4. Late payment.failed webhook does NOT downgrade already-paid order
  const failedPayload = JSON.stringify({
    event: "payment.failed",
    payload: {
      payment: {
        entity: {
          id: "pay_FailedAttempt1",
          order_id: "order_MockRzp12345",
          error_code: "BAD_REQUEST_ERROR",
          error_description: "Payment timed out on older attempt",
        },
      },
    },
  });
  const failedSig = await hmacSha256Hex(TEST_WEBHOOK_SECRET, failedPayload);
  const lateFailRes = await handleRazorpayWebhook({
    adminClient: mockAdmin,
    rawBody: failedPayload,
    signatureHeader: failedSig,
    eventIdHeader: "evt_fail_late_002",
    webhookSecret: TEST_WEBHOOK_SECRET,
    keyId: "rzp_test_mock",
    keySecret: TEST_SECRET,
    configuredMode: "test",
  });
  assertEquals(lateFailRes.status, 200);
  assertEquals(lateFailRes.body.ignored, true);
  assertEquals(mockAdmin.state.orders[0].status, "paid");
});

Deno.test("Fulfillment Helper: Routes callback/reconcile/webhook through shared grant_enrollment RPC with sanitized payload", async () => {
  const mockAdmin = createMockAdminClient();
  const res = await fulfillOrderWithGatewayPayment({
    adminClient: mockAdmin,
    orderId: ORDER_UUID,
    gatewayPayment: {
      id: "pay_Reconcile999",
      order_id: "order_MockRzp12345",
      amount: 299900,
      currency: "INR",
      status: "captured",
      method: "netbanking",
      amount_refunded: 0,
      fee: 500,
      tax: 90,
    },
    verifiedVia: "reconcile",
  });
  assertEquals(res.ok, true);
  assertEquals(mockAdmin.state.rpcCalls[0].fn, "grant_enrollment");
  assertEquals(mockAdmin.state.rpcCalls[0].args.p_razorpay_payment_id, "pay_Reconcile999");
});

Deno.test("Caller Auth Helper: Extracts JWT cleanly, calls getUser(jwt) explicitly, and enforces block/email/admin gates", async () => {
  assertEquals(extractBearerJwt(null), null);
  assertEquals(extractBearerJwt("Bearer "), null);
  assertEquals(extractBearerJwt("Bearer undefined"), null);
  assertEquals(extractBearerJwt("Bearer two.parts"), null);
  assertEquals(extractBearerJwt("bearer header.payload.signature"), "header.payload.signature");

  const validConfig = {
    paymentsEnabled: true,
    mode: "test" as const,
    keyId: "rzp_test_123456",
    keySecret: TEST_SECRET,
    webhookSecret: TEST_WEBHOOK_SECRET,
    cronSecret: "test_cron_secret_at_least_32_characters_long_0001",
    supabaseUrl: "http://127.0.0.1:54321",
    supabaseAnonKey: "anon",
    supabaseServiceRoleKey: "service",
    rootDomain: "abrainoconscious.com",
  };
  const corsHeaders = { "Content-Type": "application/json" };

  let capturedJwt: string | undefined;
  const buildStubAdmin = (opts: {
    user?: Record<string, unknown> | null;
    authErr?: Record<string, unknown> | null;
    profile?: Record<string, unknown> | null;
  }) => ({
    auth: {
      getUser: (jwt?: string) => {
        capturedJwt = jwt;
        if (opts.authErr || !opts.user) {
          return Promise.resolve({ data: { user: null }, error: opts.authErr ?? { message: "invalid jwt" } });
        }
        return Promise.resolve({ data: { user: opts.user }, error: null });
      },
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve({ data: opts.profile ?? null, error: null }),
        }),
      }),
    }),
  });

  // 1. Missing token -> 401
  const missingRes = await authenticatePaymentCaller({
    req: new Request("http://127.0.0.1/create-order", { method: "POST" }),
    config: validConfig,
    corsHeaders,
    adminClientOverride: buildStubAdmin({}),
  });
  assertEquals(missingRes.ok, false);
  if (!missingRes.ok) assertEquals(missingRes.response.status, 401);

  // 2. Expired/forged JWT rejected by getUser(jwt) -> 401 and explicitly passes JWT argument
  const expiredRes = await authenticatePaymentCaller({
    req: new Request("http://127.0.0.1/create-order", {
      method: "POST",
      headers: { Authorization: "Bearer expired.jwt.sig" },
    }),
    config: validConfig,
    corsHeaders,
    adminClientOverride: buildStubAdmin({ authErr: { message: "token is expired" } }),
  });
  assertEquals(capturedJwt, "expired.jwt.sig");
  assertEquals(expiredRes.ok, false);
  if (!expiredRes.ok) assertEquals(expiredRes.response.status, 401);

  // 3. Unverified email rejected on checkout -> 403
  const unverifiedRes = await authenticatePaymentCaller({
    req: new Request("http://127.0.0.1/create-order", {
      method: "POST",
      headers: { Authorization: "Bearer valid.jwt.sig" },
    }),
    config: validConfig,
    corsHeaders,
    requireEmailConfirmed: true,
    adminClientOverride: buildStubAdmin({
      user: { id: "u-1", email: "new@example.com", email_confirmed_at: null },
      profile: { id: "u-1", role: "student", is_blocked: false },
    }),
  });
  assertEquals(unverifiedRes.ok, false);
  if (!unverifiedRes.ok) assertEquals(unverifiedRes.response.status, 403);

  // 4. Blocked student rejected -> 403 ACCOUNT_BLOCKED
  const blockedRes = await authenticatePaymentCaller({
    req: new Request("http://127.0.0.1/create-order", {
      method: "POST",
      headers: { Authorization: "Bearer valid.jwt.sig" },
    }),
    config: validConfig,
    corsHeaders,
    requireEmailConfirmed: true,
    adminClientOverride: buildStubAdmin({
      user: { id: "u-1", email: "priya@example.com", email_confirmed_at: "2026-01-01T00:00:00Z" },
      profile: { id: "u-1", role: "student", is_blocked: true },
    }),
  });
  assertEquals(blockedRes.ok, false);
  if (!blockedRes.ok) assertEquals(blockedRes.response.status, 403);

  // 5. Staff/student rejected on admin refund -> 403 FORBIDDEN
  const staffRefundRes = await authenticatePaymentCaller({
    req: new Request("http://127.0.0.1/create-refund", {
      method: "POST",
      headers: { Authorization: "Bearer staff.jwt.sig" },
    }),
    config: validConfig,
    corsHeaders,
    requireAdmin: true,
    adminClientOverride: buildStubAdmin({
      user: { id: "u-2", email: "staff@example.com", email_confirmed_at: "2026-01-01T00:00:00Z" },
      profile: { id: "u-2", role: "staff", is_blocked: false, must_change_password: false },
    }),
  });
  assertEquals(staffRefundRes.ok, false);
  if (!staffRefundRes.ok) assertEquals(staffRefundRes.response.status, 403);

  // 6. Active student passes create-order caller auth & passes JWT to getUser
  const okStudent = await authenticatePaymentCaller({
    req: new Request("http://127.0.0.1/create-order", {
      method: "POST",
      headers: { Authorization: "Bearer valid.student.jwt" },
    }),
    config: validConfig,
    corsHeaders,
    requireEmailConfirmed: true,
    adminClientOverride: buildStubAdmin({
      user: { id: "u-1", email: "priya@example.com", email_confirmed_at: "2026-01-01T00:00:00Z" },
      profile: { id: "u-1", role: "student", is_blocked: false },
    }),
  });
  assertEquals(capturedJwt, "valid.student.jwt");
  assertEquals(okStudent.ok, true);
});

Deno.test("Customer Fee Bearer: Exact Rs.100 order (10000) + Rs.2.36 fee (incl Rs.0.36 tax) = 10236 passes with paid gateway order proof; mismatched amounts rejected", () => {
  const cfbPayment = {
    id: "pay_UBxrw6JBIHIzMN",
    order_id: "order_UBxrmssZFlKDCi",
    amount: 10236,
    currency: "INR",
    status: "captured",
    method: "upi",
    amount_refunded: 0,
    fee: 236,
    tax: 36,
  };
  const paidGatewayOrder = {
    id: "order_UBxrmssZFlKDCi",
    amount: 10000,
    amount_paid: 10000,
    amount_due: 0,
    currency: "INR",
    status: "paid",
  };

  // 1. Valid exact CFB match: 10236 === 10000 + 236 with authoritative paid order
  const validCfb = validateCapturedGatewayPayment({
    gatewayPayment: cfbPayment,
    gatewayOrder: paidGatewayOrder,
    expectedRazorpayOrderId: "order_UBxrmssZFlKDCi",
    expectedAmountPaise: 10000,
  });
  assertEquals(validCfb.ok, true);
  if (validCfb.ok) {
    assertEquals(validCfb.feeBearer, "customer");
    assertEquals(validCfb.orderAmountPaise, 10000);
    assertEquals(validCfb.capturedAmountPaise, 10236);
    assertEquals(validCfb.gatewayFeePaise, 236);
  }

  // 2. Without authoritative paid gatewayOrder, amount != order.amount_paise MUST fail
  const withoutGatewayOrder = validateCapturedGatewayPayment({
    gatewayPayment: cfbPayment,
    gatewayOrder: null,
    expectedRazorpayOrderId: "order_UBxrmssZFlKDCi",
    expectedAmountPaise: 10000,
  });
  assertEquals(withoutGatewayOrder.ok, false);
  if (!withoutGatewayOrder.ok) assertEquals(withoutGatewayOrder.code, "AMOUNT_MISMATCH");

  // 3. Even 1-paise discrepancy (zero tolerance) or unpaid/attempted gatewayOrder MUST fail
  const offByOnePaise = validateCapturedGatewayPayment({
    gatewayPayment: { ...cfbPayment, amount: 10237 },
    gatewayOrder: paidGatewayOrder,
    expectedRazorpayOrderId: "order_UBxrmssZFlKDCi",
    expectedAmountPaise: 10000,
  });
  assertEquals(offByOnePaise.ok, false);
  if (!offByOnePaise.ok) assertEquals(offByOnePaise.code, "AMOUNT_MISMATCH");

  const unpaidOrder = validateCapturedGatewayPayment({
    gatewayPayment: cfbPayment,
    gatewayOrder: { ...paidGatewayOrder, status: "attempted", amount_paid: 0, amount_due: 10000 },
    expectedRazorpayOrderId: "order_UBxrmssZFlKDCi",
    expectedAmountPaise: 10000,
  });
  assertEquals(unpaidOrder.ok, false);
  if (!unpaidOrder.ok) assertEquals(unpaidOrder.code, "AMOUNT_MISMATCH");

  const underpaidMerchant = validateCapturedGatewayPayment({
    gatewayPayment: { ...cfbPayment, amount: 9999, fee: 0, tax: 0 },
    gatewayOrder: paidGatewayOrder,
    expectedRazorpayOrderId: "order_UBxrmssZFlKDCi",
    expectedAmountPaise: 10000,
  });
  assertEquals(underpaidMerchant.ok, false);
  if (!underpaidMerchant.ok) assertEquals(underpaidMerchant.code, "AMOUNT_MISMATCH");

  // 4. Attempt matcher selects merchant (10000) or CFB (10236) captured attempts while ignoring bogus amounts
  assertEquals(
    findCapturedPaymentAttempt(
      [
        { ...cfbPayment, id: "pay_Bogus", amount: 10250 },
        { ...cfbPayment, id: "pay_Failed", status: "failed" },
        cfbPayment,
      ],
      10000,
    )?.id,
    "pay_UBxrw6JBIHIzMN",
  );
  assertEquals(
    findCapturedPaymentAttempt([{ ...cfbPayment, amount: 10000, fee: 236 }], 10000)?.id,
    "pay_UBxrw6JBIHIzMN",
  );
});

Deno.test("CFB Fulfillment & Webhook Integration: Uses immutable order.amount_paise regardless of course price edits and stays idempotent across callback/reconcile/webhook", async () => {
  const mockAdmin = createMockAdminClient();
  mockAdmin.state.orders[0].amount_paise = 10000;
  mockAdmin.state.orders[0].razorpay_order_id = "order_UBxrmssZFlKDCi";

  const mockFetch: typeof fetch = (input) => {
    const url = String(input);
    if (url.endsWith("/orders/order_UBxrmssZFlKDCi")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: "order_UBxrmssZFlKDCi",
            amount: 10000,
            amount_paid: 10000,
            amount_due: 0,
            currency: "INR",
            status: "paid",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }
    if (url.endsWith("/payments/pay_UBxrw6JBIHIzMN")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: "pay_UBxrw6JBIHIzMN",
            order_id: "order_UBxrmssZFlKDCi",
            amount: 10236,
            currency: "INR",
            status: "captured",
            method: "upi",
            amount_refunded: 0,
            fee: 236,
            tax: 36,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }
    if (url.includes("/orders/order_UBxrmssZFlKDCi/payments")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              {
                id: "pay_UBxrw6JBIHIzMN",
                order_id: "order_UBxrmssZFlKDCi",
                amount: 10236,
                currency: "INR",
                status: "captured",
                method: "upi",
                amount_refunded: 0,
                fee: 236,
                tax: 36,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }
    return Promise.resolve(new Response("not found", { status: 404 }));
  };

  // Callback verification against order_UBxrmssZFlKDCi
  const verifyRes = await verifyAndFulfillCapturedOrderPayment({
    adminClient: mockAdmin,
    order: { id: ORDER_UUID, razorpay_order_id: "order_UBxrmssZFlKDCi", amount_paise: 10000 },
    gatewayPayment: {
      id: "pay_UBxrw6JBIHIzMN",
      order_id: "order_UBxrmssZFlKDCi",
      amount: 10236,
      currency: "INR",
      status: "captured",
      method: "upi",
      amount_refunded: 0,
      fee: 236,
      tax: 36,
    },
    razorpaySignature: "a".repeat(64),
    verifiedVia: "callback",
    keyId: "rzp_test_mock",
    keySecret: TEST_SECRET,
    fetchFn: mockFetch,
  });

  assertEquals(verifyRes.ok, true);
  if (verifyRes.ok) {
    assertEquals(verifyRes.feeBearer, "customer");
    assertEquals(verifyRes.orderAmountPaise, 10000);
    assertEquals(verifyRes.capturedAmountPaise, 10236);
    assertEquals(verifyRes.gatewayFeePaise, 236);
  }
  assertEquals(mockAdmin.state.rpcCalls[0].fn, "grant_enrollment");
  assertEquals(mockAdmin.state.rpcCalls[0].args.p_amount_paise, 10236);
  const rawMeta = mockAdmin.state.rpcCalls[0].args.p_raw_payload as Record<string, unknown>;
  assertEquals(rawMeta.fee_bearer, "customer");
  assertEquals(rawMeta.gateway_order_status, "paid");
  assertEquals(rawMeta.gateway_order_amount, 10000);
  assertEquals(rawMeta.gateway_order_amount_paid, 10000);

  // Subsequent webhook delivery for the same CFB order (order.paid without payment entity) stays idempotent
  const webhookBody = JSON.stringify({
    event: "order.paid",
    payload: { order: { entity: { id: "order_UBxrmssZFlKDCi", status: "paid", amount: 10000 } } },
  });
  const webhookSig = await hmacSha256Hex(TEST_WEBHOOK_SECRET, webhookBody);
  const whRes = await handleRazorpayWebhook({
    adminClient: mockAdmin,
    rawBody: webhookBody,
    signatureHeader: webhookSig,
    eventIdHeader: "evt_cfb_order_paid_001",
    webhookSecret: TEST_WEBHOOK_SECRET,
    keyId: "rzp_test_mock",
    keySecret: TEST_SECRET,
    configuredMode: "test",
    fetchFn: mockFetch,
  });
  assertEquals(whRes.status, 200);
  assertEquals(whRes.body.fulfilled, true);
});

Deno.test("Webhook-Optional & Scheduled Cron Config: Allows empty webhook secret and recovery while payments paused", async () => {
  const pausedWebhooklessEnv: Record<string, string> = {
    PAYMENTS_ENABLED: "false",
    RAZORPAY_MODE: "test",
    RAZORPAY_KEY_ID: "rzp_test_1234567890",
    RAZORPAY_KEY_SECRET: TEST_SECRET,
    RAZORPAY_WEBHOOK_SECRET: "",
    RECONCILE_CRON_SECRET: "sched_secret_token_32_chars_min_abcdefgh1234",
    SUPABASE_URL: "http://127.0.0.1:54321",
    SUPABASE_ANON_KEY: "anon",
    SUPABASE_SERVICE_ROLE_KEY: "service",
  };

  // New checkouts blocked when PAYMENTS_ENABLED=false
  const blocked = loadRazorpayRuntimeConfig((k) => pausedWebhooklessEnv[k]);
  assertEquals(blocked.ok, false);

  // Recovery/reconciliation/refund allowed when requirePaymentsEnabled=false & webhook secret omitted
  const recoveryCfg = loadRazorpayRuntimeConfig((k) => pausedWebhooklessEnv[k], {
    requirePaymentsEnabled: false,
  });
  assertEquals(recoveryCfg.ok, true);
  if (recoveryCfg.ok) {
    assertEquals(recoveryCfg.config.paymentsEnabled, false);
    assertEquals(recoveryCfg.config.webhookSecret, "");
  }

  // Dedicated constant-time scheduler secret checks
  const unconfigured = await verifyScheduledCronSecret("any", "");
  assertEquals(unconfigured.ok, false);
  if (!unconfigured.ok) assertEquals(unconfigured.status, 503);

  const tooShort = await verifyScheduledCronSecret("short", "too_short_secret");
  assertEquals(tooShort.ok, false);
  if (!tooShort.ok) assertEquals(tooShort.status, 503);

  const missingHeader = await verifyScheduledCronSecret(null, pausedWebhooklessEnv.RECONCILE_CRON_SECRET);
  assertEquals(missingHeader.ok, false);
  if (!missingHeader.ok) assertEquals(missingHeader.status, 401);

  const wrongHeader = await verifyScheduledCronSecret(
    "sched_secret_token_32_chars_min_WRONG_VAL_99",
    pausedWebhooklessEnv.RECONCILE_CRON_SECRET,
  );
  assertEquals(wrongHeader.ok, false);
  if (!wrongHeader.ok) assertEquals(wrongHeader.status, 401);

  const validHeader = await verifyScheduledCronSecret(
    pausedWebhooklessEnv.RECONCILE_CRON_SECRET,
    pausedWebhooklessEnv.RECONCILE_CRON_SECRET,
  );
  assertEquals(validHeader.ok, true);
});

Deno.test("Gateway Helpers: Retries transient GET 503s, normalizes empty Disputes payload, handles unsupported Disputes API", async () => {
  // 1. Empty Razorpay Disputes collection response omits `items` property cleanly
  const emptyDisputes = await fetchGatewayDisputes({
    keyId: "rzp_test_mock",
    keySecret: TEST_SECRET,
    fetchFn: () =>
      Promise.resolve(
        new Response(JSON.stringify({ entity: "collection", has_more: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    retryDelayMs: 0,
  });
  assertEquals(emptyDisputes.ok, true);
  if (emptyDisputes.ok) {
    assertEquals(emptyDisputes.disputes.length, 0);
  }

  // 2. Account without Disputes API access (403) reports unsupported: true instead of crashing
  const unsupportedDisputes = await fetchGatewayDisputes({
    keyId: "rzp_live_mock",
    keySecret: TEST_SECRET,
    fetchFn: () =>
      Promise.resolve(
        new Response(
          JSON.stringify({ error: { description: "Disputes API is not enabled for this merchant" } }),
          { status: 403, headers: { "Content-Type": "application/json" } },
        ),
      ),
    retryDelayMs: 0,
  });
  assertEquals(unsupportedDisputes.ok, false);
  if (!unsupportedDisputes.ok) {
    assertEquals(unsupportedDisputes.unsupported, true);
    assertEquals(unsupportedDisputes.status, 403);
  }

  // 3. Transient GET 503 succeeds on retry
  let calls = 0;
  const retryRes = await fetchRazorpayJson<{ ok_val: string }>({
    url: "https://api.razorpay.com/v1/orders/order_retry",
    method: "GET",
    keyId: "rzp_test_mock",
    keySecret: TEST_SECRET,
    errorLabel: "Order retry test",
    retryDelayMs: 0,
    fetchFn: () => {
      calls++;
      if (calls === 1) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: { description: "Upstream busy" } }), { status: 503 }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok_val: "recovered" }), { status: 200 }),
      );
    },
  });
  assertEquals(retryRes.ok, true);
  assertEquals(calls, 2);

  // 4. Payment refunds helper & empty items normalization
  const refundsEmpty = await fetchGatewayPaymentRefunds({
    keyId: "rzp_test_mock",
    keySecret: TEST_SECRET,
    paymentId: "pay_ZeroRef",
    retryDelayMs: 0,
    fetchFn: () =>
      Promise.resolve(
        new Response(JSON.stringify({ entity: "collection", count: 0 }), { status: 200 }),
      ),
  });
  assertEquals(refundsEmpty.ok, true);
  if (refundsEmpty.ok) assertEquals(refundsEmpty.refunds.length, 0);

  // 5. Failed attempt + gateway timeout handling via reconcileSingleOrder
  const stateUpdatesSingle: Array<Record<string, unknown>> = [];
  const singleAdminMock = {
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }),
    }),
    rpc: (fn: string, args: Record<string, unknown>) => {
      if (fn === "update_order_reconciliation_state") stateUpdatesSingle.push(args);
      return Promise.resolve({ data: { ok: true }, error: null });
    },
  };
  const failedSingleRes = await reconcileSingleOrder({
    adminClient: singleAdminMock,
    order: {
      id: ORDER_UUID,
      razorpay_order_id: "order_FailSingle01",
      amount_paise: 10000,
      status: "created",
      fulfillment_status: "pending",
      reconciliation_attempts: 1,
      created_at: new Date().toISOString(),
    },
    config: {
      paymentsEnabled: false,
      mode: "test",
      keyId: "rzp_test_mock",
      keySecret: TEST_SECRET,
      webhookSecret: "",
      cronSecret: "",
      supabaseUrl: "http://127.0.0.1:54321",
      supabaseAnonKey: "anon",
      supabaseServiceRoleKey: "service",
      rootDomain: "abrainoconscious.com",
    },
    retryDelayMs: 0,
    fetchFn: () => Promise.resolve(new Response("Gateway timeout", { status: 504 })),
  });
  assertEquals(failedSingleRes.outcome, "gateway_error");
  assertEquals(stateUpdatesSingle.length, 1);
  assertEquals(stateUpdatesSingle[0].p_reconciliation_status, "pending");

  // 6. Refunded attempt matcher and backoff helper
  assertEquals(
    findRefundedOrReversedAttempt([
      { id: "pay_1", order_id: "o_1", amount: 10000, currency: "INR", status: "refunded", amount_refunded: 10000 },
    ])?.id,
    "pay_1",
  );
  assertEquals(computeNextReconciliationAt(1, "terminal"), null);
  const nextRetry = computeNextReconciliationAt(2, "error", "2026-12-15T00:00:00Z", 1_000_000);
  assertEquals(nextRetry, new Date(1_000_000 + 180_000).toISOString());
});

Deno.test("Scheduled Batch Reconciliation: Recovers no-callback payment with payments paused, syncs refunds, and survives unsupported Disputes API", async () => {
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const stateUpdates: Array<Record<string, unknown>> = [];
  const disputedRecords: Array<Record<string, unknown>> = [];
  const orderRow = {
    id: ORDER_UUID,
    user_id: "33333333-3333-3333-3333-333333333333",
    program_id: PROG_UUID,
    razorpay_order_id: "order_NoCallback01",
    amount_paise: 10000,
    currency: "INR",
    razorpay_mode: "test",
    status: "created",
    fulfillment_status: "pending",
    reconciliation_attempts: 1,
    created_at: "2026-12-15T00:00:00Z",
    expires_at: "2026-12-16T00:00:00Z",
  };
  const paidPaymentRow = {
    payment_id: PAY_UUID,
    order_id: ORDER_UUID,
    razorpay_payment_id: "pay_DashboardRefund1",
    amount_paise: 10000,
    refunded_amount_paise: 0,
    razorpay_mode: "test",
  };

  const mockAdmin = {
    from: (table: string) => ({
      select: (_cols: string) => ({
        eq: (col: string, val: unknown) => {
          const singleLookup = () => {
            if (table === "site_settings" && col === "id" && val === true) {
              return Promise.resolve({
                data: { razorpay_mode: "test", payments_enabled: false },
                error: null,
              });
            }
            if (table === "payment_refunds") {
              return Promise.resolve({ data: null, error: null });
            }
            if (table === "payments") {
              return Promise.resolve({
                data: val === "pay_KnownLocal" ? { id: PAY_UUID, order_id: ORDER_UUID, razorpay_mode: "test" } : null,
                error: null,
              });
            }
            return Promise.resolve({ data: null, error: null });
          };
          return {
            maybeSingle: singleLookup,
            eq: (_col2: string, _val2: unknown) => ({ maybeSingle: singleLookup }),
          };
        },
      }),
    }),
    rpc: (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      if (fn === "start_payment_reconciliation_run") {
        return Promise.resolve({ data: { acquired: true, run_id: "run_test_001" }, error: null });
      }
      if (fn === "claim_orders_for_reconciliation") {
        assertEquals(args.p_razorpay_mode, "test");
        return Promise.resolve({ data: orderRow.status === "created" ? [orderRow] : [], error: null });
      }
      if (fn === "grant_enrollment") {
        orderRow.status = "paid";
        orderRow.fulfillment_status = "fulfilled";
        return Promise.resolve({ data: { id: "enr_recovered_01", status: "active" }, error: null });
      }
      if (fn === "update_order_reconciliation_state") {
        stateUpdates.push(args);
        return Promise.resolve({ data: { ok: true }, error: null });
      }
      if (fn === "claim_payments_for_refund_sync") {
        return Promise.resolve({ data: [paidPaymentRow], error: null });
      }
      if (fn === "apply_razorpay_refund") {
        return Promise.resolve({
          data: { ok: true, revoked_enrollments: 1 },
          error: null,
        });
      }
      if (fn === "record_razorpay_dispute") {
        disputedRecords.push(args);
        return Promise.resolve({ data: { ok: true, changed: true }, error: null });
      }
      if (fn === "complete_payment_reconciliation_run") {
        return Promise.resolve({ data: { ok: true }, error: null });
      }
      return Promise.resolve({ data: { ok: true }, error: null });
    },
  };

  const config = {
    paymentsEnabled: false,
    mode: "test" as const,
    keyId: "rzp_test_mock",
    keySecret: TEST_SECRET,
    webhookSecret: "",
    cronSecret: "sched_secret_token_32_chars_min_abcdefgh1234",
    supabaseUrl: "http://127.0.0.1:54321",
    supabaseAnonKey: "anon",
    supabaseServiceRoleKey: "service",
    rootDomain: "abrainoconscious.com",
  };

  const mockFetch: typeof fetch = (input) => {
    const url = String(input);
    if (url.includes("/orders/order_NoCallback01/payments")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            entity: "collection",
            items: [
              {
                id: "pay_Recovered100",
                order_id: "order_NoCallback01",
                amount: 10000,
                currency: "INR",
                status: "captured",
                method: "upi",
                amount_refunded: 0,
              },
            ],
          }),
          { status: 200 },
        ),
      );
    }
    if (url.endsWith("/orders/order_NoCallback01")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: "order_NoCallback01",
            amount: 10000,
            amount_paid: 10000,
            amount_due: 0,
            currency: "INR",
            status: "paid",
          }),
          { status: 200 },
        ),
      );
    }
    if (url.endsWith("/payments/pay_Recovered100")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: "pay_Recovered100",
            order_id: "order_NoCallback01",
            amount: 10000,
            currency: "INR",
            status: "captured",
            method: "upi",
            amount_refunded: 0,
          }),
          { status: 200 },
        ),
      );
    }
    if (url.includes("/payments/pay_DashboardRefund1/refunds")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            entity: "collection",
            items: [
              {
                id: "rfnd_DashFull01",
                payment_id: "pay_DashboardRefund1",
                amount: 10000,
                status: "processed",
              },
            ],
          }),
          { status: 200 },
        ),
      );
    }
    if (url.includes("/disputes")) {
      // Simulate restricted merchant account where Disputes API returns 403
      return Promise.resolve(
        new Response(JSON.stringify({ error: { description: "Disputes endpoint restricted" } }), { status: 403 }),
      );
    }
    return Promise.resolve(new Response("not found", { status: 404 }));
  };

  const summary = await runPaymentReconciliationBatch({
    adminClient: mockAdmin,
    config,
    triggerSource: "scheduled",
    retryDelayMs: 0,
    fetchFn: mockFetch,
  });

  assertEquals(summary.ok, true);
  assertEquals(summary.fulfilled, 1);
  assertEquals(summary.refunds_checked, 1);
  assertEquals(summary.refunds_reconciled, 1);
  assertEquals(summary.refunds_revoked, 1);
  assertEquals(summary.disputes_api_status, "unsupported");
  assertEquals(summary.api_errors_count, 0);
  assertEquals(rpcCalls.some((c) => c.fn === "grant_enrollment"), true);
  assertEquals(rpcCalls.some((c) => c.fn === "apply_razorpay_refund"), true);
  assertEquals(
    rpcCalls.some((c) => c.fn === "complete_payment_reconciliation_run" && c.args.p_status === "completed"),
    true,
  );
  assertEquals(disputedRecords.length, 0);

  // Repeat run is idempotent: no duplicate grant_enrollment calls when order already paid
  const grantCountBefore = rpcCalls.filter((c) => c.fn === "grant_enrollment").length;
  const repeatSummary = await runPaymentReconciliationBatch({
    adminClient: mockAdmin,
    config,
    triggerSource: "scheduled",
    retryDelayMs: 0,
    fetchFn: mockFetch,
  });
  assertEquals(repeatSummary.fulfilled, 0);
  assertEquals(rpcCalls.filter((c) => c.fn === "grant_enrollment").length, grantCountBefore);
});

Deno.test("Pagination, Cross-App Notes Isolation & Exception Lock Release", async () => {
  // 1. Multi-page Disputes pagination across skip cursors
  let dispCalls = 0;
  const pagedDisputes = await fetchGatewayDisputes({
    keyId: "rzp_test_mock",
    keySecret: TEST_SECRET,
    count: 2,
    maxPages: 4,
    retryDelayMs: 0,
    fetchFn: (input) => {
      dispCalls++;
      const url = String(input);
      if (!url.includes("skip=")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              entity: "collection",
              has_more: true,
              items: [
                { id: "disp_1", payment_id: "pay_1", amount: 10000, status: "under_review" },
                { id: "disp_2", payment_id: "pay_2", amount: 10000, status: "under_review" },
              ],
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            entity: "collection",
            has_more: false,
            items: [{ id: "disp_3", payment_id: "pay_3", amount: 10000, status: "won" }],
          }),
          { status: 200 },
        ),
      );
    },
  });
  assertEquals(pagedDisputes.ok, true);
  assertEquals(dispCalls, 2);
  if (pagedDisputes.ok) {
    assertEquals(pagedDisputes.disputes.map((d) => d.id), ["disp_1", "disp_2", "disp_3"]);
  }

  // 2. Cross-application notes.internal_order_id mismatch rejected even with matching Razorpay order total
  const crossAppRejected = validateCapturedGatewayPayment({
    gatewayPayment: {
      id: "pay_OtherApp01",
      order_id: "order_SharedAcct01",
      amount: 10236,
      currency: "INR",
      status: "captured",
      fee: 236,
      tax: 36,
      amount_refunded: 0,
    },
    gatewayOrder: {
      id: "order_SharedAcct01",
      amount: 10000,
      amount_paid: 10000,
      amount_due: 0,
      currency: "INR",
      status: "paid",
      notes: { internal_order_id: "99999999-9999-9999-9999-999999999999" },
    } as unknown as Parameters<typeof validateCapturedGatewayPayment>[0]["gatewayOrder"],
    expectedRazorpayOrderId: "order_SharedAcct01",
    expectedInternalOrderId: ORDER_UUID,
    expectedAmountPaise: 10000,
  });
  assertEquals(crossAppRejected.ok, false);
  if (!crossAppRejected.ok) {
    assertEquals(crossAppRejected.code, "ORDER_MISMATCH");
  }

  // 3. Per-order unexpected exception releases lock via update_order_reconciliation_state and continues batch
  const lockReleasedOrders: string[] = [];
  const resilientAdmin = {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve({ data: { razorpay_mode: "test", payments_enabled: true }, error: null }),
        }),
      }),
    }),
    rpc: (fn: string, args: Record<string, unknown>) => {
      if (fn === "start_payment_reconciliation_run") {
        return Promise.resolve({ data: { acquired: true, run_id: "run_res_1" }, error: null });
      }
      if (fn === "claim_orders_for_reconciliation") {
        return Promise.resolve({
          data: [
            { id: ORDER_UUID, razorpay_order_id: "order_Throws01", amount_paise: 10000, status: "created", reconciliation_attempts: 1 },
          ],
          error: null,
        });
      }
      if (fn === "update_order_reconciliation_state") {
        lockReleasedOrders.push(String(args.p_order_id));
        return Promise.resolve({ data: { ok: true }, error: null });
      }
      if (fn === "claim_payments_for_refund_sync") {
        return Promise.resolve({ data: [], error: null });
      }
      return Promise.resolve({ data: { ok: true }, error: null });
    },
  };
  const crashBatch = await runPaymentReconciliationBatch({
    adminClient: resilientAdmin,
    config: {
      paymentsEnabled: true,
      mode: "test",
      keyId: "rzp_test_mock",
      keySecret: TEST_SECRET,
      webhookSecret: "",
      cronSecret: "sched_secret_token_32_chars_min_abcdefgh1234",
      supabaseUrl: "http://127.0.0.1:54321",
      supabaseAnonKey: "anon",
      supabaseServiceRoleKey: "service",
      rootDomain: "abrainoconscious.com",
    },
    triggerSource: "scheduled",
    retryDelayMs: 0,
    fetchFn: () => {
      throw new Error("Simulated unexpected stream corruption");
    },
  });
  assertEquals(crashBatch.ok, true);
  assertEquals(lockReleasedOrders, [ORDER_UUID]);
});
