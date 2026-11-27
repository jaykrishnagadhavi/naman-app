-- ============================================================================
-- Migration: 20261125000001_step11_lean_player_fixes.sql
-- Description: Step 11 (Lean Version) - Align database schema, RLS, and RPCs
--   with core student player, device management, stream limits, and Settings UI.
--   Drops out-of-scope watermark tracing and video analytics objects,
--   tightens RLS and anti-tamper rules, fixes drip + access + heartbeat,
--   updates admin_update_site_settings, adds admin_end_stream & stream/flag
--   read helpers, and extends get_my_programs with course Continue Watching.
-- ============================================================================

-- 1. Drop out-of-scope RPCs, table, and site_settings columns cleanly
DROP FUNCTION IF EXISTS admin_trace_watermark(TEXT);
DROP FUNCTION IF EXISTS admin_video_analytics(UUID);
DROP FUNCTION IF EXISTS admin_list_piracy_flags(TEXT, TEXT, TEXT, TEXT, INT, INT);
DROP FUNCTION IF EXISTS admin_resolve_flag(UUID, TEXT, TEXT);
DROP TABLE IF EXISTS public.watermark_ids;

ALTER TABLE public.site_settings
  DROP COLUMN IF EXISTS watermark_template,
  DROP COLUMN IF EXISTS scraping_speed_limit,
  DROP COLUMN IF EXISTS sharing_thresholds,
  DROP COLUMN IF EXISTS auto_pause_on_flag;

-- 2. Normalize tables & privacy constraints
-- Never store full plaintext IP addresses in video_sessions
UPDATE public.video_sessions
SET ip_address = NULL
WHERE ip_address IS NOT NULL;

-- Normalize piracy_flags.type to allowed Lean Step 11 values
UPDATE public.piracy_flags
SET type = 'watermark_tampering'
WHERE type IS NULL
   OR type NOT IN ('scraping', 'too_many_devices', 'concurrent_streams', 'watermark_tampering');

ALTER TABLE public.piracy_flags
  ALTER COLUMN type SET DEFAULT 'watermark_tampering';

ALTER TABLE public.piracy_flags
  DROP CONSTRAINT IF EXISTS piracy_flags_type_check;
ALTER TABLE public.piracy_flags
  ADD CONSTRAINT piracy_flags_type_check
  CHECK (type IN ('scraping', 'too_many_devices', 'concurrent_streams', 'watermark_tampering'));

ALTER TABLE public.piracy_flags
  DROP CONSTRAINT IF EXISTS piracy_flags_severity_check;
ALTER TABLE public.piracy_flags
  ADD CONSTRAINT piracy_flags_severity_check
  CHECK (severity IN ('low', 'medium', 'high'));

-- 3. Tighten RLS: students read only their own rows; admin reads all; service role writes
ALTER TABLE public.user_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.video_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.piracy_flags ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can read own devices" ON public.user_devices;
DROP POLICY IF EXISTS "Users can update own devices" ON public.user_devices;
DROP POLICY IF EXISTS "Admins can manage all devices" ON public.user_devices;
DROP POLICY IF EXISTS "user_devices_select_own_or_admin" ON public.user_devices;
CREATE POLICY "user_devices_select_own_or_admin"
  ON public.user_devices FOR SELECT
  USING (user_id = auth.uid() OR is_admin());

DROP POLICY IF EXISTS "video_sessions_select_own_or_admin" ON public.video_sessions;
DROP POLICY IF EXISTS "video_sessions_write_own" ON public.video_sessions;
DROP POLICY IF EXISTS "video_sessions_update_own" ON public.video_sessions;
DROP POLICY IF EXISTS "Users can read own video sessions" ON public.video_sessions;
DROP POLICY IF EXISTS "Admins can manage video sessions" ON public.video_sessions;
CREATE POLICY "video_sessions_select_own_or_admin"
  ON public.video_sessions FOR SELECT
  USING (user_id = auth.uid() OR is_admin());

DROP POLICY IF EXISTS "piracy_flags_insert_client" ON public.piracy_flags;
DROP POLICY IF EXISTS "piracy_flags_admin_manage" ON public.piracy_flags;
DROP POLICY IF EXISTS "Admins can view and manage piracy flags" ON public.piracy_flags;
DROP POLICY IF EXISTS "piracy_flags_select_own_or_admin" ON public.piracy_flags;
CREATE POLICY "piracy_flags_select_own_or_admin"
  ON public.piracy_flags FOR SELECT
  USING (user_id = auth.uid() OR is_admin());

-- ============================================================================
-- 4. Device Management RPCs (Student & Admin)
-- ============================================================================

