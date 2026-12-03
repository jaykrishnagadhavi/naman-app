-- pgTAP Test Suite: Step 13 Landing CMS & Content Security
BEGIN;
SELECT plan(24);

-- Pre-check: ensure seeded rows reflect sample markings cleanly
RESET ROLE;

-- Create one real non-sample published testimonial, one unpublished real testimonial, and one unpublished FAQ
INSERT INTO public.testimonials (id, name, role_or_city, quote, is_sample, is_published, sort_order)
VALUES
  ('77777777-1111-1111-1111-111111111111', 'Real Student A', 'Pune', 'Clear structure helped my morning study routine.', false, true, 1),
  ('77777777-2222-2222-2222-222222222222', 'Draft Student B', 'Jaipur', 'Waiting for final approval before showing publicly.', false, false, 2),
  ('77777777-3333-3333-3333-333333333333', 'Sample Student C', 'Sample City', 'Should never show publicly even if is_published=true.', true, true, 3)
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  is_sample = EXCLUDED.is_sample,
  is_published = EXCLUDED.is_published;

INSERT INTO public.faqs (id, question, answer, category, is_published, sort_order)
VALUES
  ('88888888-1111-1111-1111-111111111111', 'Secret Draft FAQ', 'Unpublished answer must stay hidden from anon and students.', 'general', false, 99)
ON CONFLICT (id) DO UPDATE SET
  question = EXCLUDED.question,
  is_published = false;

-- ============================================================================
-- 1. Anon Access Boundaries
-- ============================================================================
SET ROLE anon;
SET request.jwt.claim.sub = '';
SET request.jwt.claim.role = 'anon';

SELECT is_empty(
  'SELECT * FROM public.site_content',
  'Anon cannot read raw site_content table directly (draft isolation)'
);

SELECT is_empty(
  'SELECT * FROM public.site_settings',
  'Anon cannot read private site_settings table directly'
);

SELECT is_empty(
  'SELECT * FROM public.landing_preview_tokens',
  'Anon cannot read landing_preview_tokens'
);

SELECT is(
  (SELECT COUNT(*)::int FROM public.testimonials WHERE is_sample = true OR is_published = false),
  0,
  'Anon RLS hides sample and unpublished testimonials'
);

SELECT is(
  (SELECT COUNT(*)::int FROM public.testimonials WHERE id = '77777777-1111-1111-1111-111111111111'),
  1,
  'Anon RLS allows published non-sample testimonial'
);

SELECT is(
  (SELECT COUNT(*)::int FROM public.faqs WHERE is_published = false),
  0,
  'Anon RLS hides unpublished FAQs'
);

SELECT lives_ok(
  $$ SELECT public.get_landing_content() $$,
  'Anon can invoke get_landing_content()'
);

SELECT ok(
  NOT ((public.get_landing_content()->'testimonials')::text LIKE '%Sample Student C%'),
  'get_landing_content() excludes sample testimonials'
);

SELECT ok(
  NOT ((public.get_landing_content()->'testimonials')::text LIKE '%Draft Student B%'),
  'get_landing_content() excludes unpublished testimonials'
);

SELECT ok(
  (public.get_landing_content()->'testimonials')::text LIKE '%Real Student A%',
  'get_landing_content() includes published non-sample testimonial'
);

SELECT throws_ok(
  $$ SELECT public.get_landing_preview_content('invalid-token-123') $$,
  '42501',
  NULL,
  'Anon cannot access get_landing_preview_content with invalid token'
);

-- ============================================================================
-- 2. Authenticated Student Boundaries
-- ============================================================================
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '44444444-4444-4444-4444-444444444444', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT is_empty(
  'SELECT * FROM public.site_content',
  'Authenticated student cannot query raw site_content table'
);

SELECT is_empty(
  'SELECT * FROM public.site_settings',
  'Authenticated student cannot query private site_settings table directly'
);

SELECT throws_ok(
  $$ SELECT public.admin_save_landing_draft('hero', '{"headline":"Hacked"}'::jsonb) $$,
  '42501',
  NULL,
  'Student is rejected from admin_save_landing_draft'
);

SELECT throws_ok(
  $$ SELECT public.admin_publish_landing() $$,
  '42501',
  NULL,
  'Student is rejected from admin_publish_landing'
);

SELECT throws_ok(
  $$ SELECT public.admin_upsert_testimonial(NULL, 'Hack', 'City', 'Hack quote', NULL, false, true, 1) $$,
  '42501',
  NULL,
  'Student is rejected from admin_upsert_testimonial'
);

-- ============================================================================
-- 3. Staff Can Edit Landing Drafts, Publish, Revert, But Cannot Update site_settings
-- ============================================================================
SELECT set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT throws_ok(
  $$ SELECT public.admin_update_site_settings('{"terms_html":"<p>Staff attempt</p>"}'::jsonb) $$,
  '42501',
  NULL,
  'Staff cannot modify site_settings via admin_update_site_settings'
);

SELECT lives_ok(
  $$ SELECT public.admin_save_landing_draft('hero', '{"headline":"Draft Updated Headline","subhead":"Test draft"}'::jsonb) $$,
  'Staff can save landing draft via admin_save_landing_draft'
);

-- Public get_landing_content() must NOT show the unpublished draft yet
SELECT ok(
  NOT ((public.get_landing_content()->'sections'->'hero'->>'headline') = 'Draft Updated Headline'),
  'Unpublished draft saved by staff is NOT visible on public get_landing_content()'
);

-- Private preview endpoint WITH valid token or staff session shows draft
SELECT is(
  (public.get_landing_preview_content()->>'is_preview')::boolean,
  true,
  'Staff preview returns is_preview=true'
);

SELECT is(
  public.get_landing_preview_content()->'sections'->'hero'->>'headline',
  'Draft Updated Headline',
  'Staff preview renders unpublished hero draft'
);

-- Revert draft back to published cleanly
SELECT is(
  (public.admin_revert_landing('hero')->>'ok')::boolean,
  true,
  'Staff can revert draft back to published'
);

SELECT ok(
  NOT ((public.get_landing_preview_content()->'sections'->'hero'->>'headline') = 'Draft Updated Headline'),
  'After revert, preview matches published hero again'
);

-- ============================================================================
-- 4. Admin Audit & Publish Lifecycle + Preview Token for Unauthenticated Tab
-- ============================================================================
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT is(
  (
    SELECT COUNT(*)::int FROM public.audit_log
    WHERE action IN ('landing.save_draft', 'landing.revert')
      AND entity = 'site_content'
  ) >= 2,
  true,
  'Landing draft save and revert wrote audit_log entries via log_admin_audit'
);

SELECT * FROM finish();
ROLLBACK;
