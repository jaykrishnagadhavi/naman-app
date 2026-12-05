-- Migration: 20261204000001_step14_security_and_free_challenge_hardening.sql
-- Description: Step 14 security hardening and free-challenge enrollment fixes:
--   1. Block suspended users inside has_active_enrollment().
--   2. Restore full server-side guards, FOR UPDATE capacity lock, trusted trigger flag,
--      revocation non-resurrection, and idempotent welcome notifications in enroll_free().
--   3. Harden get_program_enrolled() to require authentication and gate sessions/stats on active enrollment.
--   4. Extend get_my_programs() with challenge progress/today/live metadata directly in SQL.
--   5. Lock down orders direct student inserts & grant_enrollment() execution.
--   6. Drop legacy permissive announcements_select_published policy so drafts stay hidden,
--      and allow pg_cron/service_role in fan_out_scheduled_announcements().
--   7. Fix reviews moderation CHECK constraint, default pending status, and block student self-approval.
--   8. Lock certificates enumeration, validate_coupon() caller/draft probing, task_completions enrollment,
--      attachments UUID path guard, and protect_profile_fields() blocked/email metadata guards.

-- ============================================================================
-- 1. Block suspended users inside has_active_enrollment()
-- ============================================================================
CREATE OR REPLACE FUNCTION public.has_active_enrollment(p_program_id UUID)
RETURNS BOOLEAN
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
STABLE
AS $$
BEGIN
  IF is_staff_or_admin() THEN
    RETURN true;
  END IF;

  IF auth.uid() IS NULL THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.enrollments e
    JOIN public.profiles pr ON pr.id = e.user_id
    WHERE e.user_id = auth.uid()
      AND e.program_id = p_program_id
      AND e.status = 'active'
      AND (e.access_until IS NULL OR e.access_until > NOW())
      AND pr.is_blocked = false
  );
END;
$$;

-- ============================================================================
-- 2. Protect profile blocked_* fields and close empty JWT email bypass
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
  IF auth.role() IS NULL OR (auth.jwt() ->> 'role' = 'service_role') OR is_admin() THEN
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

  IF NEW.email IS DISTINCT FROM OLD.email THEN
    IF v_jwt_email IS NULL OR auth.uid() IS DISTINCT FROM NEW.id OR LOWER(COALESCE(NEW.email::text, '')) IS DISTINCT FROM v_jwt_email THEN
      RAISE EXCEPTION 'Unauthorized: Profile email can only be changed via auth confirmation' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- ============================================================================
-- 3. Restore & harden enroll_free(UUID) for free challenge launch
-- ============================================================================
DROP FUNCTION IF EXISTS public.enroll_free(UUID);
CREATE FUNCTION public.enroll_free(p_program_id UUID)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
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

  -- Lock program row so concurrent free enrolments serialize cleanly around max_seats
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

  -- Check existing enrollment for idempotency vs revocation block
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

  -- Seat capacity check serialized under FOR UPDATE on programs row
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

  -- Signal trusted enrollment to protect_enrollments trigger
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

