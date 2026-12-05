-- pgTAP Test Suite: Step 14 Security & Free Challenge Hardening

BEGIN;
SELECT plan(19);

-- Seed isolated fixtures for free-challenge, capacity, draft, paid, review, and order security tests
RESET ROLE;

DO $$
BEGIN
  -- Fresh non-enrolled unblocked student
  INSERT INTO auth.users (id, instance_id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role, created_at, updated_at)
  VALUES (
    '77777777-7777-7777-7777-777777777771'::uuid,
    '00000000-0000-0000-0000-000000000000'::uuid,
    'step14.student1@example.com',
    'not-used',
    NOW(),
    '{"provider":"google","providers":["google"]}'::jsonb,
    '{"full_name":"Step14 Student 1"}'::jsonb,
    'authenticated',
    'authenticated',
    NOW(),
    NOW()
  ) ON CONFLICT (id) DO NOTHING;

  INSERT INTO auth.users (id, instance_id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role, created_at, updated_at)
  VALUES (
    '77777777-7777-7777-7777-777777777772'::uuid,
    '00000000-0000-0000-0000-000000000000'::uuid,
    'step14.student2@example.com',
    'not-used',
    NOW(),
    '{"provider":"google","providers":["google"]}'::jsonb,
    '{"full_name":"Step14 Student 2"}'::jsonb,
    'authenticated',
    'authenticated',
    NOW(),
    NOW()
  ) ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.profiles (id, full_name, role, is_blocked)
  VALUES
    ('77777777-7777-7777-7777-777777777771'::uuid, 'Step14 Student 1', 'student', false),
    ('77777777-7777-7777-7777-777777777772'::uuid, 'Step14 Student 2', 'student', false)
  ON CONFLICT (id) DO UPDATE SET role = 'student', is_blocked = false;

  -- Free published 1-seat challenge (for capacity & idempotency tests)
  INSERT INTO public.programs (
    id, title, slug, short_description, description, type, category, price_paise, status,
    max_seats, thumbnail_url, poster_image_url
  ) VALUES (
    'f1400000-0000-0000-0000-000000000001'::uuid,
    'Free December Clarity Challenge',
    'free-december-clarity',
    'A free 7-day guided clarity sprint.',
    '<p>Structured daily calls and tasks.</p>',
    'challenge',
    'mental',
    0,
    'published',
    1,
    'https://img.test/f14-thumb.webp',
    'https://img.test/f14-poster.webp'
  ) ON CONFLICT (id) DO UPDATE SET status = 'published', price_paise = 0, max_seats = 1, deleted_at = NULL;

  INSERT INTO public.program_sessions (id, program_id, day_number, title, scheduled_at, status)
  VALUES (
    'f1410000-0000-0000-0000-000000000001'::uuid,
    'f1400000-0000-0000-0000-000000000001'::uuid,
    1,
    'Day 1 Live Session',
    NOW() + INTERVAL '2 hours',
    'scheduled'
  ) ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.session_links (session_id, live_url, link_published_at)
  VALUES (
    'f1410000-0000-0000-0000-000000000001'::uuid,
    'https://zoom.us/j/secret-step14-meeting',
    NOW()
  ) ON CONFLICT (session_id) DO UPDATE SET live_url = 'https://zoom.us/j/secret-step14-meeting', link_published_at = NOW();

  -- Free draft challenge (must NEVER be joinable)
  INSERT INTO public.programs (
    id, title, slug, short_description, description, type, category, price_paise, status
  ) VALUES (
    'f1400000-0000-0000-0000-000000000002'::uuid,
    'Secret Free Draft Challenge',
    'secret-free-draft',
    'Unpublished draft challenge.',
    'Internal draft.',
    'challenge',
    'emotional',
    0,
    'draft'
  ) ON CONFLICT (id) DO UPDATE SET status = 'draft', price_paise = 0, deleted_at = NULL;

  -- Draft announcement (must remain hidden from students)
  INSERT INTO public.announcements (id, title, body, audience, is_draft, publish_at)
  VALUES (
    'f1420000-0000-0000-0000-000000000001'::uuid,
    'Secret Draft Broadcast',
    'Internal unpublished copy',
    'all',
    true,
    NOW() - INTERVAL '5 minutes'
  ) ON CONFLICT (id) DO UPDATE SET is_draft = true, publish_at = NOW() - INTERVAL '5 minutes';
END $$;

-- 1. Anonymous user cannot call get_program_enrolled or read certificates
SET ROLE anon;
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT set_config('request.jwt.claim.role', 'anon', true);

SELECT throws_ok(
  $$ SELECT public.get_program_enrolled('free-december-clarity') $$,
  '42501',
  NULL,
  'Anonymous caller cannot execute get_program_enrolled'
);

SELECT is_empty(
  $$ SELECT * FROM public.certificates $$,
  'Anonymous caller cannot enumerate certificates table'
);

-- 2. Student 1 enroll_free works cleanly WITHOUT prior trusted session config, is idempotent, and sends notification
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '77777777-7777-7777-7777-777777777771', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT is(
  (public.enroll_free('f1400000-0000-0000-0000-000000000001'::uuid)->>'ok'),
  'true',
  'Real student can enroll in published free challenge via enroll_free'
);

