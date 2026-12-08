-- Migration: 20261208000001_email_auth_and_team_upgrade.sql
-- Description: Add password lifecycle columns on public.profiles, enforce mandatory
--              first-login password change at SQL/RLS/RPC level, automatically clear
--              must_change_password when auth.users.encrypted_password changes, and
--              surface clear ACCOUNT_SUSPENDED / PASSWORD_CHANGE_REQUIRED errors
--              in session/link publishing RPCs.

-- ============================================================================
-- 1. Schema additions on public.profiles
-- ============================================================================
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS temp_password_issued_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS invited_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_profiles_must_change_password
  ON public.profiles (id)
  WHERE must_change_password = true;

-- ============================================================================
-- 2. Enforce active, non-blocked, password-compliant staff/admin status
-- ============================================================================
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
SECURITY DEFINER
SET search_path = public
LANGUAGE sql
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid()
      AND role = 'admin'
      AND is_blocked = false
      AND must_change_password = false
  );
$$;

CREATE OR REPLACE FUNCTION public.is_staff_or_admin()
RETURNS BOOLEAN
SECURITY DEFINER
SET search_path = public
LANGUAGE sql
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid()
      AND role IN ('admin', 'staff')
      AND is_blocked = false
      AND must_change_password = false
  );
$$;

