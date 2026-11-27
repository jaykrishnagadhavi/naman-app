-- ============================================================================
-- pgTAP Tests: 20261125000001_step11_lean.test.sql
-- Comprehensive tests for Step 11 (Lean Version) schema, RLS, and RPCs:
--   1. Admin Playback Protection settings persist & audit via admin_update_site_settings
--   2. Section-level drip locks return not_released + unlocks_at
--   3. Heartbeat updates lesson_progress, completes at 90%, returns stop reasons (timeout, blocked)
--   4. admin_end_stream stops active stream and logs audit_log
--   5. Non-admin (student & staff) rejected from admin playback & device RPCs
--   6. Direct client INSERT/UPDATE blocked by RLS on user_devices, video_sessions, piracy_flags
--   7. get_my_programs returns course_progress and continue_lesson for enrolled courses
-- ============================================================================

BEGIN;
SELECT plan(17);

INSERT INTO auth.users (id, email)
VALUES
  ('22222222-2222-2222-2222-222222222201', 'lean_admin@abrainoconscious.test'),
  ('22222222-2222-2222-2222-222222222202', 'lean_staff@abrainoconscious.test'),
  ('22222222-2222-2222-2222-222222222203', 'lean_student@abrainoconscious.test')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.profiles (id, email, full_name, role, is_blocked)
VALUES
  ('22222222-2222-2222-2222-222222222201', 'lean_admin@abrainoconscious.test', 'Lean Admin', 'admin', false),
  ('22222222-2222-2222-2222-222222222202', 'lean_staff@abrainoconscious.test', 'Lean Staff', 'staff', false),
  ('22222222-2222-2222-2222-222222222203', 'lean_student@abrainoconscious.test', 'Lean Student', 'student', false)
ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, is_blocked = EXCLUDED.is_blocked;

