-- pgTAP Test Suite for Step 10: Course Builder & Self-Hosted Video Schema & Access Controls
-- Proves RLS boundaries, drip rule enforcement, free preview rules, and bundle enrollment idempotency.

BEGIN;
SELECT plan(18);

-- ============================================================================
-- 1. RLS Enabled on All Tables
-- ============================================================================
SELECT is(
  (SELECT c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'course_sections'),
  true,
  'course_sections must have RLS enabled'
);
SELECT is(
  (SELECT c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'lessons'),
  true,
  'lessons must have RLS enabled'
);
SELECT is(
  (SELECT c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'lesson_media'),
  true,
  'lesson_media must have RLS enabled'
);
SELECT is(
  (SELECT c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'videos'),
  true,
  'videos must have RLS enabled'
);
SELECT is(
  (SELECT c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'video_keys'),
  true,
  'video_keys must have RLS enabled'
);
SELECT is(
  (SELECT c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'bundles'),
  true,
  'bundles must have RLS enabled'
);
SELECT is(
  (SELECT c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'bundle_items'),
  true,
  'bundle_items must have RLS enabled'
);

-- ============================================================================
-- 2. Setup Seed Data for Drip & Access Rules
-- ============================================================================
-- Seed admin & student
INSERT INTO profiles (id, full_name, role, is_blocked)
VALUES 
  ('11111111-1111-1111-1111-111111111111'::uuid, 'Test Admin', 'admin', false),
  ('22222222-2222-2222-2222-222222222222'::uuid, 'Test Staff', 'staff', false),
  ('33333333-3333-3333-3333-333333333333'::uuid, 'Test Student', 'student', false)
ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, is_blocked = false;

-- Seed program
INSERT INTO programs (
  id, type, category, title, slug, short_description, description, price_paise, status, thumbnail_url, poster_image_url, starts_at, ends_at
) VALUES (
  'a0000000-0000-0000-0000-000000000001'::uuid,
  'course',
  'mental',
  'Mastery of Mind',
  'mastery-of-mind',
  'A flagship self-development course',
  'Comprehensive self-development and clarity curriculum.',
  499900,
  'published',
  'https://img.test/mastery-thumb.webp',
  'https://img.test/mastery-poster.webp',
  NOW() - INTERVAL '1 day',
  NOW() + INTERVAL '30 days'
) ON CONFLICT (id) DO UPDATE SET status = 'published';

-- Seed section
INSERT INTO course_sections (
  id, program_id, title, sort_order, release_mode
) VALUES (
  'b0000000-0000-0000-0000-000000000001'::uuid,
  'a0000000-0000-0000-0000-000000000001'::uuid,
  'Foundations',
  0,
  'immediate'
) ON CONFLICT (id) DO NOTHING;

-- Seed lessons
-- L1: Free preview (immediate)
INSERT INTO lessons (
  id, section_id, program_id, title, sort_order, is_free_preview, is_published, release_mode
) VALUES (
  'c0000000-0000-0000-0000-000000000001'::uuid,
  'b0000000-0000-0000-0000-000000000001'::uuid,
  'a0000000-0000-0000-0000-000000000001'::uuid,
  'Lesson 1: Intro',
  0,
  true,
  true,
  'immediate'
) ON CONFLICT (id) DO NOTHING;

-- L2: Paid immediate
INSERT INTO lessons (
  id, section_id, program_id, title, sort_order, is_free_preview, is_published, release_mode
) VALUES (
  'c0000000-0000-0000-0000-000000000002'::uuid,
  'b0000000-0000-0000-0000-000000000001'::uuid,
  'a0000000-0000-0000-0000-000000000001'::uuid,
  'Lesson 2: Core Lesson',
  1,
  false,
  true,
  'immediate'
) ON CONFLICT (id) DO NOTHING;

-- L3: Fixed date future (drip)
INSERT INTO lessons (
  id, section_id, program_id, title, sort_order, is_free_preview, is_published, release_mode, release_at
) VALUES (
  'c0000000-0000-0000-0000-000000000003'::uuid,
  'b0000000-0000-0000-0000-000000000001'::uuid,
  'a0000000-0000-0000-0000-000000000001'::uuid,
  'Lesson 3: Future Fixed',
  2,
  false,
  true,
  'fixed_date',
  NOW() + INTERVAL '7 days'
) ON CONFLICT (id) DO NOTHING;

-- L4: Days offset future (drip: unlocks 5 days after enrollment)
INSERT INTO lessons (
  id, section_id, program_id, title, sort_order, is_free_preview, is_published, release_mode, release_offset_days
) VALUES (
  'c0000000-0000-0000-0000-000000000004'::uuid,
  'b0000000-0000-0000-0000-000000000001'::uuid,
  'a0000000-0000-0000-0000-000000000001'::uuid,
  'Lesson 4: Offset Future',
  3,
  false,
  true,
  'days_after_enrolment',
  5
) ON CONFLICT (id) DO NOTHING;

-- L5: Unpublished lesson
INSERT INTO lessons (
  id, section_id, program_id, title, sort_order, is_free_preview, is_published, release_mode
) VALUES (
  'c0000000-0000-0000-0000-000000000005'::uuid,
  'b0000000-0000-0000-0000-000000000001'::uuid,
  'a0000000-0000-0000-0000-000000000001'::uuid,
  'Lesson 5: Draft Lesson',
  4,
  false,
  false,
  'immediate'
) ON CONFLICT (id) DO NOTHING;

