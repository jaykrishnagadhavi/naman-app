-- pgTAP Test Harness for Step 11: Protected Player & Anti-Piracy
-- Tests:
-- 1. get_lesson_playback_access: non-enrolled user refused
-- 2. get_lesson_playback_access: expired enrollment refused
-- 3. get_lesson_playback_access: revoked enrollment refused
-- 4. get_lesson_playback_access: unpublished lesson refused
-- 5. get_lesson_playback_access: not-yet-released drip lesson refused
-- 6. get_lesson_playback_access: blocked user refused
-- 7. get_lesson_playback_access: free preview allowed for any logged-in user
-- 8. register_device: refuses 3rd device when limit is 2
-- 9. remove_my_device: rate limited to 2 removals per 7 days
-- 10. non-admins cannot call admin functions (admin_end_stream, admin_force_signout)
-- 11. RLS: students cannot read other users' devices, sessions, or piracy flags

BEGIN;
SELECT plan(19);

-- Setup test profiles
INSERT INTO auth.users (id, email)
VALUES
  ('11111111-1111-1111-1111-111111111101', 'step11_admin@abrainoconscious.test'),
  ('11111111-1111-1111-1111-111111111102', 'step11_student1@abrainoconscious.test'),
  ('11111111-1111-1111-1111-111111111103', 'step11_student2@abrainoconscious.test')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.profiles (id, email, full_name, role, is_blocked)
VALUES
  ('11111111-1111-1111-1111-111111111101', 'step11_admin@abrainoconscious.test', 'Step11 Admin', 'admin', false),
  ('11111111-1111-1111-1111-111111111102', 'step11_student1@abrainoconscious.test', 'Step11 Student One', 'student', false),
  ('11111111-1111-1111-1111-111111111103', 'step11_student2@abrainoconscious.test', 'Step11 Student Two', 'student', false)
ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, is_blocked = EXCLUDED.is_blocked;

-- Test Program
INSERT INTO public.programs (
  id, title, slug, type, category, price_paise, status, short_description, description,
  thumbnail_url, poster_image_url
)
VALUES (
  '11111111-1111-1111-1111-111111111110', 'Step 11 Security Course', 'step-11-security-course', 'course', 'mental', 99900, 'published', 'A test security course', 'A complete test security course description.',
  'https://img.test/thumb.webp', 'https://img.test/poster.webp'
)
ON CONFLICT (id) DO NOTHING;

-- Test Section
INSERT INTO public.course_sections (id, program_id, title, sort_order)
VALUES ('11111111-1111-1111-1111-111111111120', '11111111-1111-1111-1111-111111111110', 'Module 1', 1)
ON CONFLICT (id) DO NOTHING;

-- Test Videos
INSERT INTO public.videos (id, original_filename, size_bytes, duration_seconds, status)
VALUES
  ('11111111-1111-1111-1111-111111111131', 'lesson1.mp4', 10485760, 300, 'ready'),
  ('11111111-1111-1111-1111-111111111132', 'lesson2.mp4', 10485760, 300, 'ready'),
  ('11111111-1111-1111-1111-111111111133', 'preview.mp4', 10485760, 180, 'ready'),
  ('11111111-1111-1111-1111-111111111134', 'drip.mp4', 10485760, 240, 'ready')
ON CONFLICT (id) DO UPDATE SET status = 'ready';

-- Test Lessons
-- 1. Regular published lesson
INSERT INTO public.lessons (id, section_id, program_id, title, type, is_published, is_free_preview)
VALUES ('11111111-1111-1111-1111-111111111141', '11111111-1111-1111-1111-111111111120', '11111111-1111-1111-1111-111111111110', 'Normal Lesson', 'video', true, false)
ON CONFLICT (id) DO UPDATE SET is_published = true, is_free_preview = false;

INSERT INTO public.lesson_media (lesson_id, video_id)
VALUES ('11111111-1111-1111-1111-111111111141', '11111111-1111-1111-1111-111111111131')
ON CONFLICT (lesson_id) DO UPDATE SET video_id = '11111111-1111-1111-1111-111111111131';

-- 2. Unpublished lesson
INSERT INTO public.lessons (id, section_id, program_id, title, type, is_published, is_free_preview)
VALUES ('11111111-1111-1111-1111-111111111142', '11111111-1111-1111-1111-111111111120', '11111111-1111-1111-1111-111111111110', 'Draft Lesson', 'video', false, false)
ON CONFLICT (id) DO UPDATE SET is_published = false, is_free_preview = false;