DROP FUNCTION IF EXISTS register_device(TEXT, TEXT, TEXT);
CREATE OR REPLACE FUNCTION register_device(
  p_device_hash TEXT,
  p_label TEXT,
  p_user_agent_summary TEXT DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_is_blocked BOOLEAN := false;
  v_max_devices INT := 2;
  v_active_count INT := 0;
  v_existing_id UUID;
  v_revoked_id UUID;
  v_result_id UUID;
  v_clean_hash TEXT;
  v_clean_label TEXT;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(is_blocked, false) INTO v_is_blocked FROM profiles WHERE id = v_user_id;
  IF v_is_blocked IS TRUE THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'blocked',
      'message', 'Your account access has been restricted.'
    );
  END IF;

  v_clean_hash := LEFT(TRIM(COALESCE(p_device_hash, '')), 128);
  v_clean_label := COALESCE(NULLIF(TRIM(LEFT(COALESCE(p_label, ''), 120)), ''), 'Web Browser');
  IF v_clean_hash = '' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'invalid_device',
      'message', 'Missing device identifier.'
    );
  END IF;

  -- Serialize concurrent device registrations for this user (prevents duplicate key races)
  PERFORM pg_advisory_xact_lock(hashtext('register_device:' || v_user_id::text));

  SELECT COALESCE(max_devices, 2) INTO v_max_devices FROM site_settings WHERE id = true;

  -- Check if already registered and active
  SELECT id INTO v_existing_id
  FROM user_devices
  WHERE user_id = v_user_id
    AND device_hash = v_clean_hash
    AND revoked_at IS NULL
  LIMIT 1;

  IF v_existing_id IS NOT NULL THEN
    UPDATE user_devices
    SET last_seen_at = NOW(),
        label = v_clean_label,
        user_agent_summary = COALESCE(LEFT(p_user_agent_summary, 240), user_agent_summary)
    WHERE id = v_existing_id;

    RETURN jsonb_build_object('ok', true, 'device_id', v_existing_id, 'is_new', false);
  END IF;

  -- Count active devices against limit
  SELECT COUNT(*) INTO v_active_count
  FROM user_devices
  WHERE user_id = v_user_id
    AND revoked_at IS NULL;

  IF v_active_count >= v_max_devices THEN
    -- Log too_many_devices flag (counters only, throttled to at most once per hour)
    IF NOT EXISTS (
      SELECT 1 FROM piracy_flags
      WHERE user_id = v_user_id
        AND type = 'too_many_devices'
        AND created_at > NOW() - INTERVAL '1 hour'
    ) THEN
      INSERT INTO piracy_flags (user_id, type, severity, reason, evidence, status)
      VALUES (
        v_user_id,
        'too_many_devices',
        'low',
        'Account reached registered device limit',
        jsonb_build_object(
          'active_devices', v_active_count,
          'max_devices', v_max_devices
        ),
        'open'
      );
    END IF;

    RETURN jsonb_build_object(
      'ok', false,
      'error', 'device_limit_reached',
      'active_devices', v_active_count,
      'max_devices', v_max_devices,
      'message', format('Your account is already used on %s devices. Remove one in Profile, Devices to watch here.', v_max_devices)
    );
  END IF;

  -- Reactivate previously revoked row with same hash if present, else upsert safely
  SELECT id INTO v_revoked_id
  FROM user_devices
  WHERE user_id = v_user_id
    AND device_hash = v_clean_hash
    AND revoked_at IS NOT NULL
  LIMIT 1;

  IF v_revoked_id IS NOT NULL THEN
    UPDATE user_devices
    SET revoked_at = NULL,
        first_seen_at = NOW(),
        last_seen_at = NOW(),
        label = v_clean_label,
        user_agent_summary = LEFT(p_user_agent_summary, 240)
    WHERE id = v_revoked_id
    RETURNING id INTO v_result_id;
  ELSE
    INSERT INTO user_devices (user_id, device_hash, label, user_agent_summary, first_seen_at, last_seen_at)
    VALUES (v_user_id, v_clean_hash, v_clean_label, LEFT(p_user_agent_summary, 240), NOW(), NOW())
    ON CONFLICT (user_id, device_hash) DO UPDATE
    SET revoked_at = NULL,
        last_seen_at = NOW(),
        label = EXCLUDED.label,
        user_agent_summary = EXCLUDED.user_agent_summary
    RETURNING id INTO v_result_id;
  END IF;

  RETURN jsonb_build_object('ok', true, 'device_id', v_result_id, 'is_new', true);
END;
$$;
GRANT EXECUTE ON FUNCTION register_device(TEXT, TEXT, TEXT) TO authenticated, service_role;

DROP FUNCTION IF EXISTS list_my_devices();
CREATE OR REPLACE FUNCTION list_my_devices()
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_devices JSONB;
  v_removals_7d INT := 0;
  v_max_devices INT := 2;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(max_devices, 2) INTO v_max_devices FROM site_settings WHERE id = true;

  SELECT COUNT(*) INTO v_removals_7d
  FROM audit_log
  WHERE actor_id = v_user_id
    AND action = 'device.self_remove'
    AND created_at >= NOW() - INTERVAL '7 days';

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', id,
        'device_hash', device_hash,
        'label', label,
        'user_agent_summary', user_agent_summary,
        'first_seen_at', first_seen_at,
        'last_seen_at', last_seen_at,
        'revoked_at', revoked_at
      )
      ORDER BY last_seen_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_devices
  FROM user_devices
  WHERE user_id = v_user_id
    AND revoked_at IS NULL;

  RETURN jsonb_build_object(
    'devices', v_devices,
    'max_devices', v_max_devices,
    'removals_used_7d', v_removals_7d,
    'removals_limit', 2
  );
END;
$$;
GRANT EXECUTE ON FUNCTION list_my_devices() TO authenticated, service_role;

DROP FUNCTION IF EXISTS remove_my_device(UUID);
CREATE OR REPLACE FUNCTION remove_my_device(p_device_id UUID)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_removals_used INT := 0;
  v_device RECORD;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_device
  FROM user_devices
  WHERE id = p_device_id
    AND user_id = v_user_id
    AND revoked_at IS NULL;

  IF v_device.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found', 'message', 'Active device not found.');
  END IF;

  SELECT COUNT(*) INTO v_removals_used
  FROM audit_log
  WHERE actor_id = v_user_id
    AND action = 'device.self_remove'
    AND created_at >= NOW() - INTERVAL '7 days';

  IF v_removals_used >= 2 THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'removal_limit_reached',
      'message', 'You can only remove 2 devices every 7 days. Please contact support for help.'
    );
  END IF;

  UPDATE user_devices
  SET revoked_at = NOW()
  WHERE id = p_device_id AND user_id = v_user_id;

  UPDATE video_sessions
  SET is_active = false,
      ended_at = NOW(),
      end_reason = 'revoked_access'
  WHERE user_id = v_user_id
    AND device_id = p_device_id::text
    AND is_active = true;

  PERFORM write_audit(
    actor => v_user_id,
    action => 'device.self_remove',
    entity => 'user_devices',
    entity_id => p_device_id::text,
    entity_name => v_device.label,
    diff => jsonb_build_object('device_id', p_device_id, 'label', v_device.label)
  );

  RETURN jsonb_build_object('ok', true, 'device_id', p_device_id);
