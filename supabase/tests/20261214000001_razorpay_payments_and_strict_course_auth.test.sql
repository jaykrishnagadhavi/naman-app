-- Migration Test: 20261214000001_razorpay_payments_and_strict_course_auth.test.sql
BEGIN;

SELECT plan(33);

-- Fixtures using valid UUID hex values
INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001', 'pay_admin@example.com', 'hash', NOW(), '{"provider":"email","providers":["email"]}'::jsonb, '{"role":"admin","full_name":"Pay Admin"}'::jsonb),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'pay_staff@example.com', 'hash', NOW(), '{"provider":"email","providers":["email"]}'::jsonb, '{"role":"staff","full_name":"Pay Staff"}'::jsonb),
  ('aaaaaaaa-0000-0000-0000-000000000003', 'pay_buyer@example.com', 'hash', NOW(), '{"provider":"email","providers":["email"]}'::jsonb, '{"role":"student","full_name":"Pay Buyer"}'::jsonb),
  ('aaaaaaaa-0000-0000-0000-000000000004', 'pay_other@example.com', 'hash', NOW(), '{"provider":"email","providers":["email"]}'::jsonb, '{"role":"student","full_name":"Pay Other"}'::jsonb)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.profiles (id, email, full_name, role, is_blocked)
VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001', 'pay_admin@example.com', 'Pay Admin', 'admin', false),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'pay_staff@example.com', 'Pay Staff', 'staff', false),
  ('aaaaaaaa-0000-0000-0000-000000000003', 'pay_buyer@example.com', 'Pay Buyer', 'student', false),
  ('aaaaaaaa-0000-0000-0000-000000000004', 'pay_other@example.com', 'Pay Other', 'student', false)
ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, is_blocked = false;

INSERT INTO public.programs (id, slug, type, category, title, short_description, description, status, price_paise, promo_video_url, thumbnail_url, poster_image_url)
VALUES
  ('bbbbbbbb-0000-0000-0000-000000000001', 'paid-mastery-a', 'course', 'mental', 'Paid Mastery A', 'Short A', 'Desc A', 'published', 199900, 'https://youtube.com/watch?v=dQw4w9WgXcQ', 'https://cdn.example.com/a-thumb.webp', 'https://cdn.example.com/a-poster.webp'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'paid-mastery-b', 'course', 'emotional', 'Paid Mastery B', 'Short B', 'Desc B', 'published', 149900, NULL, 'https://cdn.example.com/b-thumb.webp', 'https://cdn.example.com/b-poster.webp')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.course_sections (id, program_id, title, sort_order)
VALUES ('bbbbbbbb-1111-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001', 'Module 1', 1)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.lessons (id, section_id, program_id, title, type, sort_order, is_published, is_free_preview)
VALUES ('bbbbbbbb-2222-0000-0000-000000000001', 'bbbbbbbb-1111-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001', 'Lesson 1', 'video', 1, true, true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.videos (id, lesson_id, original_filename, status)
VALUES ('bbbbbbbb-3333-0000-0000-000000000001', 'bbbbbbbb-2222-0000-0000-000000000001', 'l1.mp4', 'ready')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.lesson_media (lesson_id, video_id)
VALUES ('bbbbbbbb-2222-0000-0000-000000000001', 'bbbbbbbb-3333-0000-0000-000000000001')
ON CONFLICT (lesson_id) DO UPDATE SET video_id = EXCLUDED.video_id;

INSERT INTO public.bundles (id, title, slug, description, price_paise, is_published, status)
VALUES ('cccccccc-0000-0000-0000-000000000001', 'All-Access Bundle', 'all-access-bundle', 'Bundle A+B', 249900, true, 'published')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.bundle_items (bundle_id, program_id)
VALUES
  ('cccccccc-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001'),
  ('cccccccc-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000002')
ON CONFLICT DO NOTHING;

INSERT INTO public.coupons (id, code, discount_type, value, max_uses, per_user_limit, min_order_paise, max_discount_paise, applicable_bundle_ids, is_active)
VALUES
  ('dddddddd-0000-0000-0000-000000000001', 'BUNDLE20', 'percent', 20, 10, 1, 100000, 30000, ARRAY['cccccccc-0000-0000-0000-000000000001']::uuid[], true),
  ('dddddddd-0000-0000-0000-000000000002', 'FREEBIE100', 'percent', 100, 5, 1, 0, NULL, NULL, true)
ON CONFLICT (code) DO NOTHING;

-- 1-3: Paid free-preview bypass disabled & public promo trailer still intact
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-000000000004', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT is(
  public.can_view_lesson('bbbbbbbb-2222-0000-0000-000000000001'::uuid),
  false,
  'Unpaid student cannot view paid course lesson even when is_free_preview is true'
);

