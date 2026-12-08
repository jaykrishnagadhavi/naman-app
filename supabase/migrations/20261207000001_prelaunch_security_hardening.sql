-- Migration: 20261207000001_prelaunch_security_hardening.sql
-- Description: Pre-launch database security, RLS, trigger, and RPC hardening.
--   1. Tighten assert_user_not_blocked() caller check to prevent anonymous UUID probing.
--   2. Harden can_view_lesson() to enforce non-deleted/published/live/completed parent program
--      and check blocked status BEFORE granting preview access.
--   3. Tighten RLS on lessons, session_links, coupons, piracy_flags, quiz_questions,
--      quiz_attempts, lesson_progress, and session_attendance.
--   4. Prevent post-approval review modification bypass and forged deletion-request status/notes.
--   5. Harden get_inbox(), get_unread_counts(), mark_announcement_read(), mark_all_read()
--      and mark_notification_read() (is_draft = false, access_until check, blocked guard).
--   6. Align check_announcement_safety_and_rate_limit() with audit_trigger_func() 'CREATE' action.
--   7. Harden get_catalog(), get_program_public(), enroll_free(), and register_payment_interest().
--   8. Clamp record_video_heartbeat()/end_video_session() positions to video duration and revoke
--      active video_sessions inside admin_revoke_enrollment() and admin_set_blocked().
--   9. Drop orphaned legacy 16-arg upsert_session_with_links() wrapper.

-- ============================================================================
-- 1. Security Helper: assert_user_not_blocked(UUID)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.assert_user_not_blocked(p_user_id UUID DEFAULT auth.uid())
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_is_blocked BOOLEAN;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN;
  END IF;

  IF COALESCE(auth.jwt() ->> 'role', '') <> 'service_role'
     AND auth.role() <> 'service_role'
     AND p_user_id IS DISTINCT FROM auth.uid()
     AND NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: cannot inspect account status for another user'
      USING ERRCODE = '42501';
  END IF;

  SELECT is_blocked INTO v_is_blocked
  FROM public.profiles
  WHERE id = p_user_id;

  IF v_is_blocked IS TRUE THEN
    RAISE EXCEPTION 'ACCOUNT_BLOCKED: Your account has been paused. Please contact support.'
      USING ERRCODE = 'P0001';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.assert_user_not_blocked(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assert_user_not_blocked(UUID) TO authenticated, service_role;

-- ============================================================================
-- 2. Harden can_view_lesson(UUID)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.can_view_lesson(p_lesson_id UUID)
RETURNS BOOLEAN
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_uid UUID;
  v_program_id UUID;
  v_is_preview BOOLEAN;
  v_is_published BOOLEAN;
  v_lesson_release_mode release_mode;
  v_lesson_release_at TIMESTAMPTZ;
  v_lesson_release_offset INT;
  v_section_release_mode release_mode;
  v_section_release_at TIMESTAMPTZ;
  v_section_release_offset INT;
  v_enrolled_at TIMESTAMPTZ;
  v_enrollment_status enrollment_status;
  v_access_until TIMESTAMPTZ;
BEGIN
  -- Staff and admins (non-blocked checked inside is_staff_or_admin) have full access
  IF is_staff_or_admin() THEN
    RETURN true;
  END IF;

  v_uid := auth.uid();
  IF v_uid IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.profiles WHERE id = v_uid AND is_blocked = true) THEN
    RETURN false;
  END IF;

  -- Fetch lesson, section, and parent program visibility
  SELECT
    COALESCE(l.program_id, cs.program_id),
    l.is_free_preview,
    l.is_published,
    COALESCE(l.release_mode, 'immediate'::release_mode),
    l.release_at,
    COALESCE(l.release_offset_days, 0),
    COALESCE(cs.release_mode, 'immediate'::release_mode),
    cs.release_at,
    COALESCE(cs.release_offset_days, 0)
  INTO
    v_program_id,
    v_is_preview,
    v_is_published,
    v_lesson_release_mode,
    v_lesson_release_at,
    v_lesson_release_offset,
    v_section_release_mode,
    v_section_release_at,
    v_section_release_offset
  FROM public.lessons l
  JOIN public.course_sections cs ON l.section_id = cs.id
  JOIN public.programs p ON p.id = COALESCE(l.program_id, cs.program_id)
  WHERE l.id = p_lesson_id
    AND p.deleted_at IS NULL
    AND p.status IN ('published', 'live', 'completed');

  IF NOT FOUND OR NOT v_is_published THEN
    RETURN false;
  END IF;

  -- Free preview lessons on active published programs are publicly viewable by non-blocked callers
  IF v_is_preview THEN
    RETURN true;
  END IF;

  -- Non-preview lessons require authenticated active non-expired enrollment
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;

  SELECT status, enrolled_at, access_until
  INTO v_enrollment_status, v_enrolled_at, v_access_until
  FROM public.enrollments
  WHERE user_id = v_uid AND program_id = v_program_id;

  IF NOT FOUND OR v_enrollment_status != 'active' THEN
    RETURN false;
  END IF;

  IF v_access_until IS NOT NULL AND NOW() > v_access_until THEN
    RETURN false;
  END IF;

  IF v_section_release_mode = 'fixed_date' AND v_section_release_at IS NOT NULL AND NOW() < v_section_release_at THEN
    RETURN false;
  END IF;

  IF v_section_release_mode = 'days_after_enrolment' AND v_section_release_offset > 0
     AND NOW() < (v_enrolled_at + (v_section_release_offset || ' days')::INTERVAL) THEN
    RETURN false;
  END IF;

  IF v_lesson_release_mode = 'fixed_date' AND v_lesson_release_at IS NOT NULL AND NOW() < v_lesson_release_at THEN
    RETURN false;
  END IF;

  IF v_lesson_release_mode = 'days_after_enrolment' AND v_lesson_release_offset > 0
     AND NOW() < (v_enrolled_at + (v_lesson_release_offset || ' days')::INTERVAL) THEN
    RETURN false;
  END IF;

  RETURN true;