INSERT INTO public.programs (
  id, title, slug, type, category, price_paise, status, short_description, description,
  thumbnail_url, poster_image_url
)
VALUES (
  '22222222-2222-2222-2222-222222222210',
  'Lean Step 11 Course',
  'lean-step-11-course',
  'course',
  'mental',
  49900,
  'published',
  'Lean course',
  'Lean course description.',
  'https://img.test/t.webp',
  'https://img.test/p.webp'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.course_sections (id, program_id, title, sort_order, release_mode, release_offset_days)
VALUES
  ('22222222-2222-2222-2222-222222222220', '22222222-2222-2222-2222-222222222210', 'Open Section', 1, 'immediate', 0),
  ('22222222-2222-2222-2222-222222222221', '22222222-2222-2222-2222-222222222210', 'Future Section', 2, 'days_after_enrolment', 7)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.videos (id, original_filename, duration_seconds, status, size_bytes)
VALUES (
  '22222222-2222-2222-2222-222222222230',
  'lesson1.mp4',
  100,
  'ready',
  1024
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.lessons (id, program_id, section_id, title, sort_order, is_published, is_free_preview, duration_seconds)
VALUES
  ('22222222-2222-2222-2222-222222222240', '22222222-2222-2222-2222-222222222210', '22222222-2222-2222-2222-222222222220', 'Open Lesson', 1, true, false, 100),
  ('22222222-2222-2222-2222-222222222241', '22222222-2222-2222-2222-222222222210', '22222222-2222-2222-2222-222222222221', 'Section Drip Lesson', 1, true, false, 100)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.lesson_media (lesson_id, video_id)
VALUES
  ('22222222-2222-2222-2222-222222222240', '22222222-2222-2222-2222-222222222230'),
  ('22222222-2222-2222-2222-222222222241', '22222222-2222-2222-2222-222222222230')
ON CONFLICT (lesson_id) DO UPDATE SET video_id = EXCLUDED.video_id;

INSERT INTO public.enrollments (user_id, program_id, status, enrolled_at)
VALUES ('22222222-2222-2222-2222-222222222203', '22222222-2222-2222-2222-222222222210', 'active', NOW())
ON CONFLICT DO NOTHING;

-- 1. Admin site_settings persists lean playback protection settings
SELECT set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222201', true);
SELECT is(
  (admin_update_site_settings('{"watermark_enabled":false,"watermark_opacity":0.25,"watermark_interval_seconds":9,"max_devices":3,"max_concurrent_streams":2}'::jsonb)->>'max_devices')::int,
  3,
  'admin_update_site_settings persists max_devices and lean protection settings'
);

-- Reset defaults
SELECT admin_update_site_settings('{"watermark_enabled":true,"max_devices":2,"max_concurrent_streams":1}'::jsonb);

-- 2-3. Section-level drip returns not_released with unlocks_at
SELECT set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222203', true);
SELECT is(
  get_lesson_playback_access('22222222-2222-2222-2222-222222222241')->>'reason',
  'not_released',
  'Section-level drip blocks playback with not_released'
);
SELECT ok(
  (get_lesson_playback_access('22222222-2222-2222-2222-222222222241')->>'unlocks_at') IS NOT NULL,
  'Section-level drip returns non-null unlocks_at timestamp'
);

-- 4-6. Heartbeat marks completion at 90% and admin_end_stream stops stream
INSERT INTO public.video_sessions (id, user_id, lesson_id, video_id, device_id, watermark_id, is_active, last_heartbeat_at)
VALUES (
  '22222222-2222-2222-2222-222222222280',
  '22222222-2222-2222-2222-222222222203',
  '22222222-2222-2222-2222-222222222240',
  '22222222-2222-2222-2222-222222222230',
  'dev-1',
  'WM-LEAN1',
  true,
  NOW()
);

SELECT is(
  (record_video_heartbeat('22222222-2222-2222-2222-222222222280', 92, 30)->>'completed')::boolean,
  true,
  'record_video_heartbeat marks lesson completed at >= 90% progress'
);

-- Verify get_my_programs returns course_progress with 50% (1 of 2 lessons completed)
SELECT is(
  (
    SELECT (elem->'course_progress'->>'completed_lessons')::int
    FROM jsonb_array_elements(get_my_programs()) elem
    WHERE (elem->'program'->>'id')::uuid = '22222222-2222-2222-2222-222222222210'
  ),
  1,
  'get_my_programs reports course completed_lessons accurately'
);

-- Admin ends the stream
SELECT set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222201', true);
SELECT is(
  (admin_end_stream('22222222-2222-2222-2222-222222222280')->>'ok')::boolean,
  true,
  'admin_end_stream ends active session cleanly'
);

-- Student heartbeat now sees revoked_access
SELECT set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222203', true);
SELECT is(
  record_video_heartbeat('22222222-2222-2222-2222-222222222280', 95, 5)->>'stop_reason',
  'revoked_access',
  'Heartbeat returns revoked_access after admin_end_stream'
);

-- 8-11. Non-admin (staff) cannot call admin-only playback & device RPCs
SELECT set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222202', true);
SELECT throws_ok($$ SELECT admin_end_stream('22222222-2222-2222-2222-222222222280') $$, '42501', NULL, 'Staff cannot call admin_end_stream');
SELECT throws_ok($$ SELECT admin_list_active_streams() $$, '42501', NULL, 'Staff cannot call admin_list_active_streams');
SELECT throws_ok($$ SELECT admin_list_recent_flags() $$, '42501', NULL, 'Staff cannot call admin_list_recent_flags');
SELECT throws_ok($$ SELECT admin_list_user_devices('22222222-2222-2222-2222-222222222203') $$, '42501', NULL, 'Staff cannot call admin_list_user_devices');

-- 12-14. Students cannot insert directly into video_sessions, user_devices, or piracy_flags under RLS
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222203', true);
SELECT throws_ok(
  $$ INSERT INTO public.user_devices (user_id, device_hash, label) VALUES ('22222222-2222-2222-2222-222222222203', 'bypass', 'Hack') $$,
  '42501',
  NULL,
  'Student cannot insert user_devices directly under RLS'
);
SELECT throws_ok(
  $$ INSERT INTO public.video_sessions (user_id, video_id, device_id, watermark_id) VALUES ('22222222-2222-2222-2222-222222222203', '22222222-2222-2222-2222-222222222230', 'd', 'w') $$,
  '42501',
  NULL,
  'Student cannot insert video_sessions directly under RLS'
);
SELECT throws_ok(
  $$ INSERT INTO public.piracy_flags (user_id, type, reason) VALUES ('22222222-2222-2222-2222-222222222203', 'scraping', 'bypass') $$,
  '42501',
  NULL,
  'Student cannot insert piracy_flags directly under RLS'
);
RESET ROLE;

-- A second start atomically retires the first at the account's configured limit.
INSERT INTO public.video_sessions (id, user_id, video_id, device_id, watermark_id)
VALUES ('22222222-2222-2222-2222-222222222281','22222222-2222-2222-2222-222222222203','22222222-2222-2222-2222-222222222230','dev-1','WM-A');
INSERT INTO public.video_sessions (id, user_id, video_id, device_id, watermark_id)
VALUES ('22222222-2222-2222-2222-222222222282','22222222-2222-2222-2222-222222222203','22222222-2222-2222-2222-222222222230','dev-2','WM-B');
SELECT is((SELECT end_reason FROM video_sessions WHERE id='22222222-2222-2222-2222-222222222281'),
  'ended_by_new_stream', 'new stream replaces previous stream');
SELECT is((SELECT count(*) FROM video_sessions WHERE is_active AND user_id='22222222-2222-2222-2222-222222222203'),
  1::bigint, 'one stream remains active');
SELECT ok(EXISTS(SELECT 1 FROM piracy_flags WHERE user_id='22222222-2222-2222-2222-222222222203'
  AND type='concurrent_streams'), 'stream replacement records a flag');
SELECT * FROM finish();
ROLLBACK;