SELECT is(
  (public.get_lesson_playback_access('bbbbbbbb-2222-0000-0000-000000000001'::uuid)->>'allowed')::boolean,
  false,
  'Unpaid student denied video playback even when is_free_preview is true'
);

SELECT is(
  public.get_program_public('paid-mastery-a'::citext)->>'promo_video_url',
  'https://youtube.com/watch?v=dQw4w9WgXcQ',
  'Public marketing promo_video_url remains accessible separately from protected lessons'
);

-- 4-6: Coupon validation with bundle restriction, min order, and max_discount_paise cap
SELECT is(
  (public.validate_coupon('BUNDLE20', 'bbbbbbbb-0000-0000-0000-000000000001'::uuid, NULL, NULL)->>'valid')::boolean,
  false,
  'Bundle-only coupon rejected on single program checkout'
);

SELECT is(
  public.validate_coupon('BUNDLE20', NULL, NULL, 'cccccccc-0000-0000-0000-000000000001'::uuid)->>'error_code',
  NULL,
  'Bundle-targeted coupon succeeds on eligible bundle'
);

SELECT is(
  (public.validate_coupon('BUNDLE20', NULL, NULL, 'cccccccc-0000-0000-0000-000000000001'::uuid)->>'discount_paise')::integer,
  30000,
  'Coupon discount capped at max_discount_paise (30000 paise)'
);

-- 7-8: Strict XOR order constraint & direct table mutation refusal
RESET ROLE;
RESET request.jwt.claim.sub;
RESET request.jwt.claim.role;

SELECT throws_ok(
  $$ INSERT INTO public.orders (user_id, program_id, bundle_id, amount_paise) VALUES ('aaaaaaaa-0000-0000-0000-000000000003', 'bbbbbbbb-0000-0000-0000-000000000001', 'cccccccc-0000-0000-0000-000000000001', 1000) $$,
  '23514',
  NULL,
  'Orders check_order_item rejects setting both program_id and bundle_id'
);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-000000000002', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT throws_ok(
  $$ SELECT public.admin_list_orders() $$,
  '42501',
  NULL,
  'Staff role cannot invoke admin_list_orders financial RPC'
);

SELECT throws_ok(
  $$ SELECT public.admin_revenue_stats() $$,
  '42501',
  NULL,
  'Staff role cannot invoke admin_revenue_stats financial RPC'
);

-- 9-14: Bundle order atomic fulfillment, snapshot isolation, idempotency & cross-order payment guard
RESET ROLE;
RESET request.jwt.claim.sub;
RESET request.jwt.claim.role;

INSERT INTO public.orders (
  id, user_id, bundle_id, subtotal_paise, discount_paise, amount_paise, coupon_id,
  razorpay_order_id, razorpay_mode, status, item_snapshot
) VALUES (
  'eeeeeeee-0000-0000-0000-000000000001',
  'aaaaaaaa-0000-0000-0000-000000000003',
  'cccccccc-0000-0000-0000-000000000001',
  249900, 30000, 219900,
  'dddddddd-0000-0000-0000-000000000001',
  'order_BundleTest01',
  'test',
  'created',
  '{"type":"bundle","title":"All-Access Bundle","items":[{"program_id":"bbbbbbbb-0000-0000-0000-000000000001","title":"Paid Mastery A"},{"program_id":"bbbbbbbb-0000-0000-0000-000000000002","title":"Paid Mastery B"}]}'::jsonb
);

