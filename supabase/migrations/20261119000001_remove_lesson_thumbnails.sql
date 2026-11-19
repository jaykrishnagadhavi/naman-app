-- Migration: 20261119000001_remove_lesson_thumbnails.sql
-- Description: Drop lesson-level thumbnail columns and video candidate thumbnail frames.
-- DECISION: Individual lessons must NOT have thumbnails. Only courses have images.

-- 1. Drop lesson thumbnail columns
ALTER TABLE public.lessons DROP COLUMN IF EXISTS thumbnail_url;
ALTER TABLE public.lessons DROP COLUMN IF EXISTS thumbnail_srcset;

-- 2. Drop video candidate thumbnail and path columns
ALTER TABLE public.videos DROP COLUMN IF EXISTS thumbnail_candidates;
ALTER TABLE public.videos DROP COLUMN IF EXISTS thumbnail_path;

-- 3. Update admin_get_course_content RPC to omit lesson thumbnail and video candidate columns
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

-- 4. Update admin_save_lesson RPC to remove lesson thumbnail parameters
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
    -- Insert new lesson (without lesson thumbnail columns)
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
    -- Update existing lesson (without lesson thumbnail columns)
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

  RETURN jsonb_build_object(
    'success', true,
    'lesson_id', v_lesson_id,
    'section_id', v_section_id,
    'title', v_title,
    'type', v_type
  );
END;
$$;

GRANT EXECUTE ON FUNCTION admin_get_course_content(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin_save_lesson(JSONB) TO authenticated, service_role;
