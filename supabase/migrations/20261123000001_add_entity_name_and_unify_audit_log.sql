-- Migration: 20261123000001_add_entity_name_and_unify_audit_log.sql
-- Description: Add entity_name to public.audit_log, create unified write_audit RPC,
--              add admin_restore_enrollment, and update all audit writers.

-- ============================================================================
-- 1. Schema Updates: audit_log table
-- ============================================================================
ALTER TABLE public.audit_log ADD COLUMN IF NOT EXISTS entity_name TEXT;
CREATE INDEX IF NOT EXISTS idx_audit_log_entity_name ON public.audit_log (entity_name);

-- ============================================================================
-- 2. Unified write_audit Function
-- ============================================================================
CREATE OR REPLACE FUNCTION write_audit(
  actor UUID,
  action TEXT,
  entity TEXT,
  entity_id TEXT,
  entity_name TEXT DEFAULT NULL,
  diff JSONB DEFAULT '{}'::jsonb
)
RETURNS UUID
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_actor_role TEXT;
  v_audit_id UUID;
BEGIN
  -- Resolve actor role if actor UUID is provided
  IF actor IS NOT NULL THEN
    SELECT role INTO v_actor_role
    FROM profiles
    WHERE id = actor;
  END IF;

  -- Fallback if profile not found or actor is null
  IF v_actor_role IS NULL THEN
    IF is_admin() THEN
      v_actor_role := 'admin';
    ELSIF is_staff_or_admin() THEN
      v_actor_role := 'staff';
    ELSE
      v_actor_role := 'system';
    END IF;
  END IF;

  INSERT INTO audit_log (
    actor_id,
    actor_role,
    action,
    entity,
    entity_id,
    entity_name,
    diff,
    created_at
  ) VALUES (
    actor,
    v_actor_role,
    action,
    entity,
    entity_id,
    entity_name,
    COALESCE(diff, '{}'::jsonb),
    NOW()
  )
  RETURNING id INTO v_audit_id;

  RETURN v_audit_id;
END;
$$;

-- Overload for positional callers passing diff as 5th argument
CREATE OR REPLACE FUNCTION write_audit(
  actor UUID,
  action TEXT,
  entity TEXT,
  entity_id TEXT,
  diff JSONB
)
RETURNS UUID
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
BEGIN
  RETURN write_audit(actor, action, entity, entity_id, NULL, diff);
END;
$$;

