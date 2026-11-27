-- Migration: 20261123000002_profiles_email_sync_and_schema_fixes.sql
-- Description: Add email CITEXT to public.profiles, backfill from auth.users,
--              sync on auth.users insert/update, protect email from client spoofing,
--              repair column mismatches in admin_revoke_enrollment, admin_restore_enrollment,
--              admin_update_site_settings, admin_save_lesson, handle_deletion_request,
--              admin_get_student, and add delete_program_safely.

-- ============================================================================
-- 1. Schema: Add email to public.profiles
-- ============================================================================
CREATE EXTENSION IF NOT EXISTS citext;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS email CITEXT;
CREATE INDEX IF NOT EXISTS idx_profiles_email ON public.profiles (email);

-- Backfill email from auth.users for all existing users
UPDATE public.profiles p
SET email = LOWER(u.email)::citext
FROM auth.users u
WHERE p.id = u.id AND (p.email IS NULL OR p.email != LOWER(u.email)::citext);

-- ============================================================================
-- 2. Auth Synchronization Triggers: Sync auth.users -> public.profiles
-- ============================================================================
CREATE OR REPLACE FUNCTION handle_new_user()
RETURNS TRIGGER
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_full_name TEXT;
  v_avatar_url TEXT;
  v_email TEXT;
BEGIN
  v_full_name := COALESCE(
    NEW.raw_user_meta_data->>'full_name',
    NEW.raw_user_meta_data->>'name',
    ''
  );
  v_avatar_url := COALESCE(
    NEW.raw_user_meta_data->>'avatar_url',
    NEW.raw_user_meta_data->>'picture'
  );
  v_email := LOWER(NEW.email);

  INSERT INTO profiles (
    id,
    email,
    full_name,
    phone,
    avatar_url,
    role
  )
  VALUES (
    NEW.id,
    v_email::citext,
    v_full_name,
    NEW.phone,
    v_avatar_url,
    'student'
  )
  ON CONFLICT (id) DO UPDATE SET
    email = COALESCE(profiles.email, EXCLUDED.email),
    full_name = CASE
      WHEN profiles.full_name IS NULL OR profiles.full_name = '' THEN EXCLUDED.full_name
      ELSE profiles.full_name
    END,
    avatar_url = COALESCE(profiles.avatar_url, EXCLUDED.avatar_url),
    phone = COALESCE(profiles.phone, EXCLUDED.phone),
    updated_at = NOW();

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION sync_user_email_to_profile()
RETURNS TRIGGER
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.email IS DISTINCT FROM OLD.email THEN
    UPDATE public.profiles
    SET email = LOWER(NEW.email)::citext,
        updated_at = NOW()
  WHERE id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_user_email ON auth.users;
CREATE TRIGGER trg_sync_user_email
  AFTER UPDATE OF email ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION sync_user_email_to_profile();

-- ============================================================================
-- 3. Security: Protect profile email against direct spoofing
-- ============================================================================
CREATE OR REPLACE FUNCTION protect_profile_fields()
RETURNS TRIGGER
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
BEGIN
  IF auth.role() IS NULL OR (auth.jwt() ->> 'role' = 'service_role') OR is_admin() THEN
    RETURN NEW;
  END IF;

  -- Prevent users from elevating their role
  IF NEW.role IS DISTINCT FROM OLD.role THEN
    RAISE EXCEPTION 'Unauthorized: Only administrators can modify user roles';
  END IF;

  -- Prevent users from unblocking themselves
  IF NEW.is_blocked IS DISTINCT FROM OLD.is_blocked THEN
    RAISE EXCEPTION 'Unauthorized: Only administrators can modify user account status';
  END IF;

  -- Prevent users from directly changing email on profiles without auth verification
  IF NEW.email IS DISTINCT FROM OLD.email THEN
    IF auth.uid() = NEW.id AND LOWER(NEW.email::text) != LOWER(COALESCE(auth.jwt() ->> 'email', '')) THEN
      RAISE EXCEPTION 'Unauthorized: Profile email can only be changed via auth confirmation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- ============================================================================
