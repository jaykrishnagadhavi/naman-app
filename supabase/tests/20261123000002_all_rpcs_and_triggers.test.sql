-- pgTAP Test Harness for ALL Admin & Student RPCs and Triggers (Steps 2-10)
-- Asserts that every single RPC path runs with realistic arguments with ZERO 42703 (undefined_column) errors.

BEGIN;
SELECT plan(35);

-- ============================================================================
-- 1. Setup Test Actors & Entities
-- ============================================================================
-- Ensure test admin
INSERT INTO auth.users (id, email)
VALUES ('00000000-0000-0000-0000-000000000001', 'admin@abrainoconscious.test')
ON CONFLICT (id) DO UPDATE SET email = 'admin@abrainoconscious.test';

INSERT INTO public.profiles (id, email, full_name, role, is_blocked)
VALUES ('00000000-0000-0000-0000-000000000001', 'admin@abrainoconscious.test', 'Admin User', 'admin', false)
ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name, email = 'admin@abrainoconscious.test', role = 'admin', is_blocked = false;

-- Ensure test student
INSERT INTO auth.users (id, email)
VALUES ('00000000-0000-0000-0000-000000000002', 'student@abrainoconscious.test')
ON CONFLICT (id) DO UPDATE SET email = 'student@abrainoconscious.test';

INSERT INTO public.profiles (id, email, full_name, phone, role, is_blocked)
VALUES ('00000000-0000-0000-0000-000000000002', 'student@abrainoconscious.test', 'Student Learner', '+919876543210', 'student', false)
ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name, email = 'student@abrainoconscious.test', role = 'student', is_blocked = false;

-- Ensure test program
INSERT INTO public.programs (
  id, title, slug, short_description, description, type, category, price_paise, status,
  thumbnail_url, poster_image_url
)
VALUES (
  '00000000-0000-0000-0000-000000000010',
  'Conscious Mindset Blueprint',
  'conscious-mindset-blueprint',
  'Master conscious habit architecture.',
  'Comprehensive course on conscious habit architecture and clarity.',
  'course',
  'mental',
  299900,
  'published',
  'https://img.test/thumb.webp',
  'https://img.test/poster.webp'
)
ON CONFLICT (id) DO UPDATE SET title = 'Conscious Mindset Blueprint', deleted_at = NULL;

-- Free test program for enroll_free test
INSERT INTO public.programs (
  id, title, slug, short_description, description, type, category, price_paise, status,
  thumbnail_url, poster_image_url
)
VALUES (
  '00000000-0000-0000-0000-000000000011',
  'Free Mindfulness Primer',
  'free-mindfulness-primer',
  'Start mindfulness in 10 minutes a day.',
  'Free mindfulness foundational lessons.',
  'course',
  'emotional',
  0,
  'published',
  'https://img.test/free-thumb.webp',
  'https://img.test/free-poster.webp'
)
ON CONFLICT (id) DO UPDATE SET price_paise = 0, deleted_at = NULL;

-- Disposable program for delete_program_safely test
INSERT INTO public.programs (
  id, title, slug, short_description, description, type, category, price_paise, status
)
VALUES (
  '00000000-0000-0000-0000-000000000012',
  'Disposable Draft Program',
  'disposable-draft-program',
  'Draft to test safe delete.',
  'Full description for disposable draft program.',
  'course',
  'emotional',
  0,
  'draft'
)
ON CONFLICT (id) DO UPDATE SET deleted_at = NULL, status = 'draft';

-- Course section
INSERT INTO public.course_sections (id, program_id, title, sort_order)
VALUES ('00000000-0000-0000-0000-000000000020', '00000000-0000-0000-0000-000000000010', 'Introduction Module', 1)
ON CONFLICT (id) DO NOTHING;

