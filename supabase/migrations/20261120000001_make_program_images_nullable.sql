-- Migration: 20261120000001_make_program_images_nullable.sql
-- Description: Drop NOT NULL on program srcset columns (thumbnail_srcset, poster_srcset, cover_srcset)
-- to allow draft programs and courses to be created and saved without images.
-- Preserves check_published_program constraint requiring thumbnail_url and poster_image_url when status = 'published'.

-- 1. Drop NOT NULL constraint on srcset columns in public.programs
ALTER TABLE public.programs ALTER COLUMN thumbnail_srcset DROP NOT NULL;
ALTER TABLE public.programs ALTER COLUMN thumbnail_srcset SET DEFAULT '{}'::jsonb;

ALTER TABLE public.programs ALTER COLUMN poster_srcset DROP NOT NULL;
ALTER TABLE public.programs ALTER COLUMN poster_srcset SET DEFAULT '{}'::jsonb;

ALTER TABLE public.programs ALTER COLUMN cover_srcset DROP NOT NULL;
ALTER TABLE public.programs ALTER COLUMN cover_srcset SET DEFAULT '{}'::jsonb;

-- 2. Ensure all other image columns on programs, course_sections, and bundles are nullable
ALTER TABLE public.programs ALTER COLUMN thumbnail_url DROP NOT NULL;
ALTER TABLE public.programs ALTER COLUMN thumbnail_alt DROP NOT NULL;
ALTER TABLE public.programs ALTER COLUMN poster_image_url DROP NOT NULL;
ALTER TABLE public.programs ALTER COLUMN poster_image_alt DROP NOT NULL;
ALTER TABLE public.programs ALTER COLUMN cover_image_url DROP NOT NULL;
ALTER TABLE public.programs ALTER COLUMN cover_image_alt DROP NOT NULL;

ALTER TABLE public.course_sections ALTER COLUMN thumbnail_url DROP NOT NULL;

ALTER TABLE public.bundles ALTER COLUMN thumbnail_url DROP NOT NULL;
ALTER TABLE public.bundles ALTER COLUMN poster_image_url DROP NOT NULL;
ALTER TABLE public.bundles ALTER COLUMN cover_image_url DROP NOT NULL;

-- 3. Confirm publishing integrity check constraint:
-- When status = 'published', thumbnail_url and poster_image_url MUST be present and not null.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'check_published_program'
  ) THEN
    ALTER TABLE public.programs ADD CONSTRAINT check_published_program CHECK (
      status != 'published' OR (
        price_paise IS NOT NULL AND
        thumbnail_url IS NOT NULL AND
        poster_image_url IS NOT NULL
      )
    );
  END IF;
END $$;