END;
$$;
GRANT EXECUTE ON FUNCTION remove_my_device(UUID) TO authenticated, service_role;

-- ============================================================================
-- 5. Lesson Playback Access, Heartbeat & End Session RPCs
-- ============================================================================

DROP FUNCTION IF EXISTS get_lesson_playback_access(UUID);
CREATE OR REPLACE FUNCTION get_lesson_playback_access(p_lesson_id UUID)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_is_blocked BOOLEAN := false;
  v_lesson RECORD;
  v_enrollment RECORD;
  v_section_unlock TIMESTAMPTZ;
  v_lesson_unlock TIMESTAMPTZ;
  v_unlocks_at TIMESTAMPTZ;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'not_authenticated', 'unlocks_at', NULL, 'video_id', NULL);
  END IF;

  SELECT COALESCE(is_blocked, false) INTO v_is_blocked
  FROM profiles
  WHERE id = v_user_id;

  IF v_is_blocked IS TRUE THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'blocked', 'unlocks_at', NULL, 'video_id', NULL);
  END IF;

  SELECT
    l.id,
    l.title,
    COALESCE(l.program_id, cs.program_id) AS program_id,
    l.is_free_preview,
    l.is_published,
    COALESCE(l.release_mode, 'immediate'::release_mode) AS lesson_release_mode,
    l.release_at AS lesson_release_at,
    COALESCE(l.release_offset_days, 0) AS lesson_release_offset,
    COALESCE(cs.release_mode, 'immediate'::release_mode) AS section_release_mode,
    cs.release_at AS section_release_at,
    COALESCE(cs.release_offset_days, 0) AS section_release_offset,
    p.status::text AS program_status,
    p.deleted_at AS program_deleted_at,
    lm.video_id,
    v.status::text AS video_status
  INTO v_lesson
  FROM lessons l
  JOIN course_sections cs ON cs.id = l.section_id
  JOIN programs p ON p.id = COALESCE(l.program_id, cs.program_id)
  LEFT JOIN lesson_media lm ON lm.lesson_id = l.id
  LEFT JOIN videos v ON v.id = lm.video_id
  WHERE l.id = p_lesson_id;

  IF v_lesson.id IS NULL OR v_lesson.program_deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'not_published', 'unlocks_at', NULL, 'video_id', NULL);
  END IF;

  -- Staff/admin preview bypasses published/enrolment/drip checks (still needs video ready)
  IF is_staff_or_admin() THEN
    IF v_lesson.video_id IS NULL OR COALESCE(v_lesson.video_status, '') != 'ready' THEN
      RETURN jsonb_build_object('allowed', false, 'reason', 'video_not_ready', 'unlocks_at', NULL, 'video_id', v_lesson.video_id);
    END IF;
    RETURN jsonb_build_object('allowed', true, 'reason', NULL, 'unlocks_at', NULL, 'video_id', v_lesson.video_id, 'is_free_preview', v_lesson.is_free_preview);
  END IF;

  -- Published check on both program and lesson
  IF NOT v_lesson.is_published OR v_lesson.program_status NOT IN ('published', 'live') THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'not_published', 'unlocks_at', NULL, 'video_id', NULL);
  END IF;

  -- Free preview: playable by any logged-in non-blocked user
  IF v_lesson.is_free_preview IS TRUE THEN
    IF v_lesson.video_id IS NULL OR COALESCE(v_lesson.video_status, '') != 'ready' THEN
      RETURN jsonb_build_object('allowed', false, 'reason', 'video_not_ready', 'unlocks_at', NULL, 'video_id', v_lesson.video_id);
    END IF;
    RETURN jsonb_build_object('allowed', true, 'reason', NULL, 'unlocks_at', NULL, 'video_id', v_lesson.video_id, 'is_free_preview', true);
  END IF;

  -- Check student enrollment
  SELECT status::text AS status, enrolled_at, access_until
  INTO v_enrollment
  FROM enrollments
  WHERE user_id = v_user_id
    AND program_id = v_lesson.program_id
  ORDER BY enrolled_at DESC
  LIMIT 1;

  IF v_enrollment.status IS NULL OR v_enrollment.status IN ('revoked', 'refunded') THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'not_enrolled', 'unlocks_at', NULL, 'video_id', NULL);
  END IF;

  IF v_enrollment.access_until IS NOT NULL AND v_enrollment.access_until <= NOW() THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'access_expired', 'unlocks_at', NULL, 'video_id', NULL);
  END IF;

  IF v_enrollment.status != 'active' THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'not_enrolled', 'unlocks_at', NULL, 'video_id', NULL);
  END IF;

  -- Drip checks: section + lesson
  IF v_lesson.section_release_mode = 'fixed_date' THEN
    v_section_unlock := v_lesson.section_release_at;
  ELSIF v_lesson.section_release_mode = 'days_after_enrolment' AND v_lesson.section_release_offset > 0 THEN
    v_section_unlock := v_enrollment.enrolled_at + (v_lesson.section_release_offset || ' days')::INTERVAL;
  END IF;

  IF v_lesson.lesson_release_mode = 'fixed_date' THEN
    v_lesson_unlock := v_lesson.lesson_release_at;
  ELSIF v_lesson.lesson_release_mode = 'days_after_enrolment' AND v_lesson.lesson_release_offset > 0 THEN
    v_lesson_unlock := v_enrollment.enrolled_at + (v_lesson.lesson_release_offset || ' days')::INTERVAL;
  END IF;

  v_unlocks_at := CASE
    WHEN v_section_unlock IS NOT NULL AND v_lesson_unlock IS NOT NULL THEN GREATEST(v_section_unlock, v_lesson_unlock)
    ELSE COALESCE(v_section_unlock, v_lesson_unlock)
  END;

  IF v_unlocks_at IS NOT NULL AND v_unlocks_at > NOW() THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'not_released', 'unlocks_at', v_unlocks_at, 'video_id', NULL);
  END IF;

  -- Video ready check
  IF v_lesson.video_id IS NULL OR COALESCE(v_lesson.video_status, '') != 'ready' THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'video_not_ready', 'unlocks_at', NULL, 'video_id', v_lesson.video_id);
  END IF;

  RETURN jsonb_build_object(
    'allowed', true,
    'reason', NULL,
    'unlocks_at', NULL,
    'video_id', v_lesson.video_id,
    'is_free_preview', false
  );