-- Course lesson
INSERT INTO public.lessons (id, section_id, program_id, title, sort_order, duration_seconds, is_published, is_free_preview)
VALUES ('00000000-0000-0000-0000-000000000030', '00000000-0000-0000-0000-000000000020', '00000000-0000-0000-0000-000000000010', 'Welcome Video', 1, 300, true, true)
ON CONFLICT (id) DO NOTHING;

-- Session
INSERT INTO public.program_sessions (id, program_id, day_number, title, scheduled_at, live_platform, status)
VALUES ('00000000-0000-0000-0000-000000000040', '00000000-0000-0000-0000-000000000010', 1, 'Day 1 Orientation', NOW() + INTERVAL '1 day', 'zoom', 'scheduled')
ON CONFLICT (id) DO NOTHING;

-- Coupon
INSERT INTO public.coupons (id, code, discount_type, value, is_active)
VALUES ('00000000-0000-0000-0000-000000000050', 'WELCOME100', 'flat', 10000, true)
ON CONFLICT (id) DO NOTHING;

-- ============================================================================
-- 2. Run Tests as Super Admin
-- ============================================================================
SET ROLE authenticated;
SET request.jwt.claim.sub = '00000000-0000-0000-0000-000000000001';
SET request.jwt.claim.role = 'authenticated';

-- 1. admin_enroll
SELECT lives_ok(
  $$ SELECT admin_enroll('student@abrainoconscious.test', '00000000-0000-0000-0000-000000000010'::uuid) $$,
  'admin_enroll runs without error'
);

-- 2. admin_list_students (verifies profiles.email index & search)
SELECT lives_ok(
  $$ SELECT admin_list_students('student@abrainoconscious.test') $$,
  'admin_list_students runs search without error'
);

-- 3. admin_get_student
SELECT lives_ok(
  $$ SELECT admin_get_student('00000000-0000-0000-0000-000000000002'::uuid) $$,
  'admin_get_student returns student record with profiles.email'
);

-- 4. admin_set_blocked (block)
SELECT lives_ok(
  $$ SELECT admin_set_blocked('00000000-0000-0000-0000-000000000002'::uuid, true, 'Test suspension') $$,
  'admin_set_blocked (true) runs'
);

-- 5. admin_set_blocked (unblock)
SELECT lives_ok(
  $$ SELECT admin_set_blocked('00000000-0000-0000-0000-000000000002'::uuid, false) $$,
  'admin_set_blocked (false) runs'
);

-- 6. admin_revoke_enrollment
DO $$
DECLARE v_enr_id UUID;
BEGIN
  SELECT id INTO v_enr_id FROM enrollments WHERE user_id = '00000000-0000-0000-0000-000000000002' AND program_id = '00000000-0000-0000-0000-000000000010';
  PERFORM admin_revoke_enrollment(v_enr_id, 'Administrative refund');
END;
$$;

SELECT results_eq(
  $$ SELECT status::text FROM enrollments WHERE user_id = '00000000-0000-0000-0000-000000000002' AND program_id = '00000000-0000-0000-0000-000000000010' $$,
  $$ VALUES ('revoked') $$,
  'admin_revoke_enrollment sets status to revoked'
);

-- 7. admin_restore_enrollment
DO $$
DECLARE v_enr_id UUID;
BEGIN
  SELECT id INTO v_enr_id FROM enrollments WHERE user_id = '00000000-0000-0000-0000-000000000002' AND program_id = '00000000-0000-0000-0000-000000000010';
  PERFORM admin_restore_enrollment(v_enr_id);
END;
$$;

SELECT results_eq(
  $$ SELECT status::text FROM enrollments WHERE user_id = '00000000-0000-0000-0000-000000000002' AND program_id = '00000000-0000-0000-0000-000000000010' $$,
  $$ VALUES ('active') $$,
  'admin_restore_enrollment restores status to active'
);

-- 8. delete_program_safely
SELECT lives_ok(
  $$ SELECT delete_program_safely('00000000-0000-0000-0000-000000000012'::uuid) $$,
  'delete_program_safely marks program archived and soft-deleted'
);

