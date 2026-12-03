-- ============================================================================
-- Migration: 20261128000001_landing_cms_and_content_security.sql
-- Description: Step 13 Landing CMS schema (draft/published split on site_content,
--              sample flags on testimonials), strict RLS separating public vs
--              staff/admin access, preview tokens, safe site-assets bucket types,
--              and SECURITY DEFINER Landing CMS RPCs audited via log_admin_audit.
-- ============================================================================

-- ============================================================================
-- 1. Extend Existing Content Tables (Only Adding Missing Columns)
-- ============================================================================

-- 1a. site_content: existing columns (id, key, value, updated_by, created_at, updated_at)
ALTER TABLE public.site_content
  ADD COLUMN IF NOT EXISTS draft JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS published JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Backfill draft & published from legacy value column where empty
UPDATE public.site_content
SET
  draft = CASE WHEN draft = '{}'::jsonb AND value IS NOT NULL AND value <> '{}'::jsonb THEN value ELSE draft END,
  published = CASE WHEN published = '{}'::jsonb AND value IS NOT NULL AND value <> '{}'::jsonb THEN value ELSE published END;

-- 1b. testimonials: existing columns (id, author_name, author_role, author_avatar_url,
--     content, rating, video_url, program_id, is_featured, sort_order, created_at, updated_at)
ALTER TABLE public.testimonials
  ADD COLUMN IF NOT EXISTS name TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS role_or_city TEXT,
  ADD COLUMN IF NOT EXISTS quote TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS image_path TEXT,
  ADD COLUMN IF NOT EXISTS is_sample BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_published BOOLEAN NOT NULL DEFAULT true;

-- Backfill new columns from legacy columns and mark legacy seeded dummy rows as sample
UPDATE public.testimonials
SET
  name = COALESCE(NULLIF(TRIM(name), ''), author_name),
  role_or_city = COALESCE(NULLIF(TRIM(role_or_city), ''), author_role),
  quote = COALESCE(NULLIF(TRIM(quote), ''), content),
  image_path = COALESCE(image_path, author_avatar_url),
  is_sample = true
WHERE NULLIF(TRIM(name), '') IS NULL
   OR NULLIF(TRIM(quote), '') IS NULL
   OR author_name IN ('Kavita R.', 'Devendra Patel', 'Sanya Malhotra', 'Ankit Tiwari');

-- Sync trigger so both (name, role_or_city, quote, image_path, is_published, is_sample)
-- and legacy NOT NULL columns (author_name, author_role, content, author_avatar_url, is_featured)
-- stay synchronized regardless of caller.
CREATE OR REPLACE FUNCTION public.sync_testimonial_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NULLIF(TRIM(COALESCE(NEW.name, '')), '') IS NOT NULL THEN
    NEW.author_name := TRIM(NEW.name);
  ELSIF NULLIF(TRIM(COALESCE(NEW.author_name, '')), '') IS NOT NULL THEN
    NEW.name := TRIM(NEW.author_name);
  END IF;

  IF NEW.role_or_city IS NOT NULL THEN
    NEW.author_role := NULLIF(TRIM(NEW.role_or_city), '');
    NEW.role_or_city := NULLIF(TRIM(NEW.role_or_city), '');
  ELSIF NEW.author_role IS NOT NULL THEN
    NEW.role_or_city := NULLIF(TRIM(NEW.author_role), '');
  END IF;

  IF NULLIF(TRIM(COALESCE(NEW.quote, '')), '') IS NOT NULL THEN
    NEW.content := TRIM(NEW.quote);
  ELSIF NULLIF(TRIM(COALESCE(NEW.content, '')), '') IS NOT NULL THEN
    NEW.quote := TRIM(NEW.content);
  END IF;

  IF NEW.image_path IS NOT NULL THEN
    NEW.author_avatar_url := NULLIF(TRIM(NEW.image_path), '');
    NEW.image_path := NULLIF(TRIM(NEW.image_path), '');
  ELSIF NEW.author_avatar_url IS NOT NULL THEN
    NEW.image_path := NULLIF(TRIM(NEW.author_avatar_url), '');
  END IF;

  NEW.is_featured := (COALESCE(NEW.is_published, false) AND NOT COALESCE(NEW.is_sample, false));
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_testimonial_columns ON public.testimonials;
CREATE TRIGGER trg_sync_testimonial_columns
  BEFORE INSERT OR UPDATE ON public.testimonials
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_testimonial_columns();

CREATE INDEX IF NOT EXISTS idx_testimonials_public_sort
  ON public.testimonials (is_published, is_sample, sort_order ASC, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_faqs_public_sort
  ON public.faqs (is_published, sort_order ASC, created_at ASC);

-- ============================================================================
-- 2. Protected Preview Tokens Table (Short-Lived Signed Preview Tokens)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.landing_preview_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash TEXT NOT NULL UNIQUE,
  created_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_landing_preview_tokens_expiry
  ON public.landing_preview_tokens (expires_at);

ALTER TABLE public.landing_preview_tokens ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "landing_preview_tokens_deny_all" ON public.landing_preview_tokens;
CREATE POLICY "landing_preview_tokens_deny_all"
  ON public.landing_preview_tokens FOR ALL
  USING (false)
  WITH CHECK (false);

-- ============================================================================
-- 3. Harden Storage Bucket MIME Allow-List (site-assets)
-- ============================================================================
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'site-assets',
  'site-assets',
  true,
  10485760,
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/avif']
)
ON CONFLICT (id) DO UPDATE SET
  public = true,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/avif'];

-- ============================================================================
-- 4. Lock Down RLS Policies: Published/Non-Sample Only for Public Readers
-- ============================================================================

-- 4a. site_content: public readers never query raw table (draft column stays private);
--     all public reads use get_landing_content(). Staff/admin manage via Studio.
DROP POLICY IF EXISTS "site_content_select_public" ON public.site_content;
DROP POLICY IF EXISTS "site_content_select_staff" ON public.site_content;
DROP POLICY IF EXISTS "site_content_write_staff" ON public.site_content;

CREATE POLICY "site_content_select_staff"
  ON public.site_content FOR SELECT
  USING (is_staff_or_admin());

CREATE POLICY "site_content_write_staff"
  ON public.site_content FOR ALL
  USING (is_staff_or_admin())
  WITH CHECK (is_staff_or_admin());

-- 4b. testimonials: public readers ONLY see published AND non-sample rows
DROP POLICY IF EXISTS "testimonials_select_public" ON public.testimonials;
DROP POLICY IF EXISTS "testimonials_write_staff" ON public.testimonials;

CREATE POLICY "testimonials_select_public"
  ON public.testimonials FOR SELECT
  USING ((is_published = true AND is_sample = false) OR is_staff_or_admin());

CREATE POLICY "testimonials_write_staff"
  ON public.testimonials FOR ALL
  USING (is_staff_or_admin())
  WITH CHECK (is_staff_or_admin());

-- 4c. faqs: public readers ONLY see published rows
DROP POLICY IF EXISTS "faqs_select_public" ON public.faqs;
DROP POLICY IF EXISTS "faqs_write_staff" ON public.faqs;

CREATE POLICY "faqs_select_public"
  ON public.faqs FOR SELECT
  USING (is_published = true OR is_staff_or_admin());

CREATE POLICY "faqs_write_staff"
  ON public.faqs FOR ALL
  USING (is_staff_or_admin())
  WITH CHECK (is_staff_or_admin());

-- 4d. site_settings: direct table SELECT restricted to staff/admin so anon/student
--     never reads GST, PAN, invoice_details, idle_timeout, or anti-piracy thresholds.
--     Public fields are served exclusively through get_public_site_settings() / get_landing_content().
DROP POLICY IF EXISTS "site_settings_select_public" ON public.site_settings;
DROP POLICY IF EXISTS "site_settings_select_staff" ON public.site_settings;

CREATE POLICY "site_settings_select_staff"
  ON public.site_settings FOR SELECT
  USING (is_staff_or_admin());