END;
$$;

-- ============================================================================
-- 3. Tighten RLS Policies on Sensitive / Bypassable Tables
-- ============================================================================

-- 3A. lessons: require staff/admin or can_view_lesson(id) (outline uses get_program_public RPC)
DROP POLICY IF EXISTS "lessons_select_published_or_staff" ON public.lessons;
DROP POLICY IF EXISTS "lessons_select_authorized" ON public.lessons;
CREATE POLICY "lessons_select_authorized"
  ON public.lessons FOR SELECT
  USING (is_staff_or_admin() OR can_view_lesson(id));

-- 3B. session_links: strictly staff/admin via RLS (students use get_session_link / get_session_recording RPCs)
DROP POLICY IF EXISTS "session_links_select_enrolled" ON public.session_links;
DROP POLICY IF EXISTS "session_links_select_staff" ON public.session_links;
CREATE POLICY "session_links_select_staff"
  ON public.session_links FOR SELECT
  USING (is_staff_or_admin());

-- 3C. coupons: strictly staff/admin via RLS (students validate via validate_coupon RPC)
DROP POLICY IF EXISTS "coupons_select_active_or_staff" ON public.coupons;
DROP POLICY IF EXISTS "coupons_select_staff" ON public.coupons;
CREATE POLICY "coupons_select_staff"
  ON public.coupons FOR SELECT
  USING (is_staff_or_admin());

-- 3D. piracy_flags: hide detection evidence & internal admin notes from students
DROP POLICY IF EXISTS "piracy_flags_select_own_or_admin" ON public.piracy_flags;
DROP POLICY IF EXISTS "piracy_flags_select_admin" ON public.piracy_flags;
CREATE POLICY "piracy_flags_select_admin"
  ON public.piracy_flags FOR SELECT
  USING (is_admin());

-- 3E. lesson_progress: writes require can_view_lesson(lesson_id) and unblocked user
DROP POLICY IF EXISTS "lesson_progress_own" ON public.lesson_progress;
CREATE POLICY "lesson_progress_own"
  ON public.lesson_progress FOR ALL
  USING (user_id = auth.uid() OR is_staff_or_admin())
  WITH CHECK (
    is_staff_or_admin()
    OR (user_id = auth.uid() AND can_view_lesson(lesson_id))
  );

-- 3F. session_attendance: prevent fabricated inserts for unpublished/out-of-window sessions
DROP POLICY IF EXISTS "session_attendance_insert_enrolled" ON public.session_attendance;
CREATE POLICY "session_attendance_insert_enrolled"
  ON public.session_attendance FOR INSERT
  WITH CHECK (
    user_id = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.program_sessions ps
      JOIN public.session_links sl ON sl.session_id = ps.id
      WHERE ps.id = session_attendance.session_id
        AND sl.link_published_at IS NOT NULL
        AND has_active_enrollment(ps.program_id)
        AND (
          ps.status = 'live'
          OR (
            ps.status <> 'ended'
            AND NOW() BETWEEN
              ps.scheduled_at - COALESCE(
                (SELECT make_interval(mins => live_link_join_window_before_minutes) FROM public.site_settings WHERE id = true),
                INTERVAL '15 minutes'
              )
              AND ps.scheduled_at + COALESCE(
                (SELECT make_interval(mins => live_link_join_window_after_minutes) FROM public.site_settings WHERE id = true),
                INTERVAL '120 minutes'
              )
          )
        )
    )
  );

-- 3G. quizzes answer-key & forged-attempt lockdown
DROP POLICY IF EXISTS "quiz_questions_select" ON public.quiz_questions;
DROP POLICY IF EXISTS "quiz_questions_select_staff" ON public.quiz_questions;
CREATE POLICY "quiz_questions_select_staff"
  ON public.quiz_questions FOR SELECT
  USING (is_staff_or_admin());

DROP POLICY IF EXISTS "quiz_attempts_own" ON public.quiz_attempts;
DROP POLICY IF EXISTS "quiz_attempts_select_own_or_staff" ON public.quiz_attempts;
CREATE POLICY "quiz_attempts_select_own_or_staff"
  ON public.quiz_attempts FOR SELECT
  USING (user_id = auth.uid() OR is_staff_or_admin());

DROP POLICY IF EXISTS "quiz_attempts_manage_staff" ON public.quiz_attempts;
CREATE POLICY "quiz_attempts_manage_staff"
  ON public.quiz_attempts FOR ALL
  USING (is_staff_or_admin())
  WITH CHECK (is_staff_or_admin());

-- ============================================================================
-- 4. Review Re-moderation & Deletion Request Tamper Triggers
-- ============================================================================
CREATE OR REPLACE FUNCTION public.protect_review_moderation()
RETURNS TRIGGER
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql
AS $$
BEGIN
  IF auth.role() IS NULL
     OR (auth.jwt() ->> 'role') = 'service_role'
     OR is_staff_or_admin() THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.status := 'pending';
    NEW.is_published := false;
    RETURN NEW;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status OR NEW.is_published IS DISTINCT FROM OLD.is_published THEN
    RAISE EXCEPTION 'Unauthorized: Only staff or administrators can change review moderation status'
      USING ERRCODE = '42501';
  END IF;

  -- Require re-moderation whenever a student edits review content after prior approval
  IF NEW.rating IS DISTINCT FROM OLD.rating
     OR NEW.title IS DISTINCT FROM OLD.title
     OR NEW.body IS DISTINCT FROM OLD.body THEN
    NEW.status := 'pending';
    NEW.is_published := false;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.protect_account_deletion_requests()
RETURNS TRIGGER
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql
AS $$
BEGIN
  IF auth.role() IS NULL
     OR (auth.jwt() ->> 'role') = 'service_role'
     OR is_admin() THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.status := 'pending';
    NEW.admin_note := NULL;
    NEW.processed_by := NULL;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Unauthorized: Only administrators can modify deletion request processing state'
    USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_account_deletion_requests ON public.account_deletion_requests;