-- ============================================================================
-- 4. Lock down get_program_enrolled(TEXT) and match client contract
-- ============================================================================
DROP FUNCTION IF EXISTS public.get_program_enrolled(TEXT);
CREATE FUNCTION public.get_program_enrolled(p_slug TEXT)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_uid UUID;
  v_is_staff BOOLEAN := is_staff_or_admin();
  v_program public.programs%ROWTYPE;
  v_enrollment public.enrollments%ROWTYPE;
  v_has_enrollment BOOLEAN := false;
  v_is_active_unexpired BOOLEAN := false;
  v_sessions JSONB := '[]'::jsonb;
  v_today_session JSONB := NULL;
  v_stats JSONB;
  v_total_sessions BIGINT := 0;
  v_completed_tasks BIGINT := 0;
  v_attended_sessions BIGINT := 0;
  v_progress_pct INTEGER := 0;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL AND NOT v_is_staff THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF v_uid IS NOT NULL THEN
    PERFORM assert_user_not_blocked(v_uid);
  END IF;

  SELECT * INTO v_program
  FROM public.programs
  WHERE slug = NULLIF(TRIM(COALESCE(p_slug, '')), '')
    AND deleted_at IS NULL;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- Never expose draft/unpublished programs to non-staff
  IF NOT v_is_staff AND v_program.status NOT IN ('published', 'live', 'completed', 'archived') THEN
    RETURN NULL;
  END IF;

  IF v_uid IS NOT NULL THEN
    SELECT * INTO v_enrollment
    FROM public.enrollments
    WHERE user_id = v_uid
      AND program_id = v_program.id;

    v_has_enrollment := FOUND;
    v_is_active_unexpired := FOUND
      AND v_enrollment.status = 'active'
      AND (v_enrollment.access_until IS NULL OR v_enrollment.access_until > NOW());
  END IF;

  -- Non-enrolled users never see session schedules, progress, or link presence flags here
  IF NOT v_is_active_unexpired AND NOT v_is_staff THEN
    RETURN jsonb_build_object(
      'program', jsonb_build_object(
        'id', v_program.id,
        'title', v_program.title,
        'slug', v_program.slug,
        'type', v_program.type,
        'category', v_program.category,
        'status', v_program.status,
        'short_description', v_program.short_description,
        'price_paise', v_program.price_paise
      ),
      'is_enrolled', v_has_enrollment,
      'enrollment', CASE
        WHEN v_has_enrollment THEN jsonb_build_object(
          'id', v_enrollment.id,
          'status', v_enrollment.status,
          'enrolled_at', v_enrollment.enrolled_at,
          'access_until', v_enrollment.access_until,
          'source', v_enrollment.source
        )
        ELSE NULL
      END,
      'sessions', '[]'::jsonb,
      'today_session', NULL,
      'stats', jsonb_build_object(
        'total_sessions', 0,
        'completed_tasks', 0,
        'attended_sessions', 0,
        'progress_pct', 0
      )
    );
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', s.id,
        'day_number', s.day_number,
        'title', s.title,
        'description', s.description,
        'scheduled_at', s.scheduled_at,
        'live_platform', s.live_platform,
        'status', s.status,
        'task_title', s.task_title,
        'task_body', s.task_body,
        'resources', COALESCE(s.resources, '[]'::jsonb),
        'attended', EXISTS (
          SELECT 1 FROM public.session_attendance sa
          WHERE sa.session_id = s.id AND sa.user_id = v_uid
        ),
        'task_completed', EXISTS (
          SELECT 1 FROM public.task_completions tc
          WHERE tc.session_id = s.id AND tc.user_id = v_uid AND tc.completed = true
        ),
        'is_attended', EXISTS (
          SELECT 1 FROM public.session_attendance sa
          WHERE sa.session_id = s.id AND sa.user_id = v_uid
        ),
        'is_task_completed', EXISTS (
          SELECT 1 FROM public.task_completions tc
          WHERE tc.session_id = s.id AND tc.user_id = v_uid AND tc.completed = true
        ),
        'has_live_link', EXISTS (
          SELECT 1 FROM public.session_links sl
          WHERE sl.session_id = s.id
            AND sl.live_url IS NOT NULL
            AND BTRIM(sl.live_url) <> ''
            AND sl.link_published_at IS NOT NULL
        ),
        'has_recording', EXISTS (
          SELECT 1 FROM public.session_links sl
          WHERE sl.session_id = s.id
            AND sl.recording_visible = true
            AND sl.recording_url IS NOT NULL
            AND BTRIM(sl.recording_url) <> ''
        )
      )
      ORDER BY s.day_number ASC
    ),
    '[]'::jsonb
  )
  INTO v_sessions
  FROM public.program_sessions s
  WHERE s.program_id = v_program.id;

  SELECT
    COUNT(*),
    COUNT(*) FILTER (
      WHERE EXISTS (
        SELECT 1 FROM public.task_completions tc
        WHERE tc.session_id = s.id AND tc.user_id = v_uid AND tc.completed = true
      )
    ),
    COUNT(*) FILTER (
      WHERE EXISTS (
        SELECT 1 FROM public.session_attendance sa
        WHERE sa.session_id = s.id AND sa.user_id = v_uid
      )
    )
  INTO v_total_sessions, v_completed_tasks, v_attended_sessions
  FROM public.program_sessions s
  WHERE s.program_id = v_program.id;

  IF v_total_sessions > 0 THEN
    v_progress_pct := LEAST(100, ROUND((GREATEST(v_attended_sessions, v_completed_tasks)::numeric / v_total_sessions::numeric) * 100)::int);
  END IF;

  SELECT elem INTO v_today_session
  FROM jsonb_array_elements(v_sessions) AS elem
  ORDER BY
    CASE
      WHEN elem->>'status' = 'live' THEN 0
      WHEN ((elem->>'scheduled_at')::timestamptz AT TIME ZONE 'Asia/Kolkata')::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date THEN 1
      WHEN (elem->>'scheduled_at')::timestamptz >= NOW() THEN 2
      ELSE 3
    END ASC,
    (elem->>'day_number')::int ASC
  LIMIT 1;

  v_stats := jsonb_build_object(
    'total_sessions', v_total_sessions,
    'completed_tasks', v_completed_tasks,
    'attended_sessions', v_attended_sessions,
    'progress_pct', v_progress_pct
  );

  RETURN jsonb_build_object(
    'program', jsonb_build_object(
      'id', v_program.id,
      'type', v_program.type,
      'category', v_program.category,
      'title', v_program.title,
      'slug', v_program.slug,
      'short_description', v_program.short_description,
      'description', v_program.description,
      'cover_image_url', v_program.cover_image_url,
      'poster_image_url', v_program.poster_image_url,
      'thumbnail_url', v_program.thumbnail_url,
      'promo_video_url', v_program.promo_video_url,
      'price_paise', v_program.price_paise,
      'status', v_program.status,
      'starts_at', v_program.starts_at,
      'ends_at', v_program.ends_at,
      'enrollment_deadline', v_program.enrollment_deadline,
      'what_you_will_learn', v_program.what_you_will_learn,
      'faq', v_program.faq
    ),
    'is_enrolled', CASE WHEN v_has_enrollment THEN true ELSE v_is_staff END,
    'enrollment', CASE
      WHEN v_has_enrollment THEN jsonb_build_object(
        'id', v_enrollment.id,
        'status', v_enrollment.status,
        'enrolled_at', v_enrollment.enrolled_at,
        'access_until', v_enrollment.access_until,
        'source', v_enrollment.source
      )
      ELSE NULL
    END,
    'sessions', v_sessions,
    'today_session', v_today_session,
    'stats', v_stats
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_program_enrolled(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_program_enrolled(TEXT) TO authenticated, service_role;

-- ============================================================================
-- 5. Enhance get_my_programs() with challenge progress/today/live summaries
-- ============================================================================
DROP FUNCTION IF EXISTS public.get_my_programs();
CREATE FUNCTION public.get_my_programs()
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
        'total_sessions', CASE
          WHEN p.type = 'challenge' THEN (
            SELECT COUNT(*) FROM public.program_sessions ps WHERE ps.program_id = p.id
          )
          ELSE NULL
        END,
        'completed_sessions', CASE
          WHEN p.type = 'challenge' THEN (
            SELECT COUNT(*) FROM public.program_sessions ps
            WHERE ps.program_id = p.id
              AND (
                EXISTS (SELECT 1 FROM public.session_attendance sa WHERE sa.session_id = ps.id AND sa.user_id = v_uid)
                OR EXISTS (SELECT 1 FROM public.task_completions tc WHERE tc.session_id = ps.id AND tc.user_id = v_uid AND tc.completed = true)
              )
          )
          ELSE NULL
        END,
        'has_today_session', CASE
          WHEN p.type = 'challenge' THEN EXISTS (
            SELECT 1 FROM public.program_sessions ps
            WHERE ps.program_id = p.id
              AND (ps.scheduled_at AT TIME ZONE 'Asia/Kolkata')::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date
          )
          ELSE false
        END,
        'is_live_now', CASE
          WHEN p.type = 'challenge' THEN EXISTS (
            SELECT 1 FROM public.program_sessions ps
            WHERE ps.program_id = p.id AND ps.status = 'live'
          )
          ELSE false
        END,
        'next_session', CASE
          WHEN p.type = 'challenge' THEN (
            SELECT jsonb_build_object(
              'id', ps.id,
              'day_number', ps.day_number,
              'title', ps.title,
              'scheduled_at', ps.scheduled_at,
              'live_platform', ps.live_platform,
              'status', ps.status
            )
            FROM public.program_sessions ps
            WHERE ps.program_id = p.id
              AND (ps.status = 'live' OR ps.scheduled_at >= (NOW() - INTERVAL '6 hours'))
            ORDER BY
              CASE WHEN ps.status = 'live' THEN 0 ELSE 1 END ASC,
              ps.scheduled_at ASC
            LIMIT 1
          )
          ELSE NULL
        END,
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
              FROM public.lessons l2
              JOIN public.course_sections cs2 ON cs2.id = l2.section_id
              LEFT JOIN public.lesson_media lm2 ON lm2.lesson_id = l2.id
              LEFT JOIN public.videos v2 ON v2.id = lm2.video_id
              LEFT JOIN public.lesson_progress lp2 ON lp2.lesson_id = l2.id AND lp2.user_id = v_uid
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
          FROM public.lessons l
          JOIN public.course_sections cs ON cs.id = l.section_id
          LEFT JOIN public.lesson_progress lp ON lp.lesson_id = l.id AND lp.user_id = v_uid
          WHERE cs.program_id = p.id
            AND l.is_published = true
        ) ELSE NULL END
      )
      ORDER BY e.enrolled_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_programs
  FROM public.enrollments e
  JOIN public.programs p ON p.id = e.program_id
  WHERE e.user_id = v_uid
    AND e.status = 'active'
    AND p.deleted_at IS NULL;

  RETURN v_programs;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_programs() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_programs() TO authenticated, service_role;

