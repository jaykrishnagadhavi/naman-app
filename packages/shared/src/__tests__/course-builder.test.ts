import { describe, expect, it } from 'vitest';
import {
  cleanFilenameToTitle,
  convertSrtToVtt,
  evaluateLessonDripAccess,
  validateAttachmentFile,
  LessonFormSchema,
  validateCoursePublishChecklist,
} from '../course-builder';

describe('Shared: cleanFilenameToTitle', () => {
  it('formats numbered course video filenames into clean titles', () => {
    expect(cleanFilenameToTitle('01_daily_breathwork.mp4')).toBe('Daily Breathwork');
    expect(cleanFilenameToTitle('02 - Emotional Release.mov')).toBe('Emotional Release');
    expect(cleanFilenameToTitle('3. Deep Somatic Calming.mkv')).toBe('Deep Somatic Calming');
    expect(cleanFilenameToTitle('04_overcoming_exam_anxiety.webm')).toBe('Overcoming Exam Anxiety');
  });

  it('handles edge case strings', () => {
    expect(cleanFilenameToTitle('singleword')).toBe('Singleword');
    expect(cleanFilenameToTitle('.mp4')).toBe('Untitled Lesson');
  });
});

describe('Shared: evaluateLessonDripAccess', () => {
  const now = new Date('2026-11-15T12:00:00Z');
  const enrolledAt = '2026-11-14T12:00:00Z'; // Enrolled 1 day ago

  it('allows staff or admin unconditionally', () => {
    const res = evaluateLessonDripAccess({
      isStaffOrAdmin: true,
      isPublished: false,
      releaseMode: 'fixed_date',
      releaseAt: '2027-01-01T00:00:00Z',
      now,
    });
    expect(res.accessible).toBe(true);
  });

  it('blocks unpublished lessons for students', () => {
    const res = evaluateLessonDripAccess({
      isPublished: false,
      enrolledAt,
      now,
    });
    expect(res.accessible).toBe(false);
    expect(res.reason).toContain('not yet published');
  });

  it('allows free preview lessons even without enrollment', () => {
    const res = evaluateLessonDripAccess({
      isFreePreview: true,
      isPublished: true,
      now,
    });
    expect(res.accessible).toBe(true);
  });

  it('blocks non-preview lessons if not enrolled', () => {
    const res = evaluateLessonDripAccess({
      isFreePreview: false,
      isPublished: true,
      enrolledAt: null,
      now,
    });
    expect(res.accessible).toBe(false);
    expect(res.reason).toContain('Enrollment required');
  });

  it('allows immediate release for enrolled student', () => {
    const res = evaluateLessonDripAccess({
      releaseMode: 'immediate',
      enrolledAt,
      now,
    });
    expect(res.accessible).toBe(true);
  });

  it('enforces fixed_date drip (blocks future, permits past)', () => {
    // Future date
    const blocked = evaluateLessonDripAccess({
      releaseMode: 'fixed_date',
      releaseAt: '2026-11-20T00:00:00Z',
      enrolledAt,
      now,
    });
    expect(blocked.accessible).toBe(false);
    expect(blocked.reason).toContain('unlocks on');

    // Past date
    const allowed = evaluateLessonDripAccess({
      releaseMode: 'fixed_date',
      releaseAt: '2026-11-10T00:00:00Z',
      enrolledAt,
      now,
    });
    expect(allowed.accessible).toBe(true);
  });

  it('enforces days_after_enrolment drip (blocks before offset, permits after)', () => {
    // Enrolled 1 day ago. Offset = 3 days -> Unlocks in 2 days
    const blocked = evaluateLessonDripAccess({
      releaseMode: 'days_after_enrolment',
      releaseOffsetDays: 3,
      enrolledAt,
      now,
    });
    expect(blocked.accessible).toBe(false);
    expect(blocked.reason).toContain('3 days after enrolment');

    // Offset = 1 day -> Unlocks after 1 day (now is 24 hours later)
    const allowed = evaluateLessonDripAccess({
      releaseMode: 'days_after_enrolment',
      releaseOffsetDays: 1,
      enrolledAt,
      now,
    });
    expect(allowed.accessible).toBe(true);
  });

  it('evaluates section drip rules', () => {
    // Section fixed date in future blocks lesson
    const blocked = evaluateLessonDripAccess({
      sectionReleaseMode: 'fixed_date',
      sectionReleaseAt: '2026-11-25T00:00:00Z',
      releaseMode: 'immediate',
      enrolledAt,
      now,
    });
    expect(blocked.accessible).toBe(false);
    expect(blocked.reason).toContain('Section unlocks');
  });
});

