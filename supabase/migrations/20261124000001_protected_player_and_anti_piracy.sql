-- Migration: 20261124000001_protected_player_and_anti_piracy.sql
-- Description: Step 11 - Protected student video player, forensic anti-piracy,
--              device tracking, session management, watermarking, and admin piracy tooling.

-- ============================================================================
-- 1. Tables & Columns
-- ============================================================================

-- 1.1 User Devices
CREATE TABLE IF NOT EXISTS public.user_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  device_hash TEXT NOT NULL,
  label TEXT NOT NULL,
  user_agent_summary TEXT,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, device_hash)
);
CREATE INDEX IF NOT EXISTS idx_user_devices_user ON public.user_devices(user_id);
CREATE INDEX IF NOT EXISTS idx_user_devices_hash ON public.user_devices(device_hash);

-- 1.2 Video Sessions (Extend existing table with Step 11 telemetry & limits)
ALTER TABLE public.video_sessions ADD COLUMN IF NOT EXISTS lesson_id UUID REFERENCES public.lessons(id) ON DELETE SET NULL;
ALTER TABLE public.video_sessions ADD COLUMN IF NOT EXISTS token_session_id TEXT;
ALTER TABLE public.video_sessions ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE public.video_sessions ADD COLUMN IF NOT EXISTS last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE public.video_sessions ADD COLUMN IF NOT EXISTS ended_at TIMESTAMPTZ;
ALTER TABLE public.video_sessions ADD COLUMN IF NOT EXISTS end_reason TEXT; -- ended_by_new_stream | revoked_access | limit | timeout | user_closed | flagged
ALTER TABLE public.video_sessions ADD COLUMN IF NOT EXISTS ip_hash TEXT;
ALTER TABLE public.video_sessions ADD COLUMN IF NOT EXISTS position_seconds INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_video_sessions_user_active ON public.video_sessions(user_id, is_active);
CREATE INDEX IF NOT EXISTS idx_video_sessions_token ON public.video_sessions(token_session_id);
CREATE INDEX IF NOT EXISTS idx_video_sessions_heartbeat ON public.video_sessions(last_heartbeat_at);
CREATE INDEX IF NOT EXISTS idx_video_sessions_lesson ON public.video_sessions(lesson_id);

-- 1.3 Video Access Logs (Aggregated session telemetry)
ALTER TABLE public.video_access_logs ADD COLUMN IF NOT EXISTS segments_served INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.video_access_logs ADD COLUMN IF NOT EXISTS bytes_served BIGINT NOT NULL DEFAULT 0;
ALTER TABLE public.video_access_logs ADD COLUMN IF NOT EXISTS max_ahead_seconds NUMERIC DEFAULT 0;
ALTER TABLE public.video_access_logs ADD COLUMN IF NOT EXISTS flags_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.video_access_logs ADD COLUMN IF NOT EXISTS last_accessed_at TIMESTAMPTZ DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_video_access_logs_session ON public.video_access_logs(session_id);
CREATE INDEX IF NOT EXISTS idx_video_access_logs_video ON public.video_access_logs(video_id);

-- 1.4 Piracy Flags
ALTER TABLE public.piracy_flags ADD COLUMN IF NOT EXISTS session_id UUID REFERENCES public.video_sessions(id) ON DELETE SET NULL;
ALTER TABLE public.piracy_flags ADD COLUMN IF NOT EXISTS type TEXT NOT NULL DEFAULT 'other'; -- scraping | account_sharing | watermark_tampering | too_many_devices | concurrent_streams | other
ALTER TABLE public.piracy_flags ADD COLUMN IF NOT EXISTS severity TEXT NOT NULL DEFAULT 'medium'; -- low | medium | high
ALTER TABLE public.piracy_flags ADD COLUMN IF NOT EXISTS handled_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL;
ALTER TABLE public.piracy_flags ADD COLUMN IF NOT EXISTS handled_at TIMESTAMPTZ;
ALTER TABLE public.piracy_flags ADD COLUMN IF NOT EXISTS admin_notes TEXT;

CREATE INDEX IF NOT EXISTS idx_piracy_flags_status ON public.piracy_flags(status);
CREATE INDEX IF NOT EXISTS idx_piracy_flags_user ON public.piracy_flags(user_id);
CREATE INDEX IF NOT EXISTS idx_piracy_flags_type ON public.piracy_flags(type);

