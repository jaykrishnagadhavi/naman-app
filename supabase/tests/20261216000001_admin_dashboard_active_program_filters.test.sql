-- Migration Test: 20261216000001_admin_dashboard_active_program_filters.test.sql
BEGIN;

SELECT plan(10);

INSERT INTO auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
VALUES
  ('c2c2c2c2-0000-0000-0000-000000000001', 'dash_admin@example.com', 'hash', NOW(), '{"provider":"email","providers":["email"]}'::jsonb, '{"role":"admin","full_name":"Dash Admin"}'::jsonb),
  ('c2c2c2c2-0000-0000-0000-000000000002', 'dash_s1@example.com', 'hash', NOW(), '{"provider":"email","providers":["email"]}'::jsonb, '{"role":"student","full_name":"Student One"}'::jsonb),
  ('c2c2c2c2-0000-0000-0000-000000000003', 'dash_s2@example.com', 'hash', NOW(), '{"provider":"email","providers":["email"]}'::jsonb, '{"role":"student","full_name":"Student Two"}'::jsonb)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.profiles (id, email, full_name, role, is_blocked)
VALUES
  ('c2c2c2c2-0000-0000-0000-000000000001', 'dash_admin@example.com', 'Dash Admin', 'admin', false),
  ('c2c2c2c2-0000-0000-0000-000000000002', 'dash_s1@example.com', 'Student One', 'student', false),
  ('c2c2c2c2-0000-0000-0000-000000000003', 'dash_s2@example.com', 'Student Two', 'student', false)
ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, is_blocked = false;

-- Remove/hide any pre-seeded published/live programs inside this transaction to test empty-catalogue / archived-only baseline
UPDATE public.programs
SET deleted_at = NOW()
WHERE deleted_at IS NULL;

-- Seed archived, soft-deleted, draft, and completed challenges with today/upcoming sessions & active/expired enrollments
INSERT INTO public.programs (
  id, slug, type, category, title, short_description, description, status, price_paise, deleted_at
) VALUES
  ('d2d2d2d2-0000-0000-0000-000000000001', 'dash-archived-chal', 'challenge', 'mental', 'Archived Challenge', 'A', 'A', 'archived', 0, NULL),
  ('d2d2d2d2-0000-0000-0000-000000000002', 'dash-deleted-chal', 'challenge', 'mental', 'Soft Deleted Challenge', 'B', 'B', 'live', 0, NOW()),
  ('d2d2d2d2-0000-0000-0000-000000000003', 'dash-draft-chal', 'challenge', 'mental', 'Draft Challenge', 'C', 'C', 'draft', 0, NULL),
  ('d2d2d2d2-0000-0000-0000-000000000004', 'dash-completed-chal', 'challenge', 'mental', 'Completed Challenge', 'D', 'D', 'completed', 0, NULL);

INSERT INTO public.program_sessions (id, program_id, day_number, title, scheduled_at, status)
VALUES
  ('e2e2e2e2-0000-0000-0000-000000000001', 'd2d2d2d2-0000-0000-0000-000000000001', 1, 'Archived Today Missing Link', NOW() + INTERVAL '30 minutes', 'scheduled'),
  ('e2e2e2e2-0000-0000-0000-000000000002', 'd2d2d2d2-0000-0000-0000-000000000002', 1, 'Deleted Live Session', NOW() + INTERVAL '20 minutes', 'live'),
  ('e2e2e2e2-0000-0000-0000-000000000003', 'd2d2d2d2-0000-0000-0000-000000000003', 1, 'Draft Missing Link', NOW() + INTERVAL '40 minutes', 'scheduled'),
  ('e2e2e2e2-0000-0000-0000-000000000004', 'd2d2d2d2-0000-0000-0000-000000000004', 21, 'Completed Today Session', NOW() + INTERVAL '50 minutes', 'scheduled');

INSERT INTO public.enrollments (user_id, program_id, status, source, access_until)
VALUES
  ('c2c2c2c2-0000-0000-0000-000000000002', 'd2d2d2d2-0000-0000-0000-000000000001', 'active', 'manual', NULL),
  ('c2c2c2c2-0000-0000-0000-000000000002', 'd2d2d2d2-0000-0000-0000-000000000002', 'active', 'manual', NULL),
  ('c2c2c2c2-0000-0000-0000-000000000002', 'd2d2d2d2-0000-0000-0000-000000000004', 'active', 'manual', NULL);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'c2c2c2c2-0000-0000-0000-000000000001', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