END;
$$;
GRANT EXECUTE ON FUNCTION get_lesson_playback_access(UUID) TO authenticated, service_role;

DROP FUNCTION IF EXISTS record_video_heartbeat(UUID, INTEGER, INTEGER);
CREATE OR REPLACE FUNCTION record_video_heartbeat(
  p_session_id UUID,
  p_position_seconds INTEGER,
  p_watched_seconds INTEGER DEFAULT 0
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_session RECORD;
  v_access JSONB;
  v_access_reason TEXT;
  v_stop_reason TEXT;
  v_duration INT := 0;
  v_safe_pos INT := GREATEST(0, COALESCE(p_position_seconds, 0));
  v_safe_delta INT := LEAST(GREATEST(COALESCE(p_watched_seconds, 0), 0), 180);
  v_is_completed BOOLEAN := false;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('active', false, 'stop_reason', 'revoked_access');
  END IF;

  SELECT * INTO v_session
  FROM video_sessions
  WHERE id = p_session_id AND user_id = v_user_id;

  IF v_session.id IS NULL THEN
    RETURN jsonb_build_object('active', false, 'stop_reason', 'revoked_access');
  END IF;

  -- If already terminated (e.g., ended_by_new_stream, revoked_access, timeout), return stored stop reason
  IF v_session.is_active IS NOT TRUE THEN
    v_stop_reason := CASE
      WHEN v_session.end_reason IN ('ended_by_new_stream', 'revoked_access', 'blocked', 'timeout') THEN v_session.end_reason
      ELSE 'revoked_access'
    END;
    RETURN jsonb_build_object('active', false, 'stop_reason', v_stop_reason);
  END IF;

  -- 10-minute inactivity timeout check
  IF v_session.last_heartbeat_at < NOW() - INTERVAL '10 minutes' THEN
    UPDATE video_sessions
    SET is_active = false,
        ended_at = NOW(),
        end_reason = 'timeout'
    WHERE id = p_session_id;

    RETURN jsonb_build_object('active', false, 'stop_reason', 'timeout');
  END IF;

  -- Re-verify lesson access & blocked state
  IF v_session.lesson_id IS NOT NULL THEN
    v_access := get_lesson_playback_access(v_session.lesson_id);
    IF COALESCE((v_access->>'allowed')::boolean, false) IS NOT TRUE THEN
      v_access_reason := v_access->>'reason';
      v_stop_reason := CASE
        WHEN v_access_reason = 'blocked' THEN 'blocked'
        ELSE 'revoked_access'
      END;

      UPDATE video_sessions
      SET is_active = false,
          ended_at = NOW(),
          end_reason = v_stop_reason
      WHERE id = p_session_id;

      RETURN jsonb_build_object('active', false, 'stop_reason', v_stop_reason);
    END IF;
  ELSIF EXISTS (SELECT 1 FROM profiles WHERE id = v_user_id AND is_blocked = true) THEN
    UPDATE video_sessions
    SET is_active = false,
        ended_at = NOW(),
        end_reason = 'blocked'
    WHERE id = p_session_id;

    RETURN jsonb_build_object('active', false, 'stop_reason', 'blocked');
  END IF;

  -- Update heartbeat timestamp & position
  UPDATE video_sessions
  SET last_heartbeat_at = NOW(),
      last_heartbeat = NOW(),
      position_seconds = v_safe_pos
  WHERE id = p_session_id;

  -- Save progress & mark lesson complete at 90%
  IF v_session.lesson_id IS NOT NULL THEN
    SELECT COALESCE(v.duration_seconds, 0) INTO v_duration
    FROM videos v
    WHERE v.id = v_session.video_id;

    INSERT INTO lesson_progress (
      user_id,
      lesson_id,
      last_position_seconds,
      position_seconds,
      watch_time_seconds,
      watched_seconds,
      completed,
      completed_at,
      updated_at
    )
    VALUES (
      v_user_id,
      v_session.lesson_id,
      v_safe_pos,
      v_safe_pos,
      v_safe_delta,
      v_safe_delta,
      CASE WHEN v_duration > 0 AND v_safe_pos >= FLOOR(v_duration * 0.9) THEN true ELSE false END,
      CASE WHEN v_duration > 0 AND v_safe_pos >= FLOOR(v_duration * 0.9) THEN NOW() ELSE NULL END,
      NOW()
    )
    ON CONFLICT (user_id, lesson_id) DO UPDATE
    SET last_position_seconds = EXCLUDED.last_position_seconds,
        position_seconds = EXCLUDED.position_seconds,
        watch_time_seconds = COALESCE(lesson_progress.watch_time_seconds, 0) + EXCLUDED.watch_time_seconds,
        watched_seconds = COALESCE(lesson_progress.watched_seconds, 0) + EXCLUDED.watched_seconds,
        completed = CASE
          WHEN lesson_progress.completed IS TRUE THEN true
          WHEN v_duration > 0 AND (
            EXCLUDED.position_seconds >= FLOOR(v_duration * 0.9)
            OR (COALESCE(lesson_progress.watched_seconds, 0) + EXCLUDED.watched_seconds) >= FLOOR(v_duration * 0.9)
          ) THEN true
          ELSE false
        END,
        completed_at = CASE
          WHEN lesson_progress.completed_at IS NOT NULL THEN lesson_progress.completed_at
          WHEN v_duration > 0 AND (
            EXCLUDED.position_seconds >= FLOOR(v_duration * 0.9)
            OR (COALESCE(lesson_progress.watched_seconds, 0) + EXCLUDED.watched_seconds) >= FLOOR(v_duration * 0.9)
          ) THEN NOW()
          ELSE NULL
        END,
        updated_at = NOW()
    RETURNING completed INTO v_is_completed;
  END IF;

  RETURN jsonb_build_object(
    'active', true,
    'completed', v_is_completed,
    'position_seconds', v_safe_pos
  );
END;
$$;
GRANT EXECUTE ON FUNCTION record_video_heartbeat(UUID, INTEGER, INTEGER) TO authenticated, service_role;

DROP FUNCTION IF EXISTS end_video_session(UUID, TEXT, INTEGER);
CREATE OR REPLACE FUNCTION end_video_session(
  p_session_id UUID,
  p_end_reason TEXT DEFAULT 'user_closed',
  p_position_seconds INTEGER DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_session RECORD;
  v_duration INT := 0;
  v_safe_pos INT;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unauthenticated');
  END IF;

  SELECT * INTO v_session
  FROM video_sessions
  WHERE id = p_session_id AND user_id = v_user_id;

  IF v_session.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  v_safe_pos := CASE WHEN p_position_seconds IS NOT NULL THEN GREATEST(0, p_position_seconds) ELSE NULL END;

  UPDATE video_sessions
  SET is_active = false,
      ended_at = COALESCE(ended_at, NOW()),
      end_reason = COALESCE(end_reason, NULLIF(TRIM(p_end_reason), ''), 'user_closed'),
      position_seconds = COALESCE(v_safe_pos, position_seconds)
  WHERE id = p_session_id AND user_id = v_user_id;

  IF v_session.lesson_id IS NOT NULL AND v_safe_pos IS NOT NULL THEN
    SELECT COALESCE(v.duration_seconds, 0) INTO v_duration
    FROM videos v
    WHERE v.id = v_session.video_id;

    INSERT INTO lesson_progress (
      user_id,
      lesson_id,
      last_position_seconds,
      position_seconds,
      completed,
      completed_at,
      updated_at
    )
    VALUES (
      v_user_id,
      v_session.lesson_id,
      v_safe_pos,
      v_safe_pos,
      CASE WHEN v_duration > 0 AND v_safe_pos >= FLOOR(v_duration * 0.9) THEN true ELSE false END,
      CASE WHEN v_duration > 0 AND v_safe_pos >= FLOOR(v_duration * 0.9) THEN NOW() ELSE NULL END,
      NOW()
    )
    ON CONFLICT (user_id, lesson_id) DO UPDATE
    SET last_position_seconds = EXCLUDED.last_position_seconds,
        position_seconds = EXCLUDED.position_seconds,
        completed = CASE
          WHEN lesson_progress.completed IS TRUE THEN true
          WHEN v_duration > 0 AND EXCLUDED.position_seconds >= FLOOR(v_duration * 0.9) THEN true
          ELSE false
        END,
        completed_at = COALESCE(
          lesson_progress.completed_at,
          CASE WHEN v_duration > 0 AND EXCLUDED.position_seconds >= FLOOR(v_duration * 0.9) THEN NOW() ELSE NULL END
        ),
        updated_at = NOW();
  END IF;

  RETURN jsonb_build_object('ok', true, 'session_id', p_session_id);
END;
$$;
GRANT EXECUTE ON FUNCTION end_video_session(UUID, TEXT, INTEGER) TO authenticated, service_role;

-- ============================================================================
-- 6. Anti-Tamper Flag Reporting & Minimal Admin Controls
-- ============================================================================

DROP FUNCTION IF EXISTS report_piracy_flag(TEXT, TEXT, JSONB, UUID, UUID);
CREATE OR REPLACE FUNCTION report_piracy_flag(
  p_type TEXT,
  p_severity TEXT DEFAULT 'medium',
  p_evidence JSONB DEFAULT '{}'::jsonb,
  p_video_id UUID DEFAULT NULL,
  p_session_id UUID DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_flag_id UUID;
  v_reason TEXT;
  v_safe_type TEXT;
  v_safe_severity TEXT;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED' USING ERRCODE = '42501';
  END IF;

  v_safe_type := CASE
    WHEN auth.role() = 'service_role' OR is_admin() THEN p_type
    ELSE 'watermark_tampering'
  END;

  IF v_safe_type NOT IN ('scraping', 'too_many_devices', 'concurrent_streams', 'watermark_tampering') THEN
    RAISE EXCEPTION 'INVALID_FLAG_TYPE' USING ERRCODE = '22023';
  END IF;

  v_safe_severity := CASE
    WHEN p_severity IN ('low', 'medium', 'high') THEN p_severity
    ELSE 'medium'
  END;

  -- Verify session ownership for student callers
  IF p_session_id IS NOT NULL AND auth.role() != 'service_role' AND NOT is_admin() THEN
    IF NOT EXISTS (SELECT 1 FROM video_sessions WHERE id = p_session_id AND user_id = v_user_id) THEN
      RAISE EXCEPTION 'SESSION_OWNERSHIP_MISMATCH' USING ERRCODE = '42501';
    END IF;
  END IF;

  v_reason := CASE v_safe_type
    WHEN 'watermark_tampering' THEN 'Watermark overlay tampered or removed'
    WHEN 'scraping' THEN 'Automated segment scraping detected'
    WHEN 'concurrent_streams' THEN 'Concurrent stream limit exceeded'
    WHEN 'too_many_devices' THEN 'Device limit reached'
    ELSE 'Playback policy event'
  END;

  INSERT INTO piracy_flags (
    user_id,
    video_id,
    session_id,
    type,
    severity,
    reason,
    evidence,
    status
  )
  VALUES (
    v_user_id,
    p_video_id,
    p_session_id,
    v_safe_type,
    v_safe_severity,
    v_reason,
    COALESCE(p_evidence, '{}'::jsonb) - 'ip' - 'ip_address' - 'token',
    'open'
  )
  RETURNING id INTO v_flag_id;

  RETURN jsonb_build_object('ok', true, 'flag_id', v_flag_id);
END;
$$;
GRANT EXECUTE ON FUNCTION report_piracy_flag(TEXT, TEXT, JSONB, UUID, UUID) TO authenticated, service_role;

-- Admin End Single Active Stream
DROP FUNCTION IF EXISTS admin_end_stream(UUID);
CREATE OR REPLACE FUNCTION admin_end_stream(p_session_id UUID)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_session RECORD;
  v_student_name TEXT;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'ACCESS_DENIED: Admin role required' USING ERRCODE = '42501';
  END IF;

  SELECT vs.*, p.full_name, p.email
  INTO v_session
  FROM video_sessions vs
  LEFT JOIN profiles p ON p.id = vs.user_id
  WHERE vs.id = p_session_id;

  IF v_session.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found', 'message', 'Playback session not found.');
  END IF;

  UPDATE video_sessions
  SET is_active = false,
      ended_at = NOW(),
      end_reason = 'revoked_access'
  WHERE id = p_session_id;

  v_student_name := COALESCE(NULLIF(v_session.full_name, ''), v_session.email::text, v_session.user_id::text);

  PERFORM write_audit(
    actor => v_caller_id,
    action => 'video.end_stream',
    entity => 'video_sessions',
    entity_id => p_session_id::text,
    entity_name => v_student_name,
    diff => jsonb_build_object('user_id', v_session.user_id, 'video_id', v_session.video_id)
  );

  RETURN jsonb_build_object('ok', true, 'session_id', p_session_id);
END;
$$;
GRANT EXECUTE ON FUNCTION admin_end_stream(UUID) TO authenticated, service_role;

-- Admin Force Sign Out
DROP FUNCTION IF EXISTS admin_force_signout(UUID);
CREATE OR REPLACE FUNCTION admin_force_signout(p_user_id UUID)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_student_name TEXT;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'ACCESS_DENIED: Admin role required' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(NULLIF(full_name, ''), email::text, p_user_id::text)
  INTO v_student_name
  FROM profiles
  WHERE id = p_user_id;

  UPDATE video_sessions
  SET is_active = false,
      ended_at = NOW(),
      end_reason = 'revoked_access'
  WHERE user_id = p_user_id AND is_active = true;

  UPDATE user_devices
  SET revoked_at = NOW()
  WHERE user_id = p_user_id AND revoked_at IS NULL;

  DELETE FROM auth.refresh_tokens
  WHERE session_id IN (
    SELECT id FROM auth.sessions WHERE user_id = p_user_id
  );
  DELETE FROM auth.sessions WHERE user_id = p_user_id;

  PERFORM write_audit(
    actor => v_caller_id,
    action => 'user.force_signout',
    entity => 'profiles',
    entity_id => p_user_id::text,
    entity_name => v_student_name,
    diff => jsonb_build_object('user_id', p_user_id, 'terminated_sessions', true)
  );

  RETURN jsonb_build_object('ok', true, 'user_id', p_user_id);
END;
$$;
GRANT EXECUTE ON FUNCTION admin_force_signout(UUID) TO authenticated, service_role;

-- Admin List User Devices (strictly admin only)
DROP FUNCTION IF EXISTS admin_list_user_devices(UUID);
CREATE OR REPLACE FUNCTION admin_list_user_devices(p_user_id UUID)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_devices JSONB;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'ACCESS_DENIED: Admin role required' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', id,
        'device_hash', device_hash,
        'label', label,
        'user_agent_summary', user_agent_summary,
        'first_seen_at', first_seen_at,
        'last_seen_at', last_seen_at,
        'revoked_at', revoked_at
      )
      ORDER BY last_seen_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_devices
  FROM user_devices
  WHERE user_id = p_user_id;

  RETURN jsonb_build_object('devices', v_devices);
END;
$$;
GRANT EXECUTE ON FUNCTION admin_list_user_devices(UUID) TO authenticated, service_role;

-- Admin Remove Device
DROP FUNCTION IF EXISTS admin_remove_device(UUID);
CREATE OR REPLACE FUNCTION admin_remove_device(p_device_id UUID)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_device RECORD;
  v_student_name TEXT;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'ACCESS_DENIED: Admin role required' USING ERRCODE = '42501';
  END IF;

  SELECT d.*, p.full_name, p.email::text AS email
  INTO v_device
  FROM user_devices d
  LEFT JOIN profiles p ON p.id = d.user_id
  WHERE d.id = p_device_id;

  IF v_device.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  UPDATE user_devices
  SET revoked_at = NOW()
  WHERE id = p_device_id;

  UPDATE video_sessions
  SET is_active = false,
      ended_at = NOW(),
      end_reason = 'revoked_access'
  WHERE user_id = v_device.user_id
    AND device_id = p_device_id::text
    AND is_active = true;

  v_student_name := COALESCE(NULLIF(v_device.full_name, ''), v_device.email, v_device.user_id::text);

  PERFORM write_audit(
    actor => v_caller_id,
    action => 'device.admin_remove',
    entity => 'user_devices',
    entity_id => p_device_id::text,
    entity_name => v_student_name,
    diff => jsonb_build_object('device_id', p_device_id, 'label', v_device.label, 'student_id', v_device.user_id)
  );

  RETURN jsonb_build_object('ok', true, 'device_id', p_device_id);
END;
$$;
GRANT EXECUTE ON FUNCTION admin_remove_device(UUID) TO authenticated, service_role;

-- Admin Settings > Playback protection: read-only recent flags
DROP FUNCTION IF EXISTS admin_list_recent_flags(INT);
CREATE OR REPLACE FUNCTION admin_list_recent_flags(p_limit INT DEFAULT 50)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_rows JSONB;
  v_safe_limit INT := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'ACCESS_DENIED: Admin role required' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    jsonb_agg(row_obj ORDER BY created_at DESC),
    '[]'::jsonb
  )
  INTO v_rows
  FROM (
    SELECT
      f.created_at,
      jsonb_build_object(
        'id', f.id,
        'user_id', f.user_id,
        'student_name', COALESCE(NULLIF(p.full_name, ''), 'Student'),
        'student_email', COALESCE(p.email::text, ''),
        'session_id', f.session_id,
        'type', f.type,
        'severity', f.severity,
        'reason', f.reason,
        'evidence', COALESCE(f.evidence, '{}'::jsonb),
        'status', f.status,
        'created_at', f.created_at
      ) AS row_obj
    FROM piracy_flags f
    LEFT JOIN profiles p ON p.id = f.user_id
    ORDER BY f.created_at DESC
    LIMIT v_safe_limit
  ) sub;

  RETURN jsonb_build_object('flags', v_rows);
END;
$$;
GRANT EXECUTE ON FUNCTION admin_list_recent_flags(INT) TO authenticated, service_role;

-- Admin Settings > Playback protection: active streams now (heartbeat in last 3 minutes)
DROP FUNCTION IF EXISTS admin_list_active_streams();
CREATE OR REPLACE FUNCTION admin_list_active_streams()
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_rows JSONB;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'ACCESS_DENIED: Admin role required' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    jsonb_agg(row_obj ORDER BY last_heartbeat_at DESC),
    '[]'::jsonb
  )
  INTO v_rows
  FROM (
    SELECT
      vs.last_heartbeat_at,
      jsonb_build_object(
        'id', vs.id,
        'user_id', vs.user_id,
        'student_name', COALESCE(NULLIF(p.full_name, ''), 'Student'),
        'student_email', COALESCE(p.email::text, ''),
        'lesson_id', vs.lesson_id,
        'lesson_title', COALESCE(l.title, v.original_filename, 'Lesson video'),
        'video_id', vs.video_id,
        'device_id', vs.device_id,
        'device_label', COALESCE(ud.label, 'Browser'),
        'started_at', vs.started_at,
        'last_heartbeat_at', vs.last_heartbeat_at,
        'position_seconds', vs.position_seconds
      ) AS row_obj
    FROM video_sessions vs
    LEFT JOIN profiles p ON p.id = vs.user_id
    LEFT JOIN lessons l ON l.id = vs.lesson_id
    LEFT JOIN videos v ON v.id = vs.video_id
    LEFT JOIN user_devices ud ON ud.id::text = vs.device_id
    WHERE vs.is_active = true
      AND vs.last_heartbeat_at >= NOW() - INTERVAL '3 minutes'
    ORDER BY vs.last_heartbeat_at DESC
    LIMIT 100
  ) sub;

  RETURN jsonb_build_object('streams', v_rows);