-- 1.5 Watermark IDs (Short tracing codes)
CREATE TABLE IF NOT EXISTS public.watermark_ids (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  session_id UUID REFERENCES public.video_sessions(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_watermark_ids_user ON public.watermark_ids(user_id);
CREATE INDEX IF NOT EXISTS idx_watermark_ids_created ON public.watermark_ids(created_at);

-- 1.6 Lesson Progress (Ensure position and watch time compatibility)
ALTER TABLE public.lesson_progress ADD COLUMN IF NOT EXISTS position_seconds INTEGER DEFAULT 0;
ALTER TABLE public.lesson_progress ADD COLUMN IF NOT EXISTS watched_seconds INTEGER DEFAULT 0;

-- 1.7 Site Settings additions
ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS watermark_enabled BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS watermark_template TEXT NOT NULL DEFAULT '{name} · {email_masked} · {id}';
ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS watermark_opacity NUMERIC NOT NULL DEFAULT 0.35;
ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS watermark_interval_seconds INTEGER NOT NULL DEFAULT 5;
ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS max_devices INTEGER NOT NULL DEFAULT 2;
ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS max_concurrent_streams INTEGER NOT NULL DEFAULT 1;
ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS scraping_speed_limit NUMERIC NOT NULL DEFAULT 4.0;
ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS sharing_thresholds JSONB NOT NULL DEFAULT '{"max_devices_24h": 3, "max_ip_regions_24h": 3}'::jsonb;
ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS auto_pause_on_flag BOOLEAN NOT NULL DEFAULT true;

-- ============================================================================
-- 2. Row Level Security Policies
-- ============================================================================

ALTER TABLE public.user_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.video_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.video_access_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.piracy_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.watermark_ids ENABLE ROW LEVEL SECURITY;

-- 2.1 user_devices
DROP POLICY IF EXISTS "Users can read own devices" ON public.user_devices;
CREATE POLICY "Users can read own devices"
  ON public.user_devices FOR SELECT
  USING (auth.uid() = user_id OR is_admin() OR is_staff_or_admin());

DROP POLICY IF EXISTS "Users can update own devices" ON public.user_devices;
CREATE POLICY "Users can update own devices"
  ON public.user_devices FOR UPDATE
  USING (auth.uid() = user_id OR is_admin());

DROP POLICY IF EXISTS "Admins can manage all devices" ON public.user_devices;
CREATE POLICY "Admins can manage all devices"
  ON public.user_devices FOR ALL
  USING (is_admin());

-- 2.2 video_sessions
DROP POLICY IF EXISTS "Users can read own video sessions" ON public.video_sessions;
CREATE POLICY "Users can read own video sessions"
  ON public.video_sessions FOR SELECT
  USING (auth.uid() = user_id OR is_admin() OR is_staff_or_admin());

DROP POLICY IF EXISTS "Admins can manage video sessions" ON public.video_sessions;
CREATE POLICY "Admins can manage video sessions"
  ON public.video_sessions FOR ALL
  USING (is_admin());

-- 2.3 video_access_logs
DROP POLICY IF EXISTS "Admins can view video access logs" ON public.video_access_logs;
CREATE POLICY "Admins can view video access logs"
  ON public.video_access_logs FOR SELECT
  USING (is_admin() OR is_staff_or_admin());

-- 2.4 piracy_flags (Admin only, students never see flags)
DROP POLICY IF EXISTS "Admins can view and manage piracy flags" ON public.piracy_flags;
CREATE POLICY "Admins can view and manage piracy flags"
  ON public.piracy_flags FOR ALL
  USING (is_admin() OR is_staff_or_admin());

-- 2.5 watermark_ids
DROP POLICY IF EXISTS "Admins can view watermark ids" ON public.watermark_ids;
CREATE POLICY "Admins can view watermark ids"
  ON public.watermark_ids FOR SELECT
  USING (is_admin() OR is_staff_or_admin());

-- ============================================================================
-- 3. Student Playback & Device Functions (SECURITY DEFINER)
-- ============================================================================

-- 3.1 Register Device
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
  v_max_devices INT;
  v_active_devices INT;
  v_existing_id UUID;
  v_revoked_at TIMESTAMPTZ;
  v_result_id UUID;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_device_hash IS NULL OR trim(p_device_hash) = '' THEN
    RAISE EXCEPTION 'Device hash is required' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(max_devices, 2) INTO v_max_devices FROM site_settings WHERE id = true;
  IF v_max_devices IS NULL THEN
    v_max_devices := 2;
  END IF;

  -- Check if this device is already registered for this user
  SELECT id, revoked_at INTO v_existing_id, v_revoked_at
  FROM user_devices
  WHERE user_id = v_user_id AND device_hash = p_device_hash;

  IF v_existing_id IS NOT NULL AND v_revoked_at IS NULL THEN
    -- Already active, update last seen
    UPDATE user_devices
    SET last_seen_at = NOW(),
        label = COALESCE(NULLIF(trim(p_label), ''), label),
        user_agent_summary = COALESCE(p_user_agent_summary, user_agent_summary)
    WHERE id = v_existing_id;

    RETURN jsonb_build_object('ok', true, 'device_id', v_existing_id, 'is_new', false);
  END IF;

  -- Count current active devices
  SELECT COUNT(*) INTO v_active_devices
  FROM user_devices
  WHERE user_id = v_user_id AND revoked_at IS NULL;

  IF v_active_devices >= v_max_devices THEN
    -- Record low severity flag for too many devices
    INSERT INTO piracy_flags (
      user_id,
      type,
      severity,
      reason,
      evidence,
      status
    ) VALUES (
      v_user_id,
      'too_many_devices',
      'low',
      'Attempted playback on device exceeding account limit (' || v_max_devices || ')',
      jsonb_build_object(
        'device_hash', p_device_hash,
        'label', p_label,
        'user_agent', p_user_agent_summary,
        'active_devices_count', v_active_devices,
        'max_devices', v_max_devices
      ),
      'open'
    );

    RETURN jsonb_build_object(
      'ok', false,
      'error', 'device_limit_reached',
      'message', 'Your account is already used on ' || v_max_devices || ' devices. Remove one in Profile, Devices to watch here.',
      'max_devices', v_max_devices
    );
  END IF;

  -- If it was revoked previously, un-revoke it; otherwise insert
  IF v_existing_id IS NOT NULL THEN
    UPDATE user_devices
    SET revoked_at = NULL,
        last_seen_at = NOW(),
        label = COALESCE(NULLIF(trim(p_label), ''), label),
        user_agent_summary = COALESCE(p_user_agent_summary, user_agent_summary)
    WHERE id = v_existing_id
    RETURNING id INTO v_result_id;
  ELSE
    INSERT INTO user_devices (
      user_id,
      device_hash,
      label,
      user_agent_summary,
      first_seen_at,
      last_seen_at
    ) VALUES (
      v_user_id,
      p_device_hash,
      COALESCE(NULLIF(trim(p_label), ''), 'Web Browser'),
      p_user_agent_summary,
      NOW(),
      NOW()
    )
    RETURNING id INTO v_result_id;
  END IF;

  RETURN jsonb_build_object('ok', true, 'device_id', v_result_id, 'is_new', true);
END;
$$;

GRANT EXECUTE ON FUNCTION register_device(TEXT, TEXT, TEXT) TO authenticated, service_role;

-- 3.2 List My Devices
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
  v_max_devices INT;
  v_removals_used INT;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(max_devices, 2) INTO v_max_devices FROM site_settings WHERE id = true;

  -- Count removals in past 7 days
  SELECT COUNT(*) INTO v_removals_used
  FROM user_devices
  WHERE user_id = v_user_id AND revoked_at >= NOW() - INTERVAL '7 days';

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', d.id,
        'label', d.label,
        'user_agent_summary', d.user_agent_summary,
        'first_seen_at', d.first_seen_at,
        'last_seen_at', d.last_seen_at,
        'is_active', d.revoked_at IS NULL
      )
      ORDER BY d.last_seen_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_devices
  FROM user_devices d
  WHERE d.user_id = v_user_id AND d.revoked_at IS NULL;

  RETURN jsonb_build_object(
    'devices', v_devices,
    'max_devices', COALESCE(v_max_devices, 2),
    'removals_used_7d', v_removals_used,
    'removals_limit_7d', 2
  );
END;
$$;

GRANT EXECUTE ON FUNCTION list_my_devices() TO authenticated, service_role;

-- 3.3 Remove My Device (Rate limited: at most 2 removals per 7 days)
DROP FUNCTION IF EXISTS remove_my_device(UUID);
CREATE OR REPLACE FUNCTION remove_my_device(p_device_id UUID)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_removals_used INT;
  v_device_label TEXT;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT label INTO v_device_label
  FROM user_devices
  WHERE id = p_device_id AND user_id = v_user_id AND revoked_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Device not found or already removed' USING ERRCODE = 'P0002';
  END IF;

  -- Rate limit check: at most 2 removals per 7 days
  SELECT COUNT(*) INTO v_removals_used
  FROM user_devices
  WHERE user_id = v_user_id AND revoked_at >= NOW() - INTERVAL '7 days';

  IF v_removals_used >= 2 THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'removal_limit_reached',
      'message', 'You can remove at most 2 devices per 7 days for security reasons.'
    );
  END IF;

  -- Revoke device
  UPDATE user_devices
  SET revoked_at = NOW()
  WHERE id = p_device_id AND user_id = v_user_id;

  -- End active video sessions on this device
  UPDATE video_sessions
  SET is_active = false,
      ended_at = NOW(),
      end_reason = 'revoked_access'
  WHERE user_id = v_user_id AND (device_id = p_device_id::text OR token_session_id = p_device_id::text) AND is_active = true;

  RETURN jsonb_build_object('ok', true, 'device_id', p_device_id);