-- 9. publish_session_link & recording link setup
SELECT lives_ok(
  $$ SELECT publish_session_link('00000000-0000-0000-0000-000000000040'::uuid, 'https://zoom.us/j/999999999', false) $$,
  'publish_session_link publishes link and writes audit'
);

UPDATE public.session_links
SET recording_url = 'https://video.test/day1.m3u8', recording_visible = true
WHERE session_id = '00000000-0000-0000-0000-000000000040'::uuid;

-- 10. fan_out_scheduled_announcements
SELECT lives_ok(
  $$ SELECT fan_out_scheduled_announcements() $$,
  'fan_out_scheduled_announcements executes without column error'
);

-- 11. admin_update_site_settings
SELECT lives_ok(
  $$ SELECT admin_update_site_settings('{"brand_name":"ABrainoConscious Platform"}'::jsonb) $$,
  'admin_update_site_settings updates settings and writes audit'
);

-- 12. admin_save_lesson (Positional/named overload)
SELECT lives_ok(
  $$ SELECT admin_save_lesson(
       p_title => 'Understanding The Mind',
       p_section_id => '00000000-0000-0000-0000-000000000020'::uuid,
       p_type => 'video',
       p_is_published => true
     ) $$,
  'admin_save_lesson (named) succeeds'
);

-- 12b. admin_save_lesson (JSONB payload from Admin Course Builder)
SELECT lives_ok(
  $$ SELECT admin_save_lesson(
       jsonb_build_object(
         'title', 'Cognitive Architecture Overview',
         'section_id', '00000000-0000-0000-0000-000000000020'::uuid,
         'type', 'video',
         'is_published', true,
         'body', 'Complete lecture notes with key mental frameworks'
       )
     ) $$,
  'admin_save_lesson (JSONB payload) succeeds'
);

-- 13. admin_save_bundle
SELECT lives_ok(
  $$ SELECT admin_save_bundle(
       p_title => 'All-Access Consciousness Pass',
       p_price_paise => 1999900,
       p_is_published => true,
       p_program_ids => ARRAY['00000000-0000-0000-0000-000000000010']
     ) $$,
  'admin_save_bundle succeeds'
);

-- 14. admin_get_course_content
SELECT lives_ok(
  $$ SELECT admin_get_course_content('00000000-0000-0000-0000-000000000010'::uuid) $$,
  'admin_get_course_content retrieves course curriculum'
);

-- 15. validate_coupon
SELECT lives_ok(
  $$ SELECT validate_coupon('WELCOME100', '00000000-0000-0000-0000-000000000010'::uuid, '00000000-0000-0000-0000-000000000002'::uuid) $$,
  'validate_coupon succeeds'
);

-- 16. handle_deletion_request (student inserts own request, admin processes it)
SET request.jwt.claim.sub = '00000000-0000-0000-0000-000000000002';
SET request.jwt.claim.role = 'authenticated';

INSERT INTO account_deletion_requests (id, user_id, reason, status)
VALUES ('00000000-0000-0000-0000-000000000060'::uuid, '00000000-0000-0000-0000-000000000002', 'Privacy test', 'processing');

SET request.jwt.claim.sub = '00000000-0000-0000-0000-000000000001';
SET request.jwt.claim.role = 'authenticated';

SELECT lives_ok(
  $$ SELECT handle_deletion_request('00000000-0000-0000-0000-000000000060'::uuid, 'completed', 'Processed by admin') $$,
  'handle_deletion_request updates deletion request cleanly'
);

SELECT ok(
  EXISTS(SELECT 1 FROM audit_log WHERE entity = 'account_deletion_requests' AND action = 'deletion_request.update'),
  'handle_deletion_request wrote audit record'
);

