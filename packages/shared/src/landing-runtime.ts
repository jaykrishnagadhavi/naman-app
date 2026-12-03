import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './database.types';
import type { PublicStats } from './types';

export type TypedRestClient = Pick<SupabaseClient<Database>, 'from' | 'rpc'>;

export type LandingSectionKey =
  | 'hero'
  | 'stats_config'
  | 'pillars'
  | 'story_panels'
  | 'empathy_questions'
  | 'how_it_works'
  | 'whats_included'
  | 'channel'
  | 'creator_bio'
  | 'plans_copy'
  | 'footer';

export interface LandingHeroContent {
  eyebrow: string;
  headline: string;
  subhead: string;
  primary_cta: string;
  secondary_cta: string;
  member_cta: string;
  trust_line: string;
  default_program_slug: string;
}

export interface LandingStatsConfig {
  show_students: boolean;
  show_programs: boolean;
  show_lessons: boolean;
  show_hours: boolean;
  labels: {
    students: string;
    programs: string;
    lessons: string;
    hours: string;
  };
}

export interface LandingPillarItem {
  id: string;
  title: string;
  tagline: string;
  description: string;
}

export interface LandingPillarsContent {
  eyebrow: string;
  headline: string;
  subheading: string;
  items: LandingPillarItem[];
}

export interface LandingStoryPanelItem {
  num: string;
  pillar: string;
  illustration: string;
  title: string;
  beforeText: string;
  afterText: string;
}

export interface LandingStoryPanelsContent {
  eyebrow: string;
  headline: string;
  subheading: string;
  panels: LandingStoryPanelItem[];
}

export interface LandingEmpathyItem {
  id: string;
  question: string;
  subtext: string;
}

export interface LandingEmpathyContent {
  heading: string;
  subheading: string;
  cta_label: string;
  items: LandingEmpathyItem[];
}

export interface LandingHowStep {
  number: string;
  title: string;
  description: string;
  detail: string;
}

export interface LandingHowItWorksContent {
  eyebrow: string;
  headline: string;
  subheading: string;
  steps: LandingHowStep[];
}

export interface LandingWhatsIncludedHighlight {
  title: string;
  description: string;
}

export interface LandingWhatsIncludedModule {
  number: string;
  title: string;
  duration: string;
  description: string;
  lessons: string[];
}

export interface LandingWhatsIncludedContent {
  eyebrow: string;
  headline: string;
  subheading: string;
  featured_title: string;
  featured_description: string;
  highlights: LandingWhatsIncludedHighlight[];
  modules: LandingWhatsIncludedModule[];
}

export interface LandingChannelVideo {
  url: string;
  videoId: string;
  title: string;
  duration: string;
  thumbnail_url?: string | null;
}

export interface LandingChannelContent {
  eyebrow: string;
  headline: string;
  subheading: string;
  channel_url: string;
  videos: LandingChannelVideo[];
}

export interface LandingTimelineItem {
  year: string;
  milestone: string;
  detail: string;
}

export interface LandingCreatorBioContent {
  name: string;
  title: string;
  headline: string;
  bio: string;
  portrait_url?: string | null;
  portrait_alt: string;
  youtube_url: string;
  instagram_url: string;
  podcast_url: string;
  credentials: string[];
  timeline: LandingTimelineItem[];
}

export interface LandingPlansCopyContent {
  eyebrow: string;
  headline: string;
  subheading: string;
  paid_cta_label: string;
  free_cta_label: string;
  guarantee_title: string;
  guarantee_body: string;
}

export interface LandingFooterContent {
  tagline: string;
  disclaimer_title: string;
  disclaimer_body: string;
  final_cta_headline: string;
  final_cta_subhead: string;
  copyright: string;
}

export interface LandingTestimonialItem {
  id: string;
  name: string;
  role_or_city: string;
  quote: string;
  image_path: string | null;
  is_sample: boolean;
  is_published: boolean;
  sort_order: number;
  created_at?: string;
}

export interface LandingFaqItem {
  id: string;
  question: string;
  answer: string;
  category: string;
  sort_order: number;
  is_published: boolean;
}

export interface LandingHelplineItem {
  name: string;
  number: string;
  hours: string;
  region: string;
  verified: boolean;
}