END;
$$;
GRANT EXECUTE ON FUNCTION admin_list_active_streams() TO authenticated, service_role;

-- ============================================================================
-- 7. Update admin_update_site_settings to persist lean Step 11 protection settings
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
    brand_name = COALESCE(NULLIF(TRIM(p_settings->>'brand_name'), ''), brand_name),
    logo_url = CASE WHEN p_settings ? 'logo_url' THEN NULLIF(TRIM(p_settings->>'logo_url'), '') ELSE logo_url END,
    favicon_url = CASE WHEN p_settings ? 'favicon_url' THEN NULLIF(TRIM(p_settings->>'favicon_url'), '') ELSE favicon_url END,
    support_email = COALESCE(NULLIF(TRIM(p_settings->>'support_email'), ''), support_email),
    support_whatsapp = CASE WHEN p_settings ? 'support_whatsapp' THEN NULLIF(TRIM(p_settings->>'support_whatsapp'), '') ELSE support_whatsapp END,
    social_links = CASE WHEN p_settings ? 'social_links' AND jsonb_typeof(p_settings->'social_links') = 'object' THEN p_settings->'social_links' ELSE social_links END,
    channel_subscriber_count = CASE WHEN p_settings ? 'channel_subscriber_count' THEN GREATEST(0, (p_settings->>'channel_subscriber_count')::int) ELSE channel_subscriber_count END,
    gst_enabled = CASE WHEN p_settings ? 'gst_enabled' THEN (p_settings->>'gst_enabled')::boolean ELSE gst_enabled END,
    gst_number = CASE WHEN p_settings ? 'gst_number' THEN NULLIF(TRIM(p_settings->>'gst_number'), '') ELSE gst_number END,
    gst_rate_percent = CASE WHEN p_settings ? 'gst_rate_percent' THEN (p_settings->>'gst_rate_percent')::numeric ELSE gst_rate_percent END,
    invoice_details = CASE WHEN p_settings ? 'invoice_details' AND jsonb_typeof(p_settings->'invoice_details') = 'object' THEN p_settings->'invoice_details' ELSE invoice_details END,
    currency_display = COALESCE(NULLIF(TRIM(p_settings->>'currency_display'), ''), currency_display),
    terms_html = CASE WHEN p_settings ? 'terms_html' THEN COALESCE(p_settings->>'terms_html', '') ELSE terms_html END,
    privacy_html = CASE WHEN p_settings ? 'privacy_html' THEN COALESCE(p_settings->>'privacy_html', '') ELSE privacy_html END,
    refund_policy_html = CASE WHEN p_settings ? 'refund_policy_html' THEN COALESCE(p_settings->>'refund_policy_html', '') ELSE refund_policy_html END,
    medical_disclaimer_html = CASE WHEN p_settings ? 'medical_disclaimer_html' THEN COALESCE(p_settings->>'medical_disclaimer_html', '') ELSE medical_disclaimer_html END,
    support_helplines = CASE WHEN p_settings ? 'support_helplines' AND jsonb_typeof(p_settings->'support_helplines') = 'array' THEN p_settings->'support_helplines' ELSE support_helplines END,
    allowed_live_link_hosts = CASE
      WHEN p_settings ? 'allowed_live_link_hosts' AND jsonb_typeof(p_settings->'allowed_live_link_hosts') = 'array'
      THEN ARRAY(SELECT jsonb_array_elements_text(p_settings->'allowed_live_link_hosts'))
      ELSE allowed_live_link_hosts
    END,
    legal_text = CASE WHEN p_settings ? 'legal_text' THEN p_settings->>'legal_text' ELSE legal_text END,
    live_link_join_window_before_minutes = CASE WHEN p_settings ? 'live_link_join_window_before_minutes' THEN (p_settings->>'live_link_join_window_before_minutes')::int ELSE live_link_join_window_before_minutes END,
    live_link_join_window_after_minutes = CASE WHEN p_settings ? 'live_link_join_window_after_minutes' THEN (p_settings->>'live_link_join_window_after_minutes')::int ELSE live_link_join_window_after_minutes END,
    default_daily_session_time = COALESCE(NULLIF(TRIM(p_settings->>'default_daily_session_time'), ''), default_daily_session_time),
    maintenance_mode = CASE WHEN p_settings ? 'maintenance_mode' THEN (p_settings->>'maintenance_mode')::boolean ELSE maintenance_mode END,
    idle_timeout_minutes = CASE WHEN p_settings ? 'idle_timeout_minutes' THEN (p_settings->>'idle_timeout_minutes')::int ELSE idle_timeout_minutes END,
    watermark_enabled = CASE WHEN p_settings ? 'watermark_enabled' THEN (p_settings->>'watermark_enabled')::boolean ELSE watermark_enabled END,
    watermark_opacity = CASE WHEN p_settings ? 'watermark_opacity' THEN LEAST(1.0, GREATEST(0.05, (p_settings->>'watermark_opacity')::numeric)) ELSE watermark_opacity END,
    watermark_interval_seconds = CASE WHEN p_settings ? 'watermark_interval_seconds' THEN LEAST(60, GREATEST(2, (p_settings->>'watermark_interval_seconds')::int)) ELSE watermark_interval_seconds END,
    max_devices = CASE WHEN p_settings ? 'max_devices' THEN LEAST(10, GREATEST(1, (p_settings->>'max_devices')::int)) ELSE max_devices END,
    max_concurrent_streams = CASE WHEN p_settings ? 'max_concurrent_streams' THEN LEAST(5, GREATEST(1, (p_settings->>'max_concurrent_streams')::int)) ELSE max_concurrent_streams END,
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
-- 8. Extend get_my_programs with course progress & Continue Watching metadata
-- ============================================================================

