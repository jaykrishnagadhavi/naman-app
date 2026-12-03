import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json } from './database.types';
import {
  normalizeLandingPayload,
  type LandingSectionKey,
  type LandingTestimonialItem,
  type LandingFaqItem,
  type AdminLandingSectionRow,
  type LandingEditorPayload,
} from './landing-runtime';

export * from './landing-runtime';

export const HeroSectionSchema = z.object({
  eyebrow: z.string().trim().min(1).default('EDUCATIONAL LIVE COHORTS & STRUCTURED COURSES'),
  headline: z.string().trim().min(1).default('Master Your Mind, Emotions, Studies & Habits — Together.'),
  subhead: z.string().trim().default(''),
  primary_cta: z.string().trim().min(1).default('JOIN NEXT COHORT'),
  secondary_cta: z.string().trim().default('Explore Programs'),
  member_cta: z.string().trim().default('Already a member? Login'),
  trust_line: z.string().trim().default(''),
  default_program_slug: z.string().trim().default(''),
});

export const StatsConfigSchema = z.object({
  show_students: z.boolean().default(true),
  show_programs: z.boolean().default(true),
  show_lessons: z.boolean().default(true),
  show_hours: z.boolean().default(true),
  labels: z
    .object({
      students: z.string().trim().default('Learners Joined'),
      programs: z.string().trim().default('Published Programs'),
      lessons: z.string().trim().default('Focused Lessons'),
      hours: z.string().trim().default('Hours of Guidance'),
    })
    .default({
      students: 'Learners Joined',
      programs: 'Published Programs',
      lessons: 'Focused Lessons',
      hours: 'Hours of Guidance',
    }),
});

export const PillarItemSchema = z.object({
  id: z.enum(['emotional', 'mental', 'academic', 'personal']).or(z.string().trim().min(1)),
  title: z.string().trim().min(1),
  tagline: z.string().trim().default(''),
  description: z.string().trim().default(''),
});

export const PillarsSectionSchema = z.object({
  eyebrow: z.string().trim().default('The Core Architecture'),
  headline: z.string().trim().default('Balanced Growth Across Four Foundations'),
  subheading: z.string().trim().default(''),
  items: z.array(PillarItemSchema).default([]),
});

export const StoryPanelItemSchema = z.object({
  num: z.string().trim().default('01'),
  pillar: z.string().trim().default('Mind'),
  illustration: z.string().trim().default('desk-focus'),
  title: z.string().trim().min(1),
  beforeText: z.string().trim().min(1),
  afterText: z.string().trim().min(1),
});

export const StoryPanelsSectionSchema = z.object({
  eyebrow: z.string().trim().default('How Your Reality Changes'),
  headline: z.string().trim().default('Moving from Inner Friction to Grounded Calm'),
  subheading: z.string().trim().default(''),
  panels: z.array(StoryPanelItemSchema).default([]),
});

export const EmpathyItemSchema = z.object({
  id: z.string().trim().min(1),
  question: z.string().trim().min(1),
  subtext: z.string().trim().default(''),
});

export const EmpathySectionSchema = z.object({
  heading: z.string().trim().default("Let's talk about YOU."),
  subheading: z.string().trim().default(''),
  cta_label: z.string().trim().default('Yes, this is me — Explore programs'),
  items: z.array(EmpathyItemSchema).default([]),
});

export const HowStepSchema = z.object({
  number: z.string().trim().default('01'),
  title: z.string().trim().min(1),
  description: z.string().trim().min(1),
  detail: z.string().trim().default(''),
});

export const HowItWorksSectionSchema = z.object({
  eyebrow: z.string().trim().default('The Cohort Rhythm'),
  headline: z.string().trim().default('A Calm Daily Cycle Built for Real Schedules'),
  subheading: z.string().trim().default(''),
  steps: z.array(HowStepSchema).default([]),
});

export const WhatsIncludedSectionSchema = z.object({
  eyebrow: z.string().trim().default('Inside Every Program'),
  headline: z.string().trim().default('Distraction-Free Structure From Day One'),
  subheading: z.string().trim().default(''),
  featured_title: z.string().trim().default('Curriculum Blueprint'),
  featured_description: z.string().trim().default(''),
  highlights: z
    .array(
      z.object({
        title: z.string().trim().min(1),
        description: z.string().trim().default(''),
      })
    )
    .default([]),
  modules: z
    .array(
      z.object({
        number: z.string().trim().default('01'),
        title: z.string().trim().min(1),
        duration: z.string().trim().default(''),
        description: z.string().trim().default(''),
        lessons: z.array(z.string().trim()).default([]),
      })
    )
    .default([]),
});

