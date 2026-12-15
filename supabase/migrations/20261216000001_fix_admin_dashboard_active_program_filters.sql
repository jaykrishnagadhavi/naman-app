-- Migration: 20261216000001_fix_admin_dashboard_active_program_filters.sql
-- Purpose: Ensure Admin Studio dashboard counters, today's sessions, missing-link alerts,
--          top programmes, payment demand, and attendance rates exclude archived, soft-deleted,
--          draft, and completed programmes and count only valid unexpired active enrollments,
--          while preserving all historical sessions, financial records, and audit logs.

CREATE OR REPLACE FUNCTION public.admin_attendance_report(
  p_program_id UUID,
  p_session_id UUID DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_total_enrolled BIGINT;
  v_sessions JSONB;
  v_students JSONB;
  v_avg_attendance_rate NUMERIC := 0.0;
  v_avg_task_rate NUMERIC := 0.0;
BEGIN
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'ACCESS_DENIED: Admin or staff role required' USING ERRCODE = '42501';
  END IF;

  -- 1. Total valid unexpired active enrolled students for this program
  SELECT COUNT(DISTINCT user_id)
  INTO v_total_enrolled
  FROM public.enrollments
  WHERE program_id = p_program_id
    AND status = 'active'
    AND (access_until IS NULL OR access_until > NOW());

  -- 2. Per-session attendance & task completions (preserving historical session data)
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'session_id', s.id,
        'day_number', s.day_number,
        'title', s.title,
        'scheduled_at', s.scheduled_at,
        'status', s.status,
        'total_enrolled', v_total_enrolled,
        'attended_count', COALESCE(att.attended_cnt, 0),
        'attendance_rate_percent', CASE WHEN v_total_enrolled > 0
          THEN ROUND((COALESCE(att.attended_cnt, 0)::numeric / v_total_enrolled) * 100, 1)
          ELSE 0.0 END,
        'tasks_completed_count', COALESCE(tc.tasks_cnt, 0),
        'task_completion_rate_percent', CASE WHEN v_total_enrolled > 0
          THEN ROUND((COALESCE(tc.tasks_cnt, 0)::numeric / v_total_enrolled) * 100, 1)
          ELSE 0.0 END
      )
      ORDER BY s.day_number ASC
    ),
    '[]'::jsonb
  )
  INTO v_sessions
  FROM public.program_sessions s
  LEFT JOIN (
    SELECT session_id, COUNT(*) AS attended_cnt
    FROM public.session_attendance
    GROUP BY session_id
  ) att ON att.session_id = s.id
  LEFT JOIN (
    SELECT session_id, COUNT(*) AS tasks_cnt
    FROM public.task_completions
    WHERE completed = true
    GROUP BY session_id
  ) tc ON tc.session_id = s.id
  WHERE s.program_id = p_program_id
    AND (p_session_id IS NULL OR s.id = p_session_id);

  -- 3. Per-student engagement breakdown for valid unexpired active enrollments
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'user_id', st.user_id,
        'full_name', st.full_name,
        'email', st.email,
        'phone', st.phone,
        'enrolled_at', st.enrolled_at,
        'total_sessions', st.total_prog_sessions,
        'sessions_attended', st.sessions_attended,
        'attendance_rate_percent', st.att_rate,
        'tasks_completed', st.tasks_completed,
        'task_completion_rate_percent', st.task_rate,
        'is_low_engagement', (st.att_rate < 30.0 OR st.task_rate < 30.0)
      )
      ORDER BY st.att_rate DESC, st.full_name ASC
    ),
    '[]'::jsonb
  )
  INTO v_students
  FROM (
    SELECT
      e.user_id,
      p.full_name,
      u.email,
      p.phone,
      e.enrolled_at,
      (SELECT COUNT(*) FROM public.program_sessions ps WHERE ps.program_id = p_program_id) AS total_prog_sessions,
      COUNT(DISTINCT sa.session_id) AS sessions_attended,
      CASE WHEN (SELECT COUNT(*) FROM public.program_sessions ps WHERE ps.program_id = p_program_id) > 0
        THEN ROUND((COUNT(DISTINCT sa.session_id)::numeric / (SELECT COUNT(*) FROM public.program_sessions ps WHERE ps.program_id = p_program_id)) * 100, 1)
        ELSE 0.0 END AS att_rate,
      COUNT(DISTINCT tc.session_id) FILTER (WHERE tc.completed = true) AS tasks_completed,
      CASE WHEN (SELECT COUNT(*) FROM public.program_sessions ps WHERE ps.program_id = p_program_id) > 0
        THEN ROUND((COUNT(DISTINCT tc.session_id) FILTER (WHERE tc.completed = true)::numeric / (SELECT COUNT(*) FROM public.program_sessions ps WHERE ps.program_id = p_program_id)) * 100, 1)
        ELSE 0.0 END AS task_rate
    FROM public.enrollments e
    JOIN public.profiles p ON p.id = e.user_id
    LEFT JOIN auth.users u ON u.id = e.user_id
    LEFT JOIN public.program_sessions ps ON ps.program_id = p_program_id
    LEFT JOIN public.session_attendance sa ON sa.session_id = ps.id AND sa.user_id = e.user_id
    LEFT JOIN public.task_completions tc ON tc.session_id = ps.id AND tc.user_id = e.user_id
    WHERE e.program_id = p_program_id
      AND e.status = 'active'
      AND (e.access_until IS NULL OR e.access_until > NOW())
    GROUP BY e.user_id, p.full_name, u.email, p.phone, e.enrolled_at
  ) st;

  -- 4. Overall averages
  SELECT
    COALESCE(ROUND(AVG((s->>'attendance_rate_percent')::numeric), 1), 0.0),
    COALESCE(ROUND(AVG((s->>'task_completion_rate_percent')::numeric), 1), 0.0)
  INTO v_avg_attendance_rate, v_avg_task_rate
  FROM jsonb_array_elements(v_sessions) s;

  RETURN jsonb_build_object(
    'summary', jsonb_build_object(
      'program_id', p_program_id,
      'total_enrolled', v_total_enrolled,
      'avg_attendance_rate', v_avg_attendance_rate,
      'avg_task_rate', v_avg_task_rate
    ),
    'sessions', v_sessions,
    'students', v_students
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_dashboard_stats(p_range TEXT DEFAULT '30d')
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_programs_by_status JSONB;
  v_signups_chart JSONB;
  v_enrolments_chart JSONB;
  v_active_enrolments BIGINT;
  v_sessions_today JSONB;
  v_missing_links_count BIGINT;
  v_payment_interest JSONB;
  v_top_programs JSONB;
  v_pending_reviews BIGINT;
  v_pending_deletions BIGINT;
  v_blocked_students BIGINT;
  v_overall_attendance_rate NUMERIC := 0.0;
  v_interval INTERVAL;
BEGIN
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'ACCESS_DENIED: Admin or staff role required' USING ERRCODE = '42501';
  END IF;

  v_interval := CASE
    WHEN p_range = '7d' THEN INTERVAL '7 days'
    WHEN p_range = '90d' THEN INTERVAL '90 days'
    WHEN p_range = 'all' THEN INTERVAL '10 years'
    ELSE INTERVAL '30 days'
  END;

  -- 1. Non-deleted catalogue counts by status
  SELECT jsonb_build_object(
    'draft', COUNT(*) FILTER (WHERE status = 'draft'),
    'published', COUNT(*) FILTER (WHERE status = 'published'),
    'live', COUNT(*) FILTER (WHERE status = 'live'),
    'completed', COUNT(*) FILTER (WHERE status = 'completed'),
    'archived', COUNT(*) FILTER (WHERE status = 'archived')
  )
  INTO v_programs_by_status
  FROM public.programs
  WHERE deleted_at IS NULL;

  -- 2. Signups chart (historical signups preserved)
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'date', d.day::date,
        'count', COALESCE(cnt.c, 0)
      )
      ORDER BY d.day ASC
    ),
    '[]'::jsonb
  )
  INTO v_signups_chart
  FROM generate_series(
    CURRENT_DATE - (CASE WHEN p_range = '7d' THEN 6 WHEN p_range = '90d' THEN 89 ELSE 29 END),
    CURRENT_DATE,
    '1 day'::interval
  ) d(day)
  LEFT JOIN (
    SELECT created_at::date AS dt, COUNT(*) AS c
    FROM public.profiles
    WHERE created_at >= (NOW() - v_interval)
    GROUP BY created_at::date
  ) cnt ON cnt.dt = d.day::date;

  -- 3. Historical enrolments chart (preserved for telemetry)
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'date', d.day::date,
        'count', COALESCE(cnt.c, 0)
      )
      ORDER BY d.day ASC
    ),
    '[]'::jsonb
  )
  INTO v_enrolments_chart
  FROM generate_series(
    CURRENT_DATE - (CASE WHEN p_range = '7d' THEN 6 WHEN p_range = '90d' THEN 89 ELSE 29 END),
    CURRENT_DATE,
    '1 day'::interval
  ) d(day)
  LEFT JOIN (
    SELECT enrolled_at::date AS dt, COUNT(*) AS c
    FROM public.enrollments
    WHERE enrolled_at >= (NOW() - v_interval)
    GROUP BY enrolled_at::date
  ) cnt ON cnt.dt = d.day::date;

  -- 4. Valid active enrollments only (unexpired & bound to non-deleted published/live programmes)
  SELECT COUNT(*)
  INTO v_active_enrolments
  FROM public.enrollments e
  JOIN public.programs prog ON prog.id = e.program_id
  WHERE e.status = 'active'
    AND (e.access_until IS NULL OR e.access_until > NOW())
    AND prog.deleted_at IS NULL
    AND prog.status IN ('published', 'live');

  -- 5. Sessions Today (IST) strictly for non-deleted published/live challenges
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', s.id,
        'day_number', s.day_number,
        'title', s.title,
        'scheduled_at', s.scheduled_at,
        'status', s.status,
        'program_id', prog.id,
        'program_title', prog.title,
        'program_slug', prog.slug,
        'program_type', prog.type,
        'program_status', prog.status,
        'has_link', (sl.live_url IS NOT NULL AND sl.live_url != ''),
        'live_url', sl.live_url
      )
      ORDER BY s.scheduled_at ASC
    ),
    '[]'::jsonb
  )
  INTO v_sessions_today
  FROM public.program_sessions s
  JOIN public.programs prog ON prog.id = s.program_id
  LEFT JOIN public.session_links sl ON sl.session_id = s.id
  WHERE (
      (s.scheduled_at AT TIME ZONE 'Asia/Kolkata')::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date
      OR s.status = 'live'
    )
    AND prog.deleted_at IS NULL
    AND prog.type = 'challenge'
    AND prog.status IN ('published', 'live');

  -- 6. Missing links count strictly for non-deleted published/live challenges starting within 2 hours
  SELECT COUNT(*)
  INTO v_missing_links_count
  FROM public.program_sessions s
  JOIN public.programs prog ON prog.id = s.program_id
  LEFT JOIN public.session_links sl ON sl.session_id = s.id
  WHERE s.status = 'scheduled'
    AND s.scheduled_at >= NOW()
    AND s.scheduled_at <= (NOW() + INTERVAL '2 hours')
    AND (sl.live_url IS NULL OR sl.live_url = '')
    AND prog.deleted_at IS NULL
    AND prog.type = 'challenge'
    AND prog.status IN ('published', 'live');

  -- 7. Payment Interest demand for non-deleted published/live programmes
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'program_id', prog.id,
        'program_title', prog.title,
        'program_type', prog.type,
        'program_status', prog.status,
        'price_paise', prog.price_paise,
        'count', pi_cnt.cnt
      )
      ORDER BY pi_cnt.cnt DESC
    ),
    '[]'::jsonb
  )
  INTO v_payment_interest
  FROM (
    SELECT program_id, COUNT(*) AS cnt
    FROM public.payment_interest
    GROUP BY program_id
  ) pi_cnt
  JOIN public.programs prog ON prog.id = pi_cnt.program_id
  WHERE prog.deleted_at IS NULL
    AND prog.status IN ('published', 'live');

  -- 8. Top 5 active (published/live, non-deleted) programmes ordered by valid active enrollments
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'program_id', top_p.id,
        'title', top_p.title,
        'category', top_p.category,
        'type', top_p.type,
        'status', top_p.status,
        'enrolments_count', top_p.enrolments_count
      )
      ORDER BY top_p.enrolments_count DESC, top_p.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_top_programs
  FROM (
    SELECT
      prog.id,
      prog.title,
      prog.category,
      prog.type,
      prog.status,
      prog.created_at,
      COALESCE(e_cnt.cnt, 0) AS enrolments_count
    FROM public.programs prog
    LEFT JOIN (
      SELECT program_id, COUNT(*) AS cnt
      FROM public.enrollments
      WHERE status = 'active'
        AND (access_until IS NULL OR access_until > NOW())
      GROUP BY program_id
    ) e_cnt ON e_cnt.program_id = prog.id
    WHERE prog.deleted_at IS NULL
      AND prog.status IN ('published', 'live')
    ORDER BY COALESCE(e_cnt.cnt, 0) DESC, prog.created_at DESC
    LIMIT 5
  ) top_p;

  -- 9. Needs Attention queue counts
  SELECT COUNT(*) INTO v_pending_reviews
  FROM public.reviews WHERE status = 'pending';

  SELECT COUNT(*) INTO v_pending_deletions
  FROM public.account_deletion_requests WHERE status = 'pending';

  SELECT COUNT(*) INTO v_blocked_students
  FROM public.profiles WHERE is_blocked = true;

  -- 10. Overall attendance rate across active published/live cohorts & valid active enrollments
  SELECT COALESCE(
    ROUND(
      (COUNT(sa.id)::numeric / GREATEST(COUNT(DISTINCT e.id), 1)) * 100,
      1
    ),
    0.0
  )
  INTO v_overall_attendance_rate
  FROM public.session_attendance sa
  JOIN public.program_sessions ps ON ps.id = sa.session_id
  JOIN public.programs prog ON prog.id = ps.program_id
  JOIN public.enrollments e ON e.program_id = ps.program_id
  WHERE prog.deleted_at IS NULL
    AND prog.status IN ('published', 'live')
    AND e.status = 'active'
    AND (e.access_until IS NULL OR e.access_until > NOW());

  RETURN jsonb_build_object(
    'programs_by_status', v_programs_by_status,
    'signups_chart', v_signups_chart,
    'enrolments_chart', v_enrolments_chart,
    'active_enrolments_total', v_active_enrolments,
    'sessions_today', v_sessions_today,
    'missing_links_count', v_missing_links_count,
    'overall_attendance_rate', v_overall_attendance_rate,
    'payment_interest_by_program', v_payment_interest,
    'top_programs', v_top_programs,
    'needs_attention', jsonb_build_object(
      'missing_links_count', v_missing_links_count,
      'pending_reviews_count', v_pending_reviews,
      'pending_deletion_requests_count', v_pending_deletions,
      'blocked_students_count', v_blocked_students
    )
  );
END;
$$;
