-- Migration Test: 20261214000002_razorpay_cfb_amount_verification.test.sql
BEGIN;

SELECT plan(10);

INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
VALUES
  ('abababab-0000-0000-0000-000000000001', 'cfb_admin@example.com', 'hash', NOW(), '{"provider":"email","providers":["email"]}'::jsonb, '{"role":"admin","full_name":"CFB Admin"}'::jsonb),
  ('abababab-0000-0000-0000-000000000002', 'cfb_student@example.com', 'hash', NOW(), '{"provider":"email","providers":["email"]}'::jsonb, '{"role":"student","full_name":"CFB Student"}'::jsonb),
  ('abababab-0000-0000-0000-000000000003', 'cfb_other@example.com', 'hash', NOW(), '{"provider":"email","providers":["email"]}'::jsonb, '{"role":"student","full_name":"CFB Other"}'::jsonb)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.profiles (id, email, full_name, role, is_blocked)
VALUES
  ('abababab-0000-0000-0000-000000000001', 'cfb_admin@example.com', 'CFB Admin', 'admin', false),
  ('abababab-0000-0000-0000-000000000002', 'cfb_student@example.com', 'CFB Student', 'student', false),
  ('abababab-0000-0000-0000-000000000003', 'cfb_other@example.com', 'CFB Other', 'student', false)
ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, is_blocked = false;

INSERT INTO public.programs (id, slug, type, category, title, short_description, description, status, price_paise, thumbnail_url, poster_image_url)
VALUES
  ('bcbcbcbc-0000-0000-0000-000000000001', 'cfb-course-100', 'course', 'mental', 'CFB Course 100', 'Short', 'Desc', 'published', 10000, 'https://cdn.example.com/t.webp', 'https://cdn.example.com/p.webp'),
  ('bcbcbcbc-0000-0000-0000-000000000002', 'std-course-100', 'course', 'mental', 'Standard Course 100', 'Short', 'Desc', 'published', 10000, 'https://cdn.example.com/t.webp', 'https://cdn.example.com/p.webp')
ON CONFLICT (id) DO NOTHING;

-- Baseline stats before inserting test orders
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'abababab-0000-0000-0000-000000000001', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

CREATE TEMP TABLE _cfb_baseline_stats ON COMMIT DROP AS
SELECT
  (public.admin_revenue_stats('all')->>'gross_revenue_paise')::bigint AS base_gross,
  (public.admin_revenue_stats('all')->>'range_gateway_fee_paise')::bigint AS base_fees;

RESET ROLE;
RESET request.jwt.claim.sub;
RESET request.jwt.claim.role;

-- Orders for standard vs CFB vs price-changed course scenarios
INSERT INTO public.orders (
  id, user_id, program_id, subtotal_paise, discount_paise, gst_paise, gst_rate_percent, amount_paise,
  razorpay_order_id, razorpay_mode, status, item_snapshot
) VALUES
  (
    'ebebebeb-0000-0000-0000-000000000001',
    'abababab-0000-0000-0000-000000000002',
    'bcbcbcbc-0000-0000-0000-000000000001',
    10000, 0, 0, 0, 10000,
    'order_CfbTest10000', 'test', 'created',
    '{"type":"program","id":"bcbcbcbc-0000-0000-0000-000000000001","title":"CFB Course 100","payable_paise":10000}'::jsonb
  ),
  (
    'ebebebeb-0000-0000-0000-000000000002',
    'abababab-0000-0000-0000-000000000003',
    'bcbcbcbc-0000-0000-0000-000000000002',
    10000, 0, 0, 0, 10000,
    'order_StdTest10000', 'test', 'created',
    '{"type":"program","id":"bcbcbcbc-0000-0000-0000-000000000002","title":"Standard Course 100","payable_paise":10000}'::jsonb
  );

-- 1 & 2: Reject tampered CFB amount (+1 paise) and reject CFB without paid gateway order proof
SELECT throws_ok(
  $$ SELECT public.grant_enrollment(
    'ebebebeb-0000-0000-0000-000000000001'::uuid,
    'pay_BadCfbAmt',
    'sig_bad',
    10237,
    'upi',
    '{"verified_via":"callback","fee":236,"tax":36,"fee_bearer":"customer","gateway_order_status":"paid","gateway_order_amount":10000,"gateway_order_amount_paid":10000}'::jsonb
  ) $$,
  'P0001',
  NULL,
  'grant_enrollment rejects 1-paise mismatched CFB amount (10237 != 10000 + 236)'
);

SELECT throws_ok(
  $$ SELECT public.grant_enrollment(
    'ebebebeb-0000-0000-0000-000000000001'::uuid,
    'pay_UnpaidOrder',
    'sig_bad2',
    10236,
    'upi',
    '{"verified_via":"callback","fee":236,"tax":36,"fee_bearer":"customer","gateway_order_status":"attempted","gateway_order_amount":10000,"gateway_order_amount_paid":0}'::jsonb
  ) $$,
  'P0001',
  NULL,
  'grant_enrollment rejects CFB fulfillment when gateway order status is not paid'
);

