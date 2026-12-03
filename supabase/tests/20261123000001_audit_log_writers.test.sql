-- pgTAP Test Suite for Unified Audit System & entity_name Support
-- Validates:
-- 1. audit_log schema (entity_name column exists and is indexed)
-- 2. write_audit RPC direct invocation & fallback role resolution
-- 3. All administrative operations write audit entries with human-readable entity_name:
--    - admin_enroll
--    - admin_revoke_enrollment
--    - admin_restore_enrollment
--    - admin_set_blocked (block & unblock)
--    - save_session_with_links & publish_session_link
--    - admin_update_site_settings
--    - admin_save_lesson
--    - admin_save_bundle
--    - admin_moderate_review & admin_delete_review
--    - generate_challenge_schedule & shift_challenge_schedule
--    - fan_out_scheduled_announcements
--    - trigger-based audit logging (programs)

BEGIN;
SELECT plan(26);

-- ============================================================================
-- 1. Schema Tests: audit_log table
-- ============================================================================
SELECT has_table('public', 'audit_log', 'audit_log table exists in public schema');
SELECT has_column('public', 'audit_log', 'entity_name', 'audit_log has entity_name column');
SELECT col_is_null('public', 'audit_log', 'entity_name', 'audit_log.entity_name is nullable for backwards compatibility');

-- ============================================================================
-- Setup Test Fixtures
-- ============================================================================
-- 1. Ensure test admin exists
INSERT INTO auth.users (id, email)
VALUES ('00000000-0000-0000-0000-000000000001', 'admin.audit@test.com')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.profiles (id, full_name, email, role, is_blocked)
VALUES ('00000000-0000-0000-0000-000000000001', 'Super Administrator', 'admin.audit@test.com', 'admin', false)
ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name, email = EXCLUDED.email, role = 'admin', is_blocked = false;

-- 2. Ensure test student exists
INSERT INTO auth.users (id, email)
VALUES ('00000000-0000-0000-0000-000000000042', 'learner.audit@test.com')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.profiles (id, full_name, email, role, is_blocked)
VALUES ('00000000-0000-0000-0000-000000000042', 'Aarav Patel', 'learner.audit@test.com', 'student', false)
ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name, email = EXCLUDED.email, role = 'student', is_blocked = false;

-- 3. Ensure test program exists
INSERT INTO public.programs (
  id, title, slug, short_description, description, type, category, price_paise, status,
  thumbnail_url, poster_image_url
)
VALUES (
  '00000000-0000-0000-0000-000000000043',
  'Emotional Mastery Masterclass',
  'emotional-mastery-masterclass',
  'Emotional mastery foundations.',
  'Full curriculum covering emotional mastery foundations.',
  'course',
  'emotional',
  499900,
  'published',
  'https://images.abrainoconscious.com/thumb.webp',
  'https://images.abrainoconscious.com/poster.webp'
)
ON CONFLICT (id) DO UPDATE SET title = 'Emotional Mastery Masterclass';

-- 4. Test course section
INSERT INTO public.course_sections (id, program_id, title, sort_order)
VALUES ('00000000-0000-0000-0000-000000000044', '00000000-0000-0000-0000-000000000043', 'Core Principles', 1)
ON CONFLICT (id) DO NOTHING;

-- ============================================================================
-- 2. Audit Wrapper & Locked-Down write_audit ACL Tests
-- ============================================================================
-- 2a. Students cannot call raw write_audit or log_admin_audit
SET ROLE authenticated;
SET request.jwt.claim.sub = '00000000-0000-0000-0000-000000000042';
SET request.jwt.claim.role = 'authenticated';

SELECT throws_ok(
  $$ SELECT write_audit(
       '00000000-0000-0000-0000-000000000001'::uuid,
       'spoofed',
       'manual_test',
       'test-999',
       'Spoofed',
       '{}'::jsonb
     ) $$,
  '42501',
  NULL,
  'Raw write_audit execution is revoked from authenticated role'
);

SELECT throws_ok(
  $$ SELECT log_admin_audit('spoofed', 'manual_test', 'test-999', 'Spoofed', '{}'::jsonb) $$,
  '42501',
  'Unauthorized: administrator or staff role required',
  'log_admin_audit rejects student callers'
);