export interface LandingSiteSettings {
  brand_name: string;
  logo_url: string | null;
  favicon_url: string | null;
  support_email: string;
  support_whatsapp: string | null;
  social_links: Record<string, string>;
  channel_subscriber_count: number;
  terms_html: string;
  privacy_html: string;
  refund_policy_html: string;
  medical_disclaimer_html: string;
  legal_last_updated: string | null;
  support_helplines: LandingHelplineItem[];
  maintenance_mode: boolean;
}

export interface LandingSectionsMap {
  hero: LandingHeroContent;
  stats_config: LandingStatsConfig;
  pillars: LandingPillarsContent;
  story_panels: LandingStoryPanelsContent;
  empathy_questions: LandingEmpathyContent;
  how_it_works: LandingHowItWorksContent;
  whats_included: LandingWhatsIncludedContent;
  channel: LandingChannelContent;
  creator_bio: LandingCreatorBioContent;
  plans_copy: LandingPlansCopyContent;
  footer: LandingFooterContent;
}

export interface LandingPagePayload {
  is_preview: boolean;
  sections: LandingSectionsMap;
  testimonials: LandingTestimonialItem[];
  faqs: LandingFaqItem[];
  stats: PublicStats;
  site_settings: LandingSiteSettings;
}

export interface AdminLandingSectionRow {
  id: string;
  key: string;
  draft: Record<string, unknown>;
  published: Record<string, unknown>;
  has_unpublished_changes: boolean;
  updated_at: string;
  updated_by: string | null;
}

export interface LandingEditorPayload {
  sections: AdminLandingSectionRow[];
  testimonials: LandingTestimonialItem[];
  faqs: LandingFaqItem[];
  stats: PublicStats;
  site_settings: LandingSiteSettings;
  is_admin: boolean;
}

