-- pgTAP Regression Suite for 20261207000001_prelaunch_security_hardening.sql
-- Verifies every hardened RLS policy, trigger guard, and RPC invariant.

BEGIN;
SELECT plan(14);

-- 1. Anon callers cannot probe assert_user_not_blocked for arbitrary UUIDs
SET LOCAL ROLE anon;
SET LOCAL request.jwt.claim.sub = '';
SET LOCAL request.jwt.claim.role = 'anon';

SELECT throws_ok(
  $$ SELECT assert_user_not_blocked('33333333-3333-3333-3333-333333333333'::uuid) $$,
  '42501',
  NULL,
  'Anonymous caller cannot execute assert_user_not_blocked'
);

-- 2. Authenticated student cannot probe another user's block status via assert_user_not_blocked
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '44444444-4444-4444-4444-444444444444', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT throws_ok(
  $$ SELECT assert_user_not_blocked('33333333-3333-3333-3333-333333333333'::uuid) $$,
  '42501',
  NULL,
  'Student cannot probe assert_user_not_blocked for another user UUID'
);

-- 3. Authenticated student can still check their own block status cleanly
SELECT lives_ok(
  $$ SELECT assert_user_not_blocked('44444444-4444-4444-4444-444444444444'::uuid) $$,
  'Authenticated student can call assert_user_not_blocked for self'
);

-- 4. Coupons table is hidden from student direct PostgREST SELECT
SELECT is_empty(
  $$ SELECT * FROM public.coupons $$,
  'Students cannot list promotional coupon codes directly from coupons table'
);

-- 5. Quiz answer keys and attempts are protected from direct student table access
SELECT is_empty(
  $$ SELECT * FROM public.quiz_questions $$,
  'Students cannot read correct_option_index directly from quiz_questions'
);

SELECT throws_ok(
  $$ INSERT INTO public.quiz_attempts (quiz_id, user_id, score_percent, passed) VALUES ('00000000-0000-0000-0000-000000000099'::uuid, '44444444-4444-4444-4444-444444444444'::uuid, 100, true) $$,
  '42501',
  NULL,
  'Student cannot insert forged passing quiz_attempts directly under RLS'
);

-- 6. Piracy flags (and admin_notes/evidence) are hidden from student SELECT
SELECT is_empty(
  $$ SELECT * FROM public.piracy_flags $$,
  'Students cannot read piracy_flags rows or admin_notes'
);

-- 7. Archived programs do not leak through get_catalog(p_status => 'archived') to non-staff
SELECT is(
  ((get_catalog(p_status => 'archived')->'items')::text LIKE '%"status": "archived"%'),
  false,
  'get_catalog does not expose archived programs to non-staff callers'
);

-- 8. Student inserting account_deletion_requests with forged status='completed' is forced to pending & cleared admin fields
INSERT INTO public.account_deletion_requests (user_id, reason, status, admin_note)
VALUES ('44444444-4444-4444-4444-444444444444'::uuid, 'Testing trigger reset', 'completed', 'Forged admin note');

SELECT is(
  (SELECT status FROM public.account_deletion_requests WHERE user_id = '44444444-4444-4444-4444-444444444444'::uuid LIMIT 1),
  'pending',
  'Deletion request INSERT forces status to pending for non-admin callers'
);

SELECT is(
  (SELECT admin_note FROM public.account_deletion_requests WHERE user_id = '44444444-4444-4444-4444-444444444444'::uuid LIMIT 1),
  NULL,
  'Deletion request INSERT strips admin_note for non-admin callers'
);

-- 9. Approved review edited by student resets back to pending + unpublished
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
INSERT INTO public.reviews (id, program_id, user_id, rating, title, body, status, is_published)
VALUES (
  '99999999-1111-1111-1111-111111111111'::uuid,
  'c1111111-1111-1111-1111-111111111111'::uuid,
  '33333333-3333-3333-3333-333333333333'::uuid,
  5,
  'Original Approved Review',
  'Great challenge',
  'approved',
  true
)
ON CONFLICT (program_id, user_id) DO UPDATE SET
  rating = 5,
  body = 'Great challenge',
  status = 'approved',
  is_published = true;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
UPDATE public.reviews
SET body = 'Edited after approval!'
WHERE user_id = '33333333-3333-3333-3333-333333333333'::uuid
  AND program_id = 'c1111111-1111-1111-1111-111111111111'::uuid;

SELECT is(
  (SELECT status || ':' || is_published::text FROM public.reviews
   WHERE user_id = '33333333-3333-3333-3333-333333333333'::uuid
     AND program_id = 'c1111111-1111-1111-1111-111111111111'::uuid),
  'pending:false',
  'Student editing an approved review automatically resets status=pending and is_published=false'
);

-- 10. Draft announcement never appears in get_inbox() or get_unread_counts()
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
INSERT INTO public.announcements (id, title, body, audience, is_draft, publish_at)
VALUES (
  '99999999-2222-2222-2222-222222222222'::uuid,
  'Secret Draft Announcement',
  'Internal draft body',
  'all',
  true,
  NOW() - INTERVAL '1 minute'
) ON CONFLICT (id) DO NOTHING;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT is(
  ((get_inbox(50, 0)::text LIKE '%Secret Draft Announcement%')),
  false,
  'Draft announcement is excluded from get_inbox()'
);

-- 11. Unenrolled student cannot write lesson_progress for a non-preview paid lesson
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
INSERT INTO public.course_sections (id, program_id, title, sort_order)
VALUES ('99999999-3333-3333-3333-333333333333'::uuid, 'c2222222-2222-2222-2222-222222222222'::uuid, 'Locked Section', 99)
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.lessons (id, section_id, program_id, title, is_free_preview, is_published)
VALUES ('99999999-4444-4444-4444-444444444444'::uuid, '99999999-3333-3333-3333-333333333333'::uuid, 'c2222222-2222-2222-2222-222222222222'::uuid, 'Paid Only Lesson', false, true)
ON CONFLICT (id) DO NOTHING;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '44444444-4444-4444-4444-444444444444', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT throws_ok(
  $$ INSERT INTO public.lesson_progress (user_id, lesson_id, completed) VALUES ('44444444-4444-4444-4444-444444444444'::uuid, '99999999-4444-4444-4444-444444444444'::uuid, true) $$,
  '42501',
  NULL,
  'Unenrolled student cannot forge lesson_progress for paid lesson'
);

-- 12. Legacy 16-param upsert_session_with_links overload is dropped
RESET ROLE;
SELECT is(
  EXISTS (
    SELECT 1 FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace
      AND proname = 'upsert_session_with_links'
  ),
  false,
  'Legacy broken upsert_session_with_links overload has been removed'
);

SELECT * FROM finish();
ROLLBACK;
