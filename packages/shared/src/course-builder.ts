import { z } from 'zod';

export type LessonType = 'video' | 'text' | 'pdf' | 'link';
export type ReleaseMode = 'immediate' | 'fixed_date' | 'days_after_enrolment';

export interface SubtitleTrack {
  id?: string;
  label: string;
  language: string;
  src: string;
  default?: boolean;
}

export interface LessonAttachment {
  id: string;
  name: string;
  url: string;
  size_bytes: number;
  mime_type: string;
}

/**
 * Transforms raw upload filename into a readable, title-cased lesson title.
 */
export function cleanFilenameToTitle(filename: string): string {
  let name = filename.replace(/\.[^/.]+$/, '');
  name = name.replace(/^(\d+[\s._-]+)+/i, '');
  name = name.replace(/[_\-+]+/g, ' ');
  name = name.trim().replace(/\s+/g, ' ');

  if (!name) return 'Untitled Lesson';

  return name
    .split(' ')
    .map((word) => {
      if (word.length <= 1) return word.toUpperCase();
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join(' ');
}

/**
 * Evaluates lesson drip release access.
 */
export function evaluateLessonDripAccess(params: {
  isFreePreview?: boolean;
  isPublished?: boolean;
  releaseMode?: ReleaseMode;
  releaseAt?: string | null;
  releaseOffsetDays?: number;
  sectionReleaseMode?: ReleaseMode;
  sectionReleaseAt?: string | null;
  sectionReleaseOffsetDays?: number;
  enrolledAt?: string | null;
  isStaffOrAdmin?: boolean;
  now?: Date;
}): {
  accessible: boolean;
  reason?: string;
  unlocksAt?: Date;
} {
  const {
    isFreePreview = false,
    isPublished = true,
    releaseMode = 'immediate',
    releaseAt,
    releaseOffsetDays = 0,
    sectionReleaseMode = 'immediate',
    sectionReleaseAt,
    sectionReleaseOffsetDays = 0,
    enrolledAt,
    isStaffOrAdmin = false,
    now = new Date(),
  } = params;

  if (isStaffOrAdmin) {
    return { accessible: true };
  }

  if (!isPublished) {
    return { accessible: false, reason: 'This lesson is not yet published.' };
  }

  if (isFreePreview) {
    return { accessible: true };
  }

  if (!enrolledAt) {
    return { accessible: false, reason: 'Enrollment required to access this lesson.' };
  }

  const enrollDate = new Date(enrolledAt);
  const currentTime = now.getTime();

  // 1. Evaluate section drip
  if (sectionReleaseMode === 'fixed_date' && sectionReleaseAt) {
    const secDate = new Date(sectionReleaseAt);
    if (currentTime < secDate.getTime()) {
      return {
        accessible: false,
        reason: `Section unlocks on ${secDate.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}.`,
        unlocksAt: secDate,
      };
    }
  }

  if (sectionReleaseMode === 'days_after_enrolment' && sectionReleaseOffsetDays > 0) {
    const secUnlock = new Date(enrollDate.getTime() + sectionReleaseOffsetDays * 86400000);
    if (currentTime < secUnlock.getTime()) {
      return {
        accessible: false,
        reason: `Section unlocks ${sectionReleaseOffsetDays} day${sectionReleaseOffsetDays > 1 ? 's' : ''} after enrolment.`,
        unlocksAt: secUnlock,
      };
    }
  }

  // 2. Evaluate lesson drip
  if (releaseMode === 'fixed_date' && releaseAt) {
    const fixedDate = new Date(releaseAt);
    if (currentTime < fixedDate.getTime()) {
      return {
        accessible: false,
        reason: `Lesson unlocks on ${fixedDate.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}.`,
        unlocksAt: fixedDate,
      };
    }
  }

  if (releaseMode === 'days_after_enrolment' && releaseOffsetDays > 0) {
    const offsetUnlock = new Date(enrollDate.getTime() + releaseOffsetDays * 86400000);
    if (currentTime < offsetUnlock.getTime()) {
      return {
        accessible: false,
        reason: `Lesson unlocks ${releaseOffsetDays} day${releaseOffsetDays > 1 ? 's' : ''} after enrolment.`,
        unlocksAt: offsetUnlock,
      };
    }
  }

  return { accessible: true };
}

/**
 * Validates and converts SubRip (.srt) subtitles into standardized WebVTT (.vtt) format.
 */
export function convertSrtToVtt(srtText: string): string {
  let vtt = srtText.trim();

  // Normalize line endings
  vtt = vtt.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // Replace comma millisecond separators with dots in timestamps
  // E.g. 00:01:20,000 --> 00:01:20.000
  vtt = vtt.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');

  // Prefix with WEBVTT if not present
  if (!vtt.startsWith('WEBVTT')) {
    vtt = `WEBVTT\n\n${vtt}`;
  }

  return vtt;
}

/**
 * Validates attachment file upload MIME and extension.
 */
export const ALLOWED_ATTACHMENT_EXTENSIONS = ['.pdf', '.docx', '.doc', '.zip'];
export const MAX_ATTACHMENT_SIZE_BYTES = 50 * 1024 * 1024; // 50 MB

export interface CoursePublishChecklistParams {
  thumbnailUrl?: string | null;
  posterImageUrl?: string | null;
  sectionsCount: number;
  publishedLessonsCount: number;
  unreadyVideosCount: number;
  pricePaise?: number | null;
  pastDripDatesCount: number;
}

/**
 * Validates course publishing readiness:
 * Requires course thumbnail (16:9) and streaming poster (2:3).
 * Note: Individual lessons do NOT have thumbnails.
 */
export function validateCoursePublishChecklist(params: CoursePublishChecklistParams): {
  canPublish: boolean;
  missingRequirements: string[];
} {
  const missing: string[] = [];
  if (params.sectionsCount === 0) missing.push('At least one section is required');
  if (params.publishedLessonsCount === 0) missing.push('At least one published lesson is required');
  if (params.unreadyVideosCount > 0) missing.push('All attached videos must be processed and ready');
  if (!params.thumbnailUrl?.trim()) missing.push('Missing course thumbnail (16:9)');
  if (!params.posterImageUrl?.trim()) missing.push('Missing streaming poster (2:3)');
  if (typeof params.pricePaise !== 'number' || params.pricePaise < 0) missing.push('Valid price is required');
  if (params.pastDripDatesCount > 0) missing.push('Fixed release dates in the past are not allowed');

  return {
    canPublish: missing.length === 0,
    missingRequirements: missing,
  };
}

export function validateAttachmentFile(file: { name: string; size: number; type?: string }): {
  valid: boolean;
  error?: string;
} {
  const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
  if (!ALLOWED_ATTACHMENT_EXTENSIONS.includes(ext)) {
    return {
      valid: false,
      error: `Unsupported file extension (${ext}). Allowed: PDF, DOCX, DOC, ZIP.`,
    };
  }

  if (file.size > MAX_ATTACHMENT_SIZE_BYTES) {
    return {
      valid: false,
      error: `Attachment exceeds 50 MB limit (${Math.round(file.size / (1024 * 1024))} MB).`,
    };
  }

  return { valid: true };
}

// ============================================================================
// Zod Schemas
// ============================================================================

export const CourseSectionFormSchema = z.object({
  id: z.string().uuid().optional(),
  program_id: z.string().uuid(),
  title: z.string().trim().min(1, 'Section title is required'),
  description: z.string().trim().nullable().optional(),
  thumbnail_url: z.string().url().nullable().optional(),
  sort_order: z.number().int().default(0),
  release_mode: z.enum(['immediate', 'fixed_date', 'days_after_enrolment']).default('immediate'),
  release_at: z.string().nullable().optional(),
  release_offset_days: z.number().int().min(0).default(0),
});

export const LessonFormSchema = z.object({
  id: z.string().uuid().optional(),
  section_id: z.string().uuid(),
  program_id: z.string().uuid(),
  title: z.string().trim().min(1, 'Lesson title is required'),
  description: z.string().trim().nullable().optional(),
  type: z.enum(['video', 'text', 'pdf', 'link']).default('video'),
  sort_order: z.number().int().default(0),
  duration_seconds: z.number().int().min(0).default(0),
  is_free_preview: z.boolean().default(false),
  is_published: z.boolean().default(true),
  release_mode: z.enum(['immediate', 'fixed_date', 'days_after_enrolment']).default('immediate'),
  release_at: z.string().nullable().optional(),
  release_offset_days: z.number().int().min(0).default(0),
  subtitles: z.array(z.any()).default([]),
  attachments: z.array(z.any()).default([]),
  body: z.string().nullable().optional(),
  external_url: z.string().url('Must be a valid URL').nullable().optional(),
  video_id: z.string().uuid().nullable().optional(),
});

export const BundleFormSchema = z.object({
  id: z.string().uuid().optional(),
  title: z.string().trim().min(1, 'Bundle title is required'),
  slug: z.string().trim().min(1, 'Slug is required'),
  description: z.string().trim().min(1, 'Description is required'),
  price_paise: z.number().int().min(0, 'Price must be non-negative'),
  compare_at_price_paise: z.number().int().min(0).nullable().optional(),
  thumbnail_url: z.string().nullable().optional(),
  poster_image_url: z.string().nullable().optional(),
  cover_image_url: z.string().nullable().optional(),
  is_published: z.boolean().default(false),
  program_ids: z.array(z.string().uuid()).min(1, 'At least one program must be included in the bundle'),
});