-- ============================================================================
-- 5. Seed Realistic Brand-Voice Defaults & Draft Legal Policies
--    Zero fabricated numbers, zero "badge"/"streak"/"quiz", zero medical guarantees
-- ============================================================================

INSERT INTO public.site_content (key, draft, published, value)
VALUES
  (
    'hero',
    '{
      "eyebrow": "EDUCATIONAL LIVE COHORTS & STRUCTURED COURSES",
      "headline": "Master Your Mind, Emotions, Studies & Habits — Together.",
      "subhead": "Step away from fragile willpower cycles. Join Naman for grounded daily cohorts and focused video courses that help you think clearly, handle pressure, study deeply, and move forward steadily.",
      "primary_cta": "JOIN NEXT COHORT",
      "secondary_cta": "Explore Programs",
      "member_cta": "Already a member? Login",
      "trust_line": "Google sign-in ready • Free lessons open • Paid cohorts opening soon",
      "default_program_slug": ""
    }'::jsonb,
    '{
      "eyebrow": "EDUCATIONAL LIVE COHORTS & STRUCTURED COURSES",
      "headline": "Master Your Mind, Emotions, Studies & Habits — Together.",
      "subhead": "Step away from fragile willpower cycles. Join Naman for grounded daily cohorts and focused video courses that help you think clearly, handle pressure, study deeply, and move forward steadily.",
      "primary_cta": "JOIN NEXT COHORT",
      "secondary_cta": "Explore Programs",
      "member_cta": "Already a member? Login",
      "trust_line": "Google sign-in ready • Free lessons open • Paid cohorts opening soon",
      "default_program_slug": ""
    }'::jsonb,
    '{
      "eyebrow": "EDUCATIONAL LIVE COHORTS & STRUCTURED COURSES",
      "headline": "Master Your Mind, Emotions, Studies & Habits — Together.",
      "subhead": "Step away from fragile willpower cycles. Join Naman for grounded daily cohorts and focused video courses that help you think clearly, handle pressure, study deeply, and move forward steadily.",
      "primary_cta": "JOIN NEXT COHORT",
      "secondary_cta": "Explore Programs",
      "member_cta": "Already a member? Login",
      "trust_line": "Google sign-in ready • Free lessons open • Paid cohorts opening soon",
      "default_program_slug": ""
    }'::jsonb
  ),
  (
    'stats_config',
    '{
      "show_students": true,
      "show_programs": true,
      "show_lessons": true,
      "show_hours": true,
      "labels": {
        "students": "Learners Joined",
        "programs": "Published Programs",
        "lessons": "Focused Lessons",
        "hours": "Hours of Guidance"
      }
    }'::jsonb,
    '{
      "show_students": true,
      "show_programs": true,
      "show_lessons": true,
      "show_hours": true,
      "labels": {
        "students": "Learners Joined",
        "programs": "Published Programs",
        "lessons": "Focused Lessons",
        "hours": "Hours of Guidance"
      }
    }'::jsonb,
    '{
      "show_students": true,
      "show_programs": true,
      "show_lessons": true,
      "show_hours": true
    }'::jsonb
  ),
  (
    'pillars',
    '{
      "eyebrow": "The Core Architecture",
      "headline": "Balanced Growth Across Four Foundations",
      "subheading": "We do not treat your mind, emotions, academic habits, or daily execution as isolated problems. Here is how they reconnect.",
      "items": [
        {
          "id": "emotional",
          "title": "Emotional Resilience",
          "tagline": "Quiet inner stability",
          "description": "Handle anxious loops, loneliness, and harsh self-criticism with calm, grounded frameworks you can actually use on difficult days."
        },
        {
          "id": "mental",
          "title": "Mental Clarity",
          "tagline": "Sharp focus, quiet thoughts",
          "description": "Clear brain fog and chronic overthinking with simple cognitive models that bring stillness back to decision-making."
        },
        {
          "id": "academic",
          "title": "Academic Mastery",
          "tagline": "Retain more, stress less",
          "description": "Replace exhausting passive cramming with structured recall systems and calm study blocks built for demanding exams."
        },
        {
          "id": "personal",
          "title": "Personal Momentum",
          "tagline": "Habits that stick",
          "description": "Build honest daily discipline through realistic friction design and gentle consistency rather than unsustainable hype."
        }
      ]
    }'::jsonb,
    '{
      "eyebrow": "The Core Architecture",
      "headline": "Balanced Growth Across Four Foundations",
      "subheading": "We do not treat your mind, emotions, academic habits, or daily execution as isolated problems. Here is how they reconnect.",
      "items": [
        {
          "id": "emotional",
          "title": "Emotional Resilience",
          "tagline": "Quiet inner stability",
          "description": "Handle anxious loops, loneliness, and harsh self-criticism with calm, grounded frameworks you can actually use on difficult days."
        },
        {
          "id": "mental",
          "title": "Mental Clarity",
          "tagline": "Sharp focus, quiet thoughts",
          "description": "Clear brain fog and chronic overthinking with simple cognitive models that bring stillness back to decision-making."
        },
        {
          "id": "academic",
          "title": "Academic Mastery",
          "tagline": "Retain more, stress less",
          "description": "Replace exhausting passive cramming with structured recall systems and calm study blocks built for demanding exams."
        },
        {
          "id": "personal",
          "title": "Personal Momentum",
          "tagline": "Habits that stick",
          "description": "Build honest daily discipline through realistic friction design and gentle consistency rather than unsustainable hype."
        }
      ]
    }'::jsonb,
    '{}'::jsonb
  ),
  (
    'story_panels',
    '{
      "eyebrow": "How Your Reality Changes",
      "headline": "Moving from Inner Friction to Grounded Calm",
      "subheading": "True growth does not happen by forcing harder. It happens when you understand how attention, emotion, and daily habits actually work.",
      "panels": [
        {
          "num": "01",
          "pillar": "Academic",
          "illustration": "desk-focus",
          "title": "Exam Pressure & Avoidance",
          "beforeText": "Staring at an overwhelming syllabus for hours, paralyzed by guilt and fear of falling short.",
          "afterText": "Clear 90-minute active recall blocks that turn dense chapters into steady, measurable daily progress."
        },
        {
          "num": "02",
          "pillar": "Mental",
          "illustration": "mind-untangle",
          "title": "The Late-Night Overthinking Loop",
          "beforeText": "Lying awake replaying conversations and catastrophizing decisions you have not even reached yet.",
          "afterText": "A calm 5-minute evening mental offload that separates real next steps from background noise."
        },
        {
          "num": "03",
          "pillar": "Personal",
          "illustration": "phone-friction",
          "title": "The Endless Scroll Trap",
          "beforeText": "Unlocking your phone for a short break and watching two focused hours vanish into feeds.",
          "afterText": "Practical environment design so you protect deep attention without relying on fragile willpower."
        },
        {
          "num": "04",
          "pillar": "Emotional",
          "illustration": "grounded-calm",
          "title": "Navigating Self-Doubt Alone",
          "beforeText": "Feeling isolated with internal pressure while everyone online looks effortlessly ahead.",
          "afterText": "A structured mentor-led rhythm and honest reflection tools that rebuild steady self-respect."
        },
        {
          "num": "05",
          "pillar": "Academic",
          "illustration": "memory-map",
          "title": "Re-Reading Without Retention",
          "beforeText": "Highlighting pages all day only to go blank when you try to recall ideas from scratch.",
          "afterText": "Spaced recall and synthesis notes that encode understanding durably under real pressure."
        },
        {
          "num": "06",
          "pillar": "Personal",
          "illustration": "steady-compass",
          "title": "The All-or-Nothing Restart Cycle",
          "beforeText": "Sprinting intensely on Monday and abandoning the whole routine by Wednesday afternoon.",
          "afterText": "Sustainable daily baselines built for imperfect days so one missed session never derails a week."
        }
      ]
    }'::jsonb,
    '{
      "eyebrow": "How Your Reality Changes",
      "headline": "Moving from Inner Friction to Grounded Calm",
      "subheading": "True growth does not happen by forcing harder. It happens when you understand how attention, emotion, and daily habits actually work.",
      "panels": [
        {
          "num": "01",
          "pillar": "Academic",
          "illustration": "desk-focus",
          "title": "Exam Pressure & Avoidance",
          "beforeText": "Staring at an overwhelming syllabus for hours, paralyzed by guilt and fear of falling short.",
          "afterText": "Clear 90-minute active recall blocks that turn dense chapters into steady, measurable daily progress."
        },
        {
          "num": "02",
          "pillar": "Mental",
          "illustration": "mind-untangle",
          "title": "The Late-Night Overthinking Loop",
          "beforeText": "Lying awake replaying conversations and catastrophizing decisions you have not even reached yet.",
          "afterText": "A calm 5-minute evening mental offload that separates real next steps from background noise."
        },
        {
          "num": "03",
          "pillar": "Personal",
          "illustration": "phone-friction",
          "title": "The Endless Scroll Trap",
          "beforeText": "Unlocking your phone for a short break and watching two focused hours vanish into feeds.",
          "afterText": "Practical environment design so you protect deep attention without relying on fragile willpower."
        },
        {
          "num": "04",
          "pillar": "Emotional",
          "illustration": "grounded-calm",
          "title": "Navigating Self-Doubt Alone",
          "beforeText": "Feeling isolated with internal pressure while everyone online looks effortlessly ahead.",
          "afterText": "A structured mentor-led rhythm and honest reflection tools that rebuild steady self-respect."
        },
        {
          "num": "05",
          "pillar": "Academic",
          "illustration": "memory-map",
          "title": "Re-Reading Without Retention",
          "beforeText": "Highlighting pages all day only to go blank when you try to recall ideas from scratch.",
          "afterText": "Spaced recall and synthesis notes that encode understanding durably under real pressure."
        },
        {
          "num": "06",
          "pillar": "Personal",
          "illustration": "steady-compass",
          "title": "The All-or-Nothing Restart Cycle",
          "beforeText": "Sprinting intensely on Monday and abandoning the whole routine by Wednesday afternoon.",
          "afterText": "Sustainable daily baselines built for imperfect days so one missed session never derails a week."
        }
      ]
    }'::jsonb,
    '{}'::jsonb
  ),
  (
    'empathy_questions',
    '{
      "heading": "Let''s talk about YOU.",
      "subheading": "If any of these sound familiar, you are not broken. You are navigating heavy pillars without clear, human tools.",
      "cta_label": "Yes, this is me — Explore programs",
      "items": [
        {
          "id": "emp-1",
          "question": "Do you sit down to study or work with genuine intent, only to find yourself losing an hour to distraction?",
          "subtext": "This is rarely laziness. It is usually cognitive overload and an unmanaged nervous system seeking relief."
        },
        {
          "id": "emp-2",
          "question": "Are you constantly exhausted even when you spend the whole day at your desk?",
          "subtext": "Switching rapidly between guilt, half-focus, and anxiety drains far more energy than calm deep work."
        },
        {
          "id": "emp-3",
          "question": "Does a difficult mock test score or harsh remark derail your focus for several days?",
          "subtext": "Without steady emotional grounding, performance swings pull your self-worth up and down every week."
        },
        {
          "id": "emp-4",
          "question": "Have you watched hours of advice videos yet still feel unclear on what to change tomorrow morning?",
          "subtext": "Passive inspiration fades in 48 hours. Small, repeatable daily tasks inside a guided structure build momentum."
        },
        {
          "id": "emp-5",
          "question": "Do you wish you had a grounded mentor who understands Indian academic and career pressure without empty hype?",
          "subtext": "Real guidance meets you with honesty, practical systems, and respect for your actual daily schedule."
        }
      ]
    }'::jsonb,
    '{
      "heading": "Let''s talk about YOU.",
      "subheading": "If any of these sound familiar, you are not broken. You are navigating heavy pillars without clear, human tools.",
      "cta_label": "Yes, this is me — Explore programs",
      "items": [
        {
          "id": "emp-1",
          "question": "Do you sit down to study or work with genuine intent, only to find yourself losing an hour to distraction?",
          "subtext": "This is rarely laziness. It is usually cognitive overload and an unmanaged nervous system seeking relief."
        },
        {
          "id": "emp-2",
          "question": "Are you constantly exhausted even when you spend the whole day at your desk?",
          "subtext": "Switching rapidly between guilt, half-focus, and anxiety drains far more energy than calm deep work."
        },
        {
          "id": "emp-3",
          "question": "Does a difficult mock test score or harsh remark derail your focus for several days?",
          "subtext": "Without steady emotional grounding, performance swings pull your self-worth up and down every week."
        },
        {
          "id": "emp-4",
          "question": "Have you watched hours of advice videos yet still feel unclear on what to change tomorrow morning?",
          "subtext": "Passive inspiration fades in 48 hours. Small, repeatable daily tasks inside a guided structure build momentum."
        },
        {
          "id": "emp-5",
          "question": "Do you wish you had a grounded mentor who understands Indian academic and career pressure without empty hype?",
          "subtext": "Real guidance meets you with honesty, practical systems, and respect for your actual daily schedule."
        }
      ]
    }'::jsonb,
    '{}'::jsonb
  ),
  (
    'how_it_works',
    '{
      "eyebrow": "The Cohort Rhythm",
      "headline": "A Calm Daily Cycle Built for Real Schedules",
      "subheading": "Short, high-clarity lessons paired with practical daily reflection and live check-ins.",
      "steps": [
        {
          "number": "01",
          "title": "Watch the Lesson",
          "description": "Focused, ad-free lessons explaining the psychology and structure behind the habit.",
          "detail": "Clear teaching on web and mobile."
        },
        {
          "number": "02",
          "title": "Do Today''s Daily Task",
          "description": "Complete a realistic 15-minute workbook exercise designed to immediately test the concept in your real day.",
          "detail": "Actionable prompts without fluff."
        },
        {
          "number": "03",
          "title": "Attend the Live Session",
          "description": "Join live interactive Q&A sessions with Naman to work through real roadblocks together.",
          "detail": "Direct links and session recordings."
        },
        {
          "number": "04",
          "title": "Build Consistent Habits",
          "description": "Review your progress day by day and turn short sprints into calm, durable routines.",
          "detail": "Grounded follow-through that lasts."
        }
      ]
    }'::jsonb,
    '{
      "eyebrow": "The Cohort Rhythm",
      "headline": "A Calm Daily Cycle Built for Real Schedules",
      "subheading": "Short, high-clarity lessons paired with practical daily reflection and live check-ins.",
      "steps": [
        {
          "number": "01",
          "title": "Watch the Lesson",
          "description": "Focused, ad-free lessons explaining the psychology and structure behind the habit.",
          "detail": "Clear teaching on web and mobile."
        },
        {
          "number": "02",
          "title": "Do Today''s Daily Task",
          "description": "Complete a realistic 15-minute workbook exercise designed to immediately test the concept in your real day.",
          "detail": "Actionable prompts without fluff."
        },
        {
          "number": "03",
          "title": "Attend the Live Session",
          "description": "Join live interactive Q&A sessions with Naman to work through real roadblocks together.",
          "detail": "Direct links and session recordings."
        },
        {
          "number": "04",
          "title": "Build Consistent Habits",
          "description": "Review your progress day by day and turn short sprints into calm, durable routines.",
          "detail": "Grounded follow-through that lasts."
        }
      ]
    }'::jsonb,
    '{}'::jsonb
  ),
  (
    'whats_included',
    '{
      "eyebrow": "Inside Every Program",
      "headline": "Distraction-Free Structure From Day One",
      "subheading": "Every element inside the platform serves deep understanding, calm execution, and steady accountability.",
      "featured_title": "Curriculum Blueprint",
      "featured_description": "An inside look at how modules, lessons, and daily tasks are structured once you step inside.",
      "highlights": [
        {
          "title": "Live Interactive Cohorts",
          "description": "Scheduled sessions with Naman plus clear session recordings if college or work overlaps."
        },
        {
          "title": "Daily Action Tasks",
          "description": "Practical 15–20 minute written exercises you can finish even during demanding weeks."
        },
        {
          "title": "Distraction-Free Video Player",
          "description": "Protected streaming with chapters, variable speed, subtitles, and downloadable worksheets."
        }
      ],
      "modules": [
        {
          "number": "01",
          "title": "Attention Audit & Environmental Friction",
          "duration": "Foundation Phase",
          "description": "Spot what silently fractures focus and build a study or workspace where starting feels effortless.",
          "lessons": ["Auditing silent distraction loops", "Working with 90-minute focus blocks", "Removing reliance on raw willpower"]
        },
        {
          "number": "02",
          "title": "Emotional Grounding & Cognitive Reset",
          "duration": "Resilience Phase",
          "description": "Step out of catastrophizing, exam panic, and self-judgment with practical evening and morning reflections.",
          "lessons": ["Separating facts from inner noise", "Handling setbacks without spiraling", "Calm breathing and reset routines"]
        },
        {
          "number": "03",
          "title": "Sustainable Weekly Habit Systems",
          "duration": "Momentum Phase",
          "description": "Design minimum viable routines that hold steady across busy exam cycles and work sprints.",
          "lessons": ["Building resilient daily baselines", "Weekly reflection check-ins", "Carrying structure beyond the cohort"]
        }
      ]
    }'::jsonb,
    '{
      "eyebrow": "Inside Every Program",
      "headline": "Distraction-Free Structure From Day One",
      "subheading": "Every element inside the platform serves deep understanding, calm execution, and steady accountability.",
      "featured_title": "Curriculum Blueprint",
      "featured_description": "An inside look at how modules, lessons, and daily tasks are structured once you step inside.",
      "highlights": [
        {
          "title": "Live Interactive Cohorts",
          "description": "Scheduled sessions with Naman plus clear session recordings if college or work overlaps."
        },
        {
          "title": "Daily Action Tasks",
          "description": "Practical 15–20 minute written exercises you can finish even during demanding weeks."
        },
        {
          "title": "Distraction-Free Video Player",
          "description": "Protected streaming with chapters, variable speed, subtitles, and downloadable worksheets."
        }
      ],
      "modules": [
        {
          "number": "01",
          "title": "Attention Audit & Environmental Friction",
          "duration": "Foundation Phase",
          "description": "Spot what silently fractures focus and build a study or workspace where starting feels effortless.",
          "lessons": ["Auditing silent distraction loops", "Working with 90-minute focus blocks", "Removing reliance on raw willpower"]
        },
        {
          "number": "02",
          "title": "Emotional Grounding & Cognitive Reset",
          "duration": "Resilience Phase",
          "description": "Step out of catastrophizing, exam panic, and self-judgment with practical evening and morning reflections.",
          "lessons": ["Separating facts from inner noise", "Handling setbacks without spiraling", "Calm breathing and reset routines"]
        },
        {
          "number": "03",
          "title": "Sustainable Weekly Habit Systems",
          "duration": "Momentum Phase",
          "description": "Design minimum viable routines that hold steady across busy exam cycles and work sprints.",
          "lessons": ["Building resilient daily baselines", "Weekly reflection check-ins", "Carrying structure beyond the cohort"]
        }
      ]
    }'::jsonb,
    '{}'::jsonb
  ),
  (
    'channel',
    '{
      "eyebrow": "Free Teaching on YouTube",
      "headline": "From the ABrainoConscious Channel",
      "subheading": "Watch Naman''s free deep-dive talks on focus, mindset, and emotional grounding.",
      "channel_url": "https://www.youtube.com/@abrainoconscious",
      "videos": []
    }'::jsonb,
    '{
      "eyebrow": "Free Teaching on YouTube",
      "headline": "From the ABrainoConscious Channel",
      "subheading": "Watch Naman''s free deep-dive talks on focus, mindset, and emotional grounding.",
      "channel_url": "https://www.youtube.com/@abrainoconscious",
      "videos": []
    }'::jsonb,
    '{}'::jsonb
  ),
  (
    'creator_bio',
    '{
      "name": "Naman",
      "title": "Founder & Instructor, ABrainoConscious",
      "headline": "\"No hype, no shame. Just practical clarity for your real struggles.\"",
      "bio": "Founder of ABrainoConscious, educator, and mentor focused on helping students and young professionals cut through mental clutter and build resilient emotional, academic, and personal foundations.",
      "portrait_url": "",
      "portrait_alt": "Naman teaching with a marker against studio backdrop",
      "youtube_url": "https://www.youtube.com/@abrainoconscious",
      "instagram_url": "",
      "podcast_url": "",
      "credentials": [
        "Practical frameworks across Emotional, Mental, Academic, and Personal growth",
        "Structured daily tasks designed around realistic student and work schedules",
        "Grounded educational mentorship without toxic productivity or exaggerated promises"
      ],
      "timeline": [
        {
          "year": "Chapter 01",
          "milestone": "Long-Form YouTube Essays",
          "detail": "Starting ABrainoConscious to speak honestly about focus, overthinking, and emotional clarity."
        },
        {
          "year": "Chapter 02",
          "milestone": "Live Cohorts & Daily Practice",
          "detail": "Building guided daily routines and interactive calls that turn insight into steady action."
        },
        {
          "year": "Chapter 03",
          "milestone": "The Focused Learning Platform",
          "detail": "Uniting live cohorts, self-paced courses, and distraction-free lessons in one dedicated home."
        }
      ]
    }'::jsonb,
    '{
      "name": "Naman",
      "title": "Founder & Instructor, ABrainoConscious",
      "headline": "\"No hype, no shame. Just practical clarity for your real struggles.\"",
      "bio": "Founder of ABrainoConscious, educator, and mentor focused on helping students and young professionals cut through mental clutter and build resilient emotional, academic, and personal foundations.",
      "portrait_url": "",
      "portrait_alt": "Naman teaching with a marker against studio backdrop",
      "youtube_url": "https://www.youtube.com/@abrainoconscious",
      "instagram_url": "",
      "podcast_url": "",
      "credentials": [
        "Practical frameworks across Emotional, Mental, Academic, and Personal growth",
        "Structured daily tasks designed around realistic student and work schedules",
        "Grounded educational mentorship without toxic productivity or exaggerated promises"
      ],
      "timeline": [
        {
          "year": "Chapter 01",
          "milestone": "Long-Form YouTube Essays",
          "detail": "Starting ABrainoConscious to speak honestly about focus, overthinking, and emotional clarity."
        },
        {
          "year": "Chapter 02",
          "milestone": "Live Cohorts & Daily Practice",
          "detail": "Building guided daily routines and interactive calls that turn insight into steady action."
        },
        {
          "year": "Chapter 03",
          "milestone": "The Focused Learning Platform",
          "detail": "Uniting live cohorts, self-paced courses, and distraction-free lessons in one dedicated home."
        }
      ]
    }'::jsonb,
    '{}'::jsonb
  ),
  (
    'plans_copy',
    '{
      "eyebrow": "Programs & Enrolment",
      "headline": "Start Where You Are Today",
      "subheading": "Jump directly into open free programs right away, or leave your contact on paid programs to be notified when online enrolment opens.",
      "paid_cta_label": "Notify me when enrolment opens",
      "free_cta_label": "Start Learning Free",
      "guarantee_title": "Honest Enrolment Approach",
      "guarantee_body": "Online payment processing for paid cohorts is opening shortly. Free programs are immediately open with Google sign-in, and you can join the priority notification list on any upcoming paid cohort."
    }'::jsonb,
    '{
      "eyebrow": "Programs & Enrolment",
      "headline": "Start Where You Are Today",
      "subheading": "Jump directly into open free programs right away, or leave your contact on paid programs to be notified when online enrolment opens.",
      "paid_cta_label": "Notify me when enrolment opens",
      "free_cta_label": "Start Learning Free",
      "guarantee_title": "Honest Enrolment Approach",
      "guarantee_body": "Online payment processing for paid cohorts is opening shortly. Free programs are immediately open with Google sign-in, and you can join the priority notification list on any upcoming paid cohort."
    }'::jsonb,
    '{}'::jsonb
  ),
  (
    'footer',
    '{
      "tagline": "Educational live challenges and structured courses helping you grow emotionally, mentally, academically, and personally. Guided by Naman.",
      "disclaimer_title": "Important Educational Disclaimer & Crisis Support",
      "disclaimer_body": "All programs, challenges, lessons, and materials on ABrainoConscious are strictly educational and built for self-reflection and habit systems. They are not a substitute for professional mental healthcare, clinical diagnosis, psychiatry, or therapy, and we do not guarantee specific exam ranks or career incomes.",
      "final_cta_headline": "Stop Navigating Four Heavy Pillars Alone.",
      "final_cta_subhead": "Step into a calmer, structured rhythm with practical daily tools and direct mentorship from Naman.",
      "copyright": "© 2026 ABrainoConscious by Naman. All rights reserved."
    }'::jsonb,
    '{
      "tagline": "Educational live challenges and structured courses helping you grow emotionally, mentally, academically, and personally. Guided by Naman.",
      "disclaimer_title": "Important Educational Disclaimer & Crisis Support",
      "disclaimer_body": "All programs, challenges, lessons, and materials on ABrainoConscious are strictly educational and built for self-reflection and habit systems. They are not a substitute for professional mental healthcare, clinical diagnosis, psychiatry, or therapy, and we do not guarantee specific exam ranks or career incomes.",
      "final_cta_headline": "Stop Navigating Four Heavy Pillars Alone.",
      "final_cta_subhead": "Step into a calmer, structured rhythm with practical daily tools and direct mentorship from Naman.",
      "copyright": "© 2026 ABrainoConscious by Naman. All rights reserved."
    }'::jsonb,
    '{}'::jsonb
  )
