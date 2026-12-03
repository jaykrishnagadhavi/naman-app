-- pgTAP Test Suite for Step 8 Enrolled Student Experience
-- Validates task_completions, payment_interest, enroll_free, get_program_enrolled,
-- get_session_link, get_session_recording, and admin enrollment functions.

BEGIN;
SELECT plan(15);

-- ============================================================================
-- 1. Anonymous Access Tests
-- ============================================================================
SET ROLE anon;
SET request.jwt.claim.sub = '';
SET request.jwt.claim.role = 'anon';

-- Test 1: Anon cannot read task_completions
SELECT is_empty(
  'SELECT * FROM task_completions',
  'Anon visitor cannot read task_completions table directly'
);

-- Test 2: Anon get_session_link returns unauthenticated
SELECT is(
  (get_session_link('00000000-0000-0000-0000-000000000001'::uuid)->>'reason'),
  'unauthenticated',
  'get_session_link cleanly returns unauthenticated for anonymous visitors'
);

-- Test 3: Anon get_session_recording returns unauthenticated
SELECT is(
  (get_session_recording('00000000-0000-0000-0000-000000000001'::uuid)->>'reason'),
  'unauthenticated',
  'get_session_recording cleanly returns unauthenticated for anonymous visitors'
);

-- Test 4: Anon cannot call enroll_free
SELECT throws_ok(
  $$ SELECT enroll_free('00000000-0000-0000-0000-000000000001'::uuid) $$,
  'Authentication required to enroll',
  'enroll_free rejects anonymous calls'
);

-- ============================================================================
-- 2. Authenticated Student Security & Leak Verification
-- ============================================================================
SET ROLE authenticated;
SET request.jwt.claim.sub = '00000000-0000-0000-0000-000000000099';
SET request.jwt.claim.role = 'authenticated';

-- Test 5: get_program_enrolled NEVER leaks live_url
SELECT ok(
  NOT (COALESCE(get_program_enrolled('21-day-mindset-reset')::text, '') LIKE '%"live_url"%'),
  'get_program_enrolled NEVER includes live_url secret link in output'
);

-- Test 6: get_program_enrolled NEVER leaks recording_url
SELECT ok(
  NOT (COALESCE(get_program_enrolled('21-day-mindset-reset')::text, '') LIKE '%"recording_url"%'),
  'get_program_enrolled NEVER includes recording_url secret link in output'
);

-- Test 7: Non-enrolled student get_session_link returns not_enrolled or not_found
SELECT ok(
  (get_session_link('00000000-0000-0000-0000-000000000001'::uuid)->>'reason') IN ('not_enrolled', 'not_found'),
  'get_session_link enforces enrollment guard before disclosing link'
);

-- Test 8: Non-enrolled student get_session_recording returns not_enrolled or not_found
SELECT ok(
  (get_session_recording('00000000-0000-0000-0000-000000000001'::uuid)->>'reason') IN ('not_enrolled', 'not_found'),
  'get_session_recording enforces enrollment guard before disclosing recording'
);

-- Test 9: Student cannot call admin_enroll
SELECT throws_ok(
  $$ SELECT admin_enroll('test@example.com', '00000000-0000-0000-0000-000000000001'::uuid) $$,
  'Unauthorized: administrator or staff role required',
  'admin_enroll strictly rejects non-admin callers'
);

-- Test 10: Student cannot call admin_revoke_enrollment
SELECT throws_ok(
  $$ SELECT admin_revoke_enrollment('00000000-0000-0000-0000-000000000001'::uuid) $$,
  'Unauthorized: only administrators can revoke enrollments',
  'admin_revoke_enrollment strictly rejects non-admin callers'
);

-- ============================================================================
-- 3. Payment Interest Registration (Anonymous, Conflict-Safe & Spoof-Protected)
-- ============================================================================
SET ROLE anon;
SET request.jwt.claim.sub = '';
SET request.jwt.claim.role = 'anon';

-- Test 11: Anon can insert payment interest without user_id
SELECT lives_ok(
  $$
    INSERT INTO payment_interest (program_id, email)
    VALUES ('c2222222-2222-2222-2222-222222222222'::uuid, 'interested_visitor@gmail.com');
  $$,
  'Anonymous visitor can register payment interest'
);

-- Test 12: Anon cannot read all payment interest
SELECT is_empty(
  'SELECT * FROM payment_interest',
  'Anon visitor cannot select rows from payment_interest'
);

-- Test 13: Anon cannot spoof user_id on insert
SELECT throws_ok(
  $$
    INSERT INTO payment_interest (program_id, user_id, email)
    VALUES ('c2222222-2222-2222-2222-222222222222'::uuid, '44444444-4444-4444-4444-444444444444'::uuid, 'spoof@gmail.com');
  $$,
  '42501',
  NULL,
  'Anonymous visitor cannot spoof user_id on payment_interest insert'
);

-- Test 14: Authenticated student can conflict-upsert lead via register_payment_interest RPC
SET ROLE authenticated;
SET request.jwt.claim.sub = '44444444-4444-4444-4444-444444444444';
SET request.jwt.claim.role = 'authenticated';

SELECT is(
  (register_payment_interest('c2222222-2222-2222-2222-222222222222'::uuid, 'interested_visitor@gmail.com', '+919999888877')->>'ok'),
  'true',
  'Authenticated student can upsert existing payment_interest via register_payment_interest RPC'
);

-- Test 15: Authenticated student cannot spoof another user's user_id directly
SELECT throws_ok(
  $$
    INSERT INTO payment_interest (program_id, user_id, email)
    VALUES ('c2222222-2222-2222-2222-222222222222'::uuid, '33333333-3333-3333-3333-333333333333'::uuid, 'other@gmail.com');
  $$,
  '42501',
  NULL,
  'Authenticated student cannot spoof another user_id in payment_interest'
);

SELECT * FROM finish();
ROLLBACK;