-- Alter bundle_items AFTER order snapshot was created to prove snapshot isolation
DELETE FROM public.bundle_items
WHERE bundle_id = 'cccccccc-0000-0000-0000-000000000001'
  AND program_id = 'bbbbbbbb-0000-0000-0000-000000000002';

SELECT is(
  (public.grant_enrollment(
    'eeeeeeee-0000-0000-0000-000000000001'::uuid,
    'pay_BundleTest01',
    'sig_BundleTest01',
    219900,
    'upi',
    '{"verified_via":"callback","fee":519,"tax":79}'::jsonb
  )).status,
  'active'::enrollment_status,
  'Bundle fulfillment activates enrollments'
);

-- Duplicate grant_enrollment call on bundle order must be idempotent and NOT double-increment coupon
SELECT is(
  (public.grant_enrollment(
    'eeeeeeee-0000-0000-0000-000000000001'::uuid,
    'pay_BundleTest01',
    'sig_BundleTest01',
    219900,
    'upi',
    '{"verified_via":"webhook"}'::jsonb
  )).status,
  'active'::enrollment_status,
  'Repeated grant_enrollment on bundle order short-circuits idempotently'
);

SELECT is(
  (SELECT used_count FROM public.coupons WHERE id = 'dddddddd-0000-0000-0000-000000000001'),
  1,
  'Bundle order idempotency increments coupon used_count strictly once'
);

SELECT is(
  (SELECT COUNT(*)::int FROM public.enrollments WHERE order_id = 'eeeeeeee-0000-0000-0000-000000000001' AND status = 'active'),
  2,
  'Bundle fulfillment grants all programs captured in order item_snapshot despite later bundle edit'
);

-- Cross-order payment replay check
INSERT INTO public.orders (
  id, user_id, program_id, subtotal_paise, discount_paise, amount_paise, razorpay_order_id, razorpay_mode, status
) VALUES (
  'eeeeeeee-0000-0000-0000-000000000002',
  'aaaaaaaa-0000-0000-0000-000000000004',
  'bbbbbbbb-0000-0000-0000-000000000001',
  199900, 0, 199900, 'order_OtherStudent01', 'test', 'created'
);

SELECT throws_ok(
  $$ SELECT public.grant_enrollment('eeeeeeee-0000-0000-0000-000000000002'::uuid, 'pay_BundleTest01', 'sig', 199900) $$,
  '42501',
  NULL,
  'Replaying existing Razorpay payment ID across unrelated order throws PAYMENT_ORDER_CONFLICT'
);

-- Late failure webhook MUST NOT downgrade paid order
SELECT is(
  (public.record_payment_failure(
    'eeeeeeee-0000-0000-0000-000000000001'::uuid,
    'pay_LateFail999',
    'BAD_REQUEST_ERROR',
    'Late webhook from abandoned attempt'
  )->>'ignored')::boolean,
  true,
  'Late payment failure ignores already-paid order without downgrading'
);

SELECT is(
  (SELECT status::text FROM public.orders WHERE id = 'eeeeeeee-0000-0000-0000-000000000001'),
  'paid',
  'Paid order remains paid after late payment failure event'
);

-- 15-16: Buyer now has lesson access & active video session before refund
INSERT INTO public.video_sessions (id, user_id, video_id, lesson_id, device_id, watermark_id, is_active)
VALUES (
  'ffffffff-0000-0000-0000-000000000001',
  'aaaaaaaa-0000-0000-0000-000000000003',
  'bbbbbbbb-3333-0000-0000-000000000001',
  'bbbbbbbb-2222-0000-0000-000000000001',
  'dev-hash-01',
  'wm-01',
  true
);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-000000000003', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT is(
  public.can_view_lesson('bbbbbbbb-2222-0000-0000-000000000001'::uuid),
  true,
  'Paid student can view protected course lesson after verified fulfillment'
);

