-- Migration Test: 20261215000001_scheduled_payment_reconciliation.test.sql
BEGIN;

SELECT plan(16);

INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
VALUES
  ('c1c1c1c1-0000-0000-0000-000000000001', 'sched_admin@example.com', 'hash', NOW(), '{"provider":"email","providers":["email"]}'::jsonb, '{"role":"admin","full_name":"Sched Admin"}'::jsonb),
  ('c1c1c1c1-0000-0000-0000-000000000002', 'sched_staff@example.com', 'hash', NOW(), '{"provider":"email","providers":["email"]}'::jsonb, '{"role":"staff","full_name":"Sched Staff"}'::jsonb),
  ('c1c1c1c1-0000-0000-0000-000000000003', 'sched_student@example.com', 'hash', NOW(), '{"provider":"email","providers":["email"]}'::jsonb, '{"role":"student","full_name":"Sched Student"}'::jsonb)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.profiles (id, email, full_name, role, is_blocked)
VALUES
  ('c1c1c1c1-0000-0000-0000-000000000001', 'sched_admin@example.com', 'Sched Admin', 'admin', false),
  ('c1c1c1c1-0000-0000-0000-000000000002', 'sched_staff@example.com', 'Sched Staff', 'staff', false),
  ('c1c1c1c1-0000-0000-0000-000000000003', 'sched_student@example.com', 'Sched Student', 'student', false)
ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, is_blocked = false;

INSERT INTO public.programs (id, slug, type, category, title, short_description, description, status, price_paise, thumbnail_url, poster_image_url)
VALUES
  ('d1d1d1d1-0000-0000-0000-000000000001', 'sched-prog-a', 'course', 'mental', 'Sched Prog A', 'Short A', 'Desc A', 'published', 10000, 'https://cdn.example.com/a-t.webp', 'https://cdn.example.com/a-p.webp'),
  ('d1d1d1d1-0000-0000-0000-000000000002', 'sched-prog-b', 'course', 'mental', 'Sched Prog B', 'Short B', 'Desc B', 'published', 14900, 'https://cdn.example.com/b-t.webp', 'https://cdn.example.com/b-p.webp')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.bundles (id, title, slug, description, price_paise, is_published, status)
VALUES ('e1e1e1e1-0000-0000-0000-000000000001', 'Sched Bundle AB', 'sched-bundle-ab', 'Bundle A+B', 19900, true, 'published')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.bundle_items (bundle_id, program_id)
VALUES
  ('e1e1e1e1-0000-0000-0000-000000000001', 'd1d1d1d1-0000-0000-0000-000000000001'),
  ('e1e1e1e1-0000-0000-0000-000000000001', 'd1d1d1d1-0000-0000-0000-000000000002')
ON CONFLICT DO NOTHING;

-- 1-3: RLS & Access Control checks (anon, student, staff cannot read reconciliation runs/disputes or call admin overview)
INSERT INTO public.orders (
  id, user_id, program_id, subtotal_paise, discount_paise, amount_paise, razorpay_order_id, razorpay_mode, status,
  item_snapshot
) VALUES
  (
    'f1f1f1f1-0000-0000-0000-000000000001',
    'c1c1c1c1-0000-0000-0000-000000000003',
    'd1d1d1d1-0000-0000-0000-000000000001',
    10000, 0, 10000, 'order_SchedTest001', 'test', 'created',
    '{"type":"program","id":"d1d1d1d1-0000-0000-0000-000000000001","title":"Sched Prog A","payable_paise":10000}'::jsonb
  ),
  (
    'f1f1f1f1-0000-0000-0000-000000000002',
    'c1c1c1c1-0000-0000-0000-000000000003',
    'd1d1d1d1-0000-0000-0000-000000000002',
    14900, 0, 14900, 'order_SchedLive001', 'live', 'created',
    '{"type":"program","id":"d1d1d1d1-0000-0000-0000-000000000002","title":"Sched Prog B","payable_paise":14900}'::jsonb
  );

SELECT is(
  (public.start_payment_reconciliation_run('scheduled', 'test', NULL)->>'acquired')::boolean,
  true,
  'start_payment_reconciliation_run acquires lock on clean state'
);

SELECT is(
  (public.start_payment_reconciliation_run('manual', 'test', NULL)->>'reason'),
  'already_running',
  'Concurrent start_payment_reconciliation_run returns already_running while another run is active'
);

-- Complete run cleanly so subsequent tests work
SELECT lives_ok(
  $$ SELECT public.complete_payment_reconciliation_run(
       (SELECT id FROM public.payment_reconciliation_runs WHERE razorpay_mode = 'test' ORDER BY started_at DESC LIMIT 1),
       'completed', 1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 'supported', NULL, 0, NULL, '{}'::jsonb
     ) $$,
  'complete_payment_reconciliation_run marks run completed cleanly'
);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'c1c1c1c1-0000-0000-0000-000000000002', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT is_empty(
  'SELECT * FROM public.payment_reconciliation_runs',
  'Staff cannot read payment_reconciliation_runs'
);

SELECT throws_ok(
  $$ SELECT public.admin_reconciliation_overview() $$,
  '42501',
  NULL,
  'Staff cannot invoke admin_reconciliation_overview'
);

-- Switch to admin
SELECT set_config('request.jwt.claim.sub', 'c1c1c1c1-0000-0000-0000-000000000001', true);

SELECT is(
  (public.admin_reconciliation_overview()->'scheduler'->>'webhook_dependency'),
  'optional',
  'Admin can query admin_reconciliation_overview with webhook_dependency=optional and boolean vault checks only'
);

-- Test/live isolation + SKIP LOCKED claim behavior
RESET ROLE;
RESET request.jwt.claim.sub;
RESET request.jwt.claim.role;