-- 4. RPC: delete_program_safely
-- ============================================================================
DROP FUNCTION IF EXISTS delete_program_safely(UUID);
CREATE OR REPLACE FUNCTION delete_program_safely(p_program_id UUID)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_title TEXT;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: administrator role required' USING ERRCODE = '42501';
  END IF;

  SELECT title INTO v_title FROM programs WHERE id = p_program_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Program not found' USING ERRCODE = 'P0002';
  END IF;

  UPDATE programs
  SET deleted_at = NOW(),
      status = 'archived',
      updated_at = NOW()
  WHERE id = p_program_id;

  PERFORM write_audit(
    actor => auth.uid(),
    action => 'program.delete',
    entity => 'programs',
    entity_id => p_program_id::text,
    entity_name => v_title,
    diff => jsonb_build_object('deleted_at', NOW(), 'status', 'archived')
  );

  RETURN jsonb_build_object('ok', true, 'program_id', p_program_id);
END;
$$;

GRANT EXECUTE ON FUNCTION delete_program_safely(UUID) TO authenticated, service_role;

-- ============================================================================
-- 5. RPC: handle_deletion_request & handle_account_deletion_request
--    (Fixed: use admin_note, processed_by, updated_at - NOT notes / processed_at)
-- ============================================================================
DROP FUNCTION IF EXISTS handle_deletion_request(UUID, TEXT, TEXT);
CREATE OR REPLACE FUNCTION handle_deletion_request(
  p_request_id UUID,
  p_status TEXT,
  p_note TEXT DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_caller_id UUID;
  v_old_status TEXT;
  v_user_id UUID;
  v_target_name TEXT;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'ACCESS_DENIED: Administrator role required to handle deletion requests' USING ERRCODE = '42501';
  END IF;

  v_caller_id := auth.uid();

  IF p_status NOT IN ('processing', 'completed', 'rejected', 'approved', 'cancelled') THEN
    RAISE EXCEPTION 'Invalid status. Must be one of processing, completed, or rejected' USING ERRCODE = '22000';
  END IF;

  SELECT status, user_id INTO v_old_status, v_user_id
  FROM account_deletion_requests
  WHERE id = p_request_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Account deletion request not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(p.full_name, p.email::text, 'Account') INTO v_target_name
  FROM account_deletion_requests r
  LEFT JOIN profiles p ON p.id = r.user_id
  WHERE r.id = p_request_id;

  UPDATE account_deletion_requests
  SET
    status = p_status,
    admin_note = p_note,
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
      'user_id', v_user_id,
      'previous_status', v_old_status,
      'new_status', p_status,
      'note', p_note
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'request_id', p_request_id,
    'status', p_status
  );
END;
$$;

GRANT EXECUTE ON FUNCTION handle_deletion_request(UUID, TEXT, TEXT) TO authenticated, service_role;

DROP FUNCTION IF EXISTS handle_account_deletion_request(UUID, TEXT, TEXT);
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
BEGIN
  RETURN handle_deletion_request(p_request_id, p_status, p_notes);
END;
$$;

GRANT EXECUTE ON FUNCTION handle_account_deletion_request(UUID, TEXT, TEXT) TO authenticated, service_role;

-- ============================================================================
-- 6. RPC: admin_revoke_enrollment (Fixed: enrollments has NO revoked_at column)
-- ============================================================================
DROP FUNCTION IF EXISTS admin_revoke_enrollment(UUID, TEXT);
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

  SELECT title INTO v_program_title FROM programs WHERE id = v_enrollment.program_id;
  SELECT COALESCE(full_name, email::text, 'Student') INTO v_user_name FROM profiles WHERE id = v_enrollment.user_id;
  v_entity_label := COALESCE(v_program_title, 'Program') || ' - ' || COALESCE(v_user_name, 'Learner');

  PERFORM set_config('app.trusted_enrollment', 'true', true);

  UPDATE enrollments
  SET status = 'revoked',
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
-- 7. RPC: admin_restore_enrollment (Fixed: enrollments has NO revoked_at column)
-- ============================================================================
DROP FUNCTION IF EXISTS admin_restore_enrollment(UUID);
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
  SELECT COALESCE(full_name, email::text, 'Student') INTO v_user_name FROM profiles WHERE id = v_enrollment.user_id;
  v_entity_label := COALESCE(v_program_title, 'Program') || ' - ' || COALESCE(v_user_name, 'Learner');

  PERFORM set_config('app.trusted_enrollment', 'true', true);

  UPDATE enrollments
  SET status = 'active',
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
-- 8. RPC: admin_update_site_settings (Fixed: remove non-existent contact_address & session_recording_expiry_days)
-- ============================================================================
DROP FUNCTION IF EXISTS admin_update_site_settings(JSONB);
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
-- 9. RPC: admin_save_lesson (Fixed: real columns of lessons including body & program_id)
-- ============================================================================
DROP FUNCTION IF EXISTS admin_save_lesson(JSONB);
CREATE OR REPLACE FUNCTION admin_save_lesson(p_lesson JSONB)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_lesson_id UUID;
  v_section_id UUID;
  v_program_id UUID;
  v_title TEXT;
  v_desc TEXT;
  v_type lesson_type;
  v_sort_order INT;
  v_duration INT;
  v_is_preview BOOLEAN;
  v_is_published BOOLEAN;
  v_release_mode release_mode;
  v_release_at TIMESTAMPTZ;
  v_release_offset INT;
  v_subtitles JSONB;
  v_attachments JSONB;
  v_body TEXT;
  v_external_url TEXT;
  v_video_id UUID;
  v_result lessons%ROWTYPE;