export const ChannelVideoSchema = z.object({
  url: z.string().trim().default(''),
  videoId: z.string().trim().min(1),
  title: z.string().trim().min(1),
  duration: z.string().trim().default(''),
  thumbnail_url: z.string().trim().optional().nullable(),
});

export const ChannelSectionSchema = z.object({
  eyebrow: z.string().trim().default('Free Teaching on YouTube'),
  headline: z.string().trim().default('From the ABrainoConscious Channel'),
  subheading: z.string().trim().default(''),
  channel_url: z.string().trim().default('https://www.youtube.com/@abrainoconscious'),
  videos: z.array(ChannelVideoSchema).default([]),
});

export const CreatorBioSectionSchema = z.object({
  name: z.string().trim().min(1).default('Naman'),
  title: z.string().trim().default('Founder & Instructor, ABrainoConscious'),
  headline: z.string().trim().default('"No hype, no shame. Just practical clarity for your real struggles."'),
  bio: z.string().trim().default(''),
  portrait_url: z.string().trim().optional().nullable().default(''),
  portrait_alt: z.string().trim().default('Naman teaching against dark studio backdrop'),
  youtube_url: z.string().trim().default('https://www.youtube.com/@abrainoconscious'),
  instagram_url: z.string().trim().default(''),
  podcast_url: z.string().trim().default(''),
  credentials: z.array(z.string().trim()).default([]),
  timeline: z
    .array(
      z.object({
        year: z.string().trim().default(''),
        milestone: z.string().trim().min(1),
        detail: z.string().trim().default(''),
      })
    )
    .default([]),
});

export const PlansCopySectionSchema = z.object({
  eyebrow: z.string().trim().default('Programs & Enrolment'),
  headline: z.string().trim().default('Start Where You Are Today'),
  subheading: z.string().trim().default(''),
  paid_cta_label: z.string().trim().default('Notify me when enrolment opens'),
  free_cta_label: z.string().trim().default('Start Learning Free'),
  guarantee_title: z.string().trim().default('Honest Enrolment Approach'),
  guarantee_body: z.string().trim().default(''),
});

export const FooterSectionSchema = z.object({
  tagline: z.string().trim().default(''),
  disclaimer_title: z.string().trim().default('Important Educational Disclaimer & Crisis Support'),
  disclaimer_body: z.string().trim().default(''),
  final_cta_headline: z.string().trim().default('Stop Navigating Four Heavy Pillars Alone.'),
  final_cta_subhead: z.string().trim().default(''),
  copyright: z.string().trim().default('© 2026 ABrainoConscious by Naman. All rights reserved.'),
});

export const TestimonialUpsertSchema = z.object({
  id: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(2, 'Name must be at least 2 characters.'),
  role_or_city: z.string().trim().max(120).optional().default(''),
  quote: z.string().trim().min(10, 'Quote must be at least 10 characters.'),
  image_path: z.string().trim().nullable().optional(),
  is_sample: z.boolean().default(false),
  is_published: z.boolean().default(false),
  sort_order: z.number().int().min(0).default(0),
});

export const FaqUpsertSchema = z.object({
  id: z.string().uuid().nullable().optional(),
  question: z.string().trim().min(5, 'Question must be at least 5 characters.'),
  answer: z.string().trim().min(10, 'Answer must be at least 10 characters.'),
  category: z.string().trim().min(1).default('general'),
  is_published: z.boolean().default(true),
  sort_order: z.number().int().min(0).default(0),
});

export async function fetchAdminLandingEditorData(
  supabase: SupabaseClient<Database>
): Promise<LandingEditorPayload> {
  const { data, error } = await supabase.rpc('admin_get_landing_editor_data');
  if (error) throw error;
  const obj = (data || {}) as Record<string, unknown>;
  const normalized = normalizeLandingPayload({
    sections: {},
    testimonials: obj.testimonials,
    faqs: obj.faqs,
    stats: obj.stats,
    site_settings: obj.site_settings,
  });
  return {
    sections: Array.isArray(obj.sections) ? (obj.sections as AdminLandingSectionRow[]) : [],
    testimonials: normalized.testimonials,
    faqs: normalized.faqs,
    stats: normalized.stats,
    site_settings: normalized.site_settings,
    is_admin: Boolean(obj.is_admin),
  };
}