-- Seed video & key
INSERT INTO videos (
  id, lesson_id, original_filename, size_bytes, duration_seconds, status
) VALUES (
  'd0000000-0000-0000-0000-000000000001'::uuid,
  'c0000000-0000-0000-0000-000000000002'::uuid,
  'lesson2_master.mp4',
  524288000,
  1200,
  'ready'
) ON CONFLICT (id) DO NOTHING;

INSERT INTO video_keys (
  video_id, encrypted_key, key_encrypted, iv
) VALUES (
  'd0000000-0000-0000-0000-000000000001'::uuid,
  'encrypted-secret-key-payload',
  'encrypted-secret-key-payload',
  'random-iv-12-bytes'
) ON CONFLICT (video_id) DO NOTHING;

-- ============================================================================
-- 3. Anonymous Access Tests
-- ============================================================================
SET ROLE anon;
SET request.jwt.claim.sub = '';
SET request.jwt.claim.role = 'anon';

-- Test 8: Anonymous cannot select from videos or video_keys
SELECT is_empty(
  $$ SELECT * FROM videos $$,
  'Anonymous callers get 0 rows when selecting from videos table'
);

SELECT is_empty(
  $$ SELECT * FROM video_keys $$,
  'Anonymous callers get 0 rows when selecting from video_keys table'
);

-- Test 9: Anonymous cannot view unpublished lessons
SELECT is_empty(
  $$ SELECT * FROM lessons WHERE id = 'c0000000-0000-0000-0000-000000000005'::uuid $$,
  'Anonymous callers cannot select unpublished lessons'
);

-- Test 10: Legacy is_free_preview flag does NOT bypass enrollment for anonymous caller
SELECT is(
  can_view_lesson('c0000000-0000-0000-0000-000000000001'::uuid),
  false,
  'can_view_lesson returns false for anonymous caller even on legacy is_free_preview lesson'
);

-- Test 11: Non-preview lesson is NOT viewable by anonymous caller
SELECT is(
  can_view_lesson('c0000000-0000-0000-0000-000000000002'::uuid),
  false,
  'can_view_lesson returns false for paid lesson to anonymous caller'
);

-- ============================================================================
-- 4. Authenticated Student & Drip Rules Tests
-- ============================================================================
-- Enroll student today in program
RESET ROLE;
RESET request.jwt.claim.sub;
RESET request.jwt.claim.role;
INSERT INTO enrollments (user_id, program_id, status, source, enrolled_at)
VALUES (
  '33333333-3333-3333-3333-333333333333'::uuid,
  'a0000000-0000-0000-0000-000000000001'::uuid,
  'active',
  'manual',
  NOW()
) ON CONFLICT (user_id, program_id) DO UPDATE SET status = 'active', enrolled_at = NOW();

SET ROLE authenticated;
SET request.jwt.claim.sub = '33333333-3333-3333-3333-333333333333';
SET request.jwt.claim.role = 'authenticated';

-- Test 12: Enrolled student can view immediate lesson, but blocked from future drip lessons
SELECT is(
  can_view_lesson('c0000000-0000-0000-0000-000000000002'::uuid),
  true,
  'Enrolled student can view immediate release lesson'
);

SELECT is(
  can_view_lesson('c0000000-0000-0000-0000-000000000003'::uuid),
  false,
  'Enrolled student cannot view fixed_date lesson scheduled in the future'
);

SELECT is(
  can_view_lesson('c0000000-0000-0000-0000-000000000004'::uuid),
  false,
  'Enrolled student cannot view days_after_enrolment lesson before offset has elapsed'
);

-- ============================================================================
-- 5. Staff Program Deletion Protection & Bundle Idempotency
-- ============================================================================
SET ROLE authenticated;
SET request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
SET request.jwt.claim.role = 'authenticated';

-- Test 13: Staff cannot delete programs
DELETE FROM programs WHERE id = 'a0000000-0000-0000-0000-000000000001'::uuid;
SELECT is(
  (SELECT count(*)::int FROM programs WHERE id = 'a0000000-0000-0000-0000-000000000001'::uuid),
  1,
  'Staff role cannot delete programs (delete policy restricted to admin)'
);

-- Test 14 & 15: Bundle Enrollment Idempotency
RESET ROLE;
RESET request.jwt.claim.sub;
RESET request.jwt.claim.role;
INSERT INTO bundles (id, title, slug, description, price_paise, is_published)
VALUES ('e0000000-0000-0000-0000-000000000001'::uuid, 'Life Mastery Bundle', 'life-mastery', 'Bundle description', 999900, true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO bundle_items (bundle_id, program_id)
VALUES ('e0000000-0000-0000-0000-000000000001'::uuid, 'a0000000-0000-0000-0000-000000000001'::uuid)
ON CONFLICT DO NOTHING;

SET ROLE authenticated;
SET request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111'; -- Admin
SET request.jwt.claim.role = 'authenticated';

-- Call admin_enroll for bundle
SELECT lives_ok(
  $$ SELECT admin_enroll('33333333-3333-3333-3333-333333333333', NULL, NULL, false, 'e0000000-0000-0000-0000-000000000001'::uuid) $$,
  'admin_enroll runs cleanly for bundle enrollment'
);

-- Re-running must be idempotent
SELECT lives_ok(
  $$ SELECT admin_enroll('33333333-3333-3333-3333-333333333333', NULL, NULL, false, 'e0000000-0000-0000-0000-000000000001'::uuid) $$,
  'admin_enroll is idempotent when enrolling in a bundle twice'
);

SELECT * FROM finish();
ROLLBACK;