-- Preserve learning progress before refund
INSERT INTO public.lesson_progress (user_id, lesson_id, completed, position_seconds)
VALUES ('aaaaaaaa-0000-0000-0000-000000000003', 'bbbbbbbb-2222-0000-0000-000000000001', true, 120);

-- 17-21: Partial refund enters refund_review; full refund revokes access, kills video_sessions, preserves history
RESET ROLE;
RESET request.jwt.claim.sub;
RESET request.jwt.claim.role;

SELECT is(
  (SELECT public.apply_razorpay_refund(
    'eeeeeeee-0000-0000-0000-000000000001'::uuid,
    (SELECT id FROM public.payments WHERE razorpay_payment_id = 'pay_BundleTest01'),
    'rfnd_Part001',
    'idem-part-001',
    50000,
    'partial',
    'Partial adjustment',
    'processed',
    'aaaaaaaa-0000-0000-0000-000000000001'::uuid
  )->>'is_full_refund')::boolean,
  false,
  'Partial refund recognized without full-refund revocation'
);

SELECT is(
  (SELECT fulfillment_status FROM public.orders WHERE id = 'eeeeeeee-0000-0000-0000-000000000001'),
  'refund_review',
  'Partial refund moves fulfillment_status to refund_review for admin inspection'
);

SELECT is(
  (SELECT public.apply_razorpay_refund(
    'eeeeeeee-0000-0000-0000-000000000001'::uuid,
    (SELECT id FROM public.payments WHERE razorpay_payment_id = 'pay_BundleTest01'),
    'rfnd_Full002',
    'idem-full-002',
    169900,
    'full',
    'Complete cancellation',
    'processed',
    'aaaaaaaa-0000-0000-0000-000000000001'::uuid
  )->>'is_full_refund')::boolean,
  true,
  'Cumulative refunds reaching order total trigger full refund status'
);

SELECT is(
  (SELECT is_active FROM public.video_sessions WHERE id = 'ffffffff-0000-0000-0000-000000000001'),
  false,
  'Full refund immediately terminates active video_sessions for revoked courses'
);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-000000000003', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT is(
  public.can_view_lesson('bbbbbbbb-2222-0000-0000-000000000001'::uuid),
  false,
  'Full refund immediately revokes lesson access'
);

SELECT is(
  jsonb_array_length(public.get_my_programs()),
  0,
  'Refunded courses are immediately excluded from get_my_programs()'
);

SELECT is(
  (SELECT COUNT(*)::int FROM public.lesson_progress WHERE user_id = 'aaaaaaaa-0000-0000-0000-000000000003'),
  1,
  'Historical learning progress rows are preserved across refunds'
);

-- 22-24: Admin financial telemetry + 100% coupon zero-value fulfillment
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-000000000001', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT is(
  (public.admin_list_orders('{"refund_status":"full"}'::jsonb, 'pay_BundleTest01', 10, 0)->>'total_count')::int,
  1,
  'Admin admin_list_orders searches payment IDs and filters by refund_status'
);

RESET ROLE;
RESET request.jwt.claim.sub;
RESET request.jwt.claim.role;

INSERT INTO public.orders (
  id, user_id, program_id, subtotal_paise, discount_paise, amount_paise, coupon_id,
  razorpay_order_id, razorpay_mode, status
) VALUES (
  'eeeeeeee-0000-0000-0000-000000000003',
  'aaaaaaaa-0000-0000-0000-000000000004',
  'bbbbbbbb-0000-0000-0000-000000000002',
  149900, 149900, 0,
  'dddddddd-0000-0000-0000-000000000002',
  NULL,
  'test',
  'created'
);