END;
$$;

GRANT EXECUTE ON FUNCTION remove_my_device(UUID) TO authenticated, service_role;

-- 3.4 Get Lesson Playback Access
DROP FUNCTION IF EXISTS get_lesson_playback_access(UUID);
CREATE OR REPLACE FUNCTION get_lesson_playback_access(p_lesson_id UUID)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_lesson RECORD;
  v_program RECORD;
  v_enrollment RECORD;
  v_video_id UUID;
  v_video_status TEXT;
  v_unlock_at TIMESTAMPTZ;
  v_is_blocked BOOLEAN;
  v_has_playback_suspension BOOLEAN;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'unauthenticated');
  END IF;

  -- Check user status
  SELECT is_blocked INTO v_is_blocked FROM profiles WHERE id = v_user_id;
  IF v_is_blocked IS TRUE THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'blocked');
  END IF;

  -- Check if user has active playback suspension flag
  SELECT EXISTS (
    SELECT 1 FROM piracy_flags
    WHERE user_id = v_user_id
      AND status = 'actioned'
      AND admin_notes ILIKE '%suspend%'
  ) INTO v_has_playback_suspension;

  IF v_has_playback_suspension IS TRUE THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'blocked');
  END IF;

  -- Fetch lesson details
  SELECT
    l.id,
    l.program_id,
    l.title,
    l.is_free_preview,
    l.is_published,
    l.release_mode,
    l.release_at,
    l.release_offset_days,
    lm.video_id
  INTO v_lesson
  FROM lessons l
  LEFT JOIN lesson_media lm ON lm.lesson_id = l.id
  WHERE l.id = p_lesson_id;

  IF v_lesson.id IS NULL THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'lesson_not_found');
  END IF;

  -- Admin & Staff bypass enrollment checks
  IF is_staff_or_admin() THEN
    IF v_lesson.video_id IS NULL THEN
      RETURN jsonb_build_object('allowed', false, 'reason', 'video_not_ready');
    END IF;
    RETURN jsonb_build_object('allowed', true, 'role', 'admin', 'video_id', v_lesson.video_id);
  END IF;

  -- Video readiness check
  IF v_lesson.video_id IS NULL THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'video_not_ready');
  END IF;

  SELECT status INTO v_video_status FROM videos WHERE id = v_lesson.video_id;
  IF v_video_status IS NULL OR v_video_status != 'ready' THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'video_not_ready');
  END IF;

  -- Free preview check (allows any logged-in user if published)
  IF v_lesson.is_free_preview IS TRUE AND v_lesson.is_published IS TRUE THEN
    RETURN jsonb_build_object(
      'allowed', true,
      'is_preview', true,
      'video_id', v_lesson.video_id
    );
  END IF;

  -- Must be published
  IF v_lesson.is_published IS FALSE THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'not_published');
  END IF;

  -- Check enrollment
  SELECT id, status, enrolled_at, access_until
  INTO v_enrollment
  FROM enrollments
  WHERE user_id = v_user_id AND program_id = v_lesson.program_id;

  IF v_enrollment.id IS NULL OR v_enrollment.status != 'active' THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'not_enrolled');
  END IF;

  -- Check enrollment expiry
  IF v_enrollment.access_until IS NOT NULL AND v_enrollment.access_until < NOW() THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'access_expired');
  END IF;

  -- Check drip schedule
  IF v_lesson.release_mode = 'fixed_date' AND v_lesson.release_at IS NOT NULL AND v_lesson.release_at > NOW() THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'reason', 'not_released',
      'unlocks_at', v_lesson.release_at
    );
  END IF;

  IF v_lesson.release_mode = 'days_after_enrolment' AND COALESCE(v_lesson.release_offset_days, 0) > 0 THEN
    v_unlock_at := v_enrollment.enrolled_at + (v_lesson.release_offset_days || ' days')::interval;
    IF v_unlock_at > NOW() THEN
      RETURN jsonb_build_object(
        'allowed', false,
        'reason', 'not_released',
        'unlocks_at', v_unlock_at
      );
    END IF;
  END IF;

  -- All checks passed
  RETURN jsonb_build_object(
    'allowed', true,
    'is_preview', false,
    'video_id', v_lesson.video_id
  );
