-- Migration: 20261115000001_course_builder_and_video.sql
-- Description: Course Builder schema enhancements, self-hosted video columns, drip rules, and bundle management

-- ============================================================================
-- 1. Custom Types & Enums
-- ============================================================================
DO $$ BEGIN
  CREATE TYPE lesson_type AS ENUM ('video', 'text', 'pdf', 'link');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE release_mode AS ENUM ('immediate', 'fixed_date', 'days_after_enrolment');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ============================================================================
-- 2. Course Sections Schema Updates
-- ============================================================================
ALTER TABLE course_sections
  ADD COLUMN IF NOT EXISTS release_mode release_mode NOT NULL DEFAULT 'immediate',
  ADD COLUMN IF NOT EXISTS release_at TIMESTAMPTZ DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS release_offset_days INTEGER NOT NULL DEFAULT 0;

-- ============================================================================
-- 3. Lessons Schema Updates
-- ============================================================================
ALTER TABLE lessons
  ADD COLUMN IF NOT EXISTS program_id UUID REFERENCES programs(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS type lesson_type NOT NULL DEFAULT 'video',
  ADD COLUMN IF NOT EXISTS thumbnail_srcset JSONB DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS release_mode release_mode NOT NULL DEFAULT 'immediate',
  ADD COLUMN IF NOT EXISTS release_offset_days INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS subtitles JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS body TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS external_url TEXT DEFAULT NULL;

-- Backfill program_id on lessons from course_sections
UPDATE lessons l
SET program_id = cs.program_id
FROM course_sections cs
WHERE l.section_id = cs.id AND l.program_id IS NULL;

-- Create index on lessons.program_id for quick querying
CREATE INDEX IF NOT EXISTS idx_lessons_program_id ON lessons(program_id, sort_order ASC);
CREATE INDEX IF NOT EXISTS idx_lessons_section_id ON lessons(section_id, sort_order ASC);

-- ============================================================================
-- 4. Videos Schema Updates
-- ============================================================================
ALTER TABLE videos
  ADD COLUMN IF NOT EXISTS width INTEGER DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS height INTEGER DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS thumbnail_candidates JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES profiles(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_videos_status ON videos(status);
CREATE INDEX IF NOT EXISTS idx_videos_lesson_id ON videos(lesson_id);

-- ============================================================================
-- 5. Video Keys Schema Updates
-- ============================================================================
ALTER TABLE video_keys
  ADD COLUMN IF NOT EXISTS key_encrypted TEXT,
  ADD COLUMN IF NOT EXISTS iv TEXT DEFAULT NULL;

-- Backfill key_encrypted from encrypted_key if exists
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'video_keys' AND column_name = 'encrypted_key') THEN
    UPDATE video_keys SET key_encrypted = encrypted_key WHERE key_encrypted IS NULL;
  END IF;
END $$;

-- Ensure video_keys has strictly no client access
DROP POLICY IF EXISTS "video_keys_deny_all" ON video_keys;
CREATE POLICY "video_keys_deny_all"
  ON video_keys FOR ALL
  USING (false)
  WITH CHECK (false);

-- ============================================================================
-- 6. Bundles & Bundle Items Schema Updates
-- ============================================================================
ALTER TABLE bundles
  ADD COLUMN IF NOT EXISTS poster_image_url TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS cover_image_url TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'published';

CREATE INDEX IF NOT EXISTS idx_bundle_items_bundle_id ON bundle_items(bundle_id);
CREATE INDEX IF NOT EXISTS idx_bundle_items_program_id ON bundle_items(program_id);

-- ============================================================================
-- 7. Update can_view_lesson with Enforced Drip Rules
-- ============================================================================
CREATE OR REPLACE FUNCTION can_view_lesson(p_lesson_id UUID)
RETURNS BOOLEAN
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_uid UUID;
  v_program_id UUID;
  v_section_id UUID;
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
  -- Staff and admins have immediate full access
  IF is_staff_or_admin() THEN
    RETURN true;
  END IF;

  -- Fetch lesson and section metadata
  SELECT
    l.program_id,
    l.section_id,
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
    v_section_id,
    v_is_preview,
    v_is_published,
    v_lesson_release_mode,
    v_lesson_release_at,
    v_lesson_release_offset,
    v_section_release_mode,
    v_section_release_at,
    v_section_release_offset
  FROM lessons l
  JOIN course_sections cs ON l.section_id = cs.id
  WHERE l.id = p_lesson_id;

  IF NOT FOUND OR NOT v_is_published THEN
    RETURN false;
  END IF;

  -- Free preview lessons are publicly viewable by anyone
  IF v_is_preview THEN
    RETURN true;
  END IF;

  -- Non-preview lessons require authenticated active enrollment
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;

  -- Blocked check
  IF EXISTS (SELECT 1 FROM profiles WHERE id = v_uid AND is_blocked = true) THEN
    RETURN false;
  END IF;

  SELECT status, enrolled_at, access_until
  INTO v_enrollment_status, v_enrolled_at, v_access_until
  FROM enrollments
  WHERE user_id = v_uid AND program_id = v_program_id;

  IF NOT FOUND OR v_enrollment_status != 'active' THEN
    RETURN false;
  END IF;

  IF v_access_until IS NOT NULL AND NOW() > v_access_until THEN
    RETURN false;
  END IF;

  -- Drip rule: Section fixed_date
  IF v_section_release_mode = 'fixed_date' AND v_section_release_at IS NOT NULL AND NOW() < v_section_release_at THEN
    RETURN false;
  END IF;

  -- Drip rule: Section days_after_enrolment
  IF v_section_release_mode = 'days_after_enrolment' AND v_section_release_offset > 0 AND NOW() < (v_enrolled_at + (v_section_release_offset || ' days')::INTERVAL) THEN
    RETURN false;
  END IF;

  -- Drip rule: Lesson fixed_date
  IF v_lesson_release_mode = 'fixed_date' AND v_lesson_release_at IS NOT NULL AND NOW() < v_lesson_release_at THEN
    RETURN false;
  END IF;

  -- Drip rule: Lesson days_after_enrolment
  IF v_lesson_release_mode = 'days_after_enrolment' AND v_lesson_release_offset > 0 AND NOW() < (v_enrolled_at + (v_lesson_release_offset || ' days')::INTERVAL) THEN
    RETURN false;
  END IF;

  RETURN true;
END;
$$;

-- ============================================================================
-- 8. Extend admin_enroll for Bundles & Programs
-- ============================================================================
DROP FUNCTION IF EXISTS admin_enroll(TEXT, UUID, TIMESTAMPTZ, BOOLEAN);
DROP FUNCTION IF EXISTS admin_enroll(TEXT, UUID, TIMESTAMPTZ, BOOLEAN, UUID);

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

    -- Audit log
    INSERT INTO audit_log (actor_id, action, entity, entity_id, diff)
    VALUES (
      auth.uid(),
      'bundle_enroll',
      'bundle',
      p_bundle_id,
      jsonb_build_object(
        'target_user_id', v_target_user_id,
        'bundle_id', p_bundle_id,
        'bundle_title', v_bundle.title,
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

  -- Audit log
  INSERT INTO audit_log (actor_id, action, entity, entity_id, diff)
  VALUES (
    auth.uid(),
    'admin_enroll',
    'enrollment',
    v_enrollment_id,
    jsonb_build_object(
      'target_user_id', v_target_user_id,
      'program_id', p_program_id,
      'program_title', v_program.title,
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

-- ============================================================================
-- 9. Course Builder RPC: admin_get_course_content
-- ============================================================================
CREATE OR REPLACE FUNCTION admin_get_course_content(p_program_id UUID)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_program programs%ROWTYPE;
  v_sections JSONB;
BEGIN
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: administrator or staff role required';
  END IF;

  SELECT * INTO v_program
  FROM programs
  WHERE id = p_program_id AND deleted_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Program not found with ID: %', p_program_id;
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', s.id,
        'program_id', s.program_id,
        'title', s.title,
        'description', s.description,
        'sort_order', s.sort_order,
        'thumbnail_url', s.thumbnail_url,
        'release_mode', s.release_mode,
        'release_at', s.release_at,
        'release_offset_days', s.release_offset_days,
        'lessons', COALESCE(
          (
            SELECT jsonb_agg(
              jsonb_build_object(
                'id', l.id,
                'section_id', l.section_id,
                'program_id', l.program_id,
                'title', l.title,
                'description', l.description,
                'type', l.type,
                'sort_order', l.sort_order,
                'duration_seconds', l.duration_seconds,
                'thumbnail_url', l.thumbnail_url,
                'thumbnail_srcset', l.thumbnail_srcset,
                'is_free_preview', l.is_free_preview,
                'is_published', l.is_published,
                'release_mode', l.release_mode,
                'release_at', l.release_at,
                'release_offset_days', l.release_offset_days,
                'subtitles', l.subtitles,
                'attachments', l.attachments,
                'body', l.body,
                'external_url', l.external_url,
                'created_at', l.created_at,
                'updated_at', l.updated_at,
                'video', CASE
                  WHEN v.id IS NOT NULL THEN jsonb_build_object(
                    'id', v.id,
                    'original_filename', v.original_filename,
                    'size_bytes', v.size_bytes,
                    'duration_seconds', v.duration_seconds,
                    'width', v.width,
                    'height', v.height,
                    'status', v.status,
                    'progress', v.progress,
                    'renditions', v.renditions,
                    'thumbnail_candidates', v.thumbnail_candidates,
                    'thumbnail_path', v.thumbnail_path,
                    'error', v.error,
                    'created_at', v.created_at
                  )
                  ELSE NULL
                END,
                'media', CASE
                  WHEN lm.id IS NOT NULL THEN jsonb_build_object(
                    'id', lm.id,
                    'video_id', lm.video_id,
                    'content_url', lm.content_url,
                    'attachments', lm.attachments,
                    'subtitles', lm.subtitles
                  )
                  ELSE NULL
                END
              )
              ORDER BY l.sort_order ASC, l.created_at ASC
            )
            FROM lessons l
            LEFT JOIN videos v ON v.lesson_id = l.id
            LEFT JOIN lesson_media lm ON lm.lesson_id = l.id
            WHERE l.section_id = s.id
          ),
          '[]'::jsonb
        )
      )
      ORDER BY s.sort_order ASC, s.created_at ASC
    ),
    '[]'::jsonb
  ) INTO v_sections
  FROM course_sections s
  WHERE s.program_id = p_program_id;

  RETURN jsonb_build_object(
    'program', jsonb_build_object(
      'id', v_program.id,
      'title', v_program.title,
      'slug', v_program.slug,
      'status', v_program.status,
      'type', v_program.type,
      'thumbnail_url', v_program.thumbnail_url,
      'poster_image_url', v_program.poster_image_url,
      'cover_image_url', v_program.cover_image_url,
      'price_paise', v_program.price_paise
    ),
    'sections', v_sections
  );
END;
$$;

-- ============================================================================
-- 10. Course Builder Reordering RPCs
-- ============================================================================
CREATE OR REPLACE FUNCTION admin_reorder_sections(
  p_program_id UUID,
  p_section_ids UUID[]
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_idx INT;
  v_sec_id UUID;
BEGIN
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: administrator or staff role required';
  END IF;

  FOR v_idx IN 1..cardinality(p_section_ids) LOOP
    v_sec_id := p_section_ids[v_idx];
    UPDATE course_sections
    SET sort_order = v_idx - 1, updated_at = NOW()
    WHERE id = v_sec_id AND program_id = p_program_id;
  END LOOP;

  RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION admin_reorder_lessons(
  p_section_id UUID,
  p_lesson_ids UUID[]
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_idx INT;
  v_les_id UUID;
  v_program_id UUID;
BEGIN
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: administrator or staff role required';
  END IF;

  SELECT program_id INTO v_program_id
  FROM course_sections
  WHERE id = p_section_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Section not found with ID: %', p_section_id;
  END IF;

  FOR v_idx IN 1..cardinality(p_lesson_ids) LOOP
    v_les_id := p_lesson_ids[v_idx];
    UPDATE lessons
    SET
      section_id = p_section_id,
      program_id = v_program_id,
      sort_order = v_idx - 1,
      updated_at = NOW()
    WHERE id = v_les_id;
  END LOOP;

  RETURN jsonb_build_object('success', true);
END;
$$;

-- ============================================================================
-- 11. Atomic Lesson Save RPC (syncs to lesson_media)
-- ============================================================================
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
  v_thumbnail_url TEXT;
  v_thumbnail_srcset JSONB;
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
  v_thumbnail_url := NULLIF(p_lesson->>'thumbnail_url', '');
  v_thumbnail_srcset := p_lesson->'thumbnail_srcset';
  v_is_preview := COALESCE((p_lesson->>'is_free_preview')::BOOLEAN, false);
  v_is_published := COALESCE((p_lesson->>'is_published')::BOOLEAN, true);
  v_release_mode := COALESCE(NULLIF(p_lesson->>'release_mode', '')::release_mode, 'immediate'::release_mode);
  v_release_at := NULLIF(p_lesson->>'release_at', '')::TIMESTAMPTZ;
  v_release_offset := COALESCE((p_lesson->>'release_offset_days')::INT, 0);
  v_subtitles := COALESCE(p_lesson->'subtitles', '[]'::jsonb);
  v_attachments := COALESCE(p_lesson->'attachments', '[]'::jsonb);
  v_body := p_lesson->>'body';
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
    -- Insert new lesson
    INSERT INTO lessons (
      section_id,
      program_id,
      title,
      description,
      type,
      sort_order,
      duration_seconds,
      thumbnail_url,
      thumbnail_srcset,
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
      v_thumbnail_url,
      v_thumbnail_srcset,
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
    -- Update existing lesson
    UPDATE lessons
    SET
      section_id = v_section_id,
      program_id = v_program_id,
      title = v_title,
      description = v_desc,
      type = v_type,
      sort_order = v_sort_order,
      duration_seconds = v_duration,
      thumbnail_url = v_thumbnail_url,
      thumbnail_srcset = v_thumbnail_srcset,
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
  ON CONFLICT (lesson_id) DO UPDATE SET
    video_id = EXCLUDED.video_id,
    content_url = EXCLUDED.content_url,
    attachments = EXCLUDED.attachments,
    subtitles = EXCLUDED.subtitles,
    updated_at = NOW();

  -- If video_id provided, bind video to this lesson
  IF v_video_id IS NOT NULL THEN
    UPDATE videos
    SET lesson_id = v_lesson_id, updated_at = NOW()
    WHERE id = v_video_id;
  END IF;

  -- Audit log
  INSERT INTO audit_log (actor_id, action, entity, entity_id, diff)
  VALUES (
    auth.uid(),
    'save_lesson',
    'lesson',
    v_lesson_id,
    jsonb_build_object(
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
    'type', v_result.type,
    'section_id', v_result.section_id
  );
END;
$$;

-- ============================================================================
-- 12. Bundles Management RPCs
-- ============================================================================
CREATE OR REPLACE FUNCTION admin_list_bundles()
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: administrator or staff role required';
  END IF;

  RETURN (
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', b.id,
          'title', b.title,
          'slug', b.slug,
          'description', b.description,
          'price_paise', b.price_paise,
          'compare_at_price_paise', b.compare_at_price_paise,
          'thumbnail_url', b.thumbnail_url,
          'poster_image_url', b.poster_image_url,
          'cover_image_url', b.cover_image_url,
          'is_published', b.is_published,
          'status', b.status,
          'created_at', b.created_at,
          'updated_at', b.updated_at,
          'programs_count', (SELECT COUNT(*) FROM bundle_items bi WHERE bi.bundle_id = b.id),
          'program_ids', (SELECT COALESCE(jsonb_agg(bi.program_id), '[]'::jsonb) FROM bundle_items bi WHERE bi.bundle_id = b.id)
        )
        ORDER BY b.created_at DESC
      ),
      '[]'::jsonb
    )
    FROM bundles b
  );
END;
$$;

CREATE OR REPLACE FUNCTION admin_save_bundle(p_bundle JSONB)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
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
    RAISE EXCEPTION 'Unauthorized: administrator role required for bundles';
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

  -- Synchronize bundle_items
  DELETE FROM bundle_items WHERE bundle_id = v_id;
  FOR v_prog_id IN SELECT jsonb_array_elements_text(v_program_ids) LOOP
    IF v_prog_id IS NOT NULL AND v_prog_id != '' THEN
      INSERT INTO bundle_items (bundle_id, program_id)
      VALUES (v_id, v_prog_id::UUID)
      ON CONFLICT DO NOTHING;
    END IF;
  END LOOP;

  -- Audit log
  INSERT INTO audit_log (actor_id, action, entity, entity_id, diff)
  VALUES (
    auth.uid(),
    'save_bundle',
    'bundle',
    v_id,
    jsonb_build_object(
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

