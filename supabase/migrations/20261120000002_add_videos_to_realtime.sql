-- Migration: 20261120000002_add_videos_to_realtime.sql
-- Purpose: Add public.videos to supabase_realtime publication with full replica identity
--          so the admin course builder receives instant live updates when transcoding progresses.

-- 1. Ensure full replica identity so payload.new contains all video columns
ALTER TABLE public.videos REPLICA IDENTITY FULL;

-- 2. Add public.videos to supabase_realtime publication if not already present
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables 
    WHERE pubname = 'supabase_realtime' AND tablename = 'videos'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.videos;
  END IF;
END $$;
