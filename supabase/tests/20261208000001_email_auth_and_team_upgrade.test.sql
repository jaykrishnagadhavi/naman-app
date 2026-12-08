-- pgTAP Regression Suite for 20261208000001_email_auth_and_team_upgrade.sql
-- Verifies password lifecycle columns, mandatory first-login password change
-- enforcement at SQL/RLS/RPC level, automatic trigger clearance on password update,
-- and explicit suspended/password-change errors on session/link RPCs.

BEGIN;
SELECT plan(15);

-- 1. Profile lifecycle columns exist
SELECT has_column('public', 'profiles', 'must_change_password', 'profiles has must_change_password column');
SELECT has_column('public', 'profiles', 'temp_password_issued_at', 'profiles has temp_password_issued_at column');
SELECT has_column('public', 'profiles', 'password_changed_at', 'profiles has password_changed_at column');
SELECT has_column('public', 'profiles', 'invited_at', 'profiles has invited_at column');

-- 2. Anon caller cannot call assert_active_staff_or_admin
SET LOCAL ROLE anon;
SET LOCAL request.jwt.claim.sub = '';
SET LOCAL request.jwt.claim.role = 'anon';

SELECT throws_ok(
  $$ SELECT public.assert_active_staff_or_admin('publish session links') $$,
  '42501',
  NULL,
  'Anonymous caller is rejected by assert_active_staff_or_admin'
);

-- 3. Staff user with must_change_password = true loses admin/staff RLS privileges until password changed
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT set_config('request.jwt.claim.sub', '', true);
UPDATE public.profiles
SET must_change_password = true,
    temp_password_issued_at = NOW()
WHERE id = '22222222-2222-2222-2222-222222222222'::uuid;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '', true);
SELECT set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT is(
  public.is_staff_or_admin(),
  false,
  'Staff with must_change_password = true fails is_staff_or_admin()'
);

-- 4. Staff user cannot bypass must_change_password directly via profiles REST update
SELECT throws_ok(
  $$ UPDATE public.profiles SET must_change_password = false WHERE id = '22222222-2222-2222-2222-222222222222'::uuid $$,
  '42501',
  NULL,
  'Staff cannot clear must_change_password directly via profiles UPDATE'
);

-- 5. Staff user with must_change_password = true gets explicit PASSWORD_CHANGE_REQUIRED from save_session_with_links
SELECT throws_ok(
  $$ SELECT public.save_session_with_links(
       p_program_id => '00000000-0000-0000-0000-000000000043'::uuid,
       p_title => 'Blocked Pending Reset',
       p_day_number => 99,
       p_scheduled_at => NOW() + INTERVAL '1 day'
     ) $$,
  '42501',
  'PASSWORD_CHANGE_REQUIRED: You must set a new password before you can save sessions.',
  'Staff with must_change_password = true is blocked with PASSWORD_CHANGE_REQUIRED in save_session_with_links'
);

-- 6. Admin user with must_change_password = true loses is_admin()
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT set_config('request.jwt.claim.sub', '', true);
UPDATE public.profiles
SET must_change_password = true,
    temp_password_issued_at = NOW()
WHERE id = '11111111-1111-1111-1111-111111111111'::uuid;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '', true);
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT is(
  public.is_admin(),
  false,
  'Admin with must_change_password = true fails is_admin()'
);

-- 7. Updating auth.users.encrypted_password clears must_change_password via trigger and stamps password_changed_at
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT set_config('request.jwt.claim.sub', '', true);
UPDATE auth.users
SET encrypted_password = crypt('NewStrongPass!987', gen_salt('bf', 10))
WHERE id = '22222222-2222-2222-2222-222222222222'::uuid;

SELECT is(
  (SELECT must_change_password FROM public.profiles WHERE id = '22222222-2222-2222-2222-222222222222'::uuid),
  false,
  'auth.users password update clears must_change_password automatically'
);

SELECT ok(
  (SELECT password_changed_at IS NOT NULL FROM public.profiles WHERE id = '22222222-2222-2222-2222-222222222222'::uuid),
  'auth.users password update records password_changed_at'
);

-- 8. Staff access is restored immediately once password change trigger runs
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '', true);
SELECT set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT is(
  public.is_staff_or_admin(),
  true,
  'is_staff_or_admin() returns true after password update clears must_change_password'
);

-- 9. Blocked admin calling save_session_with_links gets clear ACCOUNT_SUSPENDED error
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT set_config('request.jwt.claim.sub', '', true);
UPDATE public.profiles
SET must_change_password = false,
    is_blocked = true,
    blocked_at = NOW(),
    blocked_reason = 'Revoked by test'
WHERE id = '11111111-1111-1111-1111-111111111111'::uuid;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '', true);
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT throws_ok(
  $$ SELECT public.save_session_with_links(
       p_program_id => '00000000-0000-0000-0000-000000000043'::uuid,
       p_title => 'Blocked Admin Attempt',
       p_day_number => 100,
       p_scheduled_at => NOW() + INTERVAL '2 days'
     ) $$,
  '42501',
  'ACCOUNT_SUSPENDED: Your studio account has been suspended or revoked. Sign out and contact an administrator.',
  'Blocked admin receives explicit ACCOUNT_SUSPENDED error from save_session_with_links'
);

SELECT throws_ok(
  $$ SELECT public.publish_session_link(
       p_session_id => '00000000-0000-0000-0000-000000000001'::uuid,
       p_live_url => 'https://zoom.us/j/999999'
     ) $$,
  '42501',
  'ACCOUNT_SUSPENDED: Your studio account has been suspended or revoked. Sign out and contact an administrator.',
  'Blocked admin receives explicit ACCOUNT_SUSPENDED error from publish_session_link'
);

-- 10. Student cannot tamper with password lifecycle columns or self-promote
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT throws_ok(
  $$ UPDATE public.profiles SET must_change_password = true WHERE id = '33333333-3333-3333-3333-333333333333'::uuid $$,
  '42501',
  NULL,
  'Student cannot alter must_change_password directly'
);

SELECT * FROM finish();
ROLLBACK;