CREATE TRIGGER trg_protect_account_deletion_requests
  BEFORE INSERT OR UPDATE ON public.account_deletion_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_account_deletion_requests();

-- ============================================================================
-- 5. Inbox & Read-State RPC Hardening (is_draft = false, access_until, blocked)
-- ============================================================================
DROP FUNCTION IF EXISTS public.get_inbox(INTEGER, INTEGER);
CREATE FUNCTION public.get_inbox(
  p_limit INTEGER DEFAULT 50,
  p_offset INTEGER DEFAULT 0
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql
AS $$
DECLARE
  v_uid UUID;
  v_result JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;

  PERFORM assert_user_not_blocked(v_uid);

  WITH user_announcements AS (
    SELECT
      a.id,
      'announcement' AS item_type,
      a.kind,
      a.title,
      a.body,
      a.cta_label,
      a.cta_url,
      a.is_pinned,
      a.publish_at AS created_at,
      (ar.id IS NOT NULL) AS is_read
    FROM public.announcements a
    LEFT JOIN public.announcement_reads ar ON a.id = ar.announcement_id AND ar.user_id = v_uid
    WHERE a.is_draft = false
      AND a.publish_at <= NOW()
      AND (a.expires_at IS NULL OR a.expires_at > NOW())
      AND (
        a.audience = 'all'
        OR (a.audience = 'user' AND a.user_id = v_uid)
        OR (a.audience = 'program' AND EXISTS (
          SELECT 1 FROM public.enrollments e
          WHERE e.user_id = v_uid
            AND e.program_id = a.program_id
            AND e.status = 'active'
            AND (e.access_until IS NULL OR e.access_until > NOW())
        ))
      )
  ),
  user_notifications AS (
    SELECT
      n.id,
      'notification' AS item_type,
      'info'::announcement_kind AS kind,
      n.title,
      n.body,
      'View' AS cta_label,
      n.link_url AS cta_url,
      false AS is_pinned,
      n.created_at,
      n.is_read
    FROM public.notifications n
    WHERE n.user_id = v_uid
  ),
  combined AS (
    SELECT * FROM user_announcements
    UNION ALL
    SELECT * FROM user_notifications
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', id,
        'item_type', item_type,
        'kind', kind,
        'title', title,
        'body', body,
        'cta_label', cta_label,
        'cta_url', cta_url,
        'is_pinned', is_pinned,
        'created_at', created_at,
        'is_read', is_read
      )
      ORDER BY is_pinned DESC, created_at DESC
    ),
    '[]'::jsonb
  ) INTO v_result
  FROM (
    SELECT * FROM combined
    ORDER BY is_pinned DESC, created_at DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100)
    OFFSET GREATEST(COALESCE(p_offset, 0), 0)
  ) sub;

  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.get_inbox(INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_inbox(INTEGER, INTEGER) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.get_unread_counts();
CREATE FUNCTION public.get_unread_counts()
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql
AS $$
DECLARE
  v_uid UUID;
  v_announcements_unread INT;
  v_notifications_unread INT;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL OR EXISTS (SELECT 1 FROM public.profiles WHERE id = v_uid AND is_blocked = true) THEN
    RETURN jsonb_build_object(
      'unread_announcements', 0,
      'unread_notifications', 0,
      'total_unread', 0
    );
  END IF;

  SELECT COUNT(*) INTO v_announcements_unread
  FROM public.announcements a
  LEFT JOIN public.announcement_reads ar ON a.id = ar.announcement_id AND ar.user_id = v_uid
  WHERE a.is_draft = false
    AND a.publish_at <= NOW()
    AND (a.expires_at IS NULL OR a.expires_at > NOW())
    AND ar.id IS NULL
    AND (
      a.audience = 'all'
      OR (a.audience = 'user' AND a.user_id = v_uid)
      OR (a.audience = 'program' AND EXISTS (
        SELECT 1 FROM public.enrollments e
        WHERE e.user_id = v_uid
          AND e.program_id = a.program_id
          AND e.status = 'active'
          AND (e.access_until IS NULL OR e.access_until > NOW())
      ))
    );

  SELECT COUNT(*) INTO v_notifications_unread
  FROM public.notifications n
  WHERE n.user_id = v_uid AND n.is_read = false;

  RETURN jsonb_build_object(
    'unread_announcements', v_announcements_unread,
    'unread_notifications', v_notifications_unread,
    'total_unread', (v_announcements_unread + v_notifications_unread)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.get_unread_counts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_unread_counts() TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.mark_announcement_read(UUID);
CREATE FUNCTION public.mark_announcement_read(p_announcement_id UUID)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql
AS $$
DECLARE
  v_uid UUID;
  v_eligible BOOLEAN := false;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'unauthenticated');
  END IF;

  PERFORM assert_user_not_blocked(v_uid);

  SELECT EXISTS (
    SELECT 1
    FROM public.announcements a
    WHERE a.id = p_announcement_id
      AND a.is_draft = false
      AND a.publish_at <= NOW()
      AND (a.expires_at IS NULL OR a.expires_at > NOW())
      AND (
        a.audience = 'all'
        OR (a.audience = 'user' AND a.user_id = v_uid)
        OR (a.audience = 'program' AND EXISTS (
          SELECT 1 FROM public.enrollments e
          WHERE e.user_id = v_uid
            AND e.program_id = a.program_id
            AND e.status = 'active'
            AND (e.access_until IS NULL OR e.access_until > NOW())
        ))
      )
  ) INTO v_eligible;

  IF NOT v_eligible THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;

  INSERT INTO public.announcement_reads (announcement_id, user_id, read_at)
  VALUES (p_announcement_id, v_uid, NOW())
  ON CONFLICT (announcement_id, user_id) DO NOTHING;

  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.mark_announcement_read(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_announcement_read(UUID) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.mark_notification_read(UUID);
CREATE FUNCTION public.mark_notification_read(p_notification_id UUID)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql
AS $$
DECLARE
  v_uid UUID;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'unauthenticated');
  END IF;

  PERFORM assert_user_not_blocked(v_uid);

  UPDATE public.notifications
  SET is_read = true
  WHERE id = p_notification_id AND user_id = v_uid;

  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.mark_notification_read(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_notification_read(UUID) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.mark_all_read();
CREATE FUNCTION public.mark_all_read()
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql
AS $$
DECLARE
  v_uid UUID;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'unauthenticated');
  END IF;

  PERFORM assert_user_not_blocked(v_uid);

  INSERT INTO public.announcement_reads (announcement_id, user_id, read_at)
  SELECT a.id, v_uid, NOW()
  FROM public.announcements a
  LEFT JOIN public.announcement_reads ar ON a.id = ar.announcement_id AND ar.user_id = v_uid
  WHERE a.is_draft = false
    AND a.publish_at <= NOW()
    AND (a.expires_at IS NULL OR a.expires_at > NOW())
    AND ar.id IS NULL
    AND (
      a.audience = 'all'
      OR (a.audience = 'user' AND a.user_id = v_uid)
      OR (a.audience = 'program' AND EXISTS (
        SELECT 1 FROM public.enrollments e
        WHERE e.user_id = v_uid
          AND e.program_id = a.program_id
          AND e.status = 'active'
          AND (e.access_until IS NULL OR e.access_until > NOW())
      ))
    )
  ON CONFLICT (announcement_id, user_id) DO NOTHING;

  UPDATE public.notifications
  SET is_read = true
  WHERE user_id = v_uid AND is_read = false;

  RETURN jsonb_build_object('ok', true);
END;
$$;
REVOKE ALL ON FUNCTION public.mark_all_read() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_all_read() TO authenticated, service_role;

-- ============================================================================
-- 6. Announcement Safety & Rate-Limit Action Alignment
-- ============================================================================
CREATE OR REPLACE FUNCTION public.check_announcement_safety_and_rate_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_recent_count INT;
BEGIN
  IF NEW.title IS NULL OR length(trim(NEW.title)) = 0 THEN
    RAISE EXCEPTION 'Announcement title cannot be empty';
  END IF;

  IF NEW.body IS NULL OR length(trim(NEW.body)) = 0 THEN
    RAISE EXCEPTION 'Announcement body cannot be empty';
  END IF;

  IF length(NEW.body) > 50000 THEN
    RAISE EXCEPTION 'Announcement body exceeds maximum allowed size (50,000 characters)';
  END IF;

  IF auth.uid() IS NOT NULL THEN
    SELECT COUNT(*) INTO v_recent_count
    FROM public.audit_log
    WHERE actor_id = auth.uid()
      AND entity = 'announcements'
      AND action IN ('create', 'CREATE', 'INSERT')
      AND created_at >= NOW() - INTERVAL '1 hour';

    IF v_recent_count >= 20 THEN
      RAISE EXCEPTION 'Rate limit exceeded: you may create at most 20 announcements per hour';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- ============================================================================
-- 7. Catalog, Program Public, Free Enrollment & Waitlist Lead Guards
-- ============================================================================
CREATE OR REPLACE FUNCTION public.get_catalog(
  p_search TEXT DEFAULT NULL,
  p_type TEXT DEFAULT NULL,
  p_category TEXT DEFAULT NULL,
  p_status TEXT DEFAULT NULL,
  p_price_filter TEXT DEFAULT NULL,
  p_sort TEXT DEFAULT 'sort_order',
  p_limit INTEGER DEFAULT 20,
  p_offset INTEGER DEFAULT 0
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_items JSONB;
  v_total_count INTEGER;
  v_is_staff BOOLEAN;
BEGIN
  v_is_staff := is_staff_or_admin();

  SELECT COUNT(*)
  INTO v_total_count
  FROM public.programs p
  WHERE p.deleted_at IS NULL
    AND (
      (v_is_staff AND (p_status IS NULL OR p_status = 'all' OR p.status::text = p_status))
      OR (NOT v_is_staff AND (
        (p_status = 'completed' AND p.status = 'completed')
        OR (p.status IN ('published', 'live'))
      ))
    )
    AND (p_type IS NULL OR p_type = 'all' OR p.type::text = p_type)
    AND (p_category IS NULL OR p_category = 'all' OR p.category::text = p_category)
    AND (
      p_price_filter IS NULL OR p_price_filter = 'all'
      OR (p_price_filter = 'free' AND p.price_paise = 0)
      OR (p_price_filter = 'paid' AND p.price_paise > 0)
      OR (p_price_filter = 'under_1000' AND p.price_paise < 100000)
    )
    AND (
      p_search IS NULL OR trim(p_search) = ''
      OR p.title ILIKE '%' || trim(p_search) || '%'
      OR p.short_description ILIKE '%' || trim(p_search) || '%'
      OR p.description ILIKE '%' || trim(p_search) || '%'
      OR EXISTS (
        SELECT 1 FROM unnest(p.tags) t
        WHERE t ILIKE '%' || trim(p_search) || '%'
      )
    );

  WITH filtered_programs AS (
    SELECT
      p.id,
      p.type,
      p.category,
      p.title,
      p.slug,
      p.short_description,
      p.description,
      p.cover_image_url,
      p.cover_image_alt,
      p.cover_srcset,
      p.poster_image_url,
      p.poster_image_alt,
      p.poster_srcset,
      p.thumbnail_url,
      p.thumbnail_alt,
      p.thumbnail_srcset,
      p.promo_video_url,
      p.price_paise,
      p.compare_at_price_paise,
      p.status,
      p.starts_at,
      p.ends_at,
      p.enrollment_deadline,
      p.max_seats,
      p.is_featured,
      p.is_trending_pinned,
      p.sort_order,
      p.tags,
      p.what_you_will_learn,
      p.faq,
      p.created_at,
      CASE
        WHEN p.max_seats IS NOT NULL THEN
          GREATEST(0, p.max_seats - (
            SELECT COUNT(*)::INTEGER
            FROM public.enrollments e
            WHERE e.program_id = p.id
              AND e.status = 'active'
              AND (e.access_until IS NULL OR e.access_until > NOW())
          ))
        ELSE NULL
      END AS seats_left,
      (
        SELECT COUNT(*)::INTEGER
        FROM public.program_sessions ps
        WHERE ps.program_id = p.id
      ) AS total_sessions,
      (
        SELECT COUNT(*)::INTEGER
        FROM public.lessons l
        JOIN public.course_sections cs ON l.section_id = cs.id
        WHERE cs.program_id = p.id AND l.is_published = true
      ) AS total_lessons,
      CASE
        WHEN auth.uid() IS NOT NULL THEN
          EXISTS (
            SELECT 1 FROM public.enrollments e
            WHERE e.user_id = auth.uid()
              AND e.program_id = p.id
              AND e.status = 'active'
              AND (e.access_until IS NULL OR e.access_until > NOW())
          )
        ELSE false
      END AS is_enrolled
    FROM public.programs p
    WHERE p.deleted_at IS NULL
      AND (
        (v_is_staff AND (p_status IS NULL OR p_status = 'all' OR p.status::text = p_status))
        OR (NOT v_is_staff AND (
          (p_status = 'completed' AND p.status = 'completed')
          OR (p.status IN ('published', 'live'))
        ))
      )
      AND (p_type IS NULL OR p_type = 'all' OR p.type::text = p_type)
      AND (p_category IS NULL OR p_category = 'all' OR p.category::text = p_category)
      AND (
        p_price_filter IS NULL OR p_price_filter = 'all'
        OR (p_price_filter = 'free' AND p.price_paise = 0)
        OR (p_price_filter = 'paid' AND p.price_paise > 0)
        OR (p_price_filter = 'under_1000' AND p.price_paise < 100000)
      )
      AND (
        p_search IS NULL OR trim(p_search) = ''
        OR p.title ILIKE '%' || trim(p_search) || '%'
        OR p.short_description ILIKE '%' || trim(p_search) || '%'
        OR p.description ILIKE '%' || trim(p_search) || '%'
        OR EXISTS (
          SELECT 1 FROM unnest(p.tags) t
          WHERE t ILIKE '%' || trim(p_search) || '%'
        )
      )
    ORDER BY
      CASE WHEN p_sort = 'price_asc' THEN p.price_paise END ASC,
      CASE WHEN p_sort = 'price_desc' THEN p.price_paise END DESC,
      CASE WHEN p_sort = 'newest' THEN p.created_at END DESC,
      CASE WHEN p_sort = 'popular' THEN p.is_trending_pinned END DESC,
      p.sort_order ASC,
      p.created_at DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 20), 1), 100)
    OFFSET GREATEST(COALESCE(p_offset, 0), 0)
  )
  SELECT jsonb_agg(to_jsonb(fp))
  INTO v_items
  FROM filtered_programs fp;

  RETURN jsonb_build_object(
    'items', COALESCE(v_items, '[]'::jsonb),
    'total_count', v_total_count
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_program_public(
  p_slug CITEXT
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_prog RECORD;
  v_is_staff BOOLEAN;
  v_seats_left INTEGER;
  v_is_enrolled BOOLEAN;
  v_sessions JSONB;
  v_modules JSONB;
  v_reviews JSONB;
  v_rating_summary JSONB;
  v_related JSONB;
BEGIN
  v_is_staff := is_staff_or_admin();

  SELECT *
  INTO v_prog
  FROM public.programs p
  WHERE p.slug = p_slug
    AND p.deleted_at IS NULL;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_prog.status = 'draft' AND NOT v_is_staff THEN
    RETURN NULL;
  END IF;

  IF auth.uid() IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM public.enrollments e
      WHERE e.user_id = auth.uid()
        AND e.program_id = v_prog.id
        AND e.status = 'active'
        AND (e.access_until IS NULL OR e.access_until > NOW())
    ) INTO v_is_enrolled;
  ELSE
    v_is_enrolled := false;
  END IF;

  -- Hide archived programs unless staff or actively enrolled student
  IF v_prog.status = 'archived' AND NOT v_is_staff AND NOT v_is_enrolled THEN
    RETURN NULL;
  END IF;

  IF v_prog.max_seats IS NOT NULL THEN
    v_seats_left := GREATEST(0, v_prog.max_seats - (
      SELECT COUNT(*)::INTEGER
      FROM public.enrollments e
      WHERE e.program_id = v_prog.id
        AND e.status = 'active'
        AND (e.access_until IS NULL OR e.access_until > NOW())
    ));
  ELSE
    v_seats_left := NULL;
  END IF;

  SELECT jsonb_agg(
    jsonb_build_object(
      'id', ps.id,
      'day_number', ps.day_number,
      'title', ps.title,
      'description', ps.description,
      'scheduled_at', ps.scheduled_at,
      'live_platform', ps.live_platform,
      'status', ps.status,
      'task_title', ps.task_title,
      'task_body', ps.task_body,
      'resources', ps.resources
    )
    ORDER BY ps.day_number ASC
  )
  INTO v_sessions
  FROM public.program_sessions ps
  WHERE ps.program_id = v_prog.id;

  -- Public course outline including drip schedule metadata (NEVER lesson_media or video_id)
  SELECT jsonb_agg(
    jsonb_build_object(
      'id', cs.id,
      'title', cs.title,
      'description', cs.description,
      'sort_order', cs.sort_order,
      'release_mode', cs.release_mode,
      'release_at', cs.release_at,
      'release_offset_days', cs.release_offset_days,
      'lessons', (
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', l.id,
            'title', l.title,
            'description', l.description,
            'sort_order', l.sort_order,
            'duration_seconds', l.duration_seconds,
            'is_free_preview', l.is_free_preview,
            'release_mode', l.release_mode,
            'release_at', l.release_at,
            'release_offset_days', l.release_offset_days
          )
          ORDER BY l.sort_order ASC
        )
        FROM public.lessons l
        WHERE l.section_id = cs.id
          AND l.is_published = true
      )
    )
    ORDER BY cs.sort_order ASC
  )
  INTO v_modules
  FROM public.course_sections cs
  WHERE cs.program_id = v_prog.id;

  SELECT jsonb_agg(
    jsonb_build_object(
      'id', r.id,
      'rating', r.rating,
      'title', r.title,
      'body', r.body,
      'created_at', r.created_at,
      'student_name', COALESCE(pr.full_name, 'Verified Student')
    )
    ORDER BY r.created_at DESC
  )
  INTO v_reviews
  FROM public.reviews r
  LEFT JOIN public.profiles pr ON r.user_id = pr.id
  WHERE r.program_id = v_prog.id
    AND r.is_published = true;

  SELECT jsonb_build_object(
    'average_rating', COALESCE(ROUND(AVG(r.rating)::NUMERIC, 1), 5.0),
    'review_count', COUNT(r.id)::INTEGER
  )
  INTO v_rating_summary
  FROM public.reviews r
  WHERE r.program_id = v_prog.id
    AND r.is_published = true;

  SELECT jsonb_agg(
    jsonb_build_object(
      'id', rel.id,
      'slug', rel.slug,
      'title', rel.title,
      'type', rel.type,
      'category', rel.category,
      'short_description', rel.short_description,
      'price_paise', rel.price_paise,
      'compare_at_price_paise', rel.compare_at_price_paise,
      'poster_image_url', rel.poster_image_url,
      'poster_srcset', rel.poster_srcset,
      'thumbnail_url', rel.thumbnail_url,
      'thumbnail_srcset', rel.thumbnail_srcset
    )
  )
  INTO v_related
  FROM (
    SELECT *
    FROM public.programs rel
    WHERE rel.id != v_prog.id
      AND rel.category = v_prog.category
      AND rel.deleted_at IS NULL
      AND rel.status IN ('published', 'live')
    ORDER BY rel.sort_order ASC, rel.created_at DESC
    LIMIT 3
  ) rel;

  RETURN jsonb_build_object(
    'id', v_prog.id,
    'slug', v_prog.slug,
    'type', v_prog.type,
    'category', v_prog.category,
    'title', v_prog.title,
    'short_description', v_prog.short_description,
    'description', v_prog.description,
    'cover_image_url', v_prog.cover_image_url,
    'cover_image_alt', v_prog.cover_image_alt,
    'cover_srcset', v_prog.cover_srcset,
    'poster_image_url', v_prog.poster_image_url,
    'poster_image_alt', v_prog.poster_image_alt,
    'poster_srcset', v_prog.poster_srcset,
    'thumbnail_url', v_prog.thumbnail_url,
    'thumbnail_alt', v_prog.thumbnail_alt,
    'thumbnail_srcset', v_prog.thumbnail_srcset,
    'promo_video_url', v_prog.promo_video_url,
    'price_paise', v_prog.price_paise,
    'compare_at_price_paise', v_prog.compare_at_price_paise,
    'status', v_prog.status,
    'starts_at', v_prog.starts_at,
    'ends_at', v_prog.ends_at,
    'enrollment_deadline', v_prog.enrollment_deadline,
    'max_seats', v_prog.max_seats,
    'seats_left', v_seats_left,
    'is_enrolled', v_is_enrolled,
    'is_featured', v_prog.is_featured,
    'is_trending_pinned', v_prog.is_trending_pinned,
    'tags', v_prog.tags,
    'what_you_will_learn', v_prog.what_you_will_learn,
    'faq', v_prog.faq,
    'created_at', v_prog.created_at,
    'sessions', COALESCE(v_sessions, '[]'::jsonb),
    'modules', COALESCE(v_modules, '[]'::jsonb),
    'reviews', COALESCE(v_reviews, '[]'::jsonb),
    'rating_summary', v_rating_summary,
    'related_programs', COALESCE(v_related, '[]'::jsonb)
  );