END;
$$;

GRANT EXECUTE ON FUNCTION get_lesson_playback_access(UUID) TO authenticated, service_role;

-- ============================================================================
-- 4. Session Heartbeat & Lifecycle Functions
-- ============================================================================

-- 4.1 Record Video Heartbeat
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
  v_lesson_id UUID;
  v_video_duration INT;
  v_access JSONB;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('stop', true, 'reason', 'unauthenticated');
  END IF;

  SELECT id, user_id, video_id, lesson_id, is_active, end_reason
  INTO v_session
  FROM video_sessions
  WHERE id = p_session_id;

  IF v_session.id IS NULL THEN
    RETURN jsonb_build_object('stop', true, 'reason', 'session_not_found');
  END IF;

  IF v_session.user_id != v_user_id THEN
    RETURN jsonb_build_object('stop', true, 'reason', 'unauthorized');
  END IF;

  IF v_session.is_active IS FALSE THEN
    RETURN jsonb_build_object('stop', true, 'reason', COALESCE(v_session.end_reason, 'ended_by_new_stream'));
  END IF;

  -- Re-validate access
  IF v_session.lesson_id IS NOT NULL THEN
    v_access := get_lesson_playback_access(v_session.lesson_id);
    IF (v_access->>'allowed')::boolean IS FALSE THEN
      UPDATE video_sessions
      SET is_active = false,
          ended_at = NOW(),
          end_reason = 'revoked_access'
      WHERE id = p_session_id;

      RETURN jsonb_build_object('stop', true, 'reason', 'revoked_access');
    END IF;
  END IF;

  -- Update session heartbeat & position
  UPDATE video_sessions
  SET last_heartbeat_at = NOW(),
      position_seconds = GREATEST(COALESCE(p_position_seconds, 0), position_seconds)
  WHERE id = p_session_id;

  -- Update lesson progress
  IF v_session.lesson_id IS NOT NULL THEN
    SELECT duration_seconds INTO v_video_duration FROM videos WHERE id = v_session.video_id;

    INSERT INTO lesson_progress (
      user_id,
      lesson_id,
      position_seconds,
      last_position_seconds,
      watched_seconds,
      watch_time_seconds,
      completed,
      completed_at,
      updated_at
    ) VALUES (
      v_user_id,
      v_session.lesson_id,
      p_position_seconds,
      p_position_seconds,
      p_watched_seconds,
      p_watched_seconds,
      CASE WHEN v_video_duration > 0 AND p_position_seconds >= (v_video_duration * 0.90) THEN true ELSE false END,
      CASE WHEN v_video_duration > 0 AND p_position_seconds >= (v_video_duration * 0.90) THEN NOW() ELSE NULL END,
      NOW()
    )
    ON CONFLICT (user_id, lesson_id) DO UPDATE SET
      position_seconds = EXCLUDED.position_seconds,
      last_position_seconds = EXCLUDED.position_seconds,
      watched_seconds = lesson_progress.watched_seconds + EXCLUDED.watched_seconds,
      watch_time_seconds = lesson_progress.watch_time_seconds + EXCLUDED.watched_seconds,
      completed = CASE
        WHEN lesson_progress.completed IS TRUE THEN true
        WHEN v_video_duration > 0 AND EXCLUDED.position_seconds >= (v_video_duration * 0.90) THEN true
        ELSE false
      END,
      completed_at = CASE
        WHEN lesson_progress.completed_at IS NOT NULL THEN lesson_progress.completed_at
        WHEN v_video_duration > 0 AND EXCLUDED.position_seconds >= (v_video_duration * 0.90) THEN NOW()
        ELSE NULL
      END,
      updated_at = NOW();
  END IF;

  RETURN jsonb_build_object('stop', false, 'ok', true);
