-- Migration: 20261118000001_fix_schema_drift.sql
-- Purpose: Forward-only drift fix — add columns that the Step 10 code uses
--          but may be absent on remotes that applied the original migration
--          before those columns were added.
--
-- Safe to run multiple times: every statement uses IF NOT EXISTS or
--   checks for the column before acting.

-- ============================================================================
-- 1. videos table — ensure error, thumbnail_path, progress, renditions columns
-- ============================================================================

-- `error` column (text, nullable): stores transcode error message
ALTER TABLE public.videos
  ADD COLUMN IF NOT EXISTS error TEXT DEFAULT NULL;

-- `progress` column (integer 0-100): transcode progress
ALTER TABLE public.videos
  ADD COLUMN IF NOT EXISTS progress INTEGER NOT NULL DEFAULT 0;

-- `renditions` column (jsonb): list of output rendition paths/metadata
ALTER TABLE public.videos
  ADD COLUMN IF NOT EXISTS renditions JSONB NOT NULL DEFAULT '[]'::jsonb;

-- `thumbnail_path` column (text, nullable): chosen thumbnail path
ALTER TABLE public.videos
  ADD COLUMN IF NOT EXISTS thumbnail_path TEXT DEFAULT NULL;

-- `thumbnail_candidates` column (jsonb): auto-extracted candidate frames
ALTER TABLE public.videos
  ADD COLUMN IF NOT EXISTS thumbnail_candidates JSONB NOT NULL DEFAULT '[]'::jsonb;

-- `width` / `height` (integer, nullable): video dimensions after transcode
ALTER TABLE public.videos
  ADD COLUMN IF NOT EXISTS width INTEGER DEFAULT NULL;

ALTER TABLE public.videos
  ADD COLUMN IF NOT EXISTS height INTEGER DEFAULT NULL;

-- `created_by` (uuid, nullable FK → profiles): who triggered the upload
ALTER TABLE public.videos
  ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL;

-- ============================================================================
-- 2. video_keys table — ensure key_encrypted and iv columns
-- ============================================================================

ALTER TABLE public.video_keys
  ADD COLUMN IF NOT EXISTS key_encrypted TEXT;

ALTER TABLE public.video_keys
  ADD COLUMN IF NOT EXISTS iv TEXT DEFAULT NULL;

-- ============================================================================
-- 3. course_sections table — ensure drip-rule columns
-- ============================================================================

DO $$ BEGIN
  CREATE TYPE release_mode AS ENUM ('immediate', 'fixed_date', 'days_after_enrolment');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE public.course_sections
  ADD COLUMN IF NOT EXISTS release_mode release_mode NOT NULL DEFAULT 'immediate',
  ADD COLUMN IF NOT EXISTS release_at TIMESTAMPTZ DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS release_offset_days INTEGER NOT NULL DEFAULT 0;

-- ============================================================================
-- 4. lessons table — ensure Step 10 columns
-- ============================================================================

DO $$ BEGIN
  CREATE TYPE lesson_type AS ENUM ('video', 'text', 'pdf', 'link');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE public.lessons
  ADD COLUMN IF NOT EXISTS program_id UUID REFERENCES public.programs(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS type lesson_type NOT NULL DEFAULT 'video',
  ADD COLUMN IF NOT EXISTS thumbnail_srcset JSONB DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS release_mode release_mode NOT NULL DEFAULT 'immediate',
  ADD COLUMN IF NOT EXISTS release_offset_days INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS subtitles JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS body TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS external_url TEXT DEFAULT NULL;

-- Backfill program_id on lessons from course_sections (idempotent)
UPDATE public.lessons l
SET program_id = cs.program_id
FROM public.course_sections cs
WHERE l.section_id = cs.id AND l.program_id IS NULL;

-- ============================================================================
-- 5. bundles table — ensure image and status columns
-- ============================================================================

ALTER TABLE public.bundles
  ADD COLUMN IF NOT EXISTS poster_image_url TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS cover_image_url TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'published';

-- ============================================================================
-- 6. Indexes (idempotent)
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_videos_status    ON public.videos(status);
CREATE INDEX IF NOT EXISTS idx_videos_lesson_id ON public.videos(lesson_id);

CREATE INDEX IF NOT EXISTS idx_lessons_program_id
  ON public.lessons(program_id, sort_order ASC);
CREATE INDEX IF NOT EXISTS idx_lessons_section_id
  ON public.lessons(section_id, sort_order ASC);

CREATE INDEX IF NOT EXISTS idx_bundle_items_bundle_id  ON public.bundle_items(bundle_id);
CREATE INDEX IF NOT EXISTS idx_bundle_items_program_id ON public.bundle_items(program_id);