export async function saveLandingDraftSection(
  supabase: SupabaseClient<Database>,
  key: LandingSectionKey | string,
  value: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const { data, error } = await supabase.rpc('admin_save_landing_draft', {
    p_key: key.trim(),
    p_value: value as Json,
  });
  if (error) throw error;
  return (data || {}) as Record<string, unknown>;
}

export async function publishLandingDrafts(
  supabase: SupabaseClient<Database>
): Promise<{ ok: boolean; published_count: number; updated_keys: string[]; published_at: string }> {
  const { data, error } = await supabase.rpc('admin_publish_landing');
  if (error) throw error;
  return data as { ok: boolean; published_count: number; updated_keys: string[]; published_at: string };
}

export async function revertLandingDraftSection(
  supabase: SupabaseClient<Database>,
  key?: LandingSectionKey | string | null
): Promise<{ ok: boolean; reverted_count: number; reverted_keys: string[] }> {
  const cleanKey = key?.trim() || undefined;
  const { data, error } = await supabase.rpc(
    'admin_revert_landing',
    cleanKey ? { p_key: cleanKey } : {}
  );
  if (error) throw error;
  return data as { ok: boolean; reverted_count: number; reverted_keys: string[] };
}

export async function createLandingPreviewToken(
  supabase: SupabaseClient<Database>
): Promise<{ token: string; expires_at: string }> {
  const { data, error } = await supabase.rpc('admin_create_landing_preview_token');
  if (error) throw error;
  return data as { token: string; expires_at: string };
}

export async function upsertAdminTestimonial(
  supabase: SupabaseClient<Database>,
  input: z.infer<typeof TestimonialUpsertSchema>
): Promise<LandingTestimonialItem> {
  const parsed = TestimonialUpsertSchema.parse(input);
  const { data, error } = await supabase.rpc('admin_upsert_testimonial', {
    ...(parsed.id ? { p_id: parsed.id } : {}),
    p_name: parsed.name,
    ...(parsed.role_or_city ? { p_role_or_city: parsed.role_or_city } : {}),
    p_quote: parsed.quote,
    ...(parsed.image_path ? { p_image_path: parsed.image_path } : {}),
    p_is_sample: parsed.is_sample,
    p_is_published: parsed.is_published,
    p_sort_order: parsed.sort_order,
  });
  if (error) throw error;
  return data as unknown as LandingTestimonialItem;
}

export async function deleteAdminTestimonial(
  supabase: SupabaseClient<Database>,
  id: string
): Promise<void> {
  const { error } = await supabase.rpc('admin_delete_testimonial', { p_id: id });
  if (error) throw error;
}

export async function reorderAdminTestimonials(
  supabase: SupabaseClient<Database>,
  ids: string[]
): Promise<void> {
  const { error } = await supabase.rpc('admin_reorder_testimonials', { p_ids: ids });
  if (error) throw error;
}

export async function upsertAdminFaq(
  supabase: SupabaseClient<Database>,
  input: z.infer<typeof FaqUpsertSchema>
): Promise<LandingFaqItem> {
  const parsed = FaqUpsertSchema.parse(input);
  const { data, error } = await supabase.rpc('admin_upsert_faq', {
    ...(parsed.id ? { p_id: parsed.id } : {}),
    p_question: parsed.question,
    p_answer: parsed.answer,
    p_category: parsed.category,
    p_is_published: parsed.is_published,
    p_sort_order: parsed.sort_order,
  });
  if (error) throw error;
  return data as unknown as LandingFaqItem;
}

export async function deleteAdminFaq(supabase: SupabaseClient<Database>, id: string): Promise<void> {
  const { error } = await supabase.rpc('admin_delete_faq', { p_id: id });
  if (error) throw error;
}

export async function reorderAdminFaqs(
  supabase: SupabaseClient<Database>,
  ids: string[]
): Promise<void> {
  const { error } = await supabase.rpc('admin_reorder_faqs', { p_ids: ids });
  if (error) throw error;
}