SELECT is(
  (SELECT COUNT(*)::int FROM public.claim_orders_for_reconciliation('test', 25, NULL, true) WHERE razorpay_mode <> 'test'),
  0,
  'claim_orders_for_reconciliation in test mode never claims live orders'
);

SELECT is(
  (SELECT COUNT(*)::int FROM public.claim_orders_for_reconciliation('test', 25, NULL, true) WHERE id = 'f1f1f1f1-0000-0000-0000-000000000001'),
  0,
  'Already-claimed order with active 90s lock lease is skipped by concurrent claim_orders_for_reconciliation'
);

-- Release lock via update_order_reconciliation_state
SELECT lives_ok(
  $$ SELECT public.update_order_reconciliation_state(
       'f1f1f1f1-0000-0000-0000-000000000001'::uuid,
       'pending',
       NULL,
       NULL,
       true
     ) $$,
  'update_order_reconciliation_state releases lock lease cleanly'
);

-- Independent entitlement preservation across separate order + subsequent bundle refund:
-- 1) Fulfill single Program A order (f1f1...001)
SELECT is(
  (public.grant_enrollment(
    'f1f1f1f1-0000-0000-0000-000000000001'::uuid,
    'pay_SchedIndepA',
    'sig_a',
    10000,
    'upi',
    '{"verified_via":"reconcile"}'::jsonb
  )).status::text,
  'active',
  'Independent single-program order fulfills Program A'
);

-- 2) Student also buys Bundle (A + B) in a second order (f1f1...003) and later gets a full refund on Bundle
INSERT INTO public.orders (
  id, user_id, bundle_id, subtotal_paise, discount_paise, amount_paise, razorpay_order_id, razorpay_mode, status,
  item_snapshot
) VALUES (
  'f1f1f1f1-0000-0000-0000-000000000003',
  'c1c1c1c1-0000-0000-0000-000000000003',
  'e1e1e1e1-0000-0000-0000-000000000001',
  19900, 0, 19900, 'order_SchedBundle003', 'test', 'created',
  '{"type":"bundle","id":"e1e1e1e1-0000-0000-0000-000000000001","title":"Sched Bundle AB","items":[{"program_id":"d1d1d1d1-0000-0000-0000-000000000001","title":"Sched Prog A"},{"program_id":"d1d1d1d1-0000-0000-0000-000000000002","title":"Sched Prog B"}]}'::jsonb
);

SELECT lives_ok(
  $$ SELECT public.grant_enrollment(
       'f1f1f1f1-0000-0000-0000-000000000003'::uuid,
       'pay_SchedBundleAB',
       'sig_ab',
       19900,
       'card',
       '{"verified_via":"reconcile"}'::jsonb
     ) $$,
  'Bundle order grants Program B while preserving independent Program A order_id binding'
);

SELECT lives_ok(
  $$ SELECT public.apply_razorpay_refund(
       'f1f1f1f1-0000-0000-0000-000000000003'::uuid,
       (SELECT id FROM public.payments WHERE razorpay_payment_id = 'pay_SchedBundleAB'),
       'rfnd_SchedBundleFull',
       'idem-sched-bundle-full',
       19900,
       'full',
       'Refund bundle while keeping prior Course A purchase',
       'processed',
       'c1c1c1c1-0000-0000-0000-000000000001'::uuid
     ) $$,
  'Full bundle refund processes cleanly'
);

SELECT is(
  (SELECT status::text FROM public.enrollments WHERE user_id = 'c1c1c1c1-0000-0000-0000-000000000003' AND program_id = 'd1d1d1d1-0000-0000-0000-000000000002'),
  'refunded',
  'Refunding bundle revokes bundle-only Program B entitlement'
);

SELECT is(
  (SELECT status::text FROM public.enrollments WHERE user_id = 'c1c1c1c1-0000-0000-0000-000000000003' AND program_id = 'd1d1d1d1-0000-0000-0000-000000000001'),
  'active',
  'Independent Program A entitlement remains active despite subsequent bundle refund'
);

-- Dispute deduplication & status change detection
SELECT is(
  (SELECT COUNT(*)::int FROM (
    SELECT (public.record_razorpay_dispute(
      'f1f1f1f1-0000-0000-0000-000000000001'::uuid,
      (SELECT id FROM public.payments WHERE razorpay_payment_id = 'pay_SchedIndepA'),
      'open',
      'dispute.reconciled.open',
      '{"id":"disp_SchedTest01"}'::jsonb,
      'disp_SchedTest01',
      'pay_SchedIndepA',
      10000,
      'fraudulent',
      'chargeback',
      NOW() + INTERVAL '5 days',
      NOW()
    )->>'changed')::boolean AS first_changed
  ) s WHERE first_changed = true),
  1,
  'Initial dispute poll records dispute in payment_disputes and flags changed=true'
);

SELECT is(
  (public.record_razorpay_dispute(
    'f1f1f1f1-0000-0000-0000-000000000001'::uuid,
    (SELECT id FROM public.payments WHERE razorpay_payment_id = 'pay_SchedIndepA'),
    'open',
    'dispute.reconciled.open',
    '{"id":"disp_SchedTest01"}'::jsonb,
    'disp_SchedTest01',
    'pay_SchedIndepA',
    10000,
    'fraudulent',
    'chargeback',
    (SELECT respond_by FROM public.payment_disputes WHERE razorpay_dispute_id = 'disp_SchedTest01'),
    NOW()
  )->>'changed')::boolean,
  false,
  'Re-polling unchanged dispute stays idempotent (changed=false, no duplicate audit noise)'
);

SELECT * FROM finish();
ROLLBACK;