END;
$$;

DROP FUNCTION IF EXISTS public.enroll_free(UUID);
CREATE FUNCTION public.enroll_free(p_program_id UUID)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql
AS $$
DECLARE
  v_uid UUID;
  v_program public.programs%ROWTYPE;
  v_existing public.enrollments%ROWTYPE;
  v_enrollment_id UUID;
  v_active_seats INTEGER := 0;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required to enroll' USING ERRCODE = '42501';
  END IF;

  PERFORM assert_user_not_blocked(v_uid);

  SELECT * INTO v_program
  FROM public.programs
  WHERE id = p_program_id AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Program not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_program.status NOT IN ('published', 'live') THEN
    RAISE EXCEPTION 'Program is not currently open for enrollment' USING ERRCODE = 'P0001';
  END IF;

  IF v_program.price_paise IS NULL OR v_program.price_paise > 0 THEN
    RAISE EXCEPTION 'Program requires payment and cannot be enrolled for free' USING ERRCODE = 'P0001';
  END IF;

  IF v_program.enrollment_deadline IS NOT NULL AND NOW() > v_program.enrollment_deadline THEN
    RAISE EXCEPTION 'Enrollment deadline for this program has passed' USING ERRCODE = 'P0001';
  END IF;

  IF v_program.ends_at IS NOT NULL AND NOW() > v_program.ends_at THEN
    RAISE EXCEPTION 'This program has already ended' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_existing
  FROM public.enrollments
  WHERE user_id = v_uid AND program_id = p_program_id;

  IF FOUND THEN
    IF v_existing.status = 'active'
       AND (v_existing.access_until IS NULL OR v_existing.access_until > NOW()) THEN
      RETURN jsonb_build_object(
        'ok', true,
        'already_enrolled', true,
        'enrollment_id', v_existing.id,
        'program_id', p_program_id,
        'program_title', v_program.title,
        'slug', v_program.slug,
        'program_slug', v_program.slug
      );
    END IF;

    IF v_existing.status IN ('revoked', 'refunded') THEN
      RAISE EXCEPTION 'Your access to this program was revoked or refunded. Please contact support.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF v_program.max_seats IS NOT NULL THEN
    SELECT COUNT(*) INTO v_active_seats
    FROM public.enrollments
    WHERE program_id = p_program_id
      AND status = 'active'
      AND (access_until IS NULL OR access_until > NOW());

    IF v_active_seats >= v_program.max_seats THEN
      RAISE EXCEPTION 'Cohort is full. No seats remaining' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  PERFORM set_config('app.trusted_enrollment', 'true', true);

  INSERT INTO public.enrollments (
    user_id,
    program_id,
    status,
    enrolled_at,
    source,
    access_until,
    created_at,
    updated_at
  )
  VALUES (
    v_uid,
    p_program_id,
    'active',
    NOW(),
    'coupon_free',
    v_program.ends_at,
    NOW(),
    NOW()
  )
  ON CONFLICT (user_id, program_id) DO UPDATE SET
    status = 'active',
    source = 'coupon_free',
    enrolled_at = NOW(),
    access_until = EXCLUDED.access_until,
    updated_at = NOW()
  RETURNING id INTO v_enrollment_id;

  INSERT INTO public.notifications (
    user_id,
    title,
    body,
    type,
    link_url,
    notification_dedupe_key
  )
  VALUES (
    v_uid,
    'Welcome to ' || v_program.title || '!',
    'Your free enrollment is active. Explore your dashboard and get ready for Day 1.',
    'enrollment',
    '/my-programs?welcome=' || v_program.slug,
    'enroll_welcome:' || p_program_id::text || ':' || v_uid::text
  )
  ON CONFLICT (notification_dedupe_key) DO NOTHING;

  RETURN jsonb_build_object(
    'ok', true,
    'already_enrolled', false,
    'enrollment_id', v_enrollment_id,
    'program_id', p_program_id,
    'program_title', v_program.title,
    'slug', v_program.slug,
    'program_slug', v_program.slug
  );