INSERT INTO public.lesson_media (lesson_id, video_id)
VALUES ('11111111-1111-1111-1111-111111111142', '11111111-1111-1111-1111-111111111132')
ON CONFLICT (lesson_id) DO UPDATE SET video_id = '11111111-1111-1111-1111-111111111132';

-- 3. Free preview lesson
INSERT INTO public.lessons (id, section_id, program_id, title, type, is_published, is_free_preview)
VALUES ('11111111-1111-1111-1111-111111111143', '11111111-1111-1111-1111-111111111120', '11111111-1111-1111-1111-111111111110', 'Preview Lesson', 'video', true, true)
ON CONFLICT (id) DO UPDATE SET is_published = true, is_free_preview = true;

INSERT INTO public.lesson_media (lesson_id, video_id)
VALUES ('11111111-1111-1111-1111-111111111143', '11111111-1111-1111-1111-111111111133')
ON CONFLICT (lesson_id) DO UPDATE SET video_id = '11111111-1111-1111-1111-111111111133';

-- 4. Drip locked lesson (fixed date in future)
INSERT INTO public.lessons (id, section_id, program_id, title, type, is_published, is_free_preview, release_mode, release_at)
VALUES ('11111111-1111-1111-1111-111111111144', '11111111-1111-1111-1111-111111111120', '11111111-1111-1111-1111-111111111110', 'Future Drip Lesson', 'video', true, false, 'fixed_date', NOW() + INTERVAL '10 days')
ON CONFLICT (id) DO UPDATE SET release_mode = 'fixed_date', release_at = NOW() + INTERVAL '10 days';

INSERT INTO public.lesson_media (lesson_id, video_id)
VALUES ('11111111-1111-1111-1111-111111111144', '11111111-1111-1111-1111-111111111134')
ON CONFLICT (lesson_id) DO UPDATE SET video_id = '11111111-1111-1111-1111-111111111134';

-- ============================================================================
-- TESTS
-- ============================================================================

-- Test 1: Non-enrolled student gets not_enrolled
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111102', true);
SELECT is(
  (get_lesson_playback_access('11111111-1111-1111-1111-111111111141')->>'allowed')::boolean,
  false,
  'Non-enrolled student is refused playback'
);
SELECT is(
  get_lesson_playback_access('11111111-1111-1111-1111-111111111141')->>'reason',
  'not_enrolled',
  'Non-enrolled reason is not_enrolled'
);

-- Test 2: Legacy is_free_preview does NOT bypass enrollment for non-enrolled student
SELECT is(
  (get_lesson_playback_access('11111111-1111-1111-1111-111111111143')->>'allowed')::boolean,
  false,
  'Legacy is_free_preview lesson refuses playback when student is not enrolled'
);
SELECT is(
  get_lesson_playback_access('11111111-1111-1111-1111-111111111143')->>'reason',
  'not_enrolled',
  'Legacy is_free_preview refuses with not_enrolled reason'
);

-- Enroll student1
INSERT INTO public.enrollments (id, user_id, program_id, status, source)
VALUES ('11111111-1111-1111-1111-111111111151', '11111111-1111-1111-1111-111111111102', '11111111-1111-1111-1111-111111111110', 'active', 'manual')
ON CONFLICT (user_id, program_id) DO UPDATE SET status = 'active', access_until = NULL;

-- Test 3: Enrolled student gets access to normal lesson
SELECT is(
  (get_lesson_playback_access('11111111-1111-1111-1111-111111111141')->>'allowed')::boolean,
  true,
  'Enrolled student gets playback access'
);

-- Test 4: Unpublished lesson is refused
SELECT is(
  get_lesson_playback_access('11111111-1111-1111-1111-111111111142')->>'reason',
  'not_published',
  'Unpublished lesson is refused with not_published'
);

-- Test 5: Future drip lesson is refused
SELECT is(
  get_lesson_playback_access('11111111-1111-1111-1111-111111111144')->>'reason',
  'not_released',
  'Future drip lesson is refused with not_released'
);

-- Test 6: Revoked enrollment is refused
UPDATE public.enrollments SET status = 'revoked' WHERE id = '11111111-1111-1111-1111-111111111151';
SELECT is(
  get_lesson_playback_access('11111111-1111-1111-1111-111111111141')->>'reason',
  'not_enrolled',
  'Revoked enrollment is refused playback'
);