BEGIN
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: administrator or staff role required';
  END IF;

  v_lesson_id := NULLIF(p_lesson->>'id', '')::UUID;
  v_section_id := (p_lesson->>'section_id')::UUID;
  v_title := trim(COALESCE(p_lesson->>'title', ''));
  v_desc := p_lesson->>'description';
  v_type := COALESCE(NULLIF(p_lesson->>'type', '')::lesson_type, 'video'::lesson_type);
  v_sort_order := COALESCE((p_lesson->>'sort_order')::INT, 0);
  v_duration := COALESCE((p_lesson->>'duration_seconds')::INT, 0);
  v_is_preview := COALESCE((p_lesson->>'is_free_preview')::BOOLEAN, false);
  v_is_published := COALESCE((p_lesson->>'is_published')::BOOLEAN, true);
  v_release_mode := COALESCE(NULLIF(p_lesson->>'release_mode', '')::release_mode, 'immediate'::release_mode);
  v_release_at := NULLIF(p_lesson->>'release_at', '')::TIMESTAMPTZ;
  v_release_offset := COALESCE((p_lesson->>'release_offset_days')::INT, 0);
  v_subtitles := COALESCE(p_lesson->'subtitles', '[]'::jsonb);
  v_attachments := COALESCE(p_lesson->'attachments', '[]'::jsonb);
  v_body := COALESCE(p_lesson->>'body', p_lesson->>'content_markdown', p_lesson->>'notes');
  v_external_url := NULLIF(p_lesson->>'external_url', '');
  v_video_id := NULLIF(p_lesson->>'video_id', '')::UUID;

  IF v_title = '' THEN
    RAISE EXCEPTION 'Lesson title cannot be empty';
  END IF;

  SELECT program_id INTO v_program_id
  FROM course_sections
  WHERE id = v_section_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Course section not found with ID: %', v_section_id;
  END IF;

  IF v_lesson_id IS NULL THEN
    INSERT INTO lessons (
      section_id,
      program_id,
      title,
      description,
      type,
      sort_order,
      duration_seconds,
      is_free_preview,
      is_published,
      release_mode,
      release_at,
      release_offset_days,
      subtitles,
      attachments,
      body,
      external_url
    ) VALUES (
      v_section_id,
      v_program_id,
      v_title,
      v_desc,
      v_type,
      v_sort_order,
      v_duration,
      v_is_preview,
      v_is_published,
      v_release_mode,
      v_release_at,
      v_release_offset,
      v_subtitles,
      v_attachments,
      v_body,
      v_external_url
    )
    RETURNING * INTO v_result;
    v_lesson_id := v_result.id;
  ELSE
    UPDATE lessons
    SET
      section_id = v_section_id,
      program_id = v_program_id,
      title = v_title,
      description = v_desc,
      type = v_type,
      sort_order = v_sort_order,
      duration_seconds = v_duration,
      is_free_preview = v_is_preview,
      is_published = v_is_published,
      release_mode = v_release_mode,
      release_at = v_release_at,
      release_offset_days = v_release_offset,
      subtitles = v_subtitles,
      attachments = v_attachments,
      body = v_body,
      external_url = v_external_url,
      updated_at = NOW()
    WHERE id = v_lesson_id
    RETURNING * INTO v_result;
  END IF;

  -- Synchronize to lesson_media
  INSERT INTO lesson_media (
    lesson_id,
    video_id,
    content_url,
    attachments,
    subtitles
  ) VALUES (
    v_lesson_id,
    v_video_id,
    v_external_url,
    v_attachments,
    v_subtitles
  )
  ON CONFLICT (lesson_id) DO UPDATE
  SET
    video_id = EXCLUDED.video_id,
    content_url = EXCLUDED.content_url,
    attachments = EXCLUDED.attachments,
    subtitles = EXCLUDED.subtitles,
    updated_at = NOW();

  -- If video_id provided, link video to lesson
  IF v_video_id IS NOT NULL THEN
    UPDATE videos
    SET lesson_id = v_lesson_id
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
    'id', v_lesson_id,
    'lesson_id', v_lesson_id,
    'section_id', v_section_id,
    'title', v_title,
    'type', v_type
  );