END;
$$;

GRANT EXECUTE ON FUNCTION record_video_heartbeat(UUID, INTEGER, INTEGER) TO authenticated, service_role;

-- 4.2 End Video Session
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
BEGIN
  SELECT id, user_id, lesson_id, video_id INTO v_session
  FROM video_sessions
  WHERE id = p_session_id;

  IF v_session.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_not_found');
  END IF;

  IF v_user_id IS NOT NULL AND v_session.user_id != v_user_id AND NOT is_admin() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unauthorized');
  END IF;

  UPDATE video_sessions
  SET is_active = false,
      ended_at = NOW(),
      end_reason = COALESCE(p_end_reason, 'user_closed'),
      position_seconds = COALESCE(p_position_seconds, position_seconds)
  WHERE id = p_session_id;

  IF p_position_seconds IS NOT NULL AND v_session.lesson_id IS NOT NULL THEN
    UPDATE lesson_progress
    SET position_seconds = p_position_seconds,
        last_position_seconds = p_position_seconds,
        updated_at = NOW()
    WHERE user_id = v_session.user_id AND lesson_id = v_session.lesson_id;
  END IF;

  RETURN jsonb_build_object('ok', true, 'session_id', p_session_id);
END;
$$;

GRANT EXECUTE ON FUNCTION end_video_session(UUID, TEXT, INTEGER) TO authenticated, service_role;

-- 4.3 Report Piracy Flag (Authenticated client or service role)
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
  v_auto_pause BOOLEAN;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unauthenticated');
  END IF;

  SELECT COALESCE(auto_pause_on_flag, true) INTO v_auto_pause FROM site_settings WHERE id = true;

  INSERT INTO piracy_flags (
    user_id,
    video_id,
    session_id,
    type,
    severity,
    reason,
    evidence,
    status
  ) VALUES (
    v_user_id,
    p_video_id,
    p_session_id,
    COALESCE(p_type, 'other'),
    COALESCE(p_severity, 'medium'),
    'Client security reported ' || COALESCE(p_type, 'incident'),
    COALESCE(p_evidence, '{}'::jsonb),
    'open'
  )
  RETURNING id INTO v_flag_id;

  -- If auto-pause enabled and high severity, pause stream
  IF v_auto_pause IS TRUE AND p_severity = 'high' AND p_session_id IS NOT NULL THEN
    UPDATE video_sessions
    SET is_active = false,
        ended_at = NOW(),
        end_reason = 'flagged'
    WHERE id = p_session_id;
  END IF;

  RETURN jsonb_build_object('ok', true, 'flag_id', v_flag_id);
END;
$$;

GRANT EXECUTE ON FUNCTION report_piracy_flag(TEXT, TEXT, JSONB, UUID, UUID) TO authenticated, service_role;

-- ============================================================================
-- 5. Admin Anti-Piracy Functions (SECURITY DEFINER)
-- ============================================================================