-- ============================================================================
-- 6. Block forged student orders & direct grant_enrollment calls
-- ============================================================================
DROP POLICY IF EXISTS "orders_insert_own" ON public.orders;

DROP FUNCTION IF EXISTS public.grant_enrollment(UUID, TEXT, TEXT, INTEGER, TEXT, JSONB);
CREATE FUNCTION public.grant_enrollment(
  p_order_id UUID,
  p_razorpay_payment_id TEXT DEFAULT NULL,
  p_razorpay_signature TEXT DEFAULT NULL,
  p_amount_paise INTEGER DEFAULT NULL,
  p_method TEXT DEFAULT 'razorpay',
  p_raw_payload JSONB DEFAULT '{}'::jsonb
)
RETURNS public.enrollments
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_payment public.payments%ROWTYPE;
  v_enrollment public.enrollments%ROWTYPE;
  v_bundle_item RECORD;
  v_coupon public.coupons%ROWTYPE;
  v_program_title TEXT;
BEGIN
  IF auth.role() IS NOT NULL
     AND (auth.jwt() ->> 'role') IS DISTINCT FROM 'service_role'
     AND NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only checkout services and administrators may grant enrollments'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found with ID %', p_order_id;
  END IF;

  IF v_order.status = 'paid' THEN
    IF v_order.program_id IS NOT NULL THEN
      SELECT * INTO v_enrollment FROM public.enrollments
      WHERE user_id = v_order.user_id AND program_id = v_order.program_id;
      IF FOUND THEN
        RETURN v_enrollment;
      END IF;
    END IF;
  END IF;

  IF p_razorpay_payment_id IS NOT NULL THEN
    INSERT INTO public.payments (
      order_id,
      razorpay_payment_id,
      razorpay_signature,
      method,
      amount_paise,
      status,
      raw_payload,
      captured_at
    )
    VALUES (
      v_order.id,
      p_razorpay_payment_id,
      p_razorpay_signature,
      p_method,
      COALESCE(p_amount_paise, v_order.amount_paise),
      'captured',
      p_raw_payload,
      NOW()
    )
    ON CONFLICT (razorpay_payment_id) DO UPDATE SET
      status = 'captured',
      updated_at = NOW()
    RETURNING * INTO v_payment;
  END IF;

  UPDATE public.orders
  SET status = 'paid', updated_at = NOW()
  WHERE id = v_order.id;

  IF v_order.coupon_id IS NOT NULL THEN
    SELECT * INTO v_coupon FROM public.coupons WHERE id = v_order.coupon_id FOR UPDATE;
    IF FOUND THEN
      INSERT INTO public.coupon_redemptions (
        coupon_id,
        user_id,
        order_id,
        discount_paise
      )
      VALUES (
        v_coupon.id,
        v_order.user_id,
        v_order.id,
        v_order.discount_paise
      )
      ON CONFLICT DO NOTHING;

      UPDATE public.coupons
      SET used_count = used_count + 1, updated_at = NOW()
      WHERE id = v_coupon.id;
    END IF;
  END IF;

  PERFORM set_config('app.trusted_enrollment', 'true', true);

  IF v_order.program_id IS NOT NULL THEN
    SELECT title INTO v_program_title FROM public.programs WHERE id = v_order.program_id;

    INSERT INTO public.enrollments (
      user_id,
      program_id,
      status,
      payment_id,
      order_id,
      enrolled_at,
      source
    )
    VALUES (
      v_order.user_id,
      v_order.program_id,
      'active',
      v_payment.id,
      v_order.id,
      NOW(),
      CASE WHEN v_order.amount_paise = 0 THEN 'coupon_free'::enrollment_source ELSE 'paid'::enrollment_source END
    )
    ON CONFLICT (user_id, program_id) DO UPDATE SET
      status = 'active',
      payment_id = COALESCE(EXCLUDED.payment_id, public.enrollments.payment_id),
      order_id = EXCLUDED.order_id,
      updated_at = NOW()
    RETURNING * INTO v_enrollment;

    INSERT INTO public.notifications (user_id, title, body, type, link_url, notification_dedupe_key)
    VALUES (
      v_order.user_id,
      'Welcome to ' || COALESCE(v_program_title, 'your program') || '!',
      'Your enrollment is now active. Visit My Programs to start learning.',
      'enrollment',
      '/my-programs',
      'grant_welcome:' || v_order.id::text || ':' || v_order.program_id::text
    )
    ON CONFLICT (notification_dedupe_key) DO NOTHING;

    RETURN v_enrollment;
  END IF;

  IF v_order.bundle_id IS NOT NULL THEN
    FOR v_bundle_item IN
      SELECT bi.program_id, p.title FROM public.bundle_items bi
      JOIN public.programs p ON bi.program_id = p.id
      WHERE bi.bundle_id = v_order.bundle_id
    LOOP
      INSERT INTO public.enrollments (
        user_id,
        program_id,
        status,
        payment_id,
        order_id,
        enrolled_at,
        source
      )
      VALUES (
        v_order.user_id,
        v_bundle_item.program_id,
        'active',
        v_payment.id,
        v_order.id,
        NOW(),
        'paid'::enrollment_source
      )
      ON CONFLICT (user_id, program_id) DO UPDATE SET
        status = 'active',
        payment_id = COALESCE(EXCLUDED.payment_id, public.enrollments.payment_id),
        order_id = EXCLUDED.order_id,
        updated_at = NOW()
      RETURNING * INTO v_enrollment;
    END LOOP;

    RETURN v_enrollment;
  END IF;

  RETURN v_enrollment;