-- 3: Course price changes AFTER order creation -> fulfillment still honors immutable order.amount_paise (10000)
UPDATE public.programs
SET price_paise = 249900
WHERE id = 'bcbcbcbc-0000-0000-0000-000000000002';

SELECT is(
  (public.grant_enrollment(
    'ebebebeb-0000-0000-0000-000000000002'::uuid,
    'pay_StdPriceChanged',
    'sig_std',
    10000,
    'card',
    '{"verified_via":"callback","fee":200,"tax":36,"fee_bearer":"merchant"}'::jsonb
  )).status::text,
  'active',
  'Standard ₹100 order fulfills using immutable order.amount_paise despite subsequent program price increase'
);

-- 4 & 5: Valid exact CFB Rs.100 (10236 captured = 10000 + 236 fee) fulfills cleanly and stays idempotent on reconcile replay
SELECT is(
  (public.grant_enrollment(
    'ebebebeb-0000-0000-0000-000000000001'::uuid,
    'pay_CfbExact10236',
    'sig_cfb',
    10236,
    'upi',
    '{"verified_via":"callback","fee":236,"tax":36,"fee_bearer":"customer","gateway_order_status":"paid","gateway_order_amount":10000,"gateway_order_amount_paid":10000}'::jsonb
  )).status::text,
  'active',
  'Exact CFB captured payment (10236 = 10000 order + 236 fee) fulfills order atomically'
);

SELECT is(
  (public.grant_enrollment(
    'ebebebeb-0000-0000-0000-000000000001'::uuid,
    'pay_CfbExact10236',
    NULL,
    10236,
    'upi',
    '{"verified_via":"reconcile","fee":236,"tax":36,"fee_bearer":"customer","gateway_order_status":"paid","gateway_order_amount":10000,"gateway_order_amount_paid":10000}'::jsonb
  )).status::text,
  'active',
  'Duplicate reconcile replay of CFB payment remains idempotent'
);

-- 6: Admin revenue & order telemetry reflect accurate order total (10000), captured amount (10236), and non-double-counted gateway fees (236 + 200 = 436)
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'abababab-0000-0000-0000-000000000001', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT is(
  ((public.admin_list_orders('{}'::jsonb, 'pay_CfbExact10236', 10, 0)->'orders'->0->>'captured_amount_paise')::int),
  10236,
  'admin_list_orders exposes captured_amount_paise = 10236 while preserving order amount_paise = 10000'
);

SELECT is(
  ((public.admin_revenue_stats('all')->>'range_gateway_fee_paise')::bigint - (SELECT base_fees FROM _cfb_baseline_stats))::bigint,
  436::bigint,
  'admin_revenue_stats records Razorpay fee without double-counting fee + tax (236 + 200 = 436)'
);

-- 7, 8, 9: CFB Refunds use original captured amount (10236): refunding 10000 is partial (refund_review); adding 236 reaches full refund & revokes access
RESET ROLE;
RESET request.jwt.claim.sub;
RESET request.jwt.claim.role;

SELECT is(
  (public.apply_razorpay_refund(
    'ebebebeb-0000-0000-0000-000000000001'::uuid,
    (SELECT id FROM public.payments WHERE razorpay_payment_id = 'pay_CfbExact10236'),
    'rfnd_CfbPart10000',
    'idem-cfb-part-10000',
    10000,
    'partial',
    'Refund base course fee',
    'processed',
    'abababab-0000-0000-0000-000000000001'::uuid
  )->>'is_full_refund')::boolean,
  false,
  'Refunding order_amount (10000) on a 10236 CFB payment is treated as partial against captured amount (10236)'
);

SELECT is(
  (public.apply_razorpay_refund(
    'ebebebeb-0000-0000-0000-000000000001'::uuid,
    (SELECT id FROM public.payments WHERE razorpay_payment_id = 'pay_CfbExact10236'),
    'rfnd_CfbRem236',
    'idem-cfb-rem-236',
    236,
    'full',
    'Refund convenience fee balance',
    'processed',
    'abababab-0000-0000-0000-000000000001'::uuid
  )->>'is_full_refund')::boolean,
  true,
  'Cumulative refunds reaching captured amount (10000 + 236 = 10236) trigger full refund'
);

SELECT is(
  (SELECT status::text FROM public.enrollments WHERE user_id = 'abababab-0000-0000-0000-000000000002' AND program_id = 'bcbcbcbc-0000-0000-0000-000000000001'),
  'refunded',
  'Full CFB refund revokes paid enrollment cleanly'
);

SELECT * FROM finish();
ROLLBACK;