export const DEFAULT_LANDING_SECTIONS: LandingSectionsMap = {
  hero: {
    eyebrow: 'EDUCATIONAL LIVE COHORTS & STRUCTURED COURSES',
    headline: 'Master Your Mind, Emotions, Studies & Habits — Together.',
    subhead:
      'Step away from fragile willpower cycles. Join Naman for grounded daily cohorts and focused video courses that help you think clearly, handle pressure, study deeply, and move forward steadily.',
    primary_cta: 'JOIN NEXT COHORT',
    secondary_cta: 'Explore Programs',
    member_cta: 'Already a member? Login',
    trust_line: 'Google sign-in ready • Free lessons open • Paid cohorts opening soon',
    default_program_slug: '',
  },
  stats_config: {
    show_students: true,
    show_programs: true,
    show_lessons: true,
    show_hours: true,
    labels: {
      students: 'Learners Joined',
      programs: 'Published Programs',
      lessons: 'Focused Lessons',
      hours: 'Hours of Guidance',
    },
  },
  pillars: {
    eyebrow: 'The Core Architecture',
    headline: 'Balanced Growth Across Four Foundations',
    subheading: '',
    items: [
      {
        id: 'emotional',
        title: 'Emotional Resilience',
        tagline: 'Quiet inner stability',
        description:
          'Handle anxious loops, loneliness, and harsh self-criticism with calm, grounded frameworks you can actually use on difficult days.',
      },
      {
        id: 'mental',
        title: 'Mental Clarity',
        tagline: 'Sharp focus, quiet thoughts',
        description:
          'Clear brain fog and chronic overthinking with simple cognitive models that bring stillness back to decision-making.',
      },
      {
        id: 'academic',
        title: 'Academic Mastery',
        tagline: 'Retain more, stress less',
        description:
          'Replace exhausting passive cramming with structured recall systems and calm study blocks built for demanding exams.',
      },
      {
        id: 'personal',
        title: 'Personal Momentum',
        tagline: 'Habits that stick',
        description:
          'Build honest daily discipline through realistic friction design and gentle consistency rather than unsustainable hype.',
      },
    ],
  },
  story_panels: {
    eyebrow: 'How Your Reality Changes',
    headline: 'Moving from Inner Friction to Grounded Calm',
    subheading: '',
    panels: [
      {
        num: '01',
        pillar: 'Academic',
        illustration: 'desk-focus',
        title: 'Exam Pressure & Avoidance',
        beforeText:
          'Staring at an overwhelming syllabus for hours, paralyzed by guilt and fear of falling short.',
        afterText:
          'Clear 90-minute active recall blocks that turn dense chapters into steady, measurable daily progress.',
      },
      {
        num: '02',
        pillar: 'Mental',
        illustration: 'mind-untangle',
        title: 'The Late-Night Overthinking Loop',
        beforeText:
          'Lying awake replaying conversations and catastrophizing decisions you have not even reached yet.',
        afterText:
          'A calm 5-minute evening mental offload that separates real next steps from background noise.',
      },
      {
        num: '03',
        pillar: 'Personal',
        illustration: 'phone-friction',
        title: 'The Endless Scroll Trap',
        beforeText:
          'Unlocking your phone for a short break and watching two focused hours vanish into feeds.',
        afterText:
          'Practical environment design so you protect deep attention without relying on fragile willpower.',
      },
      {
        num: '04',
        pillar: 'Emotional',
        illustration: 'grounded-calm',
        title: 'Navigating Self-Doubt Alone',
        beforeText:
          'Feeling isolated with internal pressure while everyone online looks effortlessly ahead.',
        afterText:
          'A structured mentor-led rhythm and honest reflection tools that rebuild steady self-respect.',
      },
      {
        num: '05',
        pillar: 'Academic',
        illustration: 'memory-map',
        title: 'Re-Reading Without Retention',
        beforeText:
          'Highlighting pages all day only to go blank when you try to recall ideas from scratch.',
        afterText:
          'Spaced recall and synthesis notes that encode understanding durably under real pressure.',
      },
      {
        num: '06',
        pillar: 'Personal',
        illustration: 'steady-compass',
        title: 'The All-or-Nothing Restart Cycle',
        beforeText:
          'Sprinting intensely on Monday and abandoning the whole routine by Wednesday afternoon.',
        afterText:
          'Sustainable daily baselines built for imperfect days so one missed session never derails a week.',
      },
    ],
  },
  empathy_questions: {
    heading: "Let's talk about YOU.",
    subheading:
      'If any of these sound familiar, you are not broken. You are navigating heavy pillars without clear, human tools.',
    cta_label: 'Yes, this is me — Explore programs',
    items: [
      {
        id: 'emp-1',
        question:
          'Do you sit down to study or work with genuine intent, only to find yourself losing an hour to distraction?',
        subtext:
          'This is rarely laziness. It is usually cognitive overload and an unmanaged nervous system seeking relief.',
      },
      {
        id: 'emp-2',
        question: 'Are you constantly exhausted even when you spend the whole day at your desk?',
        subtext:
          'Switching rapidly between guilt, half-focus, and anxiety drains far more energy than calm deep work.',
      },
      {
        id: 'emp-3',
        question:
          'Does a difficult mock test score or harsh remark derail your focus for several days?',
        subtext:
          'Without steady emotional grounding, performance swings pull your self-worth up and down every week.',
      },
      {
        id: 'emp-4',
        question:
          'Have you watched hours of advice videos yet still feel unclear on what to change tomorrow morning?',
        subtext:
          'Passive inspiration fades in 48 hours. Small, repeatable daily tasks inside a guided structure build momentum.',
      },
      {
        id: 'emp-5',
        question:
          'Do you wish you had a grounded mentor who understands Indian academic and career pressure without empty hype?',
        subtext:
          'Real guidance meets you with honesty, practical systems, and respect for your actual daily schedule.',
      },
    ],
  },
  how_it_works: {
    eyebrow: 'The Cohort Rhythm',
    headline: 'A Calm Daily Cycle Built for Real Schedules',
    subheading: 'Short, high-clarity lessons paired with practical daily reflection and live check-ins.',
    steps: [
      {
        number: '01',
        title: 'Watch the Lesson',
        description: 'Focused, ad-free lessons explaining the psychology and structure behind the habit.',
        detail: 'Clear teaching on web and mobile.',
      },
      {
        number: '02',
        title: "Do Today's Daily Task",
        description:
          'Complete a realistic 15-minute workbook exercise designed to immediately test the concept in your real day.',
        detail: 'Actionable prompts without fluff.',
      },
      {
        number: '03',
        title: 'Attend the Live Session',
        description: 'Join live interactive Q&A sessions with Naman to work through real roadblocks together.',
        detail: 'Direct links and session recordings.',
      },
      {
        number: '04',
        title: 'Build Consistent Habits',
        description: 'Review your progress day by day and turn short sprints into calm, durable routines.',
        detail: 'Grounded follow-through that lasts.',
      },
    ],
  },
  whats_included: {
    eyebrow: 'Inside Every Program',
    headline: 'Distraction-Free Structure From Day One',
    subheading:
      'Every element inside the platform serves deep understanding, calm execution, and steady accountability.',
    featured_title: 'Curriculum Blueprint',
    featured_description:
      'An inside look at how modules, lessons, and daily tasks are structured once you step inside.',
    highlights: [
      {
        title: 'Live Interactive Cohorts',
        description: 'Scheduled sessions with Naman plus clear session recordings if college or work overlaps.',
      },
      {
        title: 'Daily Action Tasks',
        description: 'Practical 15–20 minute written exercises you can finish even during demanding weeks.',
      },
      {
        title: 'Distraction-Free Video Player',
        description: 'Protected streaming with chapters, variable speed, subtitles, and downloadable worksheets.',
      },
    ],
    modules: [
      {
        number: '01',
        title: 'Attention Audit & Environmental Friction',
        duration: 'Foundation Phase',
        description:
          'Spot what silently fractures focus and build a study or workspace where starting feels effortless.',
        lessons: [
          'Auditing silent distraction loops',
          'Working with 90-minute focus blocks',
          'Removing reliance on raw willpower',
        ],
      },
      {
        number: '02',
        title: 'Emotional Grounding & Cognitive Reset',
        duration: 'Resilience Phase',
        description:
          'Step out of catastrophizing, exam panic, and self-judgment with practical evening and morning reflections.',
        lessons: [
          'Separating facts from inner noise',
          'Handling setbacks without spiraling',
          'Calm breathing and reset routines',
        ],
      },
      {
        number: '03',
        title: 'Sustainable Weekly Habit Systems',
        duration: 'Momentum Phase',
        description: 'Design minimum viable routines that hold steady across busy exam cycles and work sprints.',
        lessons: [
          'Building resilient daily baselines',
          'Weekly reflection check-ins',
          'Carrying structure beyond the cohort',
        ],
      },
    ],
  },
  channel: {
    eyebrow: 'Free Teaching on YouTube',
    headline: 'From the ABrainoConscious Channel',
    subheading: "Watch Naman's free deep-dive talks on focus, mindset, and emotional grounding.",
    channel_url: 'https://www.youtube.com/@abrainoconscious',
    videos: [],
  },
  creator_bio: {
    name: 'Naman',
    title: 'Founder & Instructor, ABrainoConscious',
    headline: '"No hype, no shame. Just practical clarity for your real struggles."',
    bio: 'Founder of ABrainoConscious, educator, and mentor focused on helping students and young professionals cut through mental clutter and build resilient emotional, academic, and personal foundations.',
    portrait_url: '',
    portrait_alt: 'Naman teaching against dark studio backdrop',
    youtube_url: 'https://www.youtube.com/@abrainoconscious',
    instagram_url: '',
    podcast_url: '',
    credentials: [
      'Practical frameworks across Emotional, Mental, Academic, and Personal growth',
      'Structured daily tasks designed around realistic student and work schedules',
      'Grounded educational mentorship without toxic productivity or exaggerated promises',
    ],
    timeline: [
      {
        year: 'Chapter 01',
        milestone: 'Long-Form YouTube Essays',
        detail: 'Starting ABrainoConscious to speak honestly about focus, overthinking, and emotional clarity.',
      },
      {
        year: 'Chapter 02',
        milestone: 'Live Cohorts & Daily Practice',
        detail: 'Building guided daily routines and interactive calls that turn insight into steady action.',
      },
      {
        year: 'Chapter 03',
        milestone: 'The Focused Learning Platform',
        detail: 'Uniting live cohorts, self-paced courses, and distraction-free lessons in one dedicated home.',
      },
    ],
  },
  plans_copy: {
    eyebrow: 'Programs & Enrolment',
    headline: 'Start Where You Are Today',
    subheading:
      'Jump directly into open free programs right away, or leave your contact on paid programs to be notified when online enrolment opens.',
    paid_cta_label: 'Notify me when enrolment opens',
    free_cta_label: 'Start Learning Free',
    guarantee_title: 'Honest Enrolment Approach',
    guarantee_body:
      'Online payment processing for paid cohorts is opening shortly. Free programs are immediately open with Google sign-in, and you can join the priority notification list on any upcoming paid cohort.',
  },
  footer: {
    tagline:
      'Educational live challenges and structured courses helping you grow emotionally, mentally, academically, and personally. Guided by Naman.',
    disclaimer_title: 'Important Educational Disclaimer & Crisis Support',
    disclaimer_body:
      'All programs, challenges, lessons, and materials on ABrainoConscious are strictly educational and built for self-reflection and habit systems. They are not a substitute for professional mental healthcare, clinical diagnosis, psychiatry, or therapy, and we do not guarantee specific exam ranks or career incomes.',
    final_cta_headline: 'Stop Navigating Four Heavy Pillars Alone.',
    final_cta_subhead:
      'Step into a calmer, structured rhythm with practical daily tools and direct mentorship from Naman.',
    copyright: '© 2026 ABrainoConscious by Naman. All rights reserved.',
  },
};

