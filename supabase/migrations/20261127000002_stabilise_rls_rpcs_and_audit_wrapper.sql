-- ============================================================================
-- Migration: Stabilise RLS, Session RPCs, Payment Interest, and Audit Wrapper
-- Date: 2026-11-27
-- Fixes:
--   1. Add SECURITY DEFINER log_admin_audit(...) wrapper RPC (admin/staff or
--      service_role only) and revoke direct EXECUTE on write_audit(...) from
--      PUBLIC / anon / authenticated so clients cannot spoof audit entries.
--   2. Remove remaining direct INSERT INTO audit_log statements and duplicate
--      broken overloads in save_session_with_links, publish_session_link,
--      admin_save_bundle(jsonb), and generate_challenge_schedule.
--   3. Fix payment_interest DEFAULT auth.uid(), INSERT policy, and upgrade
--      register_payment_interest(UUID, TEXT, TEXT DEFAULT NULL) so anon and
--      authenticated lead inserts/upserts work safely without loosening SELECT.
--   4. Restore lost security/business guards in get_session_link and
--      get_session_recording (access_until expiry, link_published_at,
--      join window from site_settings, recording_visible, and remove broken
--      non-existent session_links.recording_added_at reference [42703]).
-- ============================================================================

-- ============================================================================
-- 1. SECURITY DEFINER Audit Wrapper RPC & Lock Down Raw write_audit
-- ============================================================================

DROP FUNCTION IF EXISTS public.log_admin_audit(TEXT, TEXT, TEXT, TEXT, JSONB, UUID);