DROP FUNCTION IF EXISTS get_my_programs();
CREATE OR REPLACE FUNCTION get_my_programs()
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_uid UUID;
  v_programs JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;

  PERFORM assert_user_not_blocked(v_uid);

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'enrollment_id', e.id,
        'enrolled_at', e.enrolled_at,
        'status', e.status,
        'access_until', e.access_until,
        'is_expired', (e.access_until IS NOT NULL AND e.access_until <= NOW()),
        'program', jsonb_build_object(
          'id', p.id,
          'type', p.type,
          'category', p.category,
          'title', p.title,
          'slug', p.slug,
          'short_description', p.short_description,
          'thumbnail_url', p.thumbnail_url,
          'poster_image_url', p.poster_image_url,
          'cover_image_url', p.cover_image_url,
          'status', p.status,
          'starts_at', p.starts_at,
          'ends_at', p.ends_at
        ),
        'course_progress', CASE WHEN p.type = 'course' THEN (
          SELECT jsonb_build_object(
            'total_lessons', COUNT(*),
            'completed_lessons', COUNT(*) FILTER (WHERE lp.completed IS TRUE),
            'progress_percent', CASE
              WHEN COUNT(*) = 0 THEN 0
              ELSE ROUND((COUNT(*) FILTER (WHERE lp.completed IS TRUE)::numeric / COUNT(*)::numeric) * 100)::int
            END,
            'continue_lesson', (
              SELECT jsonb_build_object(
                'id', l2.id,
                'title', l2.title,
                'position_seconds', COALESCE(lp2.position_seconds, lp2.last_position_seconds, 0),
                'duration_seconds', COALESCE(NULLIF(l2.duration_seconds, 0), v2.duration_seconds, 0)
              )
              FROM lessons l2
              JOIN course_sections cs2 ON cs2.id = l2.section_id
              LEFT JOIN lesson_media lm2 ON lm2.lesson_id = l2.id
              LEFT JOIN videos v2 ON v2.id = lm2.video_id
              LEFT JOIN lesson_progress lp2 ON lp2.lesson_id = l2.id AND lp2.user_id = v_uid
              WHERE cs2.program_id = p.id
                AND l2.is_published = true
              ORDER BY
                CASE WHEN COALESCE(lp2.completed, false) = false THEN 0 ELSE 1 END ASC,
                CASE WHEN lp2.updated_at IS NOT NULL THEN 0 ELSE 1 END ASC,
                lp2.updated_at DESC NULLS LAST,
                cs2.sort_order ASC,
                l2.sort_order ASC
              LIMIT 1
            )
          )
          FROM lessons l
          JOIN course_sections cs ON cs.id = l.section_id
          LEFT JOIN lesson_progress lp ON lp.lesson_id = l.id AND lp.user_id = v_uid
          WHERE cs.program_id = p.id
            AND l.is_published = true
        ) ELSE NULL END
      )
      ORDER BY e.enrolled_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_programs
  FROM enrollments e
  JOIN programs p ON p.id = e.program_id
  WHERE e.user_id = v_uid
    AND e.status = 'active'
    AND p.deleted_at IS NULL;

  RETURN v_programs;
END;
$$;
GRANT EXECUTE ON FUNCTION get_my_programs() TO authenticated, service_role;