ON CONFLICT (key) DO UPDATE SET
  draft = CASE
    WHEN public.site_content.key IN ('hero', 'stats_config', 'pillars', 'story_panels', 'empathy_questions', 'how_it_works', 'whats_included', 'channel', 'creator_bio', 'plans_copy', 'footer')
      AND (
        public.site_content.draft = '{}'::jsonb
        OR public.site_content.draft::text ~* '(badge|streak|quiz|dQw4w9WgXcQ|25,000\+|localhost:5173|150K\+)'
      )
    THEN EXCLUDED.draft
    ELSE public.site_content.draft
  END,
  published = CASE
    WHEN public.site_content.key IN ('hero', 'stats_config', 'pillars', 'story_panels', 'empathy_questions', 'how_it_works', 'whats_included', 'channel', 'creator_bio', 'plans_copy', 'footer')
      AND (
        public.site_content.published = '{}'::jsonb
        OR public.site_content.published::text ~* '(badge|streak|quiz|dQw4w9WgXcQ|25,000\+|localhost:5173|150K\+)'
      )
    THEN EXCLUDED.published
    ELSE public.site_content.published
  END,
  value = CASE
    WHEN public.site_content.key IN ('hero', 'stats_config', 'pillars', 'story_panels', 'empathy_questions', 'how_it_works', 'whats_included', 'channel', 'creator_bio', 'plans_copy', 'footer')
      AND (
        public.site_content.value = '{}'::jsonb
        OR public.site_content.value::text ~* '(badge|streak|quiz|dQw4w9WgXcQ|25,000\+|localhost:5173|150K\+)'
      )
    THEN EXCLUDED.published
    ELSE public.site_content.value
  END;