SELECT is(
  (public.enroll_free('f1400000-0000-0000-0000-000000000001'::uuid)->>'already_enrolled'),
  'true',
  'Duplicate enroll_free call is idempotent and returns already_enrolled=true'
);

SELECT is(
  (SELECT COUNT(*)::int FROM public.notifications WHERE user_id = '77777777-7777-7777-7777-777777777771'::uuid AND link_url LIKE '%free-december-clarity%'),
  1,
  'Welcome notification is created once on duplicate enroll_free'
);

-- 3. Draft & Paid programs rejected by enroll_free
SELECT throws_ok(
  $$ SELECT public.enroll_free('f1400000-0000-0000-0000-000000000002'::uuid) $$,
  'Program is not currently open for enrollment',
  'Draft free program cannot be joined via enroll_free'
);

SELECT throws_ok(
  $$ SELECT public.enroll_free('c2222222-2222-2222-2222-222222222222'::uuid) $$,
  'Program requires payment and cannot be enrolled for free',
  'Paid program cannot be enrolled via enroll_free'
);

-- 4. Student 2 blocked by max_seats=1 capacity
SELECT set_config('request.jwt.claim.sub', '77777777-7777-7777-7777-777777777772', true);
SELECT throws_ok(
  $$ SELECT public.enroll_free('f1400000-0000-0000-0000-000000000001'::uuid) $$,
  'Cohort is full. No seats remaining',
  'Capacity check blocks enrollment once max_seats is full'
);

-- 5. Non-enrolled Student 2 cannot inspect sessions via get_program_enrolled or complete tasks
SELECT is(
  jsonb_array_length(public.get_program_enrolled('free-december-clarity')->'sessions'),
  0,
  'Non-enrolled student gets empty sessions array from get_program_enrolled'
);

SELECT is(
  public.get_program_enrolled('secret-free-draft'),
  NULL::jsonb,
  'Non-enrolled student gets NULL for draft programs from get_program_enrolled'
);

SELECT throws_ok(
  $$ SELECT public.complete_task('f1410000-0000-0000-0000-000000000001'::uuid, true) $$,
  '42501',
  NULL,
  'Non-enrolled student cannot complete tasks for unowned session'
);

-- 6. Student cannot forge orders or call grant_enrollment
SELECT throws_ok(
  $$ INSERT INTO public.orders (user_id, program_id, amount_paise, status) VALUES ('77777777-7777-7777-7777-777777777772'::uuid, 'c2222222-2222-2222-2222-222222222222'::uuid, 0, 'paid') $$,
  '42501',
  NULL,
  'Student cannot insert forged order rows'
);

SELECT throws_ok(
  $$ SELECT public.grant_enrollment('99999999-9999-9999-9999-999999999999'::uuid) $$,
  '42501',
  NULL,
  'Student cannot execute grant_enrollment'
);

-- 7. Draft announcements hidden & student cannot self-approve review
SELECT is_empty(
  $$ SELECT * FROM public.announcements WHERE id = 'f1420000-0000-0000-0000-000000000001'::uuid $$,
  'Draft announcements are invisible to students even after legacy policy cleanup'
);

SELECT set_config('request.jwt.claim.sub', '77777777-7777-7777-7777-777777777771', true);
INSERT INTO public.reviews (id, user_id, program_id, rating, title, body, status)
VALUES (
  'f1430000-0000-0000-0000-000000000001'::uuid,
  '77777777-7777-7777-7777-777777777771'::uuid,
  'f1400000-0000-0000-0000-000000000001'::uuid,
  5,
  'Great challenge',
  'Very helpful structured routine.',
  'approved'
);

SELECT is(
  (SELECT status FROM public.reviews WHERE id = 'f1430000-0000-0000-0000-000000000001'::uuid),
  'pending',
  'Student-submitted review is forced to pending and cannot self-approve'
);

SELECT throws_ok(
  $$ UPDATE public.reviews SET status = 'approved' WHERE id = 'f1430000-0000-0000-0000-000000000001'::uuid $$,
  '42501',
  NULL,
  'Student cannot self-approve own review via UPDATE'
);

-- 8. Revoked student loses link access & cannot re-enroll via enroll_free
RESET ROLE;
UPDATE public.enrollments
SET status = 'revoked', updated_at = NOW()
WHERE user_id = '77777777-7777-7777-7777-777777777771'::uuid
  AND program_id = 'f1400000-0000-0000-0000-000000000001'::uuid;

SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '77777777-7777-7777-7777-777777777771', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT is(
  (public.get_session_link('f1410000-0000-0000-0000-000000000001'::uuid)->>'reason'),
  'not_enrolled',
  'Revoked student cannot retrieve protected session_links via get_session_link'
);

SELECT throws_ok(
  $$ SELECT public.enroll_free('f1400000-0000-0000-0000-000000000001'::uuid) $$,
  '42501',
  NULL,
  'Revoked student cannot silently resurrect access via enroll_free'
);

-- 9. Blocked enrolled user fails has_active_enrollment()
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT set_config('request.jwt.claim.role', '', true);
UPDATE public.profiles SET is_blocked = true WHERE id = '33333333-3333-3333-3333-333333333333'::uuid;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT is(
  public.has_active_enrollment('c1111111-1111-1111-1111-111111111111'::uuid),
  false,
  'Blocked student immediately fails has_active_enrollment RLS guard'
);

SELECT * FROM finish();
ROLLBACK;