-- 5.1 Admin List Piracy Flags
DROP FUNCTION IF EXISTS admin_list_piracy_flags(TEXT, TEXT, TEXT, TEXT, INT, INT);
CREATE OR REPLACE FUNCTION admin_list_piracy_flags(
  p_status TEXT DEFAULT NULL,
  p_severity TEXT DEFAULT NULL,
  p_type TEXT DEFAULT NULL,
  p_search TEXT DEFAULT NULL,
  p_limit INT DEFAULT 50,
  p_offset INT DEFAULT 0
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_total_count BIGINT;
  v_flags JSONB;
BEGIN
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'ACCESS_DENIED: Admin or staff role required' USING ERRCODE = '42501';
  END IF;

  SELECT COUNT(*)
  INTO v_total_count
  FROM piracy_flags f
  LEFT JOIN profiles p ON p.id = f.user_id
  WHERE (p_status IS NULL OR p_status = '' OR f.status = p_status)
    AND (p_severity IS NULL OR p_severity = '' OR f.severity = p_severity)
    AND (p_type IS NULL OR p_type = '' OR f.type = p_type)
    AND (
      p_search IS NULL OR p_search = '' OR
      p.full_name ILIKE '%' || p_search || '%' OR
      p.email::text ILIKE '%' || p_search || '%'
    );

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', f.id,
        'user_id', f.user_id,
        'student_name', p.full_name,
        'student_email', p.email::text,
        'video_id', f.video_id,
        'video_title', v.original_filename,
        'session_id', f.session_id,
        'type', f.type,
        'severity', f.severity,
        'reason', f.reason,
        'evidence', f.evidence,
        'status', f.status,
        'created_at', f.created_at,
        'handled_by', f.handled_by,
        'handled_at', f.handled_at,
        'admin_notes', f.admin_notes
      )
      ORDER BY f.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_flags
  FROM (
    SELECT f.*
    FROM piracy_flags f
    LEFT JOIN profiles p ON p.id = f.user_id
    WHERE (p_status IS NULL OR p_status = '' OR f.status = p_status)
      AND (p_severity IS NULL OR p_severity = '' OR f.severity = p_severity)
      AND (p_type IS NULL OR p_type = '' OR f.type = p_type)
      AND (
        p_search IS NULL OR p_search = '' OR
        p.full_name ILIKE '%' || p_search || '%' OR
        p.email::text ILIKE '%' || p_search || '%'
      )
    ORDER BY f.created_at DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100)
    OFFSET GREATEST(COALESCE(p_offset, 0), 0)
  ) f
  LEFT JOIN profiles p ON p.id = f.user_id
  LEFT JOIN videos v ON v.id = f.video_id;

  RETURN jsonb_build_object(
    'total_count', v_total_count,
    'flags', v_flags
  );
END;
$$;

GRANT EXECUTE ON FUNCTION admin_list_piracy_flags(TEXT, TEXT, TEXT, TEXT, INT, INT) TO authenticated, service_role;