-- 1-5: Archived, soft-deleted, draft, completed programmes never leak into overview sessions/alerts/counts/top programs
SELECT is(
  jsonb_array_length(public.admin_dashboard_stats('30d')->'sessions_today'),
  0,
  'sessions_today excludes archived, soft-deleted, draft, and completed programmes'
);

SELECT is(
  (public.admin_dashboard_stats('30d')->>'missing_links_count')::int,
  0,
  'missing_links_count excludes archived, soft-deleted, draft, and completed programmes'
);

SELECT is(
  (public.admin_dashboard_stats('30d')->>'active_enrolments_total')::int,
  0,
  'active_enrolments_total excludes enrollments on archived, soft-deleted, and completed programmes'
);

SELECT is(
  jsonb_array_length(public.admin_dashboard_stats('30d')->'top_programs'),
  0,
  'top_programs excludes archived, soft-deleted, draft, and completed programmes'
);

SELECT is(
  (public.admin_dashboard_stats('30d')->>'overall_attendance_rate')::numeric,
  0.0,
  'overall_attendance_rate stays 0.0 when no active published/live programmes exist'
);

-- Now publish one active live challenge with 1 valid unexpired enrollment + 1 expired enrollment + 1 today missing-link session
RESET ROLE;
RESET request.jwt.claim.sub;
RESET request.jwt.claim.role;

INSERT INTO public.programs (
  id, slug, type, category, title, short_description, description, status, price_paise, deleted_at, thumbnail_url, poster_image_url
) VALUES (
  'd2d2d2d2-0000-0000-0000-000000000005', 'dash-live-chal', 'challenge', 'mental', 'Live Challenge', 'Live', 'Live', 'live', 0, NULL, 'https://cdn.example.com/t.webp', 'https://cdn.example.com/p.webp'
);

INSERT INTO public.program_sessions (id, program_id, day_number, title, scheduled_at, status)
VALUES (
  'e2e2e2e2-0000-0000-0000-000000000005',
  'd2d2d2d2-0000-0000-0000-000000000005',
  1,
  'Live Day 1 Control',
  NOW() + INTERVAL '30 minutes',
  'scheduled'
);

INSERT INTO public.enrollments (user_id, program_id, status, source, access_until)
VALUES
  ('c2c2c2c2-0000-0000-0000-000000000002', 'd2d2d2d2-0000-0000-0000-000000000005', 'active', 'manual', NULL),
  ('c2c2c2c2-0000-0000-0000-000000000003', 'd2d2d2d2-0000-0000-0000-000000000005', 'active', 'manual', NOW() - INTERVAL '1 hour');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'c2c2c2c2-0000-0000-0000-000000000001', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

-- 6-10: Only the active live challenge & valid unexpired active enrollment appear; historical session rows remain intact
SELECT is(
  jsonb_array_length(public.admin_dashboard_stats('30d')->'sessions_today'),
  1,
  'sessions_today includes only the non-deleted published/live challenge session'
);

SELECT is(
  (public.admin_dashboard_stats('30d')->>'missing_links_count')::int,
  1,
  'missing_links_count counts only the active live challenge session missing a link'
);

SELECT is(
  (public.admin_dashboard_stats('30d')->>'active_enrolments_total')::int,
  1,
  'active_enrolments_total counts only valid unexpired active enrollments on active programmes'
);

SELECT is(
  (public.admin_attendance_report('d2d2d2d2-0000-0000-0000-000000000005'::uuid)->'summary'->>'total_enrolled')::int,
  1,
  'admin_attendance_report counts only unexpired active enrollments'
);

RESET ROLE;
SELECT is(
  (SELECT COUNT(*)::int FROM public.program_sessions WHERE program_id IN (
    'd2d2d2d2-0000-0000-0000-000000000001',
    'd2d2d2d2-0000-0000-0000-000000000002',
    'd2d2d2d2-0000-0000-0000-000000000003',
    'd2d2d2d2-0000-0000-0000-000000000004'
  )),
  4,
  'Historical session rows for archived, deleted, draft, and completed programmes remain preserved'
);

SELECT * FROM finish();
ROLLBACK;