-- Test 7: Expired enrollment is refused
UPDATE public.enrollments SET status = 'active', access_until = NOW() - INTERVAL '1 hour' WHERE id = '11111111-1111-1111-1111-111111111151';
SELECT is(
  get_lesson_playback_access('11111111-1111-1111-1111-111111111141')->>'reason',
  'access_expired',
  'Expired enrollment is refused playback with access_expired'
);

-- Test 8: Blocked student is refused
UPDATE public.enrollments SET status = 'active', access_until = NULL WHERE id = '11111111-1111-1111-1111-111111111151';
UPDATE public.profiles SET is_blocked = true WHERE id = '11111111-1111-1111-1111-111111111102';
SELECT is(
  get_lesson_playback_access('11111111-1111-1111-1111-111111111141')->>'reason',
  'blocked',
  'Blocked student is refused playback with blocked'
);
UPDATE public.profiles SET is_blocked = false WHERE id = '11111111-1111-1111-1111-111111111102';

-- Test 9: Device limit enforces max 2 devices
DELETE FROM public.user_devices WHERE user_id = '11111111-1111-1111-1111-111111111102';
SELECT is(
  (register_device('hash_dev_1', 'MacBook Chrome')->>'ok')::boolean,
  true,
  'Registering first device succeeds'
);
SELECT is(
  (register_device('hash_dev_2', 'iPhone Safari')->>'ok')::boolean,
  true,
  'Registering second device succeeds'
);
SELECT is(
  register_device('hash_dev_3', 'Windows Edge')->>'error',
  'device_limit_reached',
  'Registering 3rd device fails with device_limit_reached'
);

-- Test 10: Device removal rate limit (max 2 per 7 days)
SELECT remove_my_device((SELECT id FROM user_devices WHERE user_id = '11111111-1111-1111-1111-111111111102' AND device_hash = 'hash_dev_1'));
SELECT remove_my_device((SELECT id FROM user_devices WHERE user_id = '11111111-1111-1111-1111-111111111102' AND device_hash = 'hash_dev_2'));

SELECT register_device('hash_dev_4', 'Android Tablet');

SELECT is(
  remove_my_device((SELECT id FROM user_devices WHERE user_id = '11111111-1111-1111-1111-111111111102' AND device_hash = 'hash_dev_4'))->>'error',
  'removal_limit_reached',
  'Third removal in 7 days is rejected with removal_limit_reached'
);

-- Test 10: Non-admins cannot call admin functions
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111102', true);
SELECT throws_ok(
  $$ SELECT admin_force_signout('11111111-1111-1111-1111-111111111103'::uuid) $$,
  '42501',
  NULL,
  'Non-admin cannot call admin_force_signout'
);

SELECT throws_ok(
  $$ SELECT admin_end_stream('11111111-1111-1111-1111-111111111199'::uuid) $$,
  '42501',
  NULL,
  'Non-admin cannot call admin_end_stream'
);

-- Test 11: RLS prevents students from reading other users' devices, sessions, or piracy flags
INSERT INTO public.video_sessions (id, user_id, lesson_id, video_id, device_id, watermark_id, is_active)
SELECT
  '11111111-1111-1111-1111-111111111188'::uuid,
  '11111111-1111-1111-1111-111111111102'::uuid,
  '11111111-1111-1111-1111-111111111141'::uuid,
  v.id,
  'hash_dev_4',
  'WM-TEST1',
  true
FROM public.videos v
LIMIT 1
ON CONFLICT DO NOTHING;

INSERT INTO public.piracy_flags (id, user_id, type, severity, reason)
VALUES (
  '11111111-1111-1111-1111-111111111177'::uuid,
  '11111111-1111-1111-1111-111111111102'::uuid,
  'too_many_devices',
  'low',
  'Test flag'
)
ON CONFLICT DO NOTHING;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111103', true);
SELECT is(
  (SELECT COUNT(*) FROM public.user_devices WHERE user_id = '11111111-1111-1111-1111-111111111102'),
  0::bigint,
  'Student 2 cannot read Student 1 devices under RLS'
);
SELECT is(
  (SELECT COUNT(*) FROM public.video_sessions WHERE user_id = '11111111-1111-1111-1111-111111111102'),
  0::bigint,
  'Student 2 cannot read Student 1 video sessions under RLS'
);
SELECT is(
  (SELECT COUNT(*) FROM public.piracy_flags WHERE user_id = '11111111-1111-1111-1111-111111111102'),
  0::bigint,
  'Student 2 cannot read Student 1 piracy flags under RLS'
);
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