CREATE OR REPLACE FUNCTION public.assert_active_staff_or_admin(
  p_action_label TEXT DEFAULT 'perform administrative actions'
)
RETURNS VOID
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_role user_role;
  v_is_blocked BOOLEAN;
  v_must_change_password BOOLEAN;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required to %', p_action_label
      USING ERRCODE = '42501';
  END IF;

  SELECT role, is_blocked, must_change_password
  INTO v_role, v_is_blocked, v_must_change_password
  FROM public.profiles
  WHERE id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unauthorized: Account profile not found'
      USING ERRCODE = '42501';
  END IF;

  IF v_is_blocked THEN
    RAISE EXCEPTION 'ACCOUNT_SUSPENDED: Your studio account has been suspended or revoked. Sign out and contact an administrator.'
      USING ERRCODE = '42501';
  END IF;

  IF v_must_change_password THEN
    RAISE EXCEPTION 'PASSWORD_CHANGE_REQUIRED: You must set a new password before you can %.', p_action_label
      USING ERRCODE = '42501';
  END IF;

  IF v_role NOT IN ('admin', 'staff') THEN
    RAISE EXCEPTION 'Unauthorized: Only staff or administrators can %', p_action_label
      USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.assert_active_staff_or_admin(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assert_active_staff_or_admin(TEXT) TO authenticated, service_role;

-- ============================================================================
-- 3. Protect password lifecycle columns & sync auth.users password changes
-- ============================================================================
CREATE OR REPLACE FUNCTION public.protect_profile_fields()
RETURNS TRIGGER
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_jwt_email TEXT := LOWER(NULLIF(TRIM(COALESCE(auth.jwt() ->> 'email', '')), ''));
BEGIN
  IF (current_setting('app.internal_auth_sync', true) = 'true' AND pg_trigger_depth() >= 2)
     OR NULLIF(auth.role(), '') IS NULL
     OR auth.role() = 'service_role'
     OR (auth.jwt() ->> 'role' = 'service_role')
     OR is_admin() THEN
    RETURN NEW;
  END IF;

  IF NEW.role IS DISTINCT FROM OLD.role THEN
    RAISE EXCEPTION 'Unauthorized: Only administrators can modify user roles' USING ERRCODE = '42501';
  END IF;

  IF NEW.is_blocked IS DISTINCT FROM OLD.is_blocked
     OR NEW.blocked_reason IS DISTINCT FROM OLD.blocked_reason
     OR NEW.blocked_at IS DISTINCT FROM OLD.blocked_at THEN
    RAISE EXCEPTION 'Unauthorized: Only administrators can modify user account status' USING ERRCODE = '42501';
  END IF;

  IF NEW.must_change_password IS DISTINCT FROM OLD.must_change_password
     OR NEW.temp_password_issued_at IS DISTINCT FROM OLD.temp_password_issued_at
     OR NEW.password_changed_at IS DISTINCT FROM OLD.password_changed_at
     OR NEW.invited_at IS DISTINCT FROM OLD.invited_at THEN
    RAISE EXCEPTION 'Unauthorized: Password lifecycle metadata cannot be modified directly' USING ERRCODE = '42501';
  END IF;

  IF NEW.email IS DISTINCT FROM OLD.email THEN
    IF v_jwt_email IS NULL OR auth.uid() IS DISTINCT FROM NEW.id OR LOWER(COALESCE(NEW.email::text, '')) IS DISTINCT FROM v_jwt_email THEN
      RAISE EXCEPTION 'Unauthorized: Profile email can only be changed via auth confirmation' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_user_password_change_to_profile()
RETURNS TRIGGER
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.encrypted_password IS DISTINCT FROM OLD.encrypted_password THEN
    PERFORM set_config('app.internal_auth_sync', 'true', true);
    BEGIN
      UPDATE public.profiles
      SET
        must_change_password = false,
        password_changed_at = NOW(),
        updated_at = NOW()
      WHERE id = NEW.id;
    EXCEPTION WHEN OTHERS THEN
      PERFORM set_config('app.internal_auth_sync', 'false', true);
      RAISE;
    END;
    PERFORM set_config('app.internal_auth_sync', 'false', true);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_user_password_change ON auth.users;
CREATE TRIGGER trg_sync_user_password_change
  AFTER UPDATE OF encrypted_password ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_user_password_change_to_profile();

-- ============================================================================
-- 4. Surface explicit suspended / forced-password errors on session & link RPCs
-- ============================================================================
CREATE OR REPLACE FUNCTION public.publish_session_link(
  p_session_id UUID,
  p_live_url TEXT,
  p_notify_enrollees BOOLEAN DEFAULT true,
  p_force_renotify BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session program_sessions%ROWTYPE;
  v_links session_links%ROWTYPE;
  v_notified_count INTEGER := 0;
  v_enrollment RECORD;
  v_dedupe_key TEXT;
  v_existing_published_at TIMESTAMPTZ;
  v_clean_url TEXT;
BEGIN
  PERFORM public.assert_active_staff_or_admin('publish session links');

  v_clean_url := trim(COALESCE(p_live_url, ''));
  IF v_clean_url = '' OR NOT (v_clean_url ~* '^https://') THEN
    RAISE EXCEPTION 'Live URL must be a valid secure URL starting with https://';
  END IF;

  SELECT * INTO v_session FROM program_sessions WHERE id = p_session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session % not found', p_session_id;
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
    v_clean_url,
    NOW(),
    auth.uid(),
    NOW()
  )
  ON CONFLICT (session_id) DO UPDATE
  SET
    live_url = EXCLUDED.live_url,
    link_published_at = NOW(),
    link_published_by = EXCLUDED.link_published_by,
    updated_at = NOW()
  RETURNING * INTO v_links;

  IF p_notify_enrollees THEN
    FOR v_enrollment IN
      SELECT e.user_id
      FROM enrollments e
      WHERE e.program_id = v_session.program_id
        AND e.status = 'active'
    LOOP
      IF p_force_renotify THEN
        v_dedupe_key := 'session_link:' || p_session_id::text || ':' || v_enrollment.user_id::text || ':' || extract(epoch from now())::int;
      ELSE
        v_dedupe_key := 'session_link:' || p_session_id::text || ':' || v_enrollment.user_id::text;
      END IF;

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
        v_clean_url,
        v_dedupe_key
      )
      ON CONFLICT (notification_dedupe_key) DO NOTHING;

      IF FOUND THEN
        v_notified_count := v_notified_count + 1;
      END IF;
    END LOOP;
  END IF;

  PERFORM public.write_audit(
    actor => auth.uid(),
    action => 'publish_session_link',
    entity => 'program_sessions',
    entity_id => p_session_id::text,
    entity_name => v_session.title,
    diff => jsonb_build_object(
      'live_url', v_clean_url,
      'notify_enrollees', p_notify_enrollees,
      'notified_count', v_notified_count,
      're_notified', (v_existing_published_at IS NOT NULL)
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'session_id', p_session_id,
    'live_url', v_links.live_url,
    'published_at', v_links.link_published_at,
    'notified_count', v_notified_count
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.save_session_with_links(
  p_session_id UUID DEFAULT NULL,
  p_program_id UUID DEFAULT NULL,
  p_title TEXT DEFAULT NULL,
  p_day_number INTEGER DEFAULT 1,
  p_scheduled_at TIMESTAMPTZ DEFAULT NULL,
  p_description TEXT DEFAULT NULL,
  p_live_platform TEXT DEFAULT 'zoom',
  p_status TEXT DEFAULT 'scheduled',
  p_task_title TEXT DEFAULT NULL,
  p_task_body TEXT DEFAULT NULL,
  p_resources JSONB DEFAULT '[]'::jsonb,
  p_live_url TEXT DEFAULT NULL,
  p_recording_url TEXT DEFAULT NULL,
  p_is_link_published BOOLEAN DEFAULT false,
  p_recording_visible BOOLEAN DEFAULT false,
  p_notify_enrollees BOOLEAN DEFAULT false,
  p_pin_until TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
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
  v_clean_live_url TEXT;
  v_clean_recording_url TEXT;
  v_platform live_platform;
  v_status session_status;
BEGIN
  PERFORM public.assert_active_staff_or_admin('save sessions');

  v_clean_live_url := NULLIF(trim(COALESCE(p_live_url, '')), '');
  v_clean_recording_url := NULLIF(trim(COALESCE(p_recording_url, '')), '');

  IF v_clean_live_url IS NOT NULL AND NOT (v_clean_live_url ~* '^https://') THEN
    RAISE EXCEPTION 'Live URL must be a valid secure URL starting with https://';
  END IF;

  IF v_clean_recording_url IS NOT NULL AND NOT (v_clean_recording_url ~* '^https://') THEN
    RAISE EXCEPTION 'Recording URL must be a valid secure URL starting with https://';
  END IF;

  v_platform := COALESCE(NULLIF(trim(COALESCE(p_live_platform, '')), ''), 'zoom')::live_platform;
  v_status := COALESCE(NULLIF(trim(COALESCE(p_status, '')), ''), 'scheduled')::session_status;

  IF p_session_id IS NOT NULL THEN
    UPDATE program_sessions
    SET
      title = COALESCE(NULLIF(trim(COALESCE(p_title, '')), ''), title),
      day_number = COALESCE(p_day_number, day_number),
      description = CASE WHEN p_description IS NOT NULL THEN NULLIF(trim(p_description), '') ELSE description END,
      scheduled_at = COALESCE(p_scheduled_at, scheduled_at),
      live_platform = CASE WHEN p_live_platform IS NOT NULL THEN v_platform ELSE live_platform END,
      status = CASE WHEN p_status IS NOT NULL THEN v_status ELSE status END,
      task_title = NULLIF(trim(COALESCE(p_task_title, '')), ''),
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
    IF p_scheduled_at IS NULL THEN
      RAISE EXCEPTION 'scheduled_at is required when creating a new session';
    END IF;

    INSERT INTO program_sessions (
      program_id,
      title,
      day_number,
      description,
      scheduled_at,
      live_platform,
      status,
      task_title,
      task_body,
      resources
    )
    VALUES (
      p_program_id,
      COALESCE(NULLIF(trim(COALESCE(p_title, '')), ''), 'Session Day ' || COALESCE(p_day_number, 1)),
      COALESCE(p_day_number, 1),
      NULLIF(trim(COALESCE(p_description, '')), ''),
      p_scheduled_at,
      v_platform,
      v_status,
      NULLIF(trim(COALESCE(p_task_title, '')), ''),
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

  IF p_is_link_published AND v_clean_live_url IS NOT NULL THEN
    IF v_published_at IS NULL OR (v_prev_live_url IS DISTINCT FROM v_clean_live_url) THEN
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
    v_clean_live_url,
    v_clean_recording_url,
    v_published_at,
    v_published_by,
    COALESCE(p_recording_visible, false)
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

  IF p_notify_enrollees AND p_is_link_published AND v_clean_live_url IS NOT NULL THEN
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
        v_clean_live_url,
        v_dedupe_key
      )
      ON CONFLICT (notification_dedupe_key) DO NOTHING;

      IF FOUND THEN
        v_notified_count := v_notified_count + 1;
      END IF;
    END LOOP;
  END IF;

  PERFORM public.write_audit(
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