-- Upgrade legacy one-line placeholder legal HTML in site_settings into proper lawyer-reviewable drafts
UPDATE public.site_settings
SET
  terms_html = CASE
    WHEN length(trim(terms_html)) < 180 THEN
      '<p><strong>Status: DRAFT — To be reviewed by Naman and a qualified lawyer before paid launch.</strong></p>' ||
      '<h2>1. Educational Purpose Only</h2>' ||
      '<p>ABrainoConscious provides educational self-development programs, live cohort sessions, and study/habit frameworks. Nothing on this platform constitutes psychotherapy, psychiatric treatment, medical advice, clinical diagnosis, or crisis intervention.</p>' ||
      '<h2>2. No Guaranteed Outcomes</h2>' ||
      '<p>We share practical systems and honest mentorship, but we do not guarantee specific academic scores, competitive exam ranks, employment outcomes, or income results.</p>' ||
      '<h2>3. Account & Content Protection</h2>' ||
      '<p>Program enrolments are strictly personal and non-transferable. Recording, redistributing, or sharing course video streams, lesson attachments, or private session links is prohibited.</p>' ||
      '<h2>4. Governing Law & Jurisdiction</h2>' ||
      '<p>These terms are governed by the laws of India. Any disputes shall be subject to the exclusive jurisdiction of competent courts in India (final venue to be confirmed with legal counsel).</p>'
    ELSE terms_html
  END,
  privacy_html = CASE
    WHEN length(trim(privacy_html)) < 180 THEN
      '<p><strong>Status: DRAFT — To be reviewed by Naman and a qualified lawyer before paid launch.</strong></p>' ||
      '<h2>1. Data We Collect</h2>' ||
      '<p>When you sign in via Google OAuth or update your profile, we collect your name, email address, optional phone number for session reminders, selected growth pillars, and course progress needed to run your learning account.</p>' ||
      '<h2>2. Analytics & Cookies</h2>' ||
      '<p>We do not run third-party ad trackers, behavioral pixels, or sell learner data. Session storage is used strictly for authentication and video playback security.</p>' ||
      '<h2>3. Your Rights Under India DPDP Act & Data Deletion</h2>' ||
      '<p>Under India''s Digital Personal Data Protection (DPDP) Act framework, you may request access, correction, or complete erasure of your personal account and learning records from your Profile page or by emailing support.</p>' ||
      '<h2>4. Governing Law</h2>' ||
      '<p>Handled in accordance with applicable laws of India.</p>'
    ELSE privacy_html
  END,
  refund_policy_html = CASE
    WHEN length(trim(refund_policy_html)) < 180 THEN
      '<p><strong>Status: DRAFT — To be reviewed by Naman and a qualified lawyer before paid launch.</strong></p>' ||
      '<h2>1. Current Pre-Launch Status</h2>' ||
      '<p>Online payments for paid cohorts and courses are currently paused while onboarding and legal review are completed. Free programs can be joined without payment details.</p>' ||
      '<h2>2. Planned Refund Terms (Subject to Final Review)</h2>' ||
      '<p>Once online payments launch, exact cohort cancellation windows, eligibility terms, and statutory timelines will be published clearly here and confirmed at checkout prior to purchase.</p>' ||
      '<h2>3. Assistance</h2>' ||
      '<p>If an enrolment error or technical issue occurs, please write to our support email listed on the Support page.</p>'
    ELSE refund_policy_html
  END,
  medical_disclaimer_html = CASE
    WHEN length(trim(medical_disclaimer_html)) < 220 THEN
      '<p><strong>Educational Disclaimer:</strong> ABrainoConscious provides educational programs for emotional awareness, focus, academic skills, and daily habits. It is not medical therapy, clinical psychology, or crisis healthcare. If you are experiencing acute distress or thoughts of self-harm, please contact a qualified doctor or call Tele-MANAS (14416) immediately.</p>'
    ELSE medical_disclaimer_html
  END,
  support_helplines = CASE
    WHEN jsonb_array_length(COALESCE(support_helplines, '[]'::jsonb)) <= 1 THEN
      '[
        {"name":"Tele-MANAS (Govt. of India)","number":"14416 / 1800-891-4416","hours":"24x7 Toll-Free (verify before launch)","region":"India (National)","verified":false},
        {"name":"KIRAN Helpline","number":"1800-599-0019","hours":"24x7 (verify before launch)","region":"India (National)","verified":false},
        {"name":"Vandrevala Foundation","number":"+91 9999 666 555","hours":"24x7 (verify before launch)","region":"India","verified":false}
      ]'::jsonb
    ELSE support_helplines
  END