CREATE FUNCTION public.log_admin_audit(
  p_action TEXT,
  p_entity TEXT,
  p_entity_id TEXT,
  p_entity_name TEXT DEFAULT NULL,
  p_diff JSONB DEFAULT '{}'::jsonb,
  p_actor_id UUID DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role_claim TEXT;
  v_actor UUID;
BEGIN
  v_role_claim := COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  );

  -- Never use current_user inside SECURITY DEFINER (it is always the owner 'postgres').
  -- Allow service_role JWT or privileged local superuser without an impersonated JWT.
  IF v_role_claim = 'service_role'
     OR (v_role_claim IS NULL AND current_setting('role', true) IN ('none', 'service_role', 'postgres', 'supabase_admin')) THEN
    v_actor := COALESCE(p_actor_id, auth.uid());
  ELSE
    IF auth.uid() IS NULL OR NOT is_staff_or_admin() THEN
      RAISE EXCEPTION 'Unauthorized: administrator or staff role required'
        USING ERRCODE = '42501';
    END IF;
    -- Always derive actor from the verified session for browser callers
    v_actor := auth.uid();
  END IF;

  IF p_action IS NULL OR length(trim(p_action)) = 0 THEN
    RAISE EXCEPTION 'Audit action cannot be empty' USING ERRCODE = '22023';
  END IF;

  IF p_entity IS NULL OR length(trim(p_entity)) = 0 THEN
    RAISE EXCEPTION 'Audit entity cannot be empty' USING ERRCODE = '22023';
  END IF;

  RETURN public.write_audit(
    actor => v_actor,
    action => trim(p_action),
    entity => trim(p_entity),
    entity_id => COALESCE(NULLIF(trim(p_entity_id), ''), 'unknown'),
    entity_name => NULLIF(trim(COALESCE(p_entity_name, '')), ''),
    diff => COALESCE(p_diff, '{}'::jsonb)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.log_admin_audit(TEXT, TEXT, TEXT, TEXT, JSONB, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.log_admin_audit(TEXT, TEXT, TEXT, TEXT, JSONB, UUID) TO authenticated, service_role;

-- Prevent arbitrary direct calls to write_audit from anon / authenticated clients;
-- SECURITY DEFINER triggers and SQL RPCs continue invoking it as postgres owner.
REVOKE ALL ON FUNCTION public.write_audit(UUID, TEXT, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.write_audit(UUID, TEXT, TEXT, TEXT, TEXT, JSONB) TO service_role;

REVOKE ALL ON FUNCTION public.write_audit(UUID, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.write_audit(UUID, TEXT, TEXT, TEXT, JSONB) TO service_role;


-- ============================================================================
-- 2. Payment Interest RLS & Conflict-Safe Upsert RPC
-- ============================================================================

ALTER TABLE public.payment_interest
  ALTER COLUMN user_id SET DEFAULT auth.uid();

DROP POLICY IF EXISTS "payment_interest_insert" ON public.payment_interest;
CREATE POLICY "payment_interest_insert" ON public.payment_interest
  FOR INSERT
  WITH CHECK (
    (auth.uid() IS NULL AND user_id IS NULL)
    OR (auth.uid() IS NOT NULL AND (user_id IS NULL OR user_id = auth.uid()))
  );

DROP FUNCTION IF EXISTS public.register_payment_interest(UUID, TEXT);
DROP FUNCTION IF EXISTS public.register_payment_interest(UUID, TEXT, TEXT);

CREATE FUNCTION public.register_payment_interest(
  p_program_id UUID,
  p_email TEXT,
  p_phone TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_email TEXT;
  v_clean_phone TEXT;
  v_uid UUID;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NOT NULL THEN
    PERFORM assert_user_not_blocked(v_uid);
  END IF;

  v_clean_email := LOWER(TRIM(COALESCE(p_email, '')));
  IF v_clean_email = '' OR v_clean_email NOT LIKE '%_@__%.__%' THEN
    RAISE EXCEPTION 'Invalid email address provided' USING ERRCODE = '22023';
  END IF;

  v_clean_phone := NULLIF(TRIM(COALESCE(p_phone, '')), '');

  INSERT INTO payment_interest (
    program_id,
    user_id,
    email,
    phone,
    created_at
  )
  VALUES (
    p_program_id,
    v_uid,
    v_clean_email,
    v_clean_phone,
    NOW()
  )
  ON CONFLICT (program_id, email) DO UPDATE SET
    user_id = COALESCE(payment_interest.user_id, EXCLUDED.user_id),
    phone = COALESCE(EXCLUDED.phone, payment_interest.phone);

  RETURN jsonb_build_object(
    'ok', true,
    'program_id', p_program_id,
    'email', v_clean_email
  );
END;
$$;

REVOKE ALL ON FUNCTION public.register_payment_interest(UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_payment_interest(UUID, TEXT, TEXT) TO anon, authenticated, service_role;


-- ============================================================================
-- 3. Restore Security Guards & Fix 42703 in get_session_link / get_session_recording
-- ============================================================================

DROP FUNCTION IF EXISTS public.get_session_link(UUID);

CREATE FUNCTION public.get_session_link(p_session_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID;
  v_session program_sessions%ROWTYPE;
  v_link session_links%ROWTYPE;
  v_enrolled BOOLEAN;
  v_is_staff BOOLEAN;
  v_before_mins INTEGER := 15;
  v_after_mins INTEGER := 120;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'unauthenticated');
  END IF;

  PERFORM assert_user_not_blocked(v_uid);

  SELECT * INTO v_session FROM program_sessions WHERE id = p_session_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;

  v_is_staff := is_staff_or_admin();

  IF NOT v_is_staff THEN
    SELECT EXISTS (
      SELECT 1 FROM enrollments
      WHERE user_id = v_uid
        AND program_id = v_session.program_id
        AND status = 'active'
        AND (access_until IS NULL OR access_until > NOW())
    ) INTO v_enrolled;

    IF NOT v_enrolled THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'not_enrolled');
    END IF;
  END IF;

  SELECT * INTO v_link FROM session_links WHERE session_id = p_session_id;
  IF NOT FOUND OR v_link.live_url IS NULL OR length(trim(v_link.live_url)) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_published');
  END IF;

  IF NOT v_is_staff THEN
    IF v_link.link_published_at IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'not_published');
    END IF;

    IF v_session.status <> 'live' THEN
      SELECT
        COALESCE(live_link_join_window_before_minutes, 15),
        COALESCE(live_link_join_window_after_minutes, 120)
      INTO v_before_mins, v_after_mins
      FROM site_settings
      WHERE id = true;

      v_before_mins := COALESCE(v_before_mins, 15);
      v_after_mins := COALESCE(v_after_mins, 120);

      IF v_session.status = 'ended'
         OR NOW() > v_session.scheduled_at + make_interval(mins => v_after_mins) THEN
        RETURN jsonb_build_object(
          'ok', false,
          'reason', 'ended',
          'scheduled_at', v_session.scheduled_at
        );
      END IF;

      IF NOW() < v_session.scheduled_at - make_interval(mins => v_before_mins) THEN
        RETURN jsonb_build_object(
          'ok', false,
          'reason', 'too_early',
          'opens_at', v_session.scheduled_at - make_interval(mins => v_before_mins),
          'scheduled_at', v_session.scheduled_at
        );
      END IF;
    END IF;

    INSERT INTO session_attendance (user_id, session_id, attended_at)
    VALUES (v_uid, p_session_id, NOW())
    ON CONFLICT (user_id, session_id) DO NOTHING;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'session_id', p_session_id,
    'live_url', v_link.live_url,
    'platform', v_session.live_platform,
    'title', v_session.title,
    'published_at', v_link.link_published_at,
    'scheduled_at', v_session.scheduled_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_session_link(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_session_link(UUID) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.get_session_recording(UUID);

CREATE FUNCTION public.get_session_recording(p_session_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID;
  v_session program_sessions%ROWTYPE;
  v_link session_links%ROWTYPE;
  v_enrolled BOOLEAN;
  v_is_staff BOOLEAN;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'unauthenticated');
  END IF;

  PERFORM assert_user_not_blocked(v_uid);

  SELECT * INTO v_session FROM program_sessions WHERE id = p_session_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;

  v_is_staff := is_staff_or_admin();

  IF NOT v_is_staff THEN
    SELECT EXISTS (
      SELECT 1 FROM enrollments
      WHERE user_id = v_uid
        AND program_id = v_session.program_id
        AND status = 'active'
        AND (access_until IS NULL OR access_until > NOW())
    ) INTO v_enrolled;

    IF NOT v_enrolled THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'not_enrolled');
    END IF;
  END IF;

  SELECT * INTO v_link FROM session_links WHERE session_id = p_session_id;
  IF NOT FOUND
     OR v_link.recording_url IS NULL
     OR length(trim(v_link.recording_url)) = 0
     OR (NOT v_is_staff AND v_link.recording_visible IS NOT TRUE) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'no_recording');
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'session_id', p_session_id,
    'recording_url', v_link.recording_url,
    'title', v_session.title,
    'updated_at', v_link.updated_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_session_recording(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_session_recording(UUID) TO authenticated, service_role;


-- ============================================================================
-- 4. Unify Overloads & Route Remaining SQL Writers Through write_audit(...)
-- ============================================================================

-- 4a. Unify publish_session_link
DROP FUNCTION IF EXISTS public.publish_session_link(UUID, TEXT, BOOLEAN, BOOLEAN);
DROP FUNCTION IF EXISTS public.publish_session_link(UUID, TEXT, BOOLEAN);

CREATE FUNCTION public.publish_session_link(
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
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only staff or administrators can publish session links'
      USING ERRCODE = '42501';
  END IF;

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

REVOKE ALL ON FUNCTION public.publish_session_link(UUID, TEXT, BOOLEAN, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.publish_session_link(UUID, TEXT, BOOLEAN, BOOLEAN) TO authenticated, service_role;

-- 4b. Unify save_session_with_links (fixes missing enum casts & supports both p_description and p_pin_until)
DROP FUNCTION IF EXISTS public.save_session_with_links(
  UUID, INTEGER, TEXT, TIMESTAMPTZ, UUID, TEXT, live_platform, session_status,
  TEXT, TEXT, JSONB, TEXT, TEXT, BOOLEAN, BOOLEAN, BOOLEAN
);
DROP FUNCTION IF EXISTS public.save_session_with_links(
  UUID, UUID, TEXT, INTEGER, TIMESTAMPTZ, TEXT, TEXT,
  TEXT, TEXT, JSONB, TEXT, TEXT, BOOLEAN, BOOLEAN, BOOLEAN, TIMESTAMPTZ
);

CREATE FUNCTION public.save_session_with_links(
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
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only staff or administrators can save sessions'
      USING ERRCODE = '42501';
  END IF;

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

REVOKE ALL ON FUNCTION public.save_session_with_links(
  UUID, UUID, TEXT, INTEGER, TIMESTAMPTZ, TEXT, TEXT, TEXT,
  TEXT, TEXT, JSONB, TEXT, TEXT, BOOLEAN, BOOLEAN, BOOLEAN, TIMESTAMPTZ
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_session_with_links(
  UUID, UUID, TEXT, INTEGER, TIMESTAMPTZ, TEXT, TEXT, TEXT,
  TEXT, TEXT, JSONB, TEXT, TEXT, BOOLEAN, BOOLEAN, BOOLEAN, TIMESTAMPTZ
) TO authenticated, service_role;

-- 4c. Route admin_save_bundle(jsonb) through write_audit(...)
DROP FUNCTION IF EXISTS public.admin_save_bundle(JSONB);

CREATE FUNCTION public.admin_save_bundle(p_bundle JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id UUID;
  v_title TEXT;
  v_slug TEXT;
  v_description TEXT;
  v_price_paise INT;
  v_compare_at_price_paise INT;
  v_thumbnail_url TEXT;
  v_poster_image_url TEXT;
  v_cover_image_url TEXT;
  v_is_published BOOLEAN;
  v_program_ids JSONB;
  v_prog_id TEXT;
  v_result bundles%ROWTYPE;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: administrator role required for bundles'
      USING ERRCODE = '42501';
  END IF;

  v_id := NULLIF(p_bundle->>'id', '')::UUID;
  v_title := trim(COALESCE(p_bundle->>'title', ''));
  v_slug := lower(trim(COALESCE(p_bundle->>'slug', '')));
  v_description := COALESCE(p_bundle->>'description', '');
  v_price_paise := COALESCE((p_bundle->>'price_paise')::INT, 0);
  v_compare_at_price_paise := NULLIF(p_bundle->>'compare_at_price_paise', '')::INT;
  v_thumbnail_url := NULLIF(p_bundle->>'thumbnail_url', '');
  v_poster_image_url := NULLIF(p_bundle->>'poster_image_url', '');
  v_cover_image_url := NULLIF(p_bundle->>'cover_image_url', '');
  v_is_published := COALESCE((p_bundle->>'is_published')::BOOLEAN, false);
  v_program_ids := COALESCE(p_bundle->'program_ids', '[]'::jsonb);

  IF v_title = '' THEN
    RAISE EXCEPTION 'Bundle title cannot be empty';
  END IF;

  IF v_slug = '' THEN
    v_slug := regexp_replace(lower(v_title), '[^a-z0-9]+', '-', 'g');
  END IF;

  IF v_id IS NULL THEN
    INSERT INTO bundles (
      title,
      slug,
      description,
      price_paise,
      compare_at_price_paise,
      thumbnail_url,
      poster_image_url,
      cover_image_url,
      is_published,
      status
    ) VALUES (
      v_title,
      v_slug::citext,
      v_description,
      v_price_paise,
      v_compare_at_price_paise,
      v_thumbnail_url,
      v_poster_image_url,
      v_cover_image_url,
      v_is_published,
      CASE WHEN v_is_published THEN 'published' ELSE 'draft' END
    )
    RETURNING * INTO v_result;
    v_id := v_result.id;
  ELSE
    UPDATE bundles
    SET
      title = v_title,
      slug = v_slug::citext,
      description = v_description,
      price_paise = v_price_paise,
      compare_at_price_paise = v_compare_at_price_paise,
      thumbnail_url = v_thumbnail_url,
      poster_image_url = v_poster_image_url,
      cover_image_url = v_cover_image_url,
      is_published = v_is_published,
      status = CASE WHEN v_is_published THEN 'published' ELSE 'draft' END,
      updated_at = NOW()
    WHERE id = v_id
    RETURNING * INTO v_result;
  END IF;

  DELETE FROM bundle_items WHERE bundle_id = v_id;
  FOR v_prog_id IN SELECT jsonb_array_elements_text(v_program_ids) LOOP
    IF NULLIF(trim(COALESCE(v_prog_id, '')), '') IS NOT NULL THEN
      INSERT INTO bundle_items (bundle_id, program_id)
      VALUES (v_id, v_prog_id::UUID)
      ON CONFLICT DO NOTHING;
    END IF;
  END LOOP;

  PERFORM public.write_audit(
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
    'slug', v_result.slug
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_save_bundle(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_save_bundle(JSONB) TO authenticated, service_role;

-- 4d. Unify generate_challenge_schedule & route through write_audit(...)
DROP FUNCTION IF EXISTS public.generate_challenge_schedule(UUID, INTEGER, DATE, TIME WITHOUT TIME ZONE);
DROP FUNCTION IF EXISTS public.generate_challenge_schedule(UUID, DATE, TIME WITHOUT TIME ZONE, INTEGER, BOOLEAN);

CREATE FUNCTION public.generate_challenge_schedule(
  p_program_id UUID,
  p_start_date DATE,
  p_daily_time_ist TIME WITHOUT TIME ZONE DEFAULT '07:00:00'::time without time zone,
  p_total_days INTEGER DEFAULT 21,
  p_overwrite BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count INT;
  v_day INT;
  v_scheduled_at TIMESTAMPTZ;
  v_created_sessions INT := 0;
  v_program_title TEXT;
BEGIN
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: staff or admin role required'
      USING ERRCODE = '42501';
  END IF;

  SELECT title INTO v_program_title FROM programs WHERE id = p_program_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Program % not found', p_program_id;
  END IF;

  IF p_total_days < 1 OR p_total_days > 100 THEN
    RAISE EXCEPTION 'Total days must be between 1 and 100';
  END IF;

  SELECT COUNT(*) INTO v_count FROM program_sessions WHERE program_id = p_program_id;

  IF v_count > 0 AND NOT p_overwrite THEN
    RAISE EXCEPTION 'Program already has % sessions. Set overwrite=true to regenerate.', v_count;
  END IF;

  IF v_count > 0 AND p_overwrite THEN
    IF EXISTS (
      SELECT 1 FROM session_attendance sa
      JOIN program_sessions ps ON ps.id = sa.session_id
      WHERE ps.program_id = p_program_id
    ) THEN
      RAISE EXCEPTION 'Cannot regenerate schedule: students have already attended sessions in this challenge.';
    END IF;

    DELETE FROM program_sessions WHERE program_id = p_program_id;
  END IF;

  FOR v_day IN 1..p_total_days LOOP
    v_scheduled_at := ((p_start_date + (v_day - 1) * INTERVAL '1 day')::date || ' ' || p_daily_time_ist::text)::timestamp AT TIME ZONE 'Asia/Kolkata';

    INSERT INTO program_sessions (
      program_id,
      day_number,
      title,
      scheduled_at,
      status,
      live_platform,
      resources
    )
    VALUES (
      p_program_id,
      v_day,
      'Day ' || v_day,
      v_scheduled_at,
      'scheduled'::session_status,
      'zoom'::live_platform,
      '[]'::jsonb
    );

    v_created_sessions := v_created_sessions + 1;
  END LOOP;

  PERFORM public.write_audit(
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
    'sessions_created', v_created_sessions
  );
END;
$$;

REVOKE ALL ON FUNCTION public.generate_challenge_schedule(UUID, DATE, TIME WITHOUT TIME ZONE, INTEGER, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.generate_challenge_schedule(UUID, DATE, TIME WITHOUT TIME ZONE, INTEGER, BOOLEAN) TO authenticated, service_role;

-- 4e. Fix admin_save_bundle(p_id, ...) NOT NULL description default
DROP FUNCTION IF EXISTS public.admin_save_bundle(UUID, TEXT, TEXT, TEXT, INTEGER, BOOLEAN, TEXT[]);

CREATE FUNCTION public.admin_save_bundle(
  p_id UUID DEFAULT NULL,
  p_title TEXT DEFAULT NULL,
  p_slug TEXT DEFAULT NULL,
  p_description TEXT DEFAULT NULL,
  p_price_paise INTEGER DEFAULT 0,
  p_is_published BOOLEAN DEFAULT false,
  p_program_ids TEXT[] DEFAULT ARRAY[]::TEXT[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id UUID;
  v_title TEXT;
  v_slug TEXT;
  v_description TEXT;
  v_price_paise INTEGER;
  v_is_published BOOLEAN;
  v_program_ids TEXT[];
  v_prog_id TEXT;
  v_result bundles%ROWTYPE;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: administrator role required'
      USING ERRCODE = '42501';
  END IF;

  v_title := trim(COALESCE(p_title, ''));
  v_slug := lower(trim(COALESCE(p_slug, '')));
  v_description := COALESCE(p_description, '');
  v_price_paise := COALESCE(p_price_paise, 0);
  v_is_published := COALESCE(p_is_published, false);
  v_program_ids := COALESCE(p_program_ids, ARRAY[]::TEXT[]);

  IF v_title = '' THEN
    RAISE EXCEPTION 'Bundle title is required';
  END IF;

  IF v_slug = '' THEN
    v_slug := regexp_replace(v_title, '[^a-zA-Z0-9]+', '-', 'g');
    v_slug := lower(v_slug);
  END IF;

  IF p_id IS NOT NULL THEN
    UPDATE bundles
    SET
      title = v_title,
      slug = v_slug,
      description = v_description,
      price_paise = v_price_paise,
      is_published = v_is_published,
      status = CASE WHEN v_is_published THEN 'published' ELSE 'draft' END,
      updated_at = NOW()
    WHERE id = p_id
    RETURNING * INTO v_result;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Bundle % not found', p_id;
    END IF;

    v_id := p_id;
  ELSE
    INSERT INTO bundles (
      title,
      slug,
      description,
      price_paise,
      is_published,
      status,
      created_at,
      updated_at
    ) VALUES (
      v_title,
      v_slug,
      v_description,
      v_price_paise,
      v_is_published,
      CASE WHEN v_is_published THEN 'published' ELSE 'draft' END,
      NOW(),
      NOW()
    )
    RETURNING * INTO v_result;

    v_id := v_result.id;
  END IF;

  DELETE FROM bundle_items WHERE bundle_id = v_id;

  FOREACH v_prog_id IN ARRAY v_program_ids
  LOOP
    IF NULLIF(trim(COALESCE(v_prog_id, '')), '') IS NOT NULL THEN
      INSERT INTO bundle_items (bundle_id, program_id)
      VALUES (v_id, v_prog_id::UUID)
      ON CONFLICT DO NOTHING;
    END IF;
  END LOOP;

  PERFORM public.write_audit(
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

REVOKE ALL ON FUNCTION public.admin_save_bundle(UUID, TEXT, TEXT, TEXT, INTEGER, BOOLEAN, TEXT[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_save_bundle(UUID, TEXT, TEXT, TEXT, INTEGER, BOOLEAN, TEXT[]) TO authenticated, service_role;

-- 4f. Fix 42703 & invalid enum bugs in fan_out_scheduled_announcements()
-- (status -> is_draft = false, scheduled_at -> publish_at, audience 'cohort' -> 'program'/'user', action_url -> cta_url)
DROP FUNCTION IF EXISTS public.fan_out_scheduled_announcements();

CREATE FUNCTION public.fan_out_scheduled_announcements()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_announcement announcements%ROWTYPE;
  v_target_user RECORD;
  v_total_announcements INTEGER := 0;
  v_total_notifications INTEGER := 0;
  v_dedupe_key TEXT;
BEGIN
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only staff or administrators can trigger announcement fan-out'
      USING ERRCODE = '42501';
  END IF;

  FOR v_announcement IN
    SELECT *
    FROM announcements
    WHERE is_draft = false
      AND fanned_out_at IS NULL
      AND publish_at <= NOW()
    ORDER BY publish_at ASC
  LOOP
    v_total_announcements := v_total_announcements + 1;

    FOR v_target_user IN
      SELECT DISTINCT p.id AS user_id
      FROM profiles p
      WHERE (
        v_announcement.audience = 'all'
        OR (
          v_announcement.audience = 'program'
          AND EXISTS (
            SELECT 1 FROM enrollments e
            WHERE e.user_id = p.id
              AND e.program_id = v_announcement.program_id
              AND e.status = 'active'
          )
        )
        OR (
          v_announcement.audience = 'user'
          AND p.id = v_announcement.user_id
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
        v_announcement.cta_url,
        v_dedupe_key
      )
      ON CONFLICT (notification_dedupe_key) DO NOTHING;

      IF FOUND THEN
        v_total_notifications := v_total_notifications + 1;
      END IF;
    END LOOP;

    UPDATE announcements
    SET fanned_out_at = NOW(), updated_at = NOW()
    WHERE id = v_announcement.id;

    PERFORM public.write_audit(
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

REVOKE ALL ON FUNCTION public.fan_out_scheduled_announcements() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fan_out_scheduled_announcements() TO authenticated, service_role;