SELECT is(
  (public.grant_enrollment(
    'eeeeeeee-0000-0000-0000-000000000003'::uuid,
    NULL,
    NULL,
    0,
    'coupon_free',
    '{"verified_via":"free_coupon"}'::jsonb
  )).source::text,
  'coupon_free',
  '100%-coupon zero-value order fulfills atomically as coupon_free without Razorpay payment'
);

-- 27-33: Refunded student repurchases single programme cleanly; prior records kept & old refund replay cannot revoke new access; manual revocation still blocks
RESET ROLE;
RESET request.jwt.claim.sub;
RESET request.jwt.claim.role;

INSERT INTO public.orders (
  id, user_id, program_id, subtotal_paise, discount_paise, amount_paise,
  razorpay_order_id, razorpay_mode, status, item_snapshot
) VALUES (
  'eeeeeeee-0000-0000-0000-000000000004',
  'aaaaaaaa-0000-0000-0000-000000000003',
  'bbbbbbbb-0000-0000-0000-000000000001',
  199900, 0, 199900,
  'order_Repurchase01',
  'test',
  'created',
  '{"type":"program","id":"bbbbbbbb-0000-0000-0000-000000000001","title":"Paid Mastery A"}'::jsonb
);

SELECT is(
  (public.grant_enrollment(
    'eeeeeeee-0000-0000-0000-000000000004'::uuid,
    'pay_Repurchase01',
    'sig_repurchase_01',
    199900,
    'upi',
    '{"verified_via":"callback"}'::jsonb
  )).status::text,
  'active',
  'Repurchasing a previously refunded program reactivates the enrollment via the new paid order'
);

SELECT is(
  (SELECT COUNT(*)::int FROM public.enrollments
   WHERE user_id = 'aaaaaaaa-0000-0000-0000-000000000003'
     AND program_id = 'bbbbbbbb-0000-0000-0000-000000000001'),
  1,
  'Repurchase reuses the user-program enrollment row without creating duplicate enrollments'
);

SELECT lives_ok(
  $$ SELECT public.apply_razorpay_refund(
       'eeeeeeee-0000-0000-0000-000000000001'::uuid,
       (SELECT id FROM public.payments WHERE razorpay_payment_id = 'pay_BundleTest01'),
       'rfnd_Full002',
       'reconcile:rfnd_Full002',
       169900,
       'full',
       'Delayed reconciliation replay on old refunded order',
       'processed',
       'aaaaaaaa-0000-0000-0000-000000000001'::uuid
     ) $$,
  'Idempotent reconciliation replay on previously refunded order succeeds cleanly'
);

SELECT is(
  (SELECT status::text FROM public.enrollments
   WHERE user_id = 'aaaaaaaa-0000-0000-0000-000000000003'
     AND program_id = 'bbbbbbbb-0000-0000-0000-000000000001'),
  'active',
  'Reconciling an older refunded order does NOT revoke the newly repurchased active enrollment'
);

SELECT is(
  (SELECT COUNT(*)::int FROM public.orders
   WHERE user_id = 'aaaaaaaa-0000-0000-0000-000000000003'
     AND id IN ('eeeeeeee-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-000000000004')),
  2,
  'Both the original refunded order and the new paid order are preserved in financial history'
);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-000000000003', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT is(
  public.can_view_lesson('bbbbbbbb-2222-0000-0000-000000000001'::uuid),
  true,
  'Repurchased active enrollment restores lesson playback authorization'
);

RESET ROLE;
RESET request.jwt.claim.sub;
RESET request.jwt.claim.role;
SELECT set_config('app.trusted_enrollment', 'true', true);
UPDATE public.enrollments
SET status = 'revoked', updated_at = NOW()
WHERE user_id = 'aaaaaaaa-0000-0000-0000-000000000003'
  AND program_id = 'bbbbbbbb-0000-0000-0000-000000000001';

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-0000-0000-0000-000000000003', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT is(
  (public.get_program_enrolled('paid-mastery-a')->'enrollment'->>'status'),
  'revoked',
  'Manual revocation preserves revoked status for UI/API repurchase blocking'
);

SELECT * FROM finish();
ROLLBACK;