export const DEFAULT_PUBLIC_SITE_SETTINGS: LandingSiteSettings = {
  brand_name: 'ABrainoConscious',
  logo_url: null,
  favicon_url: null,
  support_email: 'support@abrainoconscious.com',
  support_whatsapp: null,
  social_links: { youtube: 'https://www.youtube.com/@abrainoconscious', instagram: '', twitter: '', linkedin: '' },
  channel_subscriber_count: 0,
  terms_html:
    '<p><strong>Status: DRAFT — To be reviewed by Naman and a lawyer before paid launch.</strong></p><h2>1. Educational Purpose Only</h2><p>ABrainoConscious provides educational self-development programs and habit frameworks. Nothing on this platform constitutes psychotherapy, medical advice, clinical diagnosis, or crisis intervention.</p><h2>2. No Guaranteed Outcomes</h2><p>We do not guarantee specific exam ranks, marks, jobs, or incomes.</p><h2>3. Governing Law</h2><p>Governed by the laws of India.</p>',
  privacy_html:
    '<p><strong>Status: DRAFT — To be reviewed by Naman and a lawyer before paid launch.</strong></p><h2>1. Data We Collect</h2><p>When you sign in via Google OAuth, we collect your name, email address, optional phone number for reminders, and learning progress needed to run your student account.</p><h2>2. India DPDP Act Rights & Data Deletion</h2><p>You may request access or deletion of your account and learning records from your Profile page or by emailing support.</p>',
  refund_policy_html:
    '<p><strong>Status: DRAFT — To be reviewed by Naman and a lawyer before paid launch.</strong></p><h2>1. Pre-Launch Status</h2><p>Online payments for paid programs are currently paused while onboarding completes. Free programs can be started without payment details. Final paid refund timelines will be posted and confirmed at checkout prior to launch.</p>',
  medical_disclaimer_html:
    '<p><strong>Educational Disclaimer:</strong> ABrainoConscious is educational only and is not psychotherapy, psychiatric care, or medical advice. If you are in crisis, call Tele-MANAS (14416) immediately.</p>',
  legal_last_updated: null,
  support_helplines: [
    {
      name: 'Tele-MANAS (Govt. of India)',
      number: '14416 / 1800-891-4416',
      hours: '24x7 Toll-Free (verify before launch)',
      region: 'India (National)',
      verified: false,
    },
    {
      name: 'KIRAN Helpline',
      number: '1800-599-0019',
      hours: '24x7 (verify before launch)',
      region: 'India (National)',
      verified: false,
    },
    {
      name: 'Vandrevala Foundation',
      number: '+91 9999 666 555',
      hours: '24x7 (verify before launch)',
      region: 'India',
      verified: false,
    },
  ],
  maintenance_mode: false,
};