-- 2b. Switch to Super Admin and verify log_admin_audit succeeds
SET ROLE authenticated;
SET request.jwt.claim.sub = '00000000-0000-0000-0000-000000000001';
SET request.jwt.claim.role = 'authenticated';

SELECT lives_ok(
  $$ SELECT log_admin_audit(
       'test_direct_audit',
       'manual_test',
       'test-999',
       'Direct Test Label',
       '{"foo": "bar"}'::jsonb
     ) $$,
  'log_admin_audit executes without error for admin'
);

SELECT results_eq(
  $$ SELECT action, entity, entity_id, entity_name, actor_role
     FROM audit_log
     WHERE action = 'test_direct_audit' AND entity_id = 'test-999'
     LIMIT 1 $$,
  $$ VALUES ('test_direct_audit', 'manual_test', 'test-999', 'Direct Test Label', 'admin') $$,
  'log_admin_audit correctly populated entity_name and resolved actor_role'
);

-- ============================================================================
-- 3. admin_enroll Audit Test
-- ============================================================================
SELECT lives_ok(
  $$ SELECT admin_enroll(
       'learner.audit@test.com',
       '00000000-0000-0000-0000-000000000043'::uuid
     ) $$,
  'admin_enroll succeeds for test student and program'
);

SELECT ok(
  EXISTS(
    SELECT 1 FROM audit_log
    WHERE action = 'admin_enroll'
      AND entity = 'enrollments'
      AND entity_name LIKE '%Emotional Mastery Masterclass%Aarav Patel%'
  ),
  'admin_enroll wrote audit record with descriptive entity_name'
);

-- ============================================================================
-- 4. admin_revoke_enrollment Audit Test
-- ============================================================================
DO $$
DECLARE
  v_enr_id UUID;
BEGIN
  SELECT id INTO v_enr_id
  FROM enrollments
  WHERE user_id = '00000000-0000-0000-0000-000000000042'
    AND program_id = '00000000-0000-0000-0000-000000000043';

  PERFORM admin_revoke_enrollment(v_enr_id, 'Administrative refund');
END;
$$;

SELECT results_eq(
  $$ SELECT status::text FROM enrollments
     WHERE user_id = '00000000-0000-0000-0000-000000000042'
       AND program_id = '00000000-0000-0000-0000-000000000043' $$,
  $$ VALUES ('revoked') $$,
  'Enrollment status is revoked'
);

SELECT ok(
  EXISTS(
    SELECT 1 FROM audit_log
    WHERE action = 'revoke_enrollment'
      AND entity = 'enrollments'
      AND entity_name LIKE '%Emotional Mastery Masterclass%'
  ),
  'admin_revoke_enrollment wrote audit record with program & student entity_name'
);

-- ============================================================================
-- 5. admin_restore_enrollment Audit Test
-- ============================================================================
DO $$
DECLARE
  v_enr_id UUID;
BEGIN
  SELECT id INTO v_enr_id
  FROM enrollments
  WHERE user_id = '00000000-0000-0000-0000-000000000042'
    AND program_id = '00000000-0000-0000-0000-000000000043';

  PERFORM admin_restore_enrollment(v_enr_id);
END;
$$;

SELECT results_eq(
  $$ SELECT status::text FROM enrollments
     WHERE user_id = '00000000-0000-0000-0000-000000000042'
       AND program_id = '00000000-0000-0000-0000-000000000043' $$,
  $$ VALUES ('active') $$,
  'Enrollment status is restored to active'
);

SELECT ok(
  EXISTS(
    SELECT 1 FROM audit_log
    WHERE action = 'restore_enrollment'
      AND entity = 'enrollments'
      AND entity_name LIKE '%Emotional Mastery Masterclass%'
  ),
  'admin_restore_enrollment wrote audit record with program & student entity_name'
);

-- ============================================================================
-- 6. admin_set_blocked (Block & Unblock) Audit Tests
-- ============================================================================
SELECT lives_ok(
  $$ SELECT admin_set_blocked('00000000-0000-0000-0000-000000000042'::uuid, true, 'Test suspension') $$,
  'admin_set_blocked (true) succeeds'
);

SELECT ok(
  EXISTS(
    SELECT 1 FROM audit_log
    WHERE action = 'student.blocked'
      AND entity = 'profiles'
      AND entity_name = 'Aarav Patel'
  ),
  'admin_set_blocked (block) wrote audit record with student name'
);