END;
$$;

GRANT EXECUTE ON FUNCTION admin_save_lesson(JSONB) TO authenticated, service_role;

-- Overload for individual parameters (backwards compatibility, mapped to real columns)
DROP FUNCTION IF EXISTS admin_save_lesson(UUID, TEXT, UUID, TEXT, BOOLEAN, BOOLEAN, TEXT, TEXT, INTEGER, UUID);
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
BEGIN
  RETURN admin_save_lesson(jsonb_build_object(
    'id', p_id,
    'title', p_title,
    'section_id', p_section_id,
    'type', p_type,
    'is_published', p_is_published,
    'is_free_preview', p_is_preview,
    'body', COALESCE(p_content_markdown, p_notes),
    'sort_order', p_sort_order,
    'video_id', p_video_id
  ));
END;
$$;

GRANT EXECUTE ON FUNCTION admin_save_lesson(UUID, TEXT, UUID, TEXT, BOOLEAN, BOOLEAN, TEXT, TEXT, INTEGER, UUID) TO authenticated, service_role;

-- ============================================================================
-- 10. RPC: admin_list_students (optimized using indexed profiles.email)
-- ============================================================================
DROP FUNCTION IF EXISTS admin_list_students(TEXT, UUID, TIMESTAMPTZ, TIMESTAMPTZ, BOOLEAN, TEXT, BOOLEAN, TEXT, TEXT, INT, INT);
CREATE OR REPLACE FUNCTION admin_list_students(
  p_search TEXT DEFAULT NULL,
  p_filter_program_id UUID DEFAULT NULL,
  p_filter_joined_from TIMESTAMPTZ DEFAULT NULL,
  p_filter_joined_to TIMESTAMPTZ DEFAULT NULL,
  p_filter_is_blocked BOOLEAN DEFAULT NULL,
  p_filter_goal_pillar TEXT DEFAULT NULL,
  p_filter_no_enrollment BOOLEAN DEFAULT NULL,
  p_sort_by TEXT DEFAULT 'created_at',
  p_sort_order TEXT DEFAULT 'desc',
  p_limit INT DEFAULT 20,
  p_offset INT DEFAULT 0
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_limit INT;
  v_offset INT;
  v_total_count BIGINT;
  v_students JSONB;
BEGIN
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'ACCESS_DENIED: Admin or staff role required' USING ERRCODE = '42501';
  END IF;

  v_limit := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 100);
  v_offset := GREATEST(COALESCE(p_offset, 0), 0);

  SELECT COUNT(DISTINCT p.id)
  INTO v_total_count
  FROM profiles p
  LEFT JOIN enrollments e ON e.user_id = p.id
  WHERE (
    p_search IS NULL OR p_search = '' OR
    p.full_name ILIKE '%' || p_search || '%' OR
    p.email::text ILIKE '%' || p_search || '%' OR
    p.phone ILIKE '%' || p_search || '%'
  )
  AND (p_filter_program_id IS NULL OR e.program_id = p_filter_program_id)
  AND (p_filter_joined_from IS NULL OR p.created_at >= p_filter_joined_from)
  AND (p_filter_joined_to IS NULL OR p.created_at <= p_filter_joined_to)
  AND (p_filter_is_blocked IS NULL OR p.is_blocked = p_filter_is_blocked)
  AND (
    p_filter_goal_pillar IS NULL OR p_filter_goal_pillar = '' OR
    p_filter_goal_pillar = ANY(p.goal_pillars) OR
    p.goal_tag ILIKE '%' || p_filter_goal_pillar || '%'
  )
  AND (
    p_filter_no_enrollment IS NULL OR
    (p_filter_no_enrollment IS TRUE AND NOT EXISTS (
      SELECT 1 FROM enrollments enr WHERE enr.user_id = p.id AND enr.status = 'active'
    )) OR
    (p_filter_no_enrollment IS FALSE AND EXISTS (
      SELECT 1 FROM enrollments enr WHERE enr.user_id = p.id AND enr.status = 'active'
    ))
  );

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', student_row.id,
        'full_name', student_row.full_name,
        'email', student_row.email,
        'phone', student_row.phone,
        'avatar_url', student_row.avatar_url,
        'role', student_row.role,
        'goal_tag', student_row.goal_tag,
        'goal_pillars', student_row.goal_pillars,
        'is_blocked', student_row.is_blocked,
        'blocked_reason', student_row.blocked_reason,
        'blocked_at', student_row.blocked_at,
        'last_seen_at', student_row.last_seen_at,
        'created_at', student_row.created_at,
        'enrolment_count', student_row.enrolment_count,
        'enrolled_programs', student_row.enrolled_programs
      )
    ),
    '[]'::jsonb
  )
  INTO v_students
  FROM (
    SELECT
      p.id,
      p.full_name,
      p.email::text AS email,
      p.phone,
      p.avatar_url,
      p.role,
      p.goal_tag,
      p.goal_pillars,
      p.is_blocked,
      p.blocked_reason,
      p.blocked_at,
      p.last_seen_at,
      p.created_at,
      COUNT(DISTINCT e.id) FILTER (WHERE e.status = 'active') AS enrolment_count,
      COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'id', prog.id,
            'title', prog.title,
            'slug', prog.slug,
            'status', e.status,
            'enrolled_at', e.enrolled_at,
            'access_until', e.access_until
          )
        ) FILTER (WHERE prog.id IS NOT NULL),
        '[]'::jsonb
      ) AS enrolled_programs
    FROM profiles p
    LEFT JOIN enrollments e ON e.user_id = p.id
    LEFT JOIN programs prog ON prog.id = e.program_id
    WHERE (
      p_search IS NULL OR p_search = '' OR
      p.full_name ILIKE '%' || p_search || '%' OR
      p.email::text ILIKE '%' || p_search || '%' OR
      p.phone ILIKE '%' || p_search || '%'
    )
    AND (p_filter_program_id IS NULL OR e.program_id = p_filter_program_id)
    AND (p_filter_joined_from IS NULL OR p.created_at >= p_filter_joined_from)
    AND (p_filter_joined_to IS NULL OR p.created_at <= p_filter_joined_to)
    AND (p_filter_is_blocked IS NULL OR p.is_blocked = p_filter_is_blocked)
    AND (
      p_filter_goal_pillar IS NULL OR p_filter_goal_pillar = '' OR
      p_filter_goal_pillar = ANY(p.goal_pillars) OR
      p.goal_tag ILIKE '%' || p_filter_goal_pillar || '%'
    )
    AND (
      p_filter_no_enrollment IS NULL OR
      (p_filter_no_enrollment IS TRUE AND NOT EXISTS (
        SELECT 1 FROM enrollments enr WHERE enr.user_id = p.id AND enr.status = 'active'
      )) OR
      (p_filter_no_enrollment IS FALSE AND EXISTS (
        SELECT 1 FROM enrollments enr WHERE enr.user_id = p.id AND enr.status = 'active'
      ))
    )
    GROUP BY p.id
    ORDER BY
      CASE WHEN p_sort_by = 'created_at' AND p_sort_order = 'desc' THEN p.created_at END DESC,
      CASE WHEN p_sort_by = 'created_at' AND p_sort_order = 'asc' THEN p.created_at END ASC,
      CASE WHEN p_sort_by = 'full_name' AND p_sort_order = 'asc' THEN p.full_name END ASC,
      CASE WHEN p_sort_by = 'full_name' AND p_sort_order = 'desc' THEN p.full_name END DESC,
      p.created_at DESC
    LIMIT v_limit
    OFFSET v_offset
  ) student_row;

  RETURN jsonb_build_object(
    'total_count', v_total_count,
    'students', v_students,
    'limit', v_limit,
    'offset', v_offset
  );