describe('Shared: convertSrtToVtt Subtitle Transformer', () => {
  it('converts comma timestamps to periods and prefixes WEBVTT', () => {
    const srt = `1
00:00:01,200 --> 00:00:04,500
Take a gentle, deep breath in.

2
00:00:05,100 --> 00:00:08,800
Notice where your tension rests.`;

    const vtt = convertSrtToVtt(srt);
    expect(vtt).toContain('WEBVTT');
    expect(vtt).toContain('00:00:01.200 --> 00:00:04.500');
    expect(vtt).toContain('00:00:05.100 --> 00:00:08.800');
  });

  it('preserves existing WEBVTT header', () => {
    const existing = `WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nHello`;
    const vtt = convertSrtToVtt(existing);
    expect(vtt.startsWith('WEBVTT')).toBe(true);
    expect(vtt).not.toContain('WEBVTT\n\nWEBVTT');
  });
});

describe('Shared: validateAttachmentFile', () => {
  it('approves PDF, DOCX, ZIP files under 50 MB', () => {
    expect(validateAttachmentFile({ name: 'worksheet.pdf', size: 1024 * 1024 }).valid).toBe(true);
    expect(validateAttachmentFile({ name: 'notes.docx', size: 2 * 1024 * 1024 }).valid).toBe(true);
    expect(validateAttachmentFile({ name: 'audio_assets.zip', size: 20 * 1024 * 1024 }).valid).toBe(true);
  });

  it('rejects unsupported extensions', () => {
    const res = validateAttachmentFile({ name: 'malware.exe', size: 1000 });
    expect(res.valid).toBe(false);
    expect(res.error).toContain('Unsupported file extension');
  });

  it('rejects files exceeding 50 MB', () => {
    const res = validateAttachmentFile({ name: 'huge_book.pdf', size: 60 * 1024 * 1024 });
    expect(res.valid).toBe(false);
    expect(res.error).toContain('50 MB limit');
  });
});

describe('Shared: LessonFormSchema without lesson thumbnails', () => {
  it('successfully parses a lesson without thumbnail fields', () => {
    const result = LessonFormSchema.safeParse({
      section_id: '11111111-1111-1111-1111-111111111111',
      program_id: '22222222-2222-2222-2222-222222222222',
      title: 'Introduction to Somatic Grounding',
      type: 'video',
      duration_seconds: 420,
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect((result.data as any).thumbnail_url).toBeUndefined();
      expect((result.data as any).thumbnail_srcset).toBeUndefined();
    }
  });

  it('strips or ignores legacy thumbnail fields when provided', () => {
    const result = LessonFormSchema.safeParse({
      section_id: '11111111-1111-1111-1111-111111111111',
      program_id: '22222222-2222-2222-2222-222222222222',
      title: 'Breathwork Cadence',
      type: 'video',
      thumbnail_url: 'https://example.com/legacy-thumb.webp',
      thumbnail_candidates: ['https://example.com/frame1.webp'],
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect((result.data as any).thumbnail_url).toBeUndefined();
      expect((result.data as any).thumbnail_candidates).toBeUndefined();
    }
  });
});

describe('Shared: validateCoursePublishChecklist', () => {
  const baseValid = {
    thumbnailUrl: 'https://example.com/thumb-16x9.webp',
    posterImageUrl: 'https://example.com/poster-2x3.webp',
    sectionsCount: 1,
    publishedLessonsCount: 3,
    unreadyVideosCount: 0,
    pricePaise: 499900,
    pastDripDatesCount: 0,
  };

  it('permits publishing when both course thumbnail and poster are present', () => {
    const check = validateCoursePublishChecklist(baseValid);
    expect(check.canPublish).toBe(true);
    expect(check.missingRequirements).toHaveLength(0);
  });

  it('blocks publishing when 16:9 thumbnail is missing', () => {
    const check = validateCoursePublishChecklist({
      ...baseValid,
      thumbnailUrl: null,
    });
    expect(check.canPublish).toBe(false);
    expect(check.missingRequirements).toContain('Missing course thumbnail (16:9)');
  });

  it('blocks publishing when 2:3 poster is missing', () => {
    const check = validateCoursePublishChecklist({
      ...baseValid,
      posterImageUrl: '   ',
    });
    expect(check.canPublish).toBe(false);
    expect(check.missingRequirements).toContain('Missing streaming poster (2:3)');
  });

  it('blocks publishing when both thumbnail and poster are missing', () => {
    const check = validateCoursePublishChecklist({
      ...baseValid,
      thumbnailUrl: undefined,
      posterImageUrl: null,
    });
    expect(check.canPublish).toBe(false);
    expect(check.missingRequirements).toContain('Missing course thumbnail (16:9)');
    expect(check.missingRequirements).toContain('Missing streaming poster (2:3)');
  });

  it('does NOT check or require lesson-level thumbnails', () => {
    // Passes without any lesson thumbnail parameters
    const check = validateCoursePublishChecklist(baseValid);
    expect(check.canPublish).toBe(true);
  });
});