-- 5.2 Admin Resolve Piracy Flag
DROP FUNCTION IF EXISTS admin_resolve_flag(UUID, TEXT, TEXT);
CREATE OR REPLACE FUNCTION admin_resolve_flag(
  p_flag_id UUID,
  p_action TEXT,
  p_note TEXT DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_flag RECORD;
  v_student_name TEXT;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'ACCESS_DENIED: Admin role required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_flag FROM piracy_flags WHERE id = p_flag_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Piracy flag not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(full_name, email::text, 'Student') INTO v_student_name FROM profiles WHERE id = v_flag.user_id;

  IF p_action = 'warn' THEN
    -- Insert warning notification
    INSERT INTO notifications (
      user_id,
      title,
      body,
      type
    ) VALUES (
      v_flag.user_id,
      'Security Notice: Account Activity Warning',
      COALESCE(p_note, 'We detected unusual playback activity or device sharing on your account. Please ensure you are not using recording tools or sharing your login.'),
      'warning'
    );

    UPDATE piracy_flags
    SET status = 'warned',
        handled_by = v_caller_id,
        handled_at = NOW(),
        admin_notes = p_note
    WHERE id = p_flag_id;

  ELSIF p_action = 'suspend_playback' THEN
    -- Mark active sessions ended
    UPDATE video_sessions
    SET is_active = false,
        ended_at = NOW(),
        end_reason = 'flagged'
    WHERE user_id = v_flag.user_id AND is_active = true;

    UPDATE piracy_flags
    SET status = 'actioned',
        handled_by = v_caller_id,
        handled_at = NOW(),
        admin_notes = COALESCE(p_note, 'Playback suspended')
    WHERE id = p_flag_id;

  ELSIF p_action = 'revoke_access' THEN
    -- Revoke user enrollments
    UPDATE enrollments
    SET status = 'revoked',
        updated_at = NOW()
    WHERE user_id = v_flag.user_id AND status = 'active';

    -- End active sessions
    UPDATE video_sessions
    SET is_active = false,
        ended_at = NOW(),
        end_reason = 'revoked_access'
    WHERE user_id = v_flag.user_id AND is_active = true;

    UPDATE piracy_flags
    SET status = 'actioned',
        handled_by = v_caller_id,
        handled_at = NOW(),
        admin_notes = COALESCE(p_note, 'Enrollments revoked')
    WHERE id = p_flag_id;

  ELSIF p_action = 'dismiss' THEN
    UPDATE piracy_flags
    SET status = 'dismissed',
        handled_by = v_caller_id,
        handled_at = NOW(),
        admin_notes = p_note
    WHERE id = p_flag_id;
  ELSE
    RAISE EXCEPTION 'Invalid resolution action: %', p_action USING ERRCODE = '22023';
  END IF;

  PERFORM write_audit(
    actor => v_caller_id,
    action => 'piracy_flag.resolve',
    entity => 'piracy_flags',
    entity_id => p_flag_id::text,
    entity_name => 'Flag on ' || v_student_name || ' (' || v_flag.type || ')',
    diff => jsonb_build_object(
      'action', p_action,
      'note', p_note,
      'previous_status', v_flag.status
    )
  );

  RETURN jsonb_build_object('ok', true, 'flag_id', p_flag_id, 'action', p_action);
END;
$$;

GRANT EXECUTE ON FUNCTION admin_resolve_flag(UUID, TEXT, TEXT) TO authenticated, service_role;

-- 5.3 Admin Force Signout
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

  SELECT COALESCE(full_name, email::text, 'Student') INTO v_student_name FROM profiles WHERE id = p_user_id;

  -- Terminate all active video sessions
  UPDATE video_sessions
  SET is_active = false,
      ended_at = NOW(),
      end_reason = 'revoked_access'
  WHERE user_id = p_user_id AND is_active = true;

  -- Revoke all registered devices
  UPDATE user_devices
  SET revoked_at = NOW()
  WHERE user_id = p_user_id AND revoked_at IS NULL;

  -- Delete auth refresh tokens for this user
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

-- 5.4 Admin Trace Watermark
DROP FUNCTION IF EXISTS admin_trace_watermark(TEXT);
CREATE OR REPLACE FUNCTION admin_trace_watermark(p_code TEXT)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_clean_code TEXT;
  v_watermark RECORD;
  v_session RECORD;
  v_student RECORD;
BEGIN
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'ACCESS_DENIED: Admin or staff role required' USING ERRCODE = '42501';
  END IF;

  v_clean_code := trim(p_code);

  -- First check watermark_ids table
  SELECT w.id, w.user_id, w.session_id, w.created_at
  INTO v_watermark
  FROM watermark_ids w
  WHERE w.id = v_clean_code OR v_clean_code ILIKE '%' || w.id || '%';

  IF v_watermark.id IS NOT NULL THEN
    SELECT p.id, p.full_name, p.email::text, p.phone, p.created_at as student_since
    INTO v_student
    FROM profiles p
    WHERE p.id = v_watermark.user_id;

    SELECT s.id, s.video_id, s.lesson_id, s.started_at, s.ip_hash, s.ip_address, s.ended_at, s.end_reason
    INTO v_session
    FROM video_sessions s
    WHERE s.id = v_watermark.session_id;

    RETURN jsonb_build_object(
      'found', true,
      'code', v_watermark.id,
      'created_at', v_watermark.created_at,
      'user', jsonb_build_object(
        'id', v_student.id,
        'full_name', v_student.full_name,
        'email', v_student.email,
        'phone', v_student.phone,
        'student_since', v_student.student_since
      ),
      'session', jsonb_build_object(
        'id', v_session.id,
        'video_id', v_session.video_id,
        'lesson_id', v_session.lesson_id,
        'started_at', v_session.started_at,
        'ip_hash', v_session.ip_hash,
        'ended_at', v_session.ended_at,
        'end_reason', v_session.end_reason
      )
    );
  END IF;

  -- Fallback check video_sessions.watermark_id
  SELECT s.id, s.user_id, s.video_id, s.lesson_id, s.started_at, s.ip_hash, s.ip_address, s.ended_at, s.end_reason
  INTO v_session
  FROM video_sessions s
  WHERE s.watermark_id = v_clean_code OR v_clean_code ILIKE '%' || s.watermark_id || '%';

  IF v_session.id IS NOT NULL THEN
    SELECT p.id, p.full_name, p.email::text, p.phone, p.created_at as student_since
    INTO v_student
    FROM profiles p
    WHERE p.id = v_session.user_id;

    RETURN jsonb_build_object(
      'found', true,
      'code', v_clean_code,
      'created_at', v_session.started_at,
      'user', jsonb_build_object(
        'id', v_student.id,
        'full_name', v_student.full_name,
        'email', v_student.email,
        'phone', v_student.phone,
        'student_since', v_student.student_since
      ),
      'session', jsonb_build_object(
        'id', v_session.id,
        'video_id', v_session.video_id,
        'lesson_id', v_session.lesson_id,
        'started_at', v_session.started_at,
        'ip_hash', v_session.ip_hash,
        'ended_at', v_session.ended_at,
        'end_reason', v_session.end_reason
      )
    );
  END IF;

  RETURN jsonb_build_object('found', false, 'code', v_clean_code);
END;
$$;

GRANT EXECUTE ON FUNCTION admin_trace_watermark(TEXT) TO authenticated, service_role;

-- 5.5 Admin List User Devices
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
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'ACCESS_DENIED: Admin or staff role required' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', d.id,
        'label', d.label,
        'device_hash', d.device_hash,
        'user_agent_summary', d.user_agent_summary,
        'first_seen_at', d.first_seen_at,
        'last_seen_at', d.last_seen_at,
        'revoked_at', d.revoked_at,
        'is_active', d.revoked_at IS NULL
      )
      ORDER BY d.last_seen_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_devices
  FROM user_devices d
  WHERE d.user_id = p_user_id;

  RETURN jsonb_build_object('devices', v_devices);