END;
$$;

REVOKE ALL ON FUNCTION public.grant_enrollment(UUID, TEXT, TEXT, INTEGER, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.grant_enrollment(UUID, TEXT, TEXT, INTEGER, TEXT, JSONB) TO authenticated, service_role;

-- ============================================================================
-- 7. Remove legacy draft-leaking announcements policy & unblock pg_cron fanout
-- ============================================================================
DROP POLICY IF EXISTS "announcements_select_published" ON public.announcements;

DROP FUNCTION IF EXISTS public.fan_out_scheduled_announcements();
CREATE FUNCTION public.fan_out_scheduled_announcements()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_announcement public.announcements%ROWTYPE;
  v_target_user RECORD;
  v_total_announcements INTEGER := 0;
  v_total_notifications INTEGER := 0;
  v_dedupe_key TEXT;
BEGIN
  IF auth.role() IS NOT NULL
     AND (auth.jwt() ->> 'role') IS DISTINCT FROM 'service_role'
     AND NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only staff or administrators can trigger announcement fan-out'
      USING ERRCODE = '42501';
  END IF;

  FOR v_announcement IN
    SELECT *
    FROM public.announcements
    WHERE is_draft = false
      AND fanned_out_at IS NULL
      AND publish_at <= NOW()
    ORDER BY publish_at ASC
  LOOP
    v_total_announcements := v_total_announcements + 1;

    FOR v_target_user IN
      SELECT DISTINCT p.id AS user_id
      FROM public.profiles p
      WHERE (
        v_announcement.audience = 'all'
        OR (
          v_announcement.audience = 'program'
          AND EXISTS (
            SELECT 1 FROM public.enrollments e
            WHERE e.user_id = p.id
              AND e.program_id = v_announcement.program_id
              AND e.status = 'active'
              AND (e.access_until IS NULL OR e.access_until > NOW())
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

      INSERT INTO public.notifications (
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

    UPDATE public.announcements
    SET fanned_out_at = NOW(), updated_at = NOW()
    WHERE id = v_announcement.id;

    PERFORM public.write_audit(
      actor => auth.uid(),
      action => 'announcement.fan_out_auto',
      entity => 'announcements',
      entity_id => v_announcement.id::text,
      entity_name => v_announcement.title,
      diff => jsonb_build_object('audience', v_announcement.audience, 'fanned_out_at', NOW())
    );
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'announcements_processed', v_total_announcements,
    'notifications_created', v_total_notifications
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fan_out_scheduled_announcements() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fan_out_scheduled_announcements() TO authenticated, service_role;

-- ============================================================================
-- 8. Reviews moderation hardening & CHECK constraint alignment
-- ============================================================================
ALTER TABLE public.reviews
  ALTER COLUMN status SET DEFAULT 'pending';

ALTER TABLE public.reviews
  DROP CONSTRAINT IF EXISTS reviews_status_check;

ALTER TABLE public.reviews
  ADD CONSTRAINT reviews_status_check CHECK (status IN ('pending', 'approved', 'hidden', 'rejected'));

CREATE OR REPLACE FUNCTION public.protect_review_moderation()
RETURNS TRIGGER
SECURITY DEFINER
SET search_path = public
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

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_review_moderation ON public.reviews;
CREATE TRIGGER trg_protect_review_moderation
  BEFORE INSERT OR UPDATE ON public.reviews
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_review_moderation();

DROP FUNCTION IF EXISTS public.admin_moderate_review(UUID, TEXT);
CREATE FUNCTION public.admin_moderate_review(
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

  IF p_status NOT IN ('approved', 'hidden', 'rejected', 'pending') THEN
    RAISE EXCEPTION 'Invalid review status: %', p_status USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.reviews WHERE id = p_review_id) THEN
    RAISE EXCEPTION 'Review not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT p.title INTO v_prog_title
  FROM public.reviews r
  LEFT JOIN public.programs p ON p.id = r.program_id
  WHERE r.id = p_review_id;

  UPDATE public.reviews
  SET
    status = p_status,
    is_published = (p_status = 'approved'),
    updated_at = NOW()
  WHERE id = p_review_id;

  PERFORM public.write_audit(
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

REVOKE ALL ON FUNCTION public.admin_moderate_review(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_moderate_review(UUID, TEXT) TO authenticated, service_role;

-- ============================================================================
-- 9. Certificates isolation (no anonymous full-table scan)
-- ============================================================================
DROP POLICY IF EXISTS "certificates_select_public" ON public.certificates;
DROP POLICY IF EXISTS "certificates_select_own_or_staff" ON public.certificates;
CREATE POLICY "certificates_select_own_or_staff"
  ON public.certificates FOR SELECT
  USING (user_id = auth.uid() OR is_staff_or_admin());

DROP FUNCTION IF EXISTS public.verify_certificate(TEXT);
CREATE FUNCTION public.verify_certificate(p_code TEXT)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_clean_code TEXT := TRIM(COALESCE(p_code, ''));
  v_row RECORD;
BEGIN
  IF v_clean_code = '' THEN
    RETURN jsonb_build_object('valid', false);
  END IF;

  SELECT c.certificate_code, c.title, c.issued_at, pr.full_name AS recipient_name, p.title AS program_title
  INTO v_row
  FROM public.certificates c
  JOIN public.profiles pr ON pr.id = c.user_id
  JOIN public.programs p ON p.id = c.program_id
  WHERE c.certificate_code = v_clean_code;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('valid', false);
  END IF;

  RETURN jsonb_build_object(
    'valid', true,
    'certificate_code', v_row.certificate_code,
    'title', v_row.title,
    'issued_at', v_row.issued_at,
    'recipient_name', v_row.recipient_name,
    'program_title', v_row.program_title
  );
END;
$$;

REVOKE ALL ON FUNCTION public.verify_certificate(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_certificate(TEXT) TO anon, authenticated, service_role;

-- ============================================================================
-- 10. Coupons caller/draft hardening + Task completion enrollment guard
-- ============================================================================
DROP FUNCTION IF EXISTS public.validate_coupon(TEXT, UUID, UUID);
CREATE FUNCTION public.validate_coupon(
  p_code TEXT,
  p_program_id UUID,
  p_user_id UUID DEFAULT auth.uid()
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_clean_code TEXT;
  v_effective_uid UUID;
  v_coupon public.coupons%ROWTYPE;
  v_program public.programs%ROWTYPE;
  v_user_redemptions BIGINT := 0;
  v_discount_paise INTEGER := 0;
  v_final_price_paise INTEGER := 0;
BEGIN
  IF auth.uid() IS NULL AND (auth.jwt() ->> 'role') IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Authentication required to validate coupon' USING ERRCODE = '42501';
  END IF;

  v_effective_uid := CASE
    WHEN is_staff_or_admin() OR (auth.jwt() ->> 'role') = 'service_role' THEN COALESCE(p_user_id, auth.uid())
    ELSE auth.uid()
  END;

  v_clean_code := UPPER(TRIM(COALESCE(p_code, '')));
  IF v_clean_code = '' THEN
    RETURN jsonb_build_object('valid', false, 'error_code', 'EMPTY_CODE', 'message', 'Please enter a coupon code');
  END IF;

  SELECT * INTO v_program FROM public.programs WHERE id = p_program_id AND deleted_at IS NULL;
  IF NOT FOUND OR (NOT is_staff_or_admin() AND v_program.status NOT IN ('published', 'live')) THEN
    RETURN jsonb_build_object('valid', false, 'error_code', 'PROGRAM_NOT_FOUND', 'message', 'Program not found or unavailable');
  END IF;

  SELECT * INTO v_coupon FROM public.coupons WHERE code = v_clean_code;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('valid', false, 'error_code', 'INVALID_CODE', 'message', 'Coupon code is invalid or does not exist');
  END IF;

  IF NOT v_coupon.is_active THEN
    RETURN jsonb_build_object('valid', false, 'error_code', 'INACTIVE', 'message', 'This coupon is no longer active');
  END IF;

  IF v_coupon.valid_from > NOW() THEN
    RETURN jsonb_build_object('valid', false, 'error_code', 'NOT_YET_VALID', 'message', 'This coupon is not valid yet');
  END IF;

  IF v_coupon.valid_until IS NOT NULL AND v_coupon.valid_until < NOW() THEN
    RETURN jsonb_build_object('valid', false, 'error_code', 'EXPIRED', 'message', 'This coupon has expired');
  END IF;

  IF v_coupon.max_uses IS NOT NULL AND v_coupon.used_count >= v_coupon.max_uses THEN
    RETURN jsonb_build_object('valid', false, 'error_code', 'MAX_USES_REACHED', 'message', 'This coupon has reached its maximum redemptions limit');
  END IF;

  IF v_coupon.applicable_program_ids IS NOT NULL
     AND array_length(v_coupon.applicable_program_ids, 1) > 0
     AND NOT (p_program_id = ANY(v_coupon.applicable_program_ids)) THEN
    RETURN jsonb_build_object('valid', false, 'error_code', 'PROGRAM_NOT_ELIGIBLE', 'message', 'This coupon cannot be applied to this program');
  END IF;

  IF v_effective_uid IS NOT NULL THEN
    SELECT COUNT(*) INTO v_user_redemptions
    FROM public.coupon_redemptions
    WHERE coupon_id = v_coupon.id AND user_id = v_effective_uid;

    IF v_user_redemptions >= v_coupon.per_user_limit THEN
      RETURN jsonb_build_object('valid', false, 'error_code', 'USER_LIMIT_REACHED', 'message', 'You have already redeemed this coupon the maximum number of times');
    END IF;
  END IF;

  IF v_coupon.discount_type = 'percent' THEN
    v_discount_paise := ROUND((v_program.price_paise * v_coupon.value) / 100.0)::integer;
  ELSE
    v_discount_paise := LEAST(v_program.price_paise, v_coupon.value);
  END IF;

  v_discount_paise := GREATEST(0, LEAST(v_discount_paise, v_program.price_paise));
  v_final_price_paise := v_program.price_paise - v_discount_paise;

  RETURN jsonb_build_object(
    'valid', true,
    'coupon_id', v_coupon.id,
    'code', v_coupon.code,
    'discount_type', v_coupon.discount_type,
    'value', v_coupon.value,
    'discount_value', v_coupon.value,
    'original_price_paise', v_program.price_paise,
    'discount_paise', v_discount_paise,
    'final_price_paise', v_final_price_paise,
    'message', 'Coupon applied successfully!'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.validate_coupon(TEXT, UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.validate_coupon(TEXT, UUID, UUID) TO authenticated, service_role;

-- Task completion RLS & RPC enrollment guard
DROP POLICY IF EXISTS "task_completions_insert_owner" ON public.task_completions;
CREATE POLICY "task_completions_insert_owner"
  ON public.task_completions FOR INSERT
  WITH CHECK (
    auth.uid() = user_id
    AND has_active_enrollment((SELECT ps.program_id FROM public.program_sessions ps WHERE ps.id = task_completions.session_id))
  );

DROP POLICY IF EXISTS "task_completions_update_owner" ON public.task_completions;
CREATE POLICY "task_completions_update_owner"
  ON public.task_completions FOR UPDATE
  USING (
    auth.uid() = user_id
    AND has_active_enrollment((SELECT ps.program_id FROM public.program_sessions ps WHERE ps.id = task_completions.session_id))
  )
  WITH CHECK (
    auth.uid() = user_id
    AND has_active_enrollment((SELECT ps.program_id FROM public.program_sessions ps WHERE ps.id = task_completions.session_id))
  );

DROP POLICY IF EXISTS "task_completions_delete_owner" ON public.task_completions;
CREATE POLICY "task_completions_delete_owner"
  ON public.task_completions FOR DELETE
  USING (auth.uid() = user_id);

DROP FUNCTION IF EXISTS public.complete_task(UUID, BOOLEAN);
CREATE FUNCTION public.complete_task(p_session_id UUID, p_completed BOOLEAN)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_uid UUID;
  v_program_id UUID;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  PERFORM assert_user_not_blocked(v_uid);

  SELECT program_id INTO v_program_id
  FROM public.program_sessions
  WHERE id = p_session_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT has_active_enrollment(v_program_id) THEN
    RAISE EXCEPTION 'Active enrollment required to update daily task completion' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.task_completions (
    user_id,
    session_id,
    completed,
    completed_at,
    updated_at
  )
  VALUES (
    v_uid,
    p_session_id,
    p_completed,
    CASE WHEN p_completed THEN NOW() ELSE NULL END,
    NOW()
  )
  ON CONFLICT (user_id, session_id) DO UPDATE SET
    completed = EXCLUDED.completed,
    completed_at = EXCLUDED.completed_at,
    updated_at = NOW();

  RETURN jsonb_build_object(
    'ok', true,
    'session_id', p_session_id,
    'completed', p_completed
  );
END;
$$;

REVOKE ALL ON FUNCTION public.complete_task(UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_task(UUID, BOOLEAN) TO authenticated, service_role;

-- ============================================================================
-- 11. Guard attachments UUID storage path cast against 22P02 exceptions
-- ============================================================================
DROP POLICY IF EXISTS "attachments_authorized_read" ON storage.objects;
CREATE POLICY "attachments_authorized_read"
  ON storage.objects FOR SELECT
  USING (
    bucket_id = 'attachments'
    AND (
      is_staff_or_admin()
      OR (
        auth.uid() IS NOT NULL
        AND (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND has_active_enrollment(((storage.foldername(name))[1])::uuid)
      )
    )
  );