WHERE id = true;

-- Replace any pre-Step13 placeholder FAQs that referenced removed/unbuilt features (PWA / unverified money-back guarantee)
UPDATE public.faqs
SET
  question = 'Is my course progress and live call access mobile-friendly?',
  answer = 'Yes. Both the student portal and protected video player are designed mobile-first so you can join live calls and watch lessons smoothly on phone, tablet, or desktop.',
  category = 'technical'
WHERE question = 'Are live links accessible on mobile devices?'
  AND answer ~* 'Progressive Web App|PWA';

UPDATE public.faqs
SET
  question = 'How does enrolment and refunds work right now?',
  answer = 'Free programs can be started right away with Google sign-in. Paid cohort checkout is currently on hold; click Notify Me on any paid program to hear when admissions open and final refund terms take effect.',
  category = 'billing'
WHERE question = 'What is your refund policy?'
  AND answer ~* '7-day no-questions-asked';

-- ============================================================================
-- 6. SECURITY DEFINER RPCs for Landing CMS (Public + Staff/Admin Editor + Preview)
-- ============================================================================

-- 6a. Public Landing Content Reader (NEVER exposes drafts or sample testimonials)
DROP FUNCTION IF EXISTS public.get_landing_content();

CREATE FUNCTION public.get_landing_content()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sections JSONB := '{}'::jsonb;
  v_testimonials JSONB := '[]'::jsonb;
  v_faqs JSONB := '[]'::jsonb;
  v_stats JSONB := '{}'::jsonb;
  v_settings JSONB := '{}'::jsonb;
