import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  computeLessonUnlockStatus,
  fetchPlaybackAccess,
  sendVideoHeartbeat,
  getDeviceFingerprint,
  fetchMyPrograms,
} from '../index';

describe('Step 11 (Lean) Shared Video Playback & Progress Helpers', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('computeLessonUnlockStatus enforces section/lesson drip schedules even if legacy is_free_preview is true', () => {
    const now = new Date('2026-11-25T10:00:00Z').getTime();
    const res = computeLessonUnlockStatus(
      { release_mode: 'fixed_date', release_at: '2026-12-30T00:00:00Z' },
      { release_mode: 'days_after_enrolment', release_offset_days: 30, is_free_preview: true },
      '2026-11-24T00:00:00Z',
      now
    );
    expect(res.locked).toBe(true);
    expect(res.daysRemaining).toBeGreaterThan(0);
  });

  it('computeLessonUnlockStatus takes later of section and lesson drip dates', () => {
    const now = new Date('2026-11-25T00:00:00Z').getTime();
    const res = computeLessonUnlockStatus(
      { release_mode: 'days_after_enrolment', release_offset_days: 7 },
      { release_mode: 'fixed_date', release_at: '2026-11-26T00:00:00Z', is_free_preview: false },
      '2026-11-24T00:00:00Z',
      now
    );
    // Enrolled Nov 24 + 7d = Dec 1 (> Nov 26)
    expect(res.locked).toBe(true);
    expect(res.unlocksAt?.toISOString().startsWith('2026-12-01')).toBe(true);
    expect(res.daysRemaining).toBe(6);
  });

  it('computeLessonUnlockStatus unlocks when effective drip date has passed', () => {
    const now = new Date('2026-12-05T00:00:00Z').getTime();
    const res = computeLessonUnlockStatus(
      { release_mode: 'days_after_enrolment', release_offset_days: 7 },
      { release_mode: 'immediate', is_free_preview: false },
      '2026-11-24T00:00:00Z',
      now
    );
    expect(res.locked).toBe(false);
  });

  it('getDeviceFingerprint returns SSR fallback cleanly when window is undefined', () => {
    const info = getDeviceFingerprint();
    expect(info.deviceHash).toBe('server-render');
    expect(info.label).toBe('Server Environment');
  });

  it('fetchPlaybackAccess normalizes valid Edge Function response and preserves manifest_url + subtitles', async () => {
    const mockSupabase = {
      functions: {
        invoke: vi.fn().mockResolvedValue({
          data: {
            token: 'signed.student.token',
            expires_at: 1800000000,
            heartbeat_interval_seconds: 60,
            manifest_url: 'http://localhost:8090/student/master/vid-1.m3u8',
            resume_position: 42,
            session_id: '11111111-1111-1111-1111-111111111111',
            video_id: '22222222-2222-2222-2222-222222222222',
            duration_seconds: 600,
            watermark: { enabled: true, text: 'Aarav · aa***@ex.com · WM-123456', code: 'WM-123456', opacity: 0.35, interval_seconds: 5 },
            subtitles: [{ label: 'English', language: 'en', url: 'https://cdn.test/en.vtt' }],
          },
          error: null,
        }),
      },
    } as any;

    const res = await fetchPlaybackAccess(mockSupabase, '33333333-3333-3333-3333-333333333333');
    expect(res.ok).toBe(true);
    expect(res.manifest_url).toBe('http://localhost:8090/student/master/vid-1.m3u8');
    expect(res.resume_position).toBe(42);
    expect(res.heartbeat_interval_seconds).toBe(60);
    expect(res.subtitles).toHaveLength(1);
    expect(res.subtitles[0].url).toBe('https://cdn.test/en.vtt');
  });

  it('sendVideoHeartbeat normalizes stop_reason when stream is ended on another device', async () => {
    const mockSupabase = {
      functions: {
        invoke: vi.fn().mockResolvedValue({
          data: {
            active: false,
            stop_reason: 'ended_by_new_stream',
          },
          error: null,
        }),
      },
    } as any;

    const hb = await sendVideoHeartbeat(mockSupabase, '11111111-1111-1111-1111-111111111111', 50, 20);
    expect(hb.active).toBe(false);
    expect(hb.stop_reason).toBe('ended_by_new_stream');
  });

  it('fetchMyPrograms maps nested get_my_programs RPC course rows with continue_lesson & progress', async () => {
    const mockSupabase = {
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: { id: 'u1' } } }),
      },
      rpc: vi.fn().mockResolvedValue({
        data: [
          {
            enrollment_id: 'enr-1',
            enrolled_at: '2026-11-20T00:00:00Z',
            status: 'active',
            access_until: null,
            is_expired: false,
            program: {
              id: 'prog-1',
              type: 'course',
              category: 'mental',
              title: 'Focus Course',
              slug: 'focus-course',
              short_description: 'Deep work course',
              thumbnail_url: 'https://img/t.webp',
              poster_image_url: 'https://img/p.webp',
              cover_image_url: 'https://img/c.webp',
              status: 'published',
              starts_at: null,
              ends_at: null,
            },
            course_progress: {
              total_lessons: 4,
              completed_lessons: 2,
              progress_percent: 50,
              continue_lesson: {
                id: 'les-3',
                title: 'Lesson 3',
                position_seconds: 120,
                duration_seconds: 300,
              },
            },
          },
        ],
        error: null,
      }),
    } as any;

    const items = await fetchMyPrograms(mockSupabase);
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe('Focus Course');
    expect(items[0].progress_pct).toBe(50);
    expect(items[0].completed_sessions).toBe(2);
    expect(items[0].total_sessions).toBe(4);
    expect(items[0].course_progress?.continue_lesson?.id).toBe('les-3');
  });
});