/**
 * Extracts a safe 11-character YouTube video ID from standard watch, short, or embed URLs.
 */
export function extractYouTubeVideoId(input: string): string | null {
  const trimmed = (input || '').trim();
  if (!trimmed) return null;

  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();

    if (host === 'youtu.be') {
      const id = parsed.pathname.split('/').filter(Boolean)[0] || '';
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }

    if (host === 'youtube.com' || host === 'youtube-nocookie.com' || host === 'm.youtube.com') {
      const vParam = parsed.searchParams.get('v') || '';
      if (/^[a-zA-Z0-9_-]{11}$/.test(vParam)) return vParam;

      const parts = parsed.pathname.split('/').filter(Boolean);
      const embedIdx = parts.findIndex((p) => p === 'embed' || p === 'shorts' || p === 'live');
      if (embedIdx !== -1 && parts[embedIdx + 1] && /^[a-zA-Z0-9_-]{11}$/.test(parts[embedIdx + 1])) {
        return parts[embedIdx + 1];
      }
    }
  } catch {
    return null;
  }

  return null;
}

function mergeSection<T extends object>(fallback: T, raw: unknown): T {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fallback;
  const out: Record<string, unknown> = { ...(fallback as Record<string, unknown>) };
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (val === undefined || val === null) continue;
    const baseVal = out[key];
    if (typeof baseVal === 'string') {
      const s = String(val).trim();
      out[key] = s || (baseVal && key === 'headline' ? baseVal : s);
    } else if (typeof baseVal === 'boolean') {
      out[key] = Boolean(val);
    } else if (Array.isArray(baseVal)) {
      if (Array.isArray(val)) out[key] = val;
    } else if (baseVal && typeof baseVal === 'object') {
      out[key] = mergeSection(baseVal as Record<string, unknown>, val);
    } else {
      out[key] = val;
    }
  }
  return out as T;
}