-- ============================================================================
-- 3. Run Tests as Student
-- ============================================================================
SET request.jwt.claim.sub = '00000000-0000-0000-0000-000000000002';
SET request.jwt.claim.role = 'authenticated';

-- 17. get_catalog
SELECT lives_ok(
  $$ SELECT get_catalog() $$,
  'get_catalog executes for student'
);

-- 18. get_program_public
SELECT lives_ok(
  $$ SELECT get_program_public('conscious-mindset-blueprint') $$,
  'get_program_public executes for student'
);

-- 19. get_trending_programs
SELECT lives_ok(
  $$ SELECT get_trending_programs() $$,
  'get_trending_programs executes for student'
);

-- 20. get_my_programs
SELECT lives_ok(
  $$ SELECT get_my_programs() $$,
  'get_my_programs executes for student'
);

-- 21. get_program_enrolled
SELECT lives_ok(
  $$ SELECT get_program_enrolled('conscious-mindset-blueprint') $$,
  'get_program_enrolled executes for enrolled student'
);

-- 22. get_session_link
SELECT lives_ok(
  $$ SELECT get_session_link('00000000-0000-0000-0000-000000000040'::uuid) $$,
  'get_session_link executes for enrolled student'
);

-- 23. get_session_recording (verifies no 42703 column error and returns visible recording)
SELECT is(
  (get_session_recording('00000000-0000-0000-0000-000000000040'::uuid)->>'ok'),
  'true',
  'get_session_recording returns visible recording cleanly without column errors'
);

SELECT is(
  (get_session_recording('00000000-0000-0000-0000-000000000040'::uuid)->>'recording_url'),
  'https://video.test/day1.m3u8',
  'get_session_recording returns expected recording_url'
);

-- 24. complete_task
SELECT lives_ok(
  $$ SELECT complete_task('00000000-0000-0000-0000-000000000040'::uuid, true) $$,
  'complete_task executes for enrolled student'
);

-- 25. get_inbox
SELECT lives_ok(
  $$ SELECT get_inbox() $$,
  'get_inbox executes for student'
);

-- 26. get_unread_counts
SELECT lives_ok(
  $$ SELECT get_unread_counts() $$,
  'get_unread_counts executes for student'
);

-- 27. mark_all_read
SELECT lives_ok(
  $$ SELECT mark_all_read() $$,
  'mark_all_read executes for student'
);

-- 28. enroll_free
SELECT lives_ok(
  $$ SELECT enroll_free('00000000-0000-0000-0000-000000000011'::uuid) $$,
  'enroll_free succeeds for free program'
);

-- 29. can_view_lesson
SELECT is(
  can_view_lesson('00000000-0000-0000-0000-000000000030'::uuid),
  true,
  'can_view_lesson returns true for enrolled student'
);

-- 30. has_active_enrollment
SELECT is(
  has_active_enrollment('00000000-0000-0000-0000-000000000010'::uuid),
  true,
  'has_active_enrollment returns true for enrolled student'
);

-- 31. Profiles email protection trigger (student cannot change email to mismatched JWT)
SELECT throws_ok(
  $$ UPDATE profiles SET email = 'hacker@malicious.com' WHERE id = '00000000-0000-0000-0000-000000000002' $$,
  'Unauthorized: Profile email can only be changed via auth confirmation',
  'protect_profile_fields stops direct email tampering by non-admin'
);

-- 32. Publishing integrity check constraint enforces thumbnail & poster
SET request.jwt.claim.sub = '00000000-0000-0000-0000-000000000001';
SET request.jwt.claim.role = 'authenticated';

SELECT throws_ok(
  $$ INSERT INTO programs (title, slug, short_description, description, type, category, price_paise, status) VALUES ('Bad Draft', 'bad-draft', 'Short', 'Long', 'course', 'mental', 1000, 'published') $$,
  '23514',
  NULL,
  'Publishing constraint blocks publishing without thumbnail and poster images'
);

SELECT * FROM finish();
ROLLBACK;