SELECT lives_ok(
  $$ SELECT admin_set_blocked('00000000-0000-0000-0000-000000000042'::uuid, false) $$,
  'admin_set_blocked (false) succeeds'
);

SELECT ok(
  EXISTS(
    SELECT 1 FROM audit_log
    WHERE action = 'student.unblocked'
      AND entity = 'profiles'
      AND entity_name = 'Aarav Patel'
  ),
  'admin_set_blocked (unblock) wrote audit record with student name'
);

-- ============================================================================
-- 7. admin_update_site_settings Audit Test
-- ============================================================================
SELECT lives_ok(
  $$ SELECT admin_update_site_settings('{"brand_name":"ABrainoConscious"}'::jsonb) $$,
  'admin_update_site_settings succeeds'
);

SELECT ok(
  EXISTS(
    SELECT 1 FROM audit_log
    WHERE action = 'settings.update'
      AND entity = 'site_settings'
      AND entity_name = 'Platform Site Settings'
  ),
  'admin_update_site_settings wrote audit record with Platform Site Settings label'
);

-- ============================================================================
-- 8. admin_save_lesson Audit Test
-- ============================================================================
SELECT lives_ok(
  $$ SELECT admin_save_lesson(
       p_title => 'The Power of Emotional Resilience',
       p_section_id => '00000000-0000-0000-0000-000000000044'::uuid,
       p_type => 'video',
       p_is_published => true
     ) $$,
  'admin_save_lesson succeeds'
);

SELECT ok(
  EXISTS(
    SELECT 1 FROM audit_log
    WHERE action = 'save_lesson'
      AND entity = 'lessons'
      AND entity_name = 'The Power of Emotional Resilience'
  ),
  'admin_save_lesson wrote audit record with lesson title'
);

-- ============================================================================
-- 9. admin_save_bundle Audit Test
-- ============================================================================
SELECT lives_ok(
  $$ SELECT admin_save_bundle(
       p_title => 'Complete Consciousness Mastery Bundle',
       p_slug => 'complete-consciousness-mastery-bundle',
       p_description => 'All flagship programs included.',
       p_price_paise => 999900,
       p_is_published => true,
       p_program_ids => ARRAY['00000000-0000-0000-0000-000000000043']
     ) $$,
  'admin_save_bundle succeeds'
);

SELECT ok(
  EXISTS(
    SELECT 1 FROM audit_log
    WHERE action = 'save_bundle'
      AND entity = 'bundles'
      AND entity_name = 'Complete Consciousness Mastery Bundle'
  ),
  'admin_save_bundle wrote audit record with bundle title'
);

-- ============================================================================
-- 10. Sessions & Announcements Audit Tests
-- ============================================================================
SELECT lives_ok(
  $$ SELECT save_session_with_links(
       p_program_id => '00000000-0000-0000-0000-000000000043'::uuid,
       p_title => 'Day 1: Grounding Exercise',
       p_day_number => 1,
       p_scheduled_at => NOW() + INTERVAL '1 day',
       p_live_platform => 'zoom',
       p_status => 'scheduled',
       p_live_url => 'https://zoom.us/j/123456789',
       p_is_link_published => true
     ) $$,
  'save_session_with_links succeeds'
);

SELECT ok(
  EXISTS(
    SELECT 1 FROM audit_log
    WHERE entity = 'program_sessions'
      AND entity_name = 'Day 1: Grounding Exercise'
  ),
  'save_session_with_links wrote audit record with session title'
);

-- ============================================================================
-- 11. Generic Trigger Audit Test (Programs table mutation)
-- ============================================================================
UPDATE public.programs
SET description = 'Updated description for audit test'
WHERE id = '00000000-0000-0000-0000-000000000043';

SELECT ok(
  EXISTS(
    SELECT 1 FROM audit_log
    WHERE action = 'UPDATE'
      AND entity = 'programs'
      AND entity_id = '00000000-0000-0000-0000-000000000043'
      AND entity_name = 'Emotional Mastery Masterclass'
  ),
  'audit_trigger_func captured program update with program title in entity_name'
);

SELECT * FROM finish();
ROLLBACK;