export function normalizeLandingPayload(raw: unknown): LandingPagePayload {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rawSections = (obj.sections && typeof obj.sections === 'object' ? obj.sections : {}) as Record<
    string,
    unknown
  >;

  const sections: LandingSectionsMap = {
    hero: mergeSection(DEFAULT_LANDING_SECTIONS.hero, rawSections.hero),
    stats_config: mergeSection(DEFAULT_LANDING_SECTIONS.stats_config, rawSections.stats_config),
    pillars: mergeSection(DEFAULT_LANDING_SECTIONS.pillars, rawSections.pillars),
    story_panels: mergeSection(DEFAULT_LANDING_SECTIONS.story_panels, rawSections.story_panels),
    empathy_questions: mergeSection(DEFAULT_LANDING_SECTIONS.empathy_questions, rawSections.empathy_questions),
    how_it_works: mergeSection(DEFAULT_LANDING_SECTIONS.how_it_works, rawSections.how_it_works),
    whats_included: mergeSection(DEFAULT_LANDING_SECTIONS.whats_included, rawSections.whats_included),
    channel: mergeSection(DEFAULT_LANDING_SECTIONS.channel, rawSections.channel),
    creator_bio: mergeSection(DEFAULT_LANDING_SECTIONS.creator_bio, rawSections.creator_bio),
    plans_copy: mergeSection(DEFAULT_LANDING_SECTIONS.plans_copy, rawSections.plans_copy),
    footer: mergeSection(DEFAULT_LANDING_SECTIONS.footer, rawSections.footer),
  };

  const rawTestimonials = Array.isArray(obj.testimonials) ? obj.testimonials : [];
  const testimonials: LandingTestimonialItem[] = rawTestimonials
    .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
    .map((t, idx) => ({
      id: String(t.id || `t-${idx}`),
      name: String(t.name || t.author_name || '').trim(),
      role_or_city: String(t.role_or_city || t.author_role || '').trim(),
      quote: String(t.quote || t.content || '').trim(),
      image_path: typeof t.image_path === 'string' && t.image_path.trim() ? t.image_path.trim() : null,
      is_sample: Boolean(t.is_sample),
      is_published: t.is_published !== false,
      sort_order: Number(t.sort_order ?? idx),
      created_at: typeof t.created_at === 'string' ? t.created_at : undefined,
    }))
    .filter((t) => Boolean(t.name && t.quote));

  const rawFaqs = Array.isArray(obj.faqs) ? obj.faqs : [];
  const faqs: LandingFaqItem[] = rawFaqs
    .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === 'object'))
    .map((f, idx) => ({
      id: String(f.id || `faq-${idx}`),
      question: String(f.question || '').trim(),
      answer: String(f.answer || '').trim(),
      category: String(f.category || 'general'),
      sort_order: Number(f.sort_order ?? idx),
      is_published: f.is_published !== false,
    }))
    .filter((f) => Boolean(f.question && f.answer));

  const rawStats = (obj.stats && typeof obj.stats === 'object' ? obj.stats : {}) as Record<string, unknown>;
  const stats: PublicStats = {
    students: Number(rawStats.students || 0),
    programs: Number(rawStats.programs || 0),
    lessons: Number(rawStats.lessons || 0),
    hours: Number(rawStats.hours || 0),
  };

  const rawSettings = (
    obj.site_settings && typeof obj.site_settings === 'object' ? obj.site_settings : {}
  ) as Record<string, unknown>;

  const site_settings: LandingSiteSettings = {
    ...DEFAULT_PUBLIC_SITE_SETTINGS,
    ...rawSettings,
    brand_name: String(rawSettings.brand_name || DEFAULT_PUBLIC_SITE_SETTINGS.brand_name),
    logo_url: typeof rawSettings.logo_url === 'string' ? rawSettings.logo_url : null,
    favicon_url: typeof rawSettings.favicon_url === 'string' ? rawSettings.favicon_url : null,
    support_email: String(rawSettings.support_email || DEFAULT_PUBLIC_SITE_SETTINGS.support_email),
    support_whatsapp: typeof rawSettings.support_whatsapp === 'string' ? rawSettings.support_whatsapp : null,
    social_links:
      rawSettings.social_links && typeof rawSettings.social_links === 'object'
        ? (rawSettings.social_links as Record<string, string>)
        : DEFAULT_PUBLIC_SITE_SETTINGS.social_links,
    channel_subscriber_count: Number(rawSettings.channel_subscriber_count || 0),
    terms_html: String(rawSettings.terms_html || DEFAULT_PUBLIC_SITE_SETTINGS.terms_html),
    privacy_html: String(rawSettings.privacy_html || DEFAULT_PUBLIC_SITE_SETTINGS.privacy_html),
    refund_policy_html: String(rawSettings.refund_policy_html || DEFAULT_PUBLIC_SITE_SETTINGS.refund_policy_html),
    medical_disclaimer_html: String(
      rawSettings.medical_disclaimer_html || DEFAULT_PUBLIC_SITE_SETTINGS.medical_disclaimer_html
    ),
    legal_last_updated: typeof rawSettings.legal_last_updated === 'string' ? rawSettings.legal_last_updated : null,
    support_helplines: Array.isArray(rawSettings.support_helplines)
      ? (rawSettings.support_helplines as LandingHelplineItem[])
      : DEFAULT_PUBLIC_SITE_SETTINGS.support_helplines,
    maintenance_mode: Boolean(rawSettings.maintenance_mode),
  };

  return {
    is_preview: Boolean(obj.is_preview),
    sections,
    testimonials,
    faqs,
    stats,
    site_settings,
  };
}

export async function fetchLandingContent(supabase: TypedRestClient): Promise<LandingPagePayload> {
  try {
    const { data, error } = await supabase.rpc('get_landing_content');
    if (!error && data) {
      return normalizeLandingPayload(data);
    }
    if (error) {
      console.warn('get_landing_content RPC error:', error.message);
    }
  } catch (err) {
    console.warn('get_landing_content failed, using defaults:', err);
  }

  return normalizeLandingPayload({});
}

export async function fetchLandingPreviewContent(
  supabase: TypedRestClient,
  previewToken?: string | null
): Promise<LandingPagePayload> {
  const cleanToken = previewToken?.trim() || undefined;
  const { data, error } = await supabase.rpc(
    'get_landing_preview_content',
    cleanToken ? { p_preview_token: cleanToken } : {}
  );

  if (error) {
    throw error;
  }

  return normalizeLandingPayload(data);
}
