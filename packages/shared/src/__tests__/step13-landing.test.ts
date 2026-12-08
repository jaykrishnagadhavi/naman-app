import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  isEmailAuthEnabled,
  loadClientEnv,
  parseEnvBoolean,
  extractYouTubeVideoId,
  normalizeLandingPayload,
  fetchLandingContent,
  TestimonialUpsertSchema,
  FaqUpsertSchema,
  DEFAULT_LANDING_SECTIONS,
} from '../index';

const ROOT_DIR = path.resolve(__dirname, '../../../../');

describe('Step 13 Part 0: Google-Only Auth Switch (VITE_EMAIL_AUTH_ENABLED)', () => {
  it('defaults VITE_EMAIL_AUTH_ENABLED to false when omitted or empty', () => {
    expect(isEmailAuthEnabled({})).toBe(false);
    expect(isEmailAuthEnabled({ VITE_EMAIL_AUTH_ENABLED: '' })).toBe(false);
    expect(isEmailAuthEnabled({ VITE_EMAIL_AUTH_ENABLED: 'false' })).toBe(false);
    expect(isEmailAuthEnabled({ VITE_EMAIL_AUTH_ENABLED: '0' })).toBe(false);
    expect(parseEnvBoolean(false)).toBe(false);
  });

  it('enables email auth strictly when explicitly true', () => {
    expect(isEmailAuthEnabled({ VITE_EMAIL_AUTH_ENABLED: 'true' })).toBe(true);
    expect(isEmailAuthEnabled({ VITE_EMAIL_AUTH_ENABLED: 'TRUE' })).toBe(true);
    expect(isEmailAuthEnabled({ VITE_EMAIL_AUTH_ENABLED: true })).toBe(true);
    expect(loadClientEnv({}).VITE_EMAIL_AUTH_ENABLED).toBe(false);
    expect(loadClientEnv({ VITE_EMAIL_AUTH_ENABLED: 'true' }).VITE_EMAIL_AUTH_ENABLED).toBe(true);
  });

  it('has VITE_EMAIL_AUTH_ENABLED=false in web and admin .env.example files', () => {
    const webExample = fs.readFileSync(path.join(ROOT_DIR, 'apps', 'web', '.env.example'), 'utf8');
    const adminExample = fs.readFileSync(path.join(ROOT_DIR, 'apps', 'admin', '.env.example'), 'utf8');
    expect(webExample).toMatch(/VITE_EMAIL_AUTH_ENABLED\s*=\s*false/);
    expect(adminExample).toMatch(/VITE_EMAIL_AUTH_ENABLED\s*=\s*false/);
  });
});

describe('Step 13 Landing CMS Helpers & Safety', () => {
  it('extracts 11-character YouTube IDs safely and rejects invalid values', () => {
    expect(extractYouTubeVideoId('https://www.youtube.com/watch?v=9bZkp7q19f0')).toBe('9bZkp7q19f0');
    expect(extractYouTubeVideoId('https://youtu.be/9bZkp7q19f0?si=test')).toBe('9bZkp7q19f0');
    expect(extractYouTubeVideoId('https://www.youtube-nocookie.com/embed/9bZkp7q19f0')).toBe('9bZkp7q19f0');
    expect(extractYouTubeVideoId('9bZkp7q19f0')).toBe('9bZkp7q19f0');
    expect(extractYouTubeVideoId('javascript:alert(1)')).toBeNull();
    expect(extractYouTubeVideoId('not-a-valid-id')).toBeNull();
  });

  it('normalizes empty landing payload to safe brand-voice defaults without fake videos or testimonials', () => {
    const normalized = normalizeLandingPayload({});
    expect(normalized.is_preview).toBe(false);
    expect(normalized.sections.hero.headline.length).toBeGreaterThan(10);
    expect(normalized.sections.story_panels.panels).toHaveLength(6);
    expect(normalized.sections.how_it_works.steps).toHaveLength(4);
    expect(normalized.sections.channel.videos).toEqual([]);
    expect(normalized.testimonials).toEqual([]);
    expect(normalized.faqs).toEqual([]);
    expect(normalized.stats.students).toBe(0);
    expect(normalized.site_settings.brand_name).toBe('ABrainoConscious');
  });

  it('preserves stats_config toggles & custom labels while returning zero stats if RPC fails', async () => {
    const toggled = normalizeLandingPayload({
      sections: {
        stats_config: {
          show_students: false,
          show_programs: true,
          show_lessons: false,
          show_hours: true,
          labels: {
            students: 'Students',
            programs: 'Active Cohorts',
            lessons: 'Lessons',
            hours: 'Study Hours',
          },
        },
      },
      stats: { students: 42, programs: 3, lessons: 12, hours: 8 },
    });

    expect(toggled.sections.stats_config.show_students).toBe(false);
    expect(toggled.sections.stats_config.show_programs).toBe(true);
    expect(toggled.sections.stats_config.show_lessons).toBe(false);
    expect(toggled.sections.stats_config.show_hours).toBe(true);
    expect(toggled.sections.stats_config.labels.programs).toBe('Active Cohorts');
    expect(toggled.stats).toEqual({ students: 42, programs: 3, lessons: 12, hours: 8 });

    const failingClient = {
      rpc: async () => {
        throw new Error('Network unreachable');
      },
      from: () => {
        throw new Error('Unused');
      },
    } as unknown as Parameters<typeof fetchLandingContent>[0];

    const fallback = await fetchLandingContent(failingClient);
    expect(fallback.stats).toEqual({ students: 0, programs: 0, lessons: 0, hours: 0 });
  });

  it('never leaks placeholder dQw4w9WgXcQ or fabricated 25,000+ stats in default copy', () => {
    const serialized = JSON.stringify(DEFAULT_LANDING_SECTIONS);
    expect(serialized).not.toContain('dQw4w9WgXcQ');
    expect(serialized).not.toContain('25,000+');
    expect(serialized).not.toContain('150K+');
  });

  it('validates testimonial & FAQ schemas strictly with Zod', () => {
    expect(
      TestimonialUpsertSchema.safeParse({
        name: 'Aarav',
        role_or_city: 'Delhi',
        quote: 'Daily structured tasks helped my exam prep stay calm.',
        is_sample: false,
        is_published: true,
      }).success
    ).toBe(true);

    expect(
      TestimonialUpsertSchema.safeParse({
        name: 'A',
        quote: 'short',
      }).success
    ).toBe(false);

    expect(
      FaqUpsertSchema.safeParse({
        question: 'How does enrolment work?',
        answer: 'Free courses start immediately after Google sign-in.',
      }).success
    ).toBe(true);
  });
});

describe('Step 13 Scope Guardrail: Zero Removed Words (badge / streak / quiz)', () => {
  it('contains zero occurrences of badge, streak, or quiz anywhere in apps/landing or supabase/seed.sql', () => {
    const landingDir = path.join(ROOT_DIR, 'apps', 'landing');
    const offenders: string[] = [];

    const scanFile = (filePath: string) => {
      const text = fs.readFileSync(filePath, 'utf8');
      const match = text.match(/\b.*?(badge|streak|quiz).*?\b/i);
      if (match) {
        offenders.push(`${path.relative(ROOT_DIR, filePath)} -> "${match[0]}"`);
      }
    };

    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (['node_modules', 'dist', '.vite'].includes(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (/\.(ts|tsx|html|json|css|txt|xml)$/i.test(entry.name)) {
          scanFile(full);
        }
      }
    };

    walk(landingDir);
    scanFile(path.join(ROOT_DIR, 'supabase', 'seed.sql'));

    expect(offenders).toEqual([]);
  });
});