GRANT EXECUTE ON FUNCTION write_audit(UUID, TEXT, TEXT, TEXT, TEXT, JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION write_audit(UUID, TEXT, TEXT, TEXT, JSONB) TO authenticated, service_role;

-- ============================================================================
-- 3. admin_revoke_enrollment (with entity_name & unified audit)
-- ============================================================================
CREATE OR REPLACE FUNCTION admin_revoke_enrollment(
  p_enrollment_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_enrollment enrollments%ROWTYPE;
  v_program_title TEXT;
  v_user_name TEXT;
  v_entity_label TEXT;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only administrators can revoke enrollments';
  END IF;

  SELECT * INTO v_enrollment
  FROM enrollments
  WHERE id = p_enrollment_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Enrollment record not found';
  END IF;

  -- Lookup program title and student label
  SELECT title INTO v_program_title FROM programs WHERE id = v_enrollment.program_id;
  SELECT COALESCE(full_name, email, 'Student') INTO v_user_name FROM profiles WHERE id = v_enrollment.user_id;
  v_entity_label := COALESCE(v_program_title, 'Program') || ' - ' || COALESCE(v_user_name, 'Learner');

  PERFORM set_config('app.trusted_enrollment', 'true', true);

  UPDATE enrollments
  SET status = 'revoked',
      revoked_at = NOW(),
      updated_at = NOW()
  WHERE id = p_enrollment_id;

  PERFORM write_audit(
    actor => auth.uid(),
    action => 'revoke_enrollment',
    entity => 'enrollments',
    entity_id => p_enrollment_id::text,
    entity_name => v_entity_label,
    diff => jsonb_build_object(
      'user_id', v_enrollment.user_id,
      'program_id', v_enrollment.program_id,
      'program_title', v_program_title,
      'student_name', v_user_name,
      'reason', p_reason
    )
  );

  RETURN jsonb_build_object('ok', true, 'enrollment_id', p_enrollment_id);
END;
$$;

GRANT EXECUTE ON FUNCTION admin_revoke_enrollment(UUID, TEXT) TO authenticated, service_role;

-- ============================================================================
-- 4. admin_restore_enrollment (with entity_name & unified audit)
-- ============================================================================
CREATE OR REPLACE FUNCTION admin_restore_enrollment(
  p_enrollment_id UUID
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_enrollment enrollments%ROWTYPE;
  v_program_title TEXT;
  v_user_name TEXT;
  v_entity_label TEXT;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only administrators can restore enrollments';
  END IF;

  SELECT * INTO v_enrollment
  FROM enrollments
  WHERE id = p_enrollment_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Enrollment record not found';
  END IF;

  SELECT title INTO v_program_title FROM programs WHERE id = v_enrollment.program_id;
  SELECT COALESCE(full_name, email, 'Student') INTO v_user_name FROM profiles WHERE id = v_enrollment.user_id;
  v_entity_label := COALESCE(v_program_title, 'Program') || ' - ' || COALESCE(v_user_name, 'Learner');

  PERFORM set_config('app.trusted_enrollment', 'true', true);

  UPDATE enrollments
  SET status = 'active',
      revoked_at = NULL,
      updated_at = NOW()
  WHERE id = p_enrollment_id;

  PERFORM write_audit(
    actor => auth.uid(),
    action => 'restore_enrollment',
    entity => 'enrollments',
    entity_id => p_enrollment_id::text,
    entity_name => v_entity_label,
    diff => jsonb_build_object(
      'user_id', v_enrollment.user_id,
      'program_id', v_enrollment.program_id,
      'program_title', v_program_title,
      'student_name', v_user_name
    )
  );

  RETURN jsonb_build_object('ok', true, 'enrollment_id', p_enrollment_id);
END;
$$;

GRANT EXECUTE ON FUNCTION admin_restore_enrollment(UUID) TO authenticated, service_role;

-- ============================================================================
-- 5. admin_enroll (with entity_name & unified audit)
-- ============================================================================
CREATE OR REPLACE FUNCTION admin_enroll(
  p_user_email_or_id TEXT,
  p_program_id UUID DEFAULT NULL,
  p_access_until TIMESTAMPTZ DEFAULT NULL,
  p_send_notification BOOLEAN DEFAULT TRUE,
  p_bundle_id UUID DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_target_user_id UUID;
  v_target_user_name TEXT;
  v_program programs%ROWTYPE;
  v_bundle bundles%ROWTYPE;
  v_enrollment_id UUID;
  v_enrolled_ids UUID[] := ARRAY[]::UUID[];
  v_prog_rec RECORD;
BEGIN
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: administrator or staff role required';
  END IF;

  -- 1. Try resolving user by UUID
  BEGIN
    v_target_user_id := p_user_email_or_id::UUID;
    IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = v_target_user_id) THEN
      v_target_user_id := NULL;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_target_user_id := NULL;
  END;

  -- 2. If not UUID, search profiles by email in auth.users
  IF v_target_user_id IS NULL THEN
    SELECT u.id INTO v_target_user_id
    FROM auth.users u
    WHERE LOWER(u.email) = LOWER(trim(p_user_email_or_id))
    LIMIT 1;
  END IF;

  IF v_target_user_id IS NULL THEN
    RAISE EXCEPTION 'User not found with email or ID: %', p_user_email_or_id;
  END IF;

  -- Resolve learner name
  SELECT COALESCE(full_name, email, 'Student') INTO v_target_user_name FROM profiles WHERE id = v_target_user_id;

  -- Blocked check
  IF EXISTS (SELECT 1 FROM profiles WHERE id = v_target_user_id AND is_blocked = true) THEN
    RAISE EXCEPTION 'Cannot enroll: student account is suspended';
  END IF;

  PERFORM set_config('app.trusted_enrollment', 'true', true);

  -- Bundle Enrollment Flow
  IF p_bundle_id IS NOT NULL THEN
    SELECT * INTO v_bundle FROM bundles WHERE id = p_bundle_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Bundle not found with ID: %', p_bundle_id;
    END IF;

    FOR v_prog_rec IN
      SELECT p.id, p.title, p.slug
      FROM bundle_items bi
      JOIN programs p ON bi.program_id = p.id
      WHERE bi.bundle_id = p_bundle_id AND p.deleted_at IS NULL
    LOOP
      INSERT INTO enrollments (
        user_id,
        program_id,
        status,
        source,
        access_until,
        enrolled_at,
        updated_at
      ) VALUES (
        v_target_user_id,
        v_prog_rec.id,
        'active',
        'manual',
        p_access_until,
        NOW(),
        NOW()
      )
      ON CONFLICT (user_id, program_id) DO UPDATE SET
        status = 'active',
        access_until = EXCLUDED.access_until,
        updated_at = NOW()
      RETURNING id INTO v_enrollment_id;

      v_enrolled_ids := array_append(v_enrolled_ids, v_prog_rec.id);

      IF p_send_notification THEN
        INSERT INTO notifications (
          user_id,
          title,
          body,
          type,
          link_url
        ) VALUES (
          v_target_user_id,
          'You have been enrolled in ' || v_prog_rec.title || '!',
          'Enrolled as part of the ' || v_bundle.title || ' package.',
          'enrollment',
          '/programs/' || v_prog_rec.slug
        );
      END IF;
    END LOOP;

    PERFORM write_audit(
      actor => auth.uid(),
      action => 'bundle_enroll',
      entity => 'bundles',
      entity_id => p_bundle_id::text,
      entity_name => v_bundle.title || ' - ' || v_target_user_name,
      diff => jsonb_build_object(
        'target_user_id', v_target_user_id,
        'bundle_id', p_bundle_id,
        'bundle_title', v_bundle.title,
        'student_name', v_target_user_name,
        'enrolled_program_ids', v_enrolled_ids,
        'access_until', p_access_until
      )
    );

    RETURN jsonb_build_object(
      'success', true,
      'user_id', v_target_user_id,
      'bundle_id', p_bundle_id,
      'bundle_title', v_bundle.title,
      'enrolled_programs_count', COALESCE(array_length(v_enrolled_ids, 1), 0),
      'enrolled_program_ids', v_enrolled_ids
    );
  END IF;

  -- Single Program Enrollment Flow
  IF p_program_id IS NULL THEN
    RAISE EXCEPTION 'Either program_id or bundle_id must be provided';
  END IF;

  SELECT * INTO v_program
  FROM programs
  WHERE id = p_program_id AND deleted_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Program not found with ID: %', p_program_id;
  END IF;

  INSERT INTO enrollments (
    user_id,
    program_id,
    status,
    source,
    access_until,
    enrolled_at,
    updated_at
  ) VALUES (
    v_target_user_id,
    p_program_id,
    'active',
    'manual',
    p_access_until,
    NOW(),
    NOW()
  )
  ON CONFLICT (user_id, program_id) DO UPDATE SET
    status = 'active',
    access_until = EXCLUDED.access_until,
    updated_at = NOW()
  RETURNING id INTO v_enrollment_id;

  IF p_send_notification THEN
    INSERT INTO notifications (
      user_id,
      title,
      body,
      type,
      link_url
    ) VALUES (
      v_target_user_id,
      'You have been enrolled in ' || v_program.title || '!',
      'Naman or an administrator has granted you access. Welcome to the cohort!',
      'enrollment',
      '/programs/' || v_program.slug
    );
  END IF;

  PERFORM write_audit(
    actor => auth.uid(),
    action => 'admin_enroll',
    entity => 'enrollments',
    entity_id => v_enrollment_id::text,
    entity_name => v_program.title || ' - ' || v_target_user_name,
    diff => jsonb_build_object(
      'target_user_id', v_target_user_id,
      'program_id', p_program_id,
      'program_title', v_program.title,
      'student_name', v_target_user_name,
      'access_until', p_access_until
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'user_id', v_target_user_id,
    'program_id', p_program_id,
    'program_title', v_program.title,
    'enrollment_id', v_enrollment_id
  );
END;
$$;

GRANT EXECUTE ON FUNCTION admin_enroll(TEXT, UUID, TIMESTAMPTZ, BOOLEAN, UUID) TO authenticated, service_role;

-- ============================================================================
-- 6. admin_set_blocked (with entity_name & unified audit)
-- ============================================================================
CREATE OR REPLACE FUNCTION admin_set_blocked(
  p_user_id UUID,
  p_blocked BOOLEAN,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_clean_reason TEXT := NULLIF(trim(p_reason), '');
  v_student_name TEXT;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only super administrators can modify account block status'
      USING ERRCODE = '42501';
  END IF;

  IF p_user_id = v_caller_id THEN
    RAISE EXCEPTION 'Invalid operation: administrators cannot block or unblock their own account'
      USING ERRCODE = 'P0001';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = p_user_id) THEN
    RAISE EXCEPTION 'Student profile not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(full_name, email, 'Student') INTO v_student_name FROM profiles WHERE id = p_user_id;

  UPDATE profiles
  SET
    is_blocked = p_blocked,
    blocked_reason = CASE WHEN p_blocked IS TRUE THEN v_clean_reason ELSE NULL END,
    blocked_at = CASE WHEN p_blocked IS TRUE THEN NOW() ELSE NULL END,
    updated_at = NOW()
  WHERE id = p_user_id;

  PERFORM write_audit(
    actor => v_caller_id,
    action => CASE WHEN p_blocked IS TRUE THEN 'student.blocked' ELSE 'student.unblocked' END,
    entity => 'profiles',
    entity_id => p_user_id::text,
    entity_name => v_student_name,
    diff => jsonb_build_object(
      'is_blocked', p_blocked,
      'blocked_reason', v_clean_reason,
      'target_user_id', p_user_id,
      'target_name', v_student_name
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'user_id', p_user_id,
    'is_blocked', p_blocked,
    'blocked_reason', CASE WHEN p_blocked IS TRUE THEN v_clean_reason ELSE NULL END
  );
END;
$$;

GRANT EXECUTE ON FUNCTION admin_set_blocked(UUID, BOOLEAN, TEXT) TO authenticated, service_role;

-- ============================================================================
-- 7. handle_account_deletion_request (with entity_name & unified audit)
-- ============================================================================
CREATE OR REPLACE FUNCTION handle_account_deletion_request(
  p_request_id UUID,
  p_status TEXT,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_target_name TEXT;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only super administrators can process deletion requests'
      USING ERRCODE = '42501';
  END IF;

  IF p_status NOT IN ('approved', 'rejected', 'cancelled', 'processing') THEN
    RAISE EXCEPTION 'Invalid deletion request status: %', p_status USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM account_deletion_requests WHERE id = p_request_id) THEN
    RAISE EXCEPTION 'Deletion request not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(p.full_name, p.email, 'Account') INTO v_target_name
  FROM account_deletion_requests r
  LEFT JOIN profiles p ON p.id = r.user_id
  WHERE r.id = p_request_id;

  UPDATE account_deletion_requests
  SET
    status = p_status,
    notes = p_notes,
    processed_at = NOW(),
    processed_by = v_caller_id,
    updated_at = NOW()
  WHERE id = p_request_id;

  PERFORM write_audit(
    actor => v_caller_id,
    action => 'deletion_request.update',
    entity => 'account_deletion_requests',
    entity_id => p_request_id::text,
    entity_name => v_target_name,
    diff => jsonb_build_object(
      'status', p_status,
      'notes', p_notes,
      'processed_by', v_caller_id
    )
  );

  RETURN jsonb_build_object('ok', true, 'request_id', p_request_id, 'status', p_status);
END;
$$;

GRANT EXECUTE ON FUNCTION handle_account_deletion_request(UUID, TEXT, TEXT) TO authenticated, service_role;

-- ============================================================================
-- 8. Reviews Moderation & Deletion (with entity_name & unified audit)
-- ============================================================================
CREATE OR REPLACE FUNCTION admin_moderate_review(
  p_review_id UUID,
  p_status TEXT
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_prog_title TEXT;
BEGIN
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: staff or admin permissions required'
      USING ERRCODE = '42501';
  END IF;

  IF p_status NOT IN ('approved', 'rejected', 'pending') THEN
    RAISE EXCEPTION 'Invalid review status: %', p_status USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM reviews WHERE id = p_review_id) THEN
    RAISE EXCEPTION 'Review not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT p.title INTO v_prog_title
  FROM reviews r
  LEFT JOIN programs p ON p.id = r.program_id
  WHERE r.id = p_review_id;

  UPDATE reviews
  SET
    status = p_status,
    is_published = (p_status = 'approved'),
    updated_at = NOW()
  WHERE id = p_review_id;

  PERFORM write_audit(
    actor => v_caller_id,
    action => 'review.moderate',
    entity => 'reviews',
    entity_id => p_review_id::text,
    entity_name => v_prog_title,
    diff => jsonb_build_object(
      'status', p_status,
      'is_published', (p_status = 'approved')
    )
  );

  RETURN jsonb_build_object('ok', true, 'review_id', p_review_id, 'status', p_status);
END;
$$;

CREATE OR REPLACE FUNCTION admin_delete_review(
  p_review_id UUID
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_prog_title TEXT;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only super administrators can permanently delete reviews'
      USING ERRCODE = '42501';
  END IF;

  SELECT p.title INTO v_prog_title
  FROM reviews r
  LEFT JOIN programs p ON p.id = r.program_id
  WHERE r.id = p_review_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Review not found' USING ERRCODE = 'P0002';
  END IF;

  DELETE FROM reviews WHERE id = p_review_id;

  PERFORM write_audit(
    actor => v_caller_id,
    action => 'review.delete',
    entity => 'reviews',
    entity_id => p_review_id::text,
    entity_name => v_prog_title,
    diff => jsonb_build_object('deleted_review_id', p_review_id)
  );

  RETURN jsonb_build_object('ok', true, 'deleted_id', p_review_id);
END;
$$;

GRANT EXECUTE ON FUNCTION admin_moderate_review(UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin_delete_review(UUID) TO authenticated, service_role;

-- ============================================================================
-- 9. Site Settings (with entity_name & unified audit)
-- ============================================================================
CREATE OR REPLACE FUNCTION admin_update_site_settings(
  p_settings JSONB
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_result site_settings%ROWTYPE;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only super administrators can update platform settings'
      USING ERRCODE = '42501';
  END IF;

  UPDATE site_settings
  SET
    brand_name = COALESCE(p_settings->>'brand_name', brand_name),
    support_email = COALESCE(p_settings->>'support_email', support_email),
    support_whatsapp = CASE WHEN p_settings ? 'support_whatsapp' THEN p_settings->>'support_whatsapp' ELSE support_whatsapp END,
    gst_number = CASE WHEN p_settings ? 'gst_number' THEN p_settings->>'gst_number' ELSE gst_number END,
    legal_text = CASE WHEN p_settings ? 'legal_text' THEN p_settings->>'legal_text' ELSE legal_text END,
    contact_address = CASE WHEN p_settings ? 'contact_address' THEN p_settings->>'contact_address' ELSE contact_address END,
    session_recording_expiry_days = CASE WHEN p_settings ? 'session_recording_expiry_days' THEN (p_settings->>'session_recording_expiry_days')::int ELSE session_recording_expiry_days END,
    live_link_join_window_before_minutes = CASE WHEN p_settings ? 'live_link_join_window_before_minutes' THEN (p_settings->>'live_link_join_window_before_minutes')::int ELSE live_link_join_window_before_minutes END,
    live_link_join_window_after_minutes = CASE WHEN p_settings ? 'live_link_join_window_after_minutes' THEN (p_settings->>'live_link_join_window_after_minutes')::int ELSE live_link_join_window_after_minutes END,
    default_daily_session_time = COALESCE(p_settings->>'default_daily_session_time', default_daily_session_time),
    maintenance_mode = CASE WHEN p_settings ? 'maintenance_mode' THEN (p_settings->>'maintenance_mode')::boolean ELSE maintenance_mode END,
    idle_timeout_minutes = CASE WHEN p_settings ? 'idle_timeout_minutes' THEN (p_settings->>'idle_timeout_minutes')::int ELSE idle_timeout_minutes END,
    updated_at = NOW()
  WHERE id = true
  RETURNING * INTO v_result;

  PERFORM write_audit(
    actor => v_caller_id,
    action => 'settings.update',
    entity => 'site_settings',
    entity_id => 'true',
    entity_name => 'Platform Site Settings',
    diff => jsonb_build_object(
      'updated_fields', p_settings,
      'updated_by', v_caller_id
    )
  );

  RETURN to_jsonb(v_result);
END;
$$;

GRANT EXECUTE ON FUNCTION admin_update_site_settings(JSONB) TO authenticated, service_role;

-- ============================================================================
-- 10. Lessons & Bundles (with entity_name & unified audit)
-- ============================================================================
CREATE OR REPLACE FUNCTION admin_save_lesson(
  p_id UUID DEFAULT NULL,
  p_title TEXT DEFAULT NULL,
  p_section_id UUID DEFAULT NULL,
  p_type TEXT DEFAULT 'video',
  p_is_published BOOLEAN DEFAULT FALSE,
  p_is_preview BOOLEAN DEFAULT FALSE,
  p_content_markdown TEXT DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_sort_order INTEGER DEFAULT 0,
  p_video_id UUID DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_lesson_id UUID;
  v_title TEXT;
  v_section_id UUID;
  v_type TEXT;
  v_is_published BOOLEAN;
  v_is_preview BOOLEAN;
  v_video_id UUID;
  v_result lessons%ROWTYPE;
BEGIN
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: administrator or staff role required';
  END IF;

  v_title := p_title;
  v_section_id := p_section_id;
  v_type := p_type;
  v_is_published := p_is_published;
  v_is_preview := p_is_preview;
  v_video_id := p_video_id;

  IF v_title IS NULL OR trim(v_title) = '' THEN
    RAISE EXCEPTION 'Lesson title is required';
  END IF;

  IF v_section_id IS NULL THEN
    RAISE EXCEPTION 'Section ID is required';
  END IF;

  IF p_id IS NOT NULL THEN
    UPDATE lessons
    SET
      title = v_title,
      section_id = v_section_id,
      type = v_type,
      is_published = v_is_published,
      is_free_preview = v_is_preview,
      content_markdown = p_content_markdown,
      notes = p_notes,
      sort_order = p_sort_order,
      updated_at = NOW()
    WHERE id = p_id
    RETURNING * INTO v_result;

    v_lesson_id := p_id;
  ELSE
    INSERT INTO lessons (
      title,
      section_id,
      type,
      is_published,
      is_free_preview,
      content_markdown,
      notes,
      sort_order,
      created_at,
      updated_at
    ) VALUES (
      v_title,
      v_section_id,
      v_type,
      v_is_published,
      v_is_preview,
      p_content_markdown,
      p_notes,
      p_sort_order,
      NOW(),
      NOW()
    )
    RETURNING * INTO v_result;

    v_lesson_id := v_result.id;
  END IF;

  IF v_video_id IS NOT NULL THEN
    UPDATE videos
    SET lesson_id = v_lesson_id, updated_at = NOW()
    WHERE id = v_video_id;
  END IF;

  PERFORM write_audit(
    actor => auth.uid(),
    action => 'save_lesson',
    entity => 'lessons',
    entity_id => v_lesson_id::text,
    entity_name => v_title,
    diff => jsonb_build_object(
      'title', v_title,
      'section_id', v_section_id,
      'type', v_type,
      'is_published', v_is_published,
      'is_free_preview', v_is_preview,
      'video_id', v_video_id
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'lesson_id', v_lesson_id,
    'title', v_result.title,
    'section_id', v_result.section_id,
    'type', v_result.type,
    'is_published', v_result.is_published,
    'is_free_preview', v_result.is_free_preview,
    'sort_order', v_result.sort_order
  );
END;
$$;

CREATE OR REPLACE FUNCTION admin_save_bundle(
  p_id UUID DEFAULT NULL,
  p_title TEXT DEFAULT NULL,
  p_slug TEXT DEFAULT NULL,
  p_description TEXT DEFAULT NULL,
  p_price_paise INTEGER DEFAULT 0,
  p_is_published BOOLEAN DEFAULT FALSE,
  p_program_ids TEXT[] DEFAULT ARRAY[]::TEXT[]
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_id UUID;
  v_title TEXT;
  v_slug TEXT;
  v_price_paise INTEGER;
  v_is_published BOOLEAN;
  v_program_ids TEXT[];
  v_prog_id TEXT;
  v_result bundles%ROWTYPE;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: administrator role required';
  END IF;

  v_title := p_title;
  v_slug := p_slug;
  v_price_paise := p_price_paise;
  v_is_published := p_is_published;
  v_program_ids := p_program_ids;

  IF v_title IS NULL OR trim(v_title) = '' THEN
    RAISE EXCEPTION 'Bundle title is required';
  END IF;

  IF v_slug IS NULL OR trim(v_slug) = '' THEN
    v_slug := lower(regexp_replace(v_title, '[^a-zA-Z0-9]+', '-', 'g'));
  END IF;

  IF p_id IS NOT NULL THEN
    UPDATE bundles
    SET
      title = v_title,
      slug = v_slug,
      description = p_description,
      price_paise = v_price_paise,
      is_published = v_is_published,
      updated_at = NOW()
    WHERE id = p_id
    RETURNING * INTO v_result;

    v_id := p_id;
  ELSE
    INSERT INTO bundles (
      title,
      slug,
      description,
      price_paise,
      is_published,
      created_at,
      updated_at
    ) VALUES (
      v_title,
      v_slug,
      p_description,
      v_price_paise,
      v_is_published,
      NOW(),
      NOW()
    )
    RETURNING * INTO v_result;

    v_id := v_result.id;
  END IF;

  DELETE FROM bundle_items WHERE bundle_id = v_id;

  FOREACH v_prog_id IN ARRAY v_program_ids
  LOOP
    IF v_prog_id IS NOT NULL AND v_prog_id != '' THEN
      INSERT INTO bundle_items (bundle_id, program_id)
      VALUES (v_id, v_prog_id::UUID)
      ON CONFLICT DO NOTHING;
    END IF;
  END LOOP;

  PERFORM write_audit(
    actor => auth.uid(),
    action => 'save_bundle',
    entity => 'bundles',
    entity_id => v_id::text,
    entity_name => v_title,
    diff => jsonb_build_object(
      'title', v_title,
      'price_paise', v_price_paise,
      'is_published', v_is_published,
      'program_ids', v_program_ids
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'bundle_id', v_id,
    'title', v_result.title,
    'slug', v_result.slug,
    'price_paise', v_result.price_paise,
    'is_published', v_result.is_published
  );
END;
$$;

GRANT EXECUTE ON FUNCTION admin_save_lesson(UUID, TEXT, UUID, TEXT, BOOLEAN, BOOLEAN, TEXT, TEXT, INTEGER, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin_save_bundle(UUID, TEXT, TEXT, TEXT, INTEGER, BOOLEAN, TEXT[]) TO authenticated, service_role;

-- ============================================================================
-- 11. Sessions & Announcements (with entity_name & unified audit)
-- ============================================================================
CREATE OR REPLACE FUNCTION save_session_with_links(
  p_session_id UUID DEFAULT NULL,
  p_program_id UUID DEFAULT NULL,
  p_title TEXT DEFAULT NULL,
  p_day_number INTEGER DEFAULT 1,
  p_scheduled_at TIMESTAMPTZ DEFAULT NULL,
  p_live_platform TEXT DEFAULT 'zoom',
  p_status TEXT DEFAULT 'draft',
  p_task_title TEXT DEFAULT NULL,
  p_task_body TEXT DEFAULT NULL,
  p_resources JSONB DEFAULT '[]'::jsonb,
  p_live_url TEXT DEFAULT NULL,
  p_recording_url TEXT DEFAULT NULL,
  p_is_link_published BOOLEAN DEFAULT FALSE,
  p_recording_visible BOOLEAN DEFAULT FALSE,
  p_notify_enrollees BOOLEAN DEFAULT FALSE,
  p_pin_until TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_session_id UUID;
  v_session program_sessions%ROWTYPE;
  v_links session_links%ROWTYPE;
  v_notified_count INTEGER := 0;
  v_enrollment RECORD;
  v_dedupe_key TEXT;
  v_published_at TIMESTAMPTZ;
  v_published_by UUID;
  v_prev_live_url TEXT;
BEGIN
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only staff or administrators can save sessions';
  END IF;

  IF p_session_id IS NOT NULL THEN
    UPDATE program_sessions
    SET
      title = COALESCE(p_title, title),
      day_number = COALESCE(p_day_number, day_number),
      scheduled_at = p_scheduled_at,
      live_platform = COALESCE(p_live_platform, live_platform),
      status = COALESCE(p_status, status),
      task_title = p_task_title,
      task_body = p_task_body,
      resources = COALESCE(p_resources, resources),
      updated_at = NOW()
    WHERE id = p_session_id
    RETURNING * INTO v_session;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Session % not found', p_session_id;
    END IF;

    v_session_id := p_session_id;
  ELSE
    IF p_program_id IS NULL THEN
      RAISE EXCEPTION 'program_id is required when creating a new session';
    END IF;

    INSERT INTO program_sessions (
      program_id,
      title,
      day_number,
      scheduled_at,
      live_platform,
      status,
      task_title,
      task_body,
      resources
    )
    VALUES (
      p_program_id,
      COALESCE(p_title, 'Session Day ' || p_day_number),
      p_day_number,
      p_scheduled_at,
      p_live_platform,
      p_status,
      p_task_title,
      p_task_body,
      COALESCE(p_resources, '[]'::jsonb)
    )
    RETURNING * INTO v_session;

    v_session_id := v_session.id;
  END IF;

  SELECT link_published_at, link_published_by, live_url
  INTO v_published_at, v_published_by, v_prev_live_url
  FROM session_links
  WHERE session_id = v_session_id;

  IF p_is_link_published AND p_live_url IS NOT NULL AND length(trim(p_live_url)) > 0 THEN
    IF v_published_at IS NULL OR (v_prev_live_url IS DISTINCT FROM trim(p_live_url)) THEN
      v_published_at := NOW();
      v_published_by := auth.uid();
    END IF;
  ELSIF NOT p_is_link_published THEN
    v_published_at := NULL;
    v_published_by := NULL;
  END IF;

  INSERT INTO session_links (
    session_id,
    live_url,
    recording_url,
    link_published_at,
    link_published_by,
    recording_visible
  )
  VALUES (
    v_session_id,
    p_live_url,
    p_recording_url,
    v_published_at,
    v_published_by,
    p_recording_visible
  )
  ON CONFLICT (session_id) DO UPDATE
  SET
    live_url = EXCLUDED.live_url,
    recording_url = EXCLUDED.recording_url,
    link_published_at = EXCLUDED.link_published_at,
    link_published_by = EXCLUDED.link_published_by,
    recording_visible = EXCLUDED.recording_visible,
    updated_at = NOW()
  RETURNING * INTO v_links;

  IF p_notify_enrollees AND p_is_link_published AND p_live_url IS NOT NULL AND length(trim(p_live_url)) > 0 THEN
    FOR v_enrollment IN
      SELECT e.user_id
      FROM enrollments e
      WHERE e.program_id = v_session.program_id
        AND e.status = 'active'
    LOOP
      v_dedupe_key := 'session_link:' || v_session_id::text || ':' || v_enrollment.user_id::text;

      INSERT INTO notifications (
        user_id,
        title,
        body,
        type,
        link_url,
        notification_dedupe_key
      )
      VALUES (
        v_enrollment.user_id,
        'Live session link ready: ' || v_session.title,
        'The live link for Day ' || v_session.day_number || ' is now available. Click to join when the session begins.',
        'session_link',
        p_live_url,
        v_dedupe_key
      )
      ON CONFLICT (notification_dedupe_key) DO NOTHING;

      IF FOUND THEN
        v_notified_count := v_notified_count + 1;
      END IF;
    END LOOP;
  END IF;

  PERFORM write_audit(
    actor => auth.uid(),
    action => CASE WHEN p_session_id IS NULL THEN 'create' ELSE 'update' END,
    entity => 'program_sessions',
    entity_id => v_session_id::text,
    entity_name => v_session.title,
    diff => jsonb_build_object(
      'title', v_session.title,
      'day_number', v_session.day_number,
      'status', v_session.status,
      'has_live_link', (v_links.live_url IS NOT NULL),
      'link_published', (v_links.link_published_at IS NOT NULL),
      'recording_visible', v_links.recording_visible,
      'notified_count', v_notified_count,
      'pinned_until', p_pin_until
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'session_id', v_session_id,
    'session', to_jsonb(v_session),
    'links', to_jsonb(v_links),
    'notified_count', v_notified_count
  );
END;
$$;

CREATE OR REPLACE FUNCTION publish_session_link(
  p_session_id UUID,
  p_live_url TEXT,
  p_notify_enrollees BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_session program_sessions%ROWTYPE;
  v_existing_published_at TIMESTAMPTZ;
  v_notified_count INTEGER := 0;
  v_enrollment RECORD;
  v_dedupe_key TEXT;
BEGIN
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only staff or administrators can publish session links';
  END IF;

  SELECT * INTO v_session
  FROM program_sessions
  WHERE id = p_session_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session % not found', p_session_id;
  END IF;

  IF p_live_url IS NULL OR length(trim(p_live_url)) = 0 THEN
    RAISE EXCEPTION 'Live URL cannot be empty when publishing';
  END IF;

  SELECT link_published_at INTO v_existing_published_at
  FROM session_links
  WHERE session_id = p_session_id;

  INSERT INTO session_links (
    session_id,
    live_url,
    link_published_at,
    link_published_by,
    updated_at
  )
  VALUES (
    p_session_id,
    p_live_url,
    NOW(),
    auth.uid(),
    NOW()
  )
  ON CONFLICT (session_id) DO UPDATE
  SET
    live_url = EXCLUDED.live_url,
    link_published_at = NOW(),
    link_published_by = auth.uid(),
    updated_at = NOW();

  IF p_notify_enrollees THEN
    FOR v_enrollment IN
      SELECT e.user_id
      FROM enrollments e
      WHERE e.program_id = v_session.program_id
        AND e.status = 'active'
    LOOP
      v_dedupe_key := 'session_link:' || p_session_id::text || ':' || v_enrollment.user_id::text || ':' || NOW()::date::text;

      INSERT INTO notifications (
        user_id,
        title,
        body,
        type,
        link_url,
        notification_dedupe_key
      )
      VALUES (
        v_enrollment.user_id,
        'Live session link ready: ' || v_session.title,
        'The live link for Day ' || v_session.day_number || ' is now available. Click to join when the session begins.',
        'session_link',
        p_live_url,
        v_dedupe_key
      )
      ON CONFLICT (notification_dedupe_key) DO NOTHING;

      IF FOUND THEN
        v_notified_count := v_notified_count + 1;
      END IF;
    END LOOP;
  END IF;

  PERFORM write_audit(
    actor => auth.uid(),
    action => 'publish_session_link',
    entity => 'program_sessions',
    entity_id => p_session_id::text,
    entity_name => v_session.title,
    diff => jsonb_build_object(
      'live_url', p_live_url,
      'notify_enrollees', p_notify_enrollees,
      'notified_count', v_notified_count,
      're_notified', (v_existing_published_at IS NOT NULL)
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'session_id', p_session_id,
    'live_url', p_live_url,
    'published_at', NOW(),
    'notified_count', v_notified_count
  );
END;
$$;

CREATE OR REPLACE FUNCTION fan_out_scheduled_announcements()
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_announcement announcements%ROWTYPE;
  v_target_user RECORD;
  v_total_announcements INTEGER := 0;
  v_total_notifications INTEGER := 0;
  v_dedupe_key TEXT;
BEGIN
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only staff or administrators can trigger announcement fan-out';
  END IF;

  FOR v_announcement IN
    SELECT *
    FROM announcements
    WHERE status = 'published'
      AND fanned_out_at IS NULL
      AND scheduled_at <= NOW()
    ORDER BY scheduled_at ASC
  LOOP
    v_total_announcements := v_total_announcements + 1;

    FOR v_target_user IN
      SELECT DISTINCT p.id AS user_id
      FROM profiles p
      WHERE (
        v_announcement.audience = 'all'
        OR (
          v_announcement.audience = 'cohort'
          AND EXISTS (
            SELECT 1 FROM enrollments e
            WHERE e.user_id = p.id
              AND e.program_id = v_announcement.program_id
              AND e.status = 'active'
          )
        )
      )
      AND p.is_blocked = false
    LOOP
      v_dedupe_key := 'announcement:' || v_announcement.id::text || ':' || v_target_user.user_id::text;

      INSERT INTO notifications (
        user_id,
        title,
        body,
        type,
        link_url,
        notification_dedupe_key
      )
      VALUES (
        v_target_user.user_id,
        v_announcement.title,
        v_announcement.body,
        'announcement',
        v_announcement.action_url,
        v_dedupe_key
      )
      ON CONFLICT (notification_dedupe_key) DO NOTHING;

      IF FOUND THEN
        v_total_notifications := v_total_notifications + 1;
      END IF;
    END LOOP;

    UPDATE announcements
    SET fanned_out_at = NOW()
    WHERE id = v_announcement.id;

    PERFORM write_audit(
      actor => auth.uid(),
      action => 'fan_out_announcement',
      entity => 'announcements',
      entity_id => v_announcement.id::text,
      entity_name => v_announcement.title,
      diff => jsonb_build_object('audience', v_announcement.audience, 'title', v_announcement.title)
    );
  END LOOP;

  RETURN jsonb_build_object(
    'announcements_processed', v_total_announcements,
    'notifications_created', v_total_notifications
  );
END;
$$;

CREATE OR REPLACE FUNCTION generate_challenge_schedule(
  p_program_id UUID,
  p_total_days INTEGER DEFAULT 21,
  p_start_date DATE DEFAULT CURRENT_DATE,
  p_daily_time_ist TIME DEFAULT '06:00:00'
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_day INTEGER;
  v_session_date DATE;
  v_scheduled_at TIMESTAMPTZ;
  v_created_sessions INTEGER := 0;
  v_program_title TEXT;
BEGIN
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only staff or administrators can generate challenge schedules';
  END IF;

  SELECT title INTO v_program_title FROM programs WHERE id = p_program_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Program % not found', p_program_id;
  END IF;

  FOR v_day IN 1..p_total_days LOOP
    v_session_date := p_start_date + (v_day - 1);
    v_scheduled_at := (v_session_date::text || ' ' || p_daily_time_ist::text)::TIMESTAMP AT TIME ZONE 'Asia/Kolkata';

    INSERT INTO program_sessions (
      program_id,
      title,
      day_number,
      scheduled_at,
      live_platform,
      status,
      task_title,
      task_body,
      resources
    )
    VALUES (
      p_program_id,
      'Day ' || v_day || ' Live Masterclass',
      v_day,
      v_scheduled_at,
      'zoom',
      'published',
      'Daily Action Plan - Day ' || v_day,
      'Complete the reflection exercise and practice the daily meditation protocol before tomorrow.',
      '[]'::jsonb
    )
    ON CONFLICT (program_id, day_number) DO UPDATE
    SET
      scheduled_at = EXCLUDED.scheduled_at,
      updated_at = NOW();

    v_created_sessions := v_created_sessions + 1;
  END LOOP;

  PERFORM write_audit(
    actor => auth.uid(),
    action => 'generate_schedule',
    entity => 'programs',
    entity_id => p_program_id::text,
    entity_name => v_program_title,
    diff => jsonb_build_object(
      'total_days', p_total_days,
      'start_date', p_start_date,
      'daily_time_ist', p_daily_time_ist,
      'sessions_created', v_created_sessions
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'program_id', p_program_id,
    'sessions_created', v_created_sessions
  );
END;
$$;

CREATE OR REPLACE FUNCTION shift_challenge_schedule(
  p_program_id UUID,
  p_shift_days INTEGER
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_updated_count INTEGER;
  v_program_title TEXT;
BEGIN
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only staff or administrators can shift challenge schedules';
  END IF;

  SELECT title INTO v_program_title FROM programs WHERE id = p_program_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Program % not found', p_program_id;
  END IF;

  UPDATE program_sessions
  SET
    scheduled_at = scheduled_at + (p_shift_days || ' days')::INTERVAL,
    updated_at = NOW()
  WHERE program_id = p_program_id;

  GET DIAGNOSTICS v_updated_count = ROW_COUNT;

  PERFORM write_audit(
    actor => auth.uid(),
    action => 'shift_schedule',
    entity => 'programs',
    entity_id => p_program_id::text,
    entity_name => v_program_title,
    diff => jsonb_build_object('shift_days', p_shift_days, 'sessions_updated', v_updated_count)
  );

  RETURN jsonb_build_object(
    'success', true,
    'program_id', p_program_id,
    'sessions_updated', v_updated_count
  );
END;
$$;

GRANT EXECUTE ON FUNCTION save_session_with_links(UUID, UUID, TEXT, INTEGER, TIMESTAMPTZ, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT, BOOLEAN, BOOLEAN, BOOLEAN, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION publish_session_link(UUID, TEXT, BOOLEAN) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION fan_out_scheduled_announcements() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION generate_challenge_schedule(UUID, INTEGER, DATE, TIME) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION shift_challenge_schedule(UUID, INTEGER) TO authenticated, service_role;

-- ============================================================================
-- 12. Generic Audit Trigger: audit_trigger_func (with entity_name & write_audit)
-- ============================================================================
CREATE OR REPLACE FUNCTION audit_trigger_func()
RETURNS TRIGGER
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_action TEXT;
  v_entity_id TEXT;
  v_entity_name TEXT := NULL;
  v_diff JSONB;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_action := 'CREATE';
    v_entity_id := NEW.id::text;
    v_diff := jsonb_build_object('new', to_jsonb(NEW));
    BEGIN
      IF TG_TABLE_NAME IN ('programs', 'program_sessions', 'announcements') THEN
        v_entity_name := NEW.title;
      ELSIF TG_TABLE_NAME = 'coupons' THEN
        v_entity_name := NEW.code;
      ELSIF TG_TABLE_NAME = 'site_content' THEN
        v_entity_name := NEW.key;
      ELSIF TG_TABLE_NAME = 'site_settings' THEN
        v_entity_name := 'Platform Site Settings';
      ELSIF TG_TABLE_NAME = 'profiles' THEN
        v_entity_name := COALESCE(NEW.full_name, NEW.email);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_entity_name := NULL;
    END;
  ELSIF TG_OP = 'UPDATE' THEN
    v_action := 'UPDATE';
    v_entity_id := NEW.id::text;
    v_diff := jsonb_build_object('old', to_jsonb(OLD), 'new', to_jsonb(NEW));
    BEGIN
      IF TG_TABLE_NAME IN ('programs', 'program_sessions', 'announcements') THEN
        v_entity_name := NEW.title;
      ELSIF TG_TABLE_NAME = 'coupons' THEN
        v_entity_name := NEW.code;
      ELSIF TG_TABLE_NAME = 'site_content' THEN
        v_entity_name := NEW.key;
      ELSIF TG_TABLE_NAME = 'site_settings' THEN
        v_entity_name := 'Platform Site Settings';
      ELSIF TG_TABLE_NAME = 'profiles' THEN
        v_entity_name := COALESCE(NEW.full_name, NEW.email);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_entity_name := NULL;
    END;
  ELSIF TG_OP = 'DELETE' THEN
    v_action := 'DELETE';
    v_entity_id := OLD.id::text;
    v_diff := jsonb_build_object('old', to_jsonb(OLD));
    BEGIN
      IF TG_TABLE_NAME IN ('programs', 'program_sessions', 'announcements') THEN
        v_entity_name := OLD.title;
      ELSIF TG_TABLE_NAME = 'coupons' THEN
        v_entity_name := OLD.code;
      ELSIF TG_TABLE_NAME = 'site_content' THEN
        v_entity_name := OLD.key;
      ELSIF TG_TABLE_NAME = 'site_settings' THEN
        v_entity_name := 'Platform Site Settings';
      ELSIF TG_TABLE_NAME = 'profiles' THEN
        v_entity_name := COALESCE(OLD.full_name, OLD.email);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_entity_name := NULL;
    END;
  END IF;

  PERFORM write_audit(
    actor => auth.uid(),
    action => v_action,
    entity => TG_TABLE_NAME,
    entity_id => v_entity_id,
    entity_name => v_entity_name,
    diff => v_diff
  );

  RETURN COALESCE(NEW, OLD);
END;
$$;