END;
$$;

GRANT EXECUTE ON FUNCTION admin_list_students(TEXT, UUID, TIMESTAMPTZ, TIMESTAMPTZ, BOOLEAN, TEXT, BOOLEAN, TEXT, TEXT, INT, INT) TO authenticated, service_role;

-- ============================================================================
-- 11. RPC: admin_get_student (direct profiles.email lookup & fixed deletion_request columns)
-- ============================================================================
DROP FUNCTION IF EXISTS admin_get_student(UUID);
CREATE OR REPLACE FUNCTION admin_get_student(p_user_id UUID)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_profile JSONB;
  v_enrollments JSONB;
  v_attendance_count BIGINT;
  v_tasks_completed_count BIGINT;
  v_attendance_history JSONB;
  v_orders JSONB;
  v_payments JSONB;
  v_deletion_request JSONB;
BEGIN
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'ACCESS_DENIED: Admin or staff role required' USING ERRCODE = '42501';
  END IF;

  -- 1. Profile (reading email directly from profiles)
  SELECT jsonb_build_object(
    'id', p.id,
    'full_name', p.full_name,
    'email', p.email::text,
    'phone', p.phone,
    'avatar_url', p.avatar_url,
    'role', p.role,
    'goal_tag', p.goal_tag,
    'goal_pillars', p.goal_pillars,
    'is_blocked', p.is_blocked,
    'blocked_reason', p.blocked_reason,
    'blocked_at', p.blocked_at,
    'last_seen_at', p.last_seen_at,
    'created_at', p.created_at
  )
  INTO v_profile
  FROM profiles p
  WHERE p.id = p_user_id;

  IF v_profile IS NULL THEN
    RETURN NULL;
  END IF;

  -- 2. Enrollments
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', e.id,
        'program_id', e.program_id,
        'program_title', prog.title,
        'program_slug', prog.slug,
        'program_type', prog.type,
        'status', e.status,
        'source', e.source,
        'enrolled_at', e.enrolled_at,
        'access_until', e.access_until
      )
      ORDER BY e.enrolled_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_enrollments
  FROM enrollments e
  JOIN programs prog ON prog.id = e.program_id
  WHERE e.user_id = p_user_id;

  -- 3. Attendance Stats
  SELECT COUNT(*)
  INTO v_attendance_count
  FROM session_attendance
  WHERE user_id = p_user_id;

  -- 4. Attendance History (Recent 10)
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'session_id', sa.session_id,
        'session_title', ps.title,
        'day_number', ps.day_number,
        'program_id', ps.program_id,
        'attended_at', sa.attended_at,
        'duration_minutes', sa.duration_minutes
      )
      ORDER BY sa.attended_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_attendance_history
  FROM (
    SELECT *
    FROM session_attendance
    WHERE user_id = p_user_id
    ORDER BY attended_at DESC
    LIMIT 10
  ) sa
  JOIN program_sessions ps ON ps.id = sa.session_id;

  -- 5. Tasks Completed
  SELECT COUNT(*)
  INTO v_tasks_completed_count
  FROM task_completions
  WHERE user_id = p_user_id AND completed = true;

  -- 6. Orders
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', o.id,
        'program_id', o.program_id,
        'program_title', prog.title,
        'amount_paise', o.amount_paise,
        'status', o.status,
        'created_at', o.created_at
      )
      ORDER BY o.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_orders
  FROM orders o
  LEFT JOIN programs prog ON prog.id = o.program_id
  WHERE o.user_id = p_user_id;

  -- 7. Payments
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', pay.id,
        'order_id', pay.order_id,
        'amount_paise', pay.amount_paise,
        'method', pay.method,
        'status', pay.status,
        'captured_at', pay.captured_at
      )
      ORDER BY pay.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_payments
  FROM payments pay
  JOIN orders o ON o.id = pay.order_id
  WHERE o.user_id = p_user_id;

  -- 8. Deletion Request (Fixed: admin_note, created_at, updated_at)
  SELECT jsonb_build_object(
    'id', r.id,
    'status', r.status,
    'reason', r.reason,
    'admin_note', r.admin_note,
    'created_at', r.created_at,
    'updated_at', r.updated_at
  )
  INTO v_deletion_request
  FROM account_deletion_requests r
  WHERE r.user_id = p_user_id
  ORDER BY r.created_at DESC
  LIMIT 1;

  RETURN jsonb_build_object(
    'profile', v_profile,
    'enrollments', v_enrollments,
    'attendance_count', v_attendance_count,
    'attendance_history', v_attendance_history,
    'tasks_completed_count', v_tasks_completed_count,
    'orders', v_orders,
    'payments', v_payments,
    'deletion_request', v_deletion_request
  );
END;
$$;

GRANT EXECUTE ON FUNCTION admin_get_student(UUID) TO authenticated, service_role;