BEGIN
  SELECT COALESCE(
    jsonb_object_agg(key::text, published),
    '{}'::jsonb
  )
  INTO v_sections
  FROM public.site_content
  WHERE published IS NOT NULL AND published <> '{}'::jsonb;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', t.id,
        'name', t.name,
        'role_or_city', COALESCE(t.role_or_city, ''),
        'quote', t.quote,
        'image_path', t.image_path,
        'is_sample', t.is_sample,
        'is_published', t.is_published,
        'sort_order', t.sort_order,
        'created_at', t.created_at
      )
      ORDER BY t.sort_order ASC, t.created_at ASC
    ),
    '[]'::jsonb
  )
  INTO v_testimonials
  FROM public.testimonials t
  WHERE t.is_published = true AND t.is_sample = false;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', f.id,
        'question', f.question,
        'answer', f.answer,
        'category', f.category,
        'sort_order', f.sort_order,
        'is_published', f.is_published
      )
      ORDER BY f.sort_order ASC, f.created_at ASC
    ),
    '[]'::jsonb
  )
  INTO v_faqs
  FROM public.faqs f
  WHERE f.is_published = true AND f.program_id IS NULL;

  v_stats := public.get_public_stats();
  v_settings := public.get_public_site_settings();

  RETURN jsonb_build_object(
    'is_preview', false,
    'sections', v_sections,
    'testimonials', v_testimonials,
    'faqs', v_faqs,
    'stats', v_stats,
    'site_settings', v_settings
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_landing_content() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_landing_content() TO anon, authenticated, service_role;

-- 6b. Admin / Staff Create Short-Lived Preview Token (15 minute TTL)
DROP FUNCTION IF EXISTS public.admin_create_landing_preview_token();

CREATE FUNCTION public.admin_create_landing_preview_token()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_token TEXT;
  v_hash TEXT;
  v_expires TIMESTAMPTZ := NOW() + INTERVAL '15 minutes';
BEGIN
  IF v_caller_id IS NULL OR NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: staff or admin privileges required' USING ERRCODE = '42501';
  END IF;

  -- Clean expired preview tokens opportunistically
  DELETE FROM public.landing_preview_tokens WHERE expires_at <= NOW();

  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_hash := encode(sha256(convert_to(v_token, 'UTF8')), 'hex');

  INSERT INTO public.landing_preview_tokens (token_hash, created_by, expires_at)
  VALUES (v_hash, v_caller_id, v_expires);

  PERFORM public.log_admin_audit(
    p_action => 'landing.preview_token',
    p_entity => 'site_content',
    p_entity_id => 'preview',
    p_entity_name => 'Landing Draft Preview',
    p_diff => jsonb_build_object('expires_at', v_expires)
  );

  RETURN jsonb_build_object(
    'token', v_token,
    'expires_at', v_expires
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_create_landing_preview_token() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_create_landing_preview_token() TO authenticated, service_role;

-- 6c. Private Draft Preview Reader (Requires Signed-in Staff/Admin OR Valid Token)
DROP FUNCTION IF EXISTS public.get_landing_preview_content(TEXT);

CREATE FUNCTION public.get_landing_preview_content(p_preview_token TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_authorized BOOLEAN := false;
  v_token_hash TEXT;
  v_sections JSONB := '{}'::jsonb;
  v_testimonials JSONB := '[]'::jsonb;
  v_faqs JSONB := '[]'::jsonb;
BEGIN
  IF auth.uid() IS NOT NULL AND is_staff_or_admin() THEN
    v_authorized := true;
  ELSIF NULLIF(TRIM(COALESCE(p_preview_token, '')), '') IS NOT NULL THEN
    v_token_hash := encode(sha256(convert_to(TRIM(p_preview_token), 'UTF8')), 'hex');
    IF EXISTS (
      SELECT 1 FROM public.landing_preview_tokens
      WHERE token_hash = v_token_hash AND expires_at > NOW()
    ) THEN
      v_authorized := true;
    END IF;
  END IF;

  IF NOT v_authorized THEN
    RAISE EXCEPTION 'Unauthorized: valid admin preview token or staff session required'
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    jsonb_object_agg(
      key::text,
      CASE
        WHEN draft IS NOT NULL AND draft <> '{}'::jsonb THEN draft
        ELSE published
      END
    ),
    '{}'::jsonb
  )
  INTO v_sections
  FROM public.site_content;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', t.id,
        'name', t.name,
        'role_or_city', COALESCE(t.role_or_city, ''),
        'quote', t.quote,
        'image_path', t.image_path,
        'is_sample', t.is_sample,
        'is_published', t.is_published,
        'sort_order', t.sort_order,
        'created_at', t.created_at
      )
      ORDER BY t.sort_order ASC, t.created_at ASC
    ),
    '[]'::jsonb
  )
  INTO v_testimonials
  FROM public.testimonials t
  WHERE t.is_sample = false;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', f.id,
        'question', f.question,
        'answer', f.answer,
        'category', f.category,
        'sort_order', f.sort_order,
        'is_published', f.is_published
      )
      ORDER BY f.sort_order ASC, f.created_at ASC
    ),
    '[]'::jsonb
  )
  INTO v_faqs
  FROM public.faqs f
  WHERE f.program_id IS NULL;

  RETURN jsonb_build_object(
    'is_preview', true,
    'sections', v_sections,
    'testimonials', v_testimonials,
    'faqs', v_faqs,
    'stats', public.get_public_stats(),
    'site_settings', public.get_public_site_settings()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_landing_preview_content(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_landing_preview_content(TEXT) TO anon, authenticated, service_role;

-- 6d. Admin/Staff Editor Hydration RPC
DROP FUNCTION IF EXISTS public.admin_get_landing_editor_data();

CREATE FUNCTION public.admin_get_landing_editor_data()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sections JSONB := '[]'::jsonb;
  v_testimonials JSONB := '[]'::jsonb;
  v_faqs JSONB := '[]'::jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: staff or admin privileges required' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', sc.id,
        'key', sc.key::text,
        'draft', sc.draft,
        'published', sc.published,
        'has_unpublished_changes', (sc.draft IS DISTINCT FROM sc.published),
        'updated_at', sc.updated_at,
        'updated_by', sc.updated_by
      )
      ORDER BY sc.key ASC
    ),
    '[]'::jsonb
  )
  INTO v_sections
  FROM public.site_content sc;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', t.id,
        'name', t.name,
        'role_or_city', COALESCE(t.role_or_city, ''),
        'quote', t.quote,
        'image_path', t.image_path,
        'is_sample', t.is_sample,
        'is_published', t.is_published,
        'sort_order', t.sort_order,
        'created_at', t.created_at,
        'updated_at', t.updated_at
      )
      ORDER BY t.sort_order ASC, t.created_at ASC
    ),
    '[]'::jsonb
  )
  INTO v_testimonials
  FROM public.testimonials t;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', f.id,
        'question', f.question,
        'answer', f.answer,
        'category', f.category,
        'sort_order', f.sort_order,
        'is_published', f.is_published,
        'created_at', f.created_at,
        'updated_at', f.updated_at
      )
      ORDER BY f.sort_order ASC, f.created_at ASC
    ),
    '[]'::jsonb
  )
  INTO v_faqs
  FROM public.faqs f
  WHERE f.program_id IS NULL;

  RETURN jsonb_build_object(
    'sections', v_sections,
    'testimonials', v_testimonials,
    'faqs', v_faqs,
    'stats', public.get_public_stats(),
    'site_settings', public.get_public_site_settings(),
    'is_admin', is_admin()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_landing_editor_data() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_landing_editor_data() TO authenticated, service_role;

-- 6e. Save Draft Section
DROP FUNCTION IF EXISTS public.admin_save_landing_draft(TEXT, JSONB);

CREATE FUNCTION public.admin_save_landing_draft(
  p_key TEXT,
  p_value JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_key TEXT := LOWER(TRIM(COALESCE(p_key, '')));
  v_row public.site_content%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: staff or admin privileges required' USING ERRCODE = '42501';
  END IF;

  IF v_clean_key = '' THEN
    RAISE EXCEPTION 'Section key cannot be empty' USING ERRCODE = '22023';
  END IF;

  IF p_value IS NULL THEN
    RAISE EXCEPTION 'Draft payload cannot be null' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.site_content (key, draft, updated_by, updated_at)
  VALUES (v_clean_key, p_value, auth.uid(), NOW())
  ON CONFLICT (key) DO UPDATE SET
    draft = EXCLUDED.draft,
    updated_by = auth.uid(),
    updated_at = NOW()
  RETURNING * INTO v_row;

  PERFORM public.log_admin_audit(
    p_action => 'landing.save_draft',
    p_entity => 'site_content',
    p_entity_id => v_row.id::text,
    p_entity_name => v_clean_key,
    p_diff => jsonb_build_object('key', v_clean_key, 'draft', p_value)
  );

  RETURN jsonb_build_object(
    'ok', true,
    'key', v_row.key::text,
    'draft', v_row.draft,
    'published', v_row.published,
    'has_unpublished_changes', (v_row.draft IS DISTINCT FROM v_row.published),
    'updated_at', v_row.updated_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_save_landing_draft(TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_save_landing_draft(TEXT, JSONB) TO authenticated, service_role;

-- 6f. Publish Landing Drafts -> Published
DROP FUNCTION IF EXISTS public.admin_publish_landing();

CREATE FUNCTION public.admin_publish_landing()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_updated_keys TEXT[] := ARRAY[]::TEXT[];
  v_count INTEGER := 0;
BEGIN
  IF auth.uid() IS NULL OR NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: staff or admin privileges required' USING ERRCODE = '42501';
  END IF;

  WITH changed AS (
    UPDATE public.site_content
    SET
      published = draft,
      value = draft,
      updated_by = auth.uid(),
      updated_at = NOW()
    WHERE draft IS DISTINCT FROM published
    RETURNING key::text AS key_name
  )
  SELECT COALESCE(array_agg(key_name ORDER BY key_name), ARRAY[]::TEXT[]), COUNT(*)
  INTO v_updated_keys, v_count
  FROM changed;

  PERFORM public.log_admin_audit(
    p_action => 'landing.publish',
    p_entity => 'site_content',
    p_entity_id => 'all',
    p_entity_name => 'Landing Page Publish',
    p_diff => jsonb_build_object('updated_keys', v_updated_keys, 'published_count', v_count)
  );

  RETURN jsonb_build_object(
    'ok', true,
    'published_count', v_count,
    'updated_keys', v_updated_keys,
    'published_at', NOW()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_publish_landing() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_publish_landing() TO authenticated, service_role;

-- 6g. Revert Draft Section (or All) to Published
DROP FUNCTION IF EXISTS public.admin_revert_landing(TEXT);

CREATE FUNCTION public.admin_revert_landing(
  p_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_key TEXT := LOWER(NULLIF(TRIM(COALESCE(p_key, '')), ''));
  v_reverted_keys TEXT[] := ARRAY[]::TEXT[];
  v_count INTEGER := 0;
BEGIN
  IF auth.uid() IS NULL OR NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: staff or admin privileges required' USING ERRCODE = '42501';
  END IF;

  WITH reverted AS (
    UPDATE public.site_content
    SET
      draft = published,
      updated_by = auth.uid(),
      updated_at = NOW()
    WHERE (v_clean_key IS NULL OR key::text = v_clean_key)
      AND draft IS DISTINCT FROM published
    RETURNING key::text AS key_name
  )
  SELECT COALESCE(array_agg(key_name ORDER BY key_name), ARRAY[]::TEXT[]), COUNT(*)
  INTO v_reverted_keys, v_count
  FROM reverted;

  PERFORM public.log_admin_audit(
    p_action => 'landing.revert',
    p_entity => 'site_content',
    p_entity_id => COALESCE(v_clean_key, 'all'),
    p_entity_name => COALESCE(v_clean_key, 'Landing Page Revert'),
    p_diff => jsonb_build_object('reverted_keys', v_reverted_keys, 'reverted_count', v_count)
  );

  RETURN jsonb_build_object(
    'ok', true,
    'reverted_count', v_count,
    'reverted_keys', v_reverted_keys
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_revert_landing(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_revert_landing(TEXT) TO authenticated, service_role;

-- 6h. Testimonials CRUD & Reorder RPCs (Audited via log_admin_audit)
DROP FUNCTION IF EXISTS public.admin_upsert_testimonial(UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, INTEGER);

CREATE FUNCTION public.admin_upsert_testimonial(
  p_id UUID DEFAULT NULL,
  p_name TEXT DEFAULT '',
  p_role_or_city TEXT DEFAULT NULL,
  p_quote TEXT DEFAULT '',
  p_image_path TEXT DEFAULT NULL,
  p_is_sample BOOLEAN DEFAULT false,
  p_is_published BOOLEAN DEFAULT false,
  p_sort_order INTEGER DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_name TEXT := TRIM(COALESCE(p_name, ''));
  v_clean_quote TEXT := TRIM(COALESCE(p_quote, ''));
  v_clean_role TEXT := NULLIF(TRIM(COALESCE(p_role_or_city, '')), '');
  v_clean_img TEXT := NULLIF(TRIM(COALESCE(p_image_path, '')), '');
  v_row public.testimonials%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: staff or admin privileges required' USING ERRCODE = '42501';
  END IF;

  IF v_clean_name = '' OR v_clean_quote = '' THEN
    RAISE EXCEPTION 'Testimonial name and quote are required' USING ERRCODE = '22023';
  END IF;

  IF p_id IS NULL THEN
    INSERT INTO public.testimonials (
      name,
      role_or_city,
      quote,
      image_path,
      author_name,
      author_role,
      content,
      author_avatar_url,
      is_sample,
      is_published,
      is_featured,
      sort_order
    )
    VALUES (
      v_clean_name,
      v_clean_role,
      v_clean_quote,
      v_clean_img,
      v_clean_name,
      v_clean_role,
      v_clean_quote,
      v_clean_img,
      COALESCE(p_is_sample, false),
      COALESCE(p_is_published, false),
      (COALESCE(p_is_published, false) AND NOT COALESCE(p_is_sample, false)),
      COALESCE(p_sort_order, 0)
    )
    RETURNING * INTO v_row;
  ELSE
    UPDATE public.testimonials
    SET
      name = v_clean_name,
      role_or_city = v_clean_role,
      quote = v_clean_quote,
      image_path = v_clean_img,
      author_name = v_clean_name,
      author_role = v_clean_role,
      content = v_clean_quote,
      author_avatar_url = v_clean_img,
      is_sample = COALESCE(p_is_sample, false),
      is_published = COALESCE(p_is_published, false),
      is_featured = (COALESCE(p_is_published, false) AND NOT COALESCE(p_is_sample, false)),
      sort_order = COALESCE(p_sort_order, 0),
      updated_at = NOW()
    WHERE id = p_id
    RETURNING * INTO v_row;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Testimonial not found' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  PERFORM public.log_admin_audit(
    p_action => CASE WHEN p_id IS NULL THEN 'testimonial.create' ELSE 'testimonial.update' END,
    p_entity => 'testimonials',
    p_entity_id => v_row.id::text,
    p_entity_name => v_row.name,
    p_diff => jsonb_build_object(
      'is_sample', v_row.is_sample,
      'is_published', v_row.is_published,
      'sort_order', v_row.sort_order
    )
  );

  RETURN jsonb_build_object(
    'id', v_row.id,
    'name', v_row.name,
    'role_or_city', COALESCE(v_row.role_or_city, ''),
    'quote', v_row.quote,
    'image_path', v_row.image_path,
    'is_sample', v_row.is_sample,
    'is_published', v_row.is_published,
    'sort_order', v_row.sort_order
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_upsert_testimonial(UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_upsert_testimonial(UUID, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, INTEGER) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.admin_delete_testimonial(UUID);

CREATE FUNCTION public.admin_delete_testimonial(p_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted public.testimonials%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: staff or admin privileges required' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.testimonials WHERE id = p_id RETURNING * INTO v_deleted;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Testimonial not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM public.log_admin_audit(
    p_action => 'testimonial.delete',
    p_entity => 'testimonials',
    p_entity_id => p_id::text,
    p_entity_name => v_deleted.name,
    p_diff => jsonb_build_object('name', v_deleted.name)
  );

  RETURN jsonb_build_object('ok', true, 'id', p_id);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_delete_testimonial(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_delete_testimonial(UUID) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.admin_reorder_testimonials(UUID[]);

CREATE FUNCTION public.admin_reorder_testimonials(p_ids UUID[])
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_idx INTEGER := 0;
  v_id UUID;
BEGIN
  IF auth.uid() IS NULL OR NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: staff or admin privileges required' USING ERRCODE = '42501';
  END IF;

  IF p_ids IS NOT NULL THEN
    FOREACH v_id IN ARRAY p_ids LOOP
      v_idx := v_idx + 1;
      UPDATE public.testimonials SET sort_order = v_idx, updated_at = NOW() WHERE id = v_id;
    END LOOP;
  END IF;

  PERFORM public.log_admin_audit(
    p_action => 'testimonial.reorder',
    p_entity => 'testimonials',
    p_entity_id => 'order',
    p_entity_name => 'Testimonials Reorder',
    p_diff => jsonb_build_object('order', p_ids)
  );

  RETURN jsonb_build_object('ok', true, 'count', v_idx);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_reorder_testimonials(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_reorder_testimonials(UUID[]) TO authenticated, service_role;

-- 6i. FAQs CRUD & Reorder RPCs (Audited via log_admin_audit)
DROP FUNCTION IF EXISTS public.admin_upsert_faq(UUID, TEXT, TEXT, TEXT, BOOLEAN, INTEGER);

CREATE FUNCTION public.admin_upsert_faq(
  p_id UUID DEFAULT NULL,
  p_question TEXT DEFAULT '',
  p_answer TEXT DEFAULT '',
  p_category TEXT DEFAULT 'general',
  p_is_published BOOLEAN DEFAULT true,
  p_sort_order INTEGER DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_q TEXT := TRIM(COALESCE(p_question, ''));
  v_a TEXT := TRIM(COALESCE(p_answer, ''));
  v_cat TEXT := COALESCE(NULLIF(TRIM(COALESCE(p_category, '')), ''), 'general');
  v_row public.faqs%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: staff or admin privileges required' USING ERRCODE = '42501';
  END IF;

  IF v_q = '' OR v_a = '' THEN
    RAISE EXCEPTION 'FAQ question and answer are required' USING ERRCODE = '22023';
  END IF;

  IF p_id IS NULL THEN
    INSERT INTO public.faqs (question, answer, category, is_published, sort_order)
    VALUES (v_q, v_a, v_cat, COALESCE(p_is_published, true), COALESCE(p_sort_order, 0))
    RETURNING * INTO v_row;
  ELSE
    UPDATE public.faqs
    SET
      question = v_q,
      answer = v_a,
      category = v_cat,
      is_published = COALESCE(p_is_published, true),
      sort_order = COALESCE(p_sort_order, 0),
      updated_at = NOW()
    WHERE id = p_id
    RETURNING * INTO v_row;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'FAQ not found' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  PERFORM public.log_admin_audit(
    p_action => CASE WHEN p_id IS NULL THEN 'faq.create' ELSE 'faq.update' END,
    p_entity => 'faqs',
    p_entity_id => v_row.id::text,
    p_entity_name => left(v_row.question, 100),
    p_diff => jsonb_build_object('is_published', v_row.is_published, 'sort_order', v_row.sort_order)
  );

  RETURN jsonb_build_object(
    'id', v_row.id,
    'question', v_row.question,
    'answer', v_row.answer,
    'category', v_row.category,
    'is_published', v_row.is_published,
    'sort_order', v_row.sort_order
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_upsert_faq(UUID, TEXT, TEXT, TEXT, BOOLEAN, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_upsert_faq(UUID, TEXT, TEXT, TEXT, BOOLEAN, INTEGER) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.admin_delete_faq(UUID);

CREATE FUNCTION public.admin_delete_faq(p_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted public.faqs%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: staff or admin privileges required' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.faqs WHERE id = p_id RETURNING * INTO v_deleted;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FAQ not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM public.log_admin_audit(
    p_action => 'faq.delete',
    p_entity => 'faqs',
    p_entity_id => p_id::text,
    p_entity_name => left(v_deleted.question, 100),
    p_diff => jsonb_build_object('question', v_deleted.question)
  );

  RETURN jsonb_build_object('ok', true, 'id', p_id);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_delete_faq(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_delete_faq(UUID) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.admin_reorder_faqs(UUID[]);

CREATE FUNCTION public.admin_reorder_faqs(p_ids UUID[])
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_idx INTEGER := 0;
  v_id UUID;
BEGIN
  IF auth.uid() IS NULL OR NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'Unauthorized: staff or admin privileges required' USING ERRCODE = '42501';
  END IF;

  IF p_ids IS NOT NULL THEN
    FOREACH v_id IN ARRAY p_ids LOOP
      v_idx := v_idx + 1;
      UPDATE public.faqs SET sort_order = v_idx, updated_at = NOW() WHERE id = v_id;
    END LOOP;
  END IF;

  PERFORM public.log_admin_audit(
    p_action => 'faq.reorder',
    p_entity => 'faqs',
    p_entity_id => 'order',
    p_entity_name => 'FAQs Reorder',
    p_diff => jsonb_build_object('order', p_ids)
  );

  RETURN jsonb_build_object('ok', true, 'count', v_idx);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_reorder_faqs(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_reorder_faqs(UUID[]) TO authenticated, service_role;