END;
$$;

GRANT EXECUTE ON FUNCTION admin_list_user_devices(UUID) TO authenticated, service_role;

-- 5.6 Admin Remove Device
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

  SELECT d.*, p.full_name, p.email::text as email
  INTO v_device
  FROM user_devices d
  LEFT JOIN profiles p ON p.id = d.user_id
  WHERE d.id = p_device_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Device not found' USING ERRCODE = 'P0002';
  END IF;

  UPDATE user_devices
  SET revoked_at = NOW()
  WHERE id = p_device_id;

  -- Terminate any active sessions on this device
  UPDATE video_sessions
  SET is_active = false,
      ended_at = NOW(),
      end_reason = 'revoked_access'
  WHERE user_id = v_device.user_id AND (device_id = p_device_id::text OR token_session_id = p_device_id::text) AND is_active = true;

  PERFORM write_audit(
    actor => v_caller_id,
    action => 'device.revoke',
    entity => 'user_devices',
    entity_id => p_device_id::text,
    entity_name => COALESCE(v_device.full_name, v_device.email, 'Student') || ' (' || v_device.label || ')',
    diff => jsonb_build_object('user_id', v_device.user_id, 'device_label', v_device.label)
  );

  RETURN jsonb_build_object('ok', true, 'device_id', p_device_id);
END;
$$;

GRANT EXECUTE ON FUNCTION admin_remove_device(UUID) TO authenticated, service_role;

-- 5.7 Admin Video Analytics
DROP FUNCTION IF EXISTS admin_video_analytics(UUID);
CREATE OR REPLACE FUNCTION admin_video_analytics(p_video_id UUID)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_video RECORD;
  v_total_views BIGINT;
  v_unique_viewers BIGINT;
  v_total_watch_seconds BIGINT;
  v_completions BIGINT;
  v_average_watch_seconds NUMERIC;
  v_dropoff JSONB;
BEGIN
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'ACCESS_DENIED: Admin or staff role required' USING ERRCODE = '42501';
  END IF;

  SELECT id, duration_seconds, original_filename
  INTO v_video
  FROM videos
  WHERE id = p_video_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Video not found' USING ERRCODE = 'P0002';
  END IF;

  -- Views & Unique Viewers from sessions
  SELECT COUNT(*), COUNT(DISTINCT user_id), COALESCE(SUM(position_seconds), 0)
  INTO v_total_views, v_unique_viewers, v_total_watch_seconds
  FROM video_sessions
  WHERE video_id = p_video_id;

  -- Completions from lesson_progress
  SELECT COUNT(*)
  INTO v_completions
  FROM lesson_progress lp
  JOIN lesson_media lm ON lm.lesson_id = lp.lesson_id
  WHERE lm.video_id = p_video_id AND lp.completed = true;

  IF v_total_views > 0 THEN
    v_average_watch_seconds := round(v_total_watch_seconds::numeric / v_total_views, 1);
  ELSE
    v_average_watch_seconds := 0;
  END IF;

  -- 10-interval dropoff distribution
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'interval_pct', b.bucket * 10,
        'viewer_count', COALESCE(c.cnt, 0)
      )
      ORDER BY b.bucket
    ),
    '[]'::jsonb
  )
  INTO v_dropoff
  FROM generate_series(1, 10) AS b(bucket)
  LEFT JOIN (
    SELECT
      LEAST(10, GREATEST(1, ceil((position_seconds::numeric / NULLIF(v_video.duration_seconds, 0)) * 10)))::int AS bucket,
      count(*) AS cnt
    FROM video_sessions
    WHERE video_id = p_video_id AND position_seconds > 0 AND v_video.duration_seconds > 0
    GROUP BY 1
  ) c ON c.bucket = b.bucket;

  RETURN jsonb_build_object(
    'video_id', p_video_id,
    'filename', v_video.original_filename,
    'duration_seconds', v_video.duration_seconds,
    'total_views', v_total_views,
    'unique_viewers', v_unique_viewers,
    'total_watch_seconds', v_total_watch_seconds,
    'average_watch_seconds', v_average_watch_seconds,
    'completions', v_completions,
    'completion_rate_percent', CASE WHEN v_total_views > 0 THEN round((v_completions::numeric / v_total_views) * 100, 1) ELSE 0 END,
    'dropoff_curve', v_dropoff
  );
END;
$$;

GRANT EXECUTE ON FUNCTION admin_video_analytics(UUID) TO authenticated, service_role;