END;
$$;
REVOKE ALL ON FUNCTION public.enroll_free(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.enroll_free(UUID) TO anon, authenticated, service_role;

DROP FUNCTION IF EXISTS public.register_payment_interest(UUID, TEXT, TEXT);
CREATE FUNCTION public.register_payment_interest(
  p_program_id UUID,
  p_email TEXT,
  p_phone TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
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

  IF NOT EXISTS (
    SELECT 1 FROM public.programs
    WHERE id = p_program_id
      AND deleted_at IS NULL
      AND status IN ('published', 'live')
  ) THEN
    RAISE EXCEPTION 'Program not found or unavailable' USING ERRCODE = 'P0002';
  END IF;

  v_clean_email := LOWER(TRIM(COALESCE(p_email, '')));
  IF v_clean_email = '' OR v_clean_email NOT LIKE '%_@__%.__%' THEN
    RAISE EXCEPTION 'Invalid email address provided' USING ERRCODE = '22023';
  END IF;

  v_clean_phone := NULLIF(TRIM(COALESCE(p_phone, '')), '');

  INSERT INTO public.payment_interest (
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
    phone = CASE
      WHEN EXCLUDED.user_id IS NOT NULL AND payment_interest.user_id = EXCLUDED.user_id
        THEN COALESCE(EXCLUDED.phone, payment_interest.phone)
      WHEN payment_interest.user_id IS NULL
        THEN COALESCE(payment_interest.phone, EXCLUDED.phone)
      ELSE payment_interest.phone
    END;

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
-- 8. Video Progress Bounds & Immediate Session Termination on Revoke / Block
-- ============================================================================
DROP FUNCTION IF EXISTS public.record_video_heartbeat(UUID, INTEGER, INTEGER);
CREATE FUNCTION public.record_video_heartbeat(
  p_session_id UUID,
  p_position_seconds INTEGER,
  p_watched_seconds INTEGER DEFAULT 0
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth, pg_temp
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
  FROM public.video_sessions
  WHERE id = p_session_id AND user_id = v_user_id;

  IF v_session.id IS NULL THEN
    RETURN jsonb_build_object('active', false, 'stop_reason', 'revoked_access');
  END IF;

  IF v_session.is_active IS NOT TRUE THEN
    v_stop_reason := CASE
      WHEN v_session.end_reason IN ('ended_by_new_stream', 'revoked_access', 'blocked', 'timeout') THEN v_session.end_reason
      ELSE 'revoked_access'
    END;
    RETURN jsonb_build_object('active', false, 'stop_reason', v_stop_reason);
  END IF;

  IF v_session.last_heartbeat_at < NOW() - INTERVAL '10 minutes' THEN
    UPDATE public.video_sessions
    SET is_active = false,
        ended_at = NOW(),
        end_reason = 'timeout'
    WHERE id = p_session_id;

    RETURN jsonb_build_object('active', false, 'stop_reason', 'timeout');
  END IF;

  IF v_session.lesson_id IS NOT NULL THEN
    v_access := get_lesson_playback_access(v_session.lesson_id);
    IF COALESCE((v_access->>'allowed')::boolean, false) IS NOT TRUE THEN
      v_access_reason := v_access->>'reason';
      v_stop_reason := CASE
        WHEN v_access_reason = 'blocked' THEN 'blocked'
        ELSE 'revoked_access'
      END;

      UPDATE public.video_sessions
      SET is_active = false,
          ended_at = NOW(),
          end_reason = v_stop_reason
      WHERE id = p_session_id;

      RETURN jsonb_build_object('active', false, 'stop_reason', v_stop_reason);
    END IF;
  ELSIF EXISTS (SELECT 1 FROM public.profiles WHERE id = v_user_id AND is_blocked = true) THEN
    UPDATE public.video_sessions
    SET is_active = false,
        ended_at = NOW(),
        end_reason = 'blocked'
    WHERE id = p_session_id;

    RETURN jsonb_build_object('active', false, 'stop_reason', 'blocked');
  END IF;

  SELECT COALESCE(v.duration_seconds, 0) INTO v_duration
  FROM public.videos v
  WHERE v.id = v_session.video_id;

  IF v_duration > 0 THEN
    v_safe_pos := LEAST(v_safe_pos, v_duration);
  END IF;

  UPDATE public.video_sessions
  SET last_heartbeat_at = NOW(),
      last_heartbeat = NOW(),
      position_seconds = v_safe_pos
  WHERE id = p_session_id;

  IF v_session.lesson_id IS NOT NULL THEN
    INSERT INTO public.lesson_progress (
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
REVOKE ALL ON FUNCTION public.record_video_heartbeat(UUID, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_video_heartbeat(UUID, INTEGER, INTEGER) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.end_video_session(UUID, TEXT, INTEGER);
CREATE FUNCTION public.end_video_session(
  p_session_id UUID,
  p_end_reason TEXT DEFAULT 'user_closed',
  p_position_seconds INTEGER DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth, pg_temp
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
  FROM public.video_sessions
  WHERE id = p_session_id AND user_id = v_user_id;

  IF v_session.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  SELECT COALESCE(v.duration_seconds, 0) INTO v_duration
  FROM public.videos v
  WHERE v.id = v_session.video_id;

  v_safe_pos := CASE
    WHEN p_position_seconds IS NOT NULL THEN GREATEST(0, p_position_seconds)
    ELSE NULL
  END;

  IF v_safe_pos IS NOT NULL AND v_duration > 0 THEN
    v_safe_pos := LEAST(v_safe_pos, v_duration);
  END IF;

  UPDATE public.video_sessions
  SET is_active = false,
      ended_at = COALESCE(ended_at, NOW()),
      end_reason = COALESCE(end_reason, NULLIF(TRIM(p_end_reason), ''), 'user_closed'),
      position_seconds = COALESCE(v_safe_pos, position_seconds)
  WHERE id = p_session_id AND user_id = v_user_id;

  IF v_session.lesson_id IS NOT NULL AND v_safe_pos IS NOT NULL THEN
    INSERT INTO public.lesson_progress (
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
REVOKE ALL ON FUNCTION public.end_video_session(UUID, TEXT, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.end_video_session(UUID, TEXT, INTEGER) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.admin_revoke_enrollment(
  p_enrollment_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql
AS $$
DECLARE
  v_enrollment public.enrollments%ROWTYPE;
  v_program_title TEXT;
  v_user_name TEXT;
  v_entity_label TEXT;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only administrators can revoke enrollments';
  END IF;

  SELECT * INTO v_enrollment
  FROM public.enrollments
  WHERE id = p_enrollment_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Enrollment record not found';
  END IF;

  SELECT title INTO v_program_title FROM public.programs WHERE id = v_enrollment.program_id;
  SELECT COALESCE(full_name, email::text, 'Student') INTO v_user_name FROM public.profiles WHERE id = v_enrollment.user_id;
  v_entity_label := COALESCE(v_program_title, 'Program') || ' - ' || COALESCE(v_user_name, 'Learner');

  PERFORM set_config('app.trusted_enrollment', 'true', true);

  UPDATE public.enrollments
  SET status = 'revoked',
      updated_at = NOW()
  WHERE id = p_enrollment_id;

  -- Immediately end any active video playback streams for the revoked program
  UPDATE public.video_sessions
  SET is_active = false,
      ended_at = NOW(),
      end_reason = 'revoked_access'
  WHERE user_id = v_enrollment.user_id
    AND is_active = true
    AND lesson_id IN (
      SELECT l.id
      FROM public.lessons l
      JOIN public.course_sections cs ON cs.id = l.section_id
      WHERE COALESCE(l.program_id, cs.program_id) = v_enrollment.program_id
    );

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
REVOKE ALL ON FUNCTION public.admin_revoke_enrollment(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_revoke_enrollment(UUID, TEXT) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.admin_set_blocked(
  p_user_id UUID,
  p_blocked BOOLEAN,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, pg_temp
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

  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_user_id) THEN
    RAISE EXCEPTION 'Student profile not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(full_name, email, 'Student') INTO v_student_name FROM public.profiles WHERE id = p_user_id;

  UPDATE public.profiles
  SET
    is_blocked = p_blocked,
    blocked_reason = CASE WHEN p_blocked IS TRUE THEN v_clean_reason ELSE NULL END,
    blocked_at = CASE WHEN p_blocked IS TRUE THEN NOW() ELSE NULL END,
    updated_at = NOW()
  WHERE id = p_user_id;

  IF p_blocked IS TRUE THEN
    UPDATE public.video_sessions
    SET is_active = false,
        ended_at = NOW(),
        end_reason = 'blocked'
    WHERE user_id = p_user_id
      AND is_active = true;
  END IF;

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
REVOKE ALL ON FUNCTION public.admin_set_blocked(UUID, BOOLEAN, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_blocked(UUID, BOOLEAN, TEXT) TO authenticated, service_role;

-- ============================================================================
-- 9. Cleanup Legacy Broken 16-Param upsert_session_with_links Overload
-- ============================================================================
DROP FUNCTION IF EXISTS public.upsert_session_with_links(
  UUID,
  INT,
  TEXT,
  TIMESTAMPTZ,
  UUID,
  TEXT,
  live_platform,
  session_status,
  TEXT,
  TEXT,
  JSONB,
  TEXT,
  TEXT,
  BOOLEAN,
  BOOLEAN,
  BOOLEAN
);
