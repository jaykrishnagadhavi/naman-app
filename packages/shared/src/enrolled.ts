import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  MyProgramItem,
  EnrolledProgramDetail,
  SessionLinkResult,
  SessionRecordingResult,
  InboxItem,
  UnreadCounts,
  PaymentInterestPayload,
  EnrolledSession,
} from './types';
import { fetchProgramPublicDetail } from './catalog';
import { extractAppError, isAccountSuspendedError } from './errors';
import { formatDateIST } from './utils';

/**
 * Fetch all programs the current student is actively enrolled in,
 * including session progress and next upcoming live session metadata.
 */
export async function fetchMyPrograms(supabase: SupabaseClient): Promise<MyProgramItem[]> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return [];

  // Try RPC first
  try {
    const { data, error } = await supabase.rpc('get_my_programs');
    if (!error && Array.isArray(data)) {
      const rpcItems: MyProgramItem[] = [];
      for (const row of data as any[]) {
        // Support already-flat RPC mocks cleanly while normalizing nested get_my_programs() output
        if (row && !row.program && row.program_id && row.slug) {
          rpcItems.push(row as MyProgramItem);
          continue;
        }
        const prog = row?.program || row;
        if (!prog?.id) continue;
        const cp = row?.course_progress || null;
        const isCourse = prog.type === 'course';
        const isExpired = Boolean(row?.is_expired || (row?.access_until && new Date(row.access_until) <= new Date()));

        if (isCourse) {
          const totalLessons = Number(cp?.total_lessons || 0);
          const completedLessons = Number(cp?.completed_lessons || 0);
          const progressPct = Number(cp?.progress_percent || 0);
          rpcItems.push({
            enrollment_id: row.enrollment_id,
            program_id: prog.id,
            title: prog.title,
            slug: prog.slug,
            type: prog.type,
            category: prog.category,
            short_description: prog.short_description,
            cover_image_url: prog.cover_image_url ?? null,
            poster_image_url: prog.poster_image_url ?? null,
            thumbnail_url: prog.thumbnail_url ?? null,
            starts_at: prog.starts_at ?? null,
            ends_at: prog.ends_at ?? null,
            program_status: prog.status,
            enrolled_at: row.enrolled_at,
            access_until: row.access_until ?? null,
            is_expired: isExpired,
            source: row.source || 'manual',
            status: row.status || 'active',
            total_sessions: totalLessons,
            completed_sessions: completedLessons,
            progress_pct: progressPct,
            next_session: null,
            is_live_now: false,
            has_today_session: false,
            course_progress: cp
              ? {
                  total_lessons: totalLessons,
                  completed_lessons: completedLessons,
                  progress_percent: progressPct,
                  continue_lesson: cp.continue_lesson || null,
                }
              : null,
          });
        } else {
          if (typeof row.total_sessions === 'number') {
            const totalSess = Number(row.total_sessions || 0);
            const completedSess = Number(row.completed_sessions || 0);
            const pct =
              totalSess > 0 ? Math.min(100, Math.round((completedSess / totalSess) * 100)) : 0;
            rpcItems.push({
              enrollment_id: row.enrollment_id,
              program_id: prog.id,
              title: prog.title,
              slug: prog.slug,
              type: prog.type,
              category: prog.category,
              short_description: prog.short_description,
              cover_image_url: prog.cover_image_url ?? null,
              poster_image_url: prog.poster_image_url ?? null,
              thumbnail_url: prog.thumbnail_url ?? null,
              starts_at: prog.starts_at ?? null,
              ends_at: prog.ends_at ?? null,
              program_status: prog.status,
              enrolled_at: row.enrolled_at,
              access_until: row.access_until ?? null,
              is_expired: isExpired,
              source: row.source || 'manual',
              status: row.status || 'active',
              total_sessions: totalSess,
              completed_sessions: completedSess,
              progress_pct: pct,
              next_session: row.next_session ?? null,
              is_live_now: Boolean(row.is_live_now),
              has_today_session: Boolean(row.has_today_session),
              course_progress: null,
            });
          } else {
            const enriched = await buildChallengeItemFromEnrollment(supabase, user.id, {
              id: row.enrollment_id,
              enrolled_at: row.enrolled_at,
              status: row.status || 'active',
              access_until: row.access_until ?? null,
              source: row.source || 'manual',
              is_expired: isExpired,
            }, prog);
            rpcItems.push(enriched);
          }
        }
      }
      return rpcItems.sort((a, b) => {
        if (a.is_live_now && !b.is_live_now) return -1;
        if (!a.is_live_now && b.is_live_now) return 1;
        if (a.has_today_session && !b.has_today_session) return -1;
        if (!a.has_today_session && b.has_today_session) return 1;
        return new Date(b.enrolled_at).getTime() - new Date(a.enrolled_at).getTime();
      });
    }
  } catch {
    // Fall back to direct PostgREST querying
  }

  // Fallback: Query active enrollments directly
  const { data: enrollments, error: enrollError } = await supabase
    .from('enrollments')
    .select(`
      id,
      program_id,
      status,
      enrolled_at,
      access_until,
      source,
      programs (
        id,
        title,
        slug,
        type,
        category,
        short_description,
        cover_image_url,
        poster_image_url,
        thumbnail_url,
        starts_at,
        ends_at,
        status
      )
    `)
    .eq('user_id', user.id)
    .eq('status', 'active');

  if (enrollError || !enrollments) {
    return [];
  }

  const items: MyProgramItem[] = [];

  for (const enr of enrollments) {
    const prog = Array.isArray(enr.programs) ? enr.programs[0] : enr.programs;
    if (!prog) continue;
    const isExpired = Boolean(enr.access_until && new Date(enr.access_until) <= new Date());

    if (prog.type === 'course') {
      const { data: sectionsData } = await supabase
        .from('course_sections')
        .select('id, sort_order, lessons(id, title, sort_order, duration_seconds, is_published)')
        .eq('program_id', prog.id)
        .order('sort_order', { ascending: true });

      const orderedLessons = (sectionsData || []).flatMap((sec: any) =>
        ((sec.lessons || []) as any[])
          .filter((l) => l.is_published)
          .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
      );
      const lessonIds = orderedLessons.map((l) => l.id);
      let progRows: any[] = [];
      if (lessonIds.length > 0) {
        const { data: lp } = await supabase
          .from('lesson_progress')
          .select('lesson_id, completed, position_seconds, last_position_seconds, updated_at')
          .eq('user_id', user.id)
          .in('lesson_id', lessonIds);
        progRows = lp || [];
      }
      const lpMap = new Map(progRows.map((r) => [r.lesson_id, r]));
      const completedCount = orderedLessons.filter((l) => lpMap.get(l.id)?.completed).length;
      const totalLessons = orderedLessons.length;
      const progressPct = totalLessons > 0 ? Math.min(100, Math.round((completedCount / totalLessons) * 100)) : 0;

      // Pick most recently touched incomplete lesson, else first incomplete lesson, else first lesson
      const incompleteLessons = orderedLessons.filter((l) => !lpMap.get(l.id)?.completed);
      const recentIncomplete = [...incompleteLessons]
        .filter((l) => lpMap.has(l.id))
        .sort((a, b) => new Date(lpMap.get(b.id).updated_at).getTime() - new Date(lpMap.get(a.id).updated_at).getTime())[0];
      const continueTarget = recentIncomplete || incompleteLessons[0] || orderedLessons[0] || null;
      const continueLp = continueTarget ? lpMap.get(continueTarget.id) : null;

      items.push({
        enrollment_id: enr.id,
        program_id: prog.id,
        title: prog.title,
        slug: prog.slug,
        type: prog.type,
        category: prog.category,
        short_description: prog.short_description,
        cover_image_url: prog.cover_image_url,
        poster_image_url: prog.poster_image_url,
        thumbnail_url: prog.thumbnail_url,
        starts_at: prog.starts_at,
        ends_at: prog.ends_at,
        program_status: prog.status,
        enrolled_at: enr.enrolled_at,
        access_until: enr.access_until,
        is_expired: isExpired,
        source: enr.source,
        status: enr.status,
        total_sessions: totalLessons,
        completed_sessions: completedCount,
        progress_pct: progressPct,
        next_session: null,
        is_live_now: false,
        has_today_session: false,
        course_progress: {
          total_lessons: totalLessons,
          completed_lessons: completedCount,
          progress_percent: progressPct,
          continue_lesson: continueTarget
            ? {
                id: continueTarget.id,
                title: continueTarget.title,
                position_seconds: Number(continueLp?.position_seconds ?? continueLp?.last_position_seconds ?? 0),
                duration_seconds: Number(continueTarget.duration_seconds ?? 0),
              }
            : null,
        },
      });
      continue;
    }

    items.push(
      await buildChallengeItemFromEnrollment(supabase, user.id, { ...enr, is_expired: isExpired }, prog)
    );
  }

  // Sort: live first, then today, then newest
  return items.sort((a, b) => {
    if (a.is_live_now && !b.is_live_now) return -1;
    if (!a.is_live_now && b.is_live_now) return 1;
    if (a.has_today_session && !b.has_today_session) return -1;
    if (!a.has_today_session && b.has_today_session) return 1;
    return new Date(b.enrolled_at).getTime() - new Date(a.enrolled_at).getTime();
  });
}

async function buildChallengeItemFromEnrollment(
  supabase: SupabaseClient,
  userId: string,
  enr: any,
  prog: any
): Promise<MyProgramItem> {
  const { data: sessions } = await supabase
    .from('program_sessions')
    .select('id, day_number, title, scheduled_at, live_platform, status')
    .eq('program_id', prog.id)
    .order('day_number', { ascending: true });

  const totalSessions = sessions?.length || 0;

  let attendedCount = 0;
  try {
    const { count } = await supabase
      .from('session_attendance')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', userId)
      .in('session_id', (sessions || []).map((s) => s.id));
    attendedCount = count || 0;
  } catch {
    // ignore
  }

  const now = new Date();
  const upcoming = (sessions || []).find((s) => {
    const sched = new Date(s.scheduled_at);
    return s.status === 'live' || (s.status === 'scheduled' && sched.getTime() >= now.getTime() - 2 * 3600 * 1000);
  });

  const isLiveNow = (sessions || []).some(
    (s) => s.status === 'live' || (s.status === 'scheduled' && Math.abs(new Date(s.scheduled_at).getTime() - now.getTime()) <= 15 * 60 * 1000)
  );

  const hasToday = (sessions || []).some((s) => {
    const d = new Date(s.scheduled_at);
    return d.toDateString() === now.toDateString();
  });

  const progressPct = totalSessions > 0 ? Math.min(100, Math.round((attendedCount / totalSessions) * 100)) : 0;

  return {
    enrollment_id: enr.id,
    program_id: prog.id,
    title: prog.title,
    slug: prog.slug,
    type: prog.type,
    category: prog.category,
    short_description: prog.short_description,
    cover_image_url: prog.cover_image_url,
    poster_image_url: prog.poster_image_url,
    thumbnail_url: prog.thumbnail_url,
    starts_at: prog.starts_at,
    ends_at: prog.ends_at,
    program_status: prog.status,
    enrolled_at: enr.enrolled_at,
    access_until: enr.access_until,
    is_expired: Boolean(enr.is_expired),
    source: enr.source,
    status: enr.status,
    total_sessions: totalSessions,
    completed_sessions: attendedCount,
    progress_pct: progressPct,
    next_session: upcoming
      ? {
          id: upcoming.id,
          day_number: upcoming.day_number,
          title: upcoming.title,
          scheduled_at: upcoming.scheduled_at,
          live_platform: upcoming.live_platform,
          status: upcoming.status,
        }
      : null,
    is_live_now: isLiveNow,
    has_today_session: hasToday,
    course_progress: null,
  };
}

/**
 * Fetch full enrolled journey view for a program.
 * CRITICAL SECURITY: Never returns secret live_url or recording_url.
 */
export async function fetchProgramEnrolled(
  supabase: SupabaseClient,
  slug: string
): Promise<EnrolledProgramDetail> {
  const { data: { user } } = await supabase.auth.getUser();

  // Try RPC first
  try {
    const { data, error } = await supabase.rpc('get_program_enrolled', { p_slug: slug });
    if (!error && data) {
      return data as EnrolledProgramDetail;
    }
  } catch {
    // Fall back to composition
  }

  // Fallback: Fetch public detail + enrollment check
  const publicDetail = await fetchProgramPublicDetail(supabase, slug);
  if (!publicDetail) {
    throw new Error('Program not found');
  }

  let enrollmentInfo: any = null;
  if (user) {
    const { data: enr } = await supabase
      .from('enrollments')
      .select('id, status, enrolled_at, access_until, source')
      .eq('user_id', user.id)
      .eq('program_id', publicDetail.id)
      .maybeSingle();
    enrollmentInfo = enr;
  }

  const isEnrolled = Boolean(
    enrollmentInfo &&
      enrollmentInfo.status === 'active' &&
      (!enrollmentInfo.access_until || new Date(enrollmentInfo.access_until) > new Date())
  );

  // Never query secret live_url/recording_url from browser tables; only check safe presence if RPC unavailable
  const sessionIds = publicDetail.sessions.map((s) => s.id);
  const linksMap = new Map<string, { has_live: boolean; has_rec: boolean }>();

  // Fetch student attendance
  const attendanceSet = new Set<string>();
  if (user && sessionIds.length > 0) {
    try {
      const { data: att } = await supabase
        .from('session_attendance')
        .select('session_id')
        .eq('user_id', user.id)
        .in('session_id', sessionIds);
      (att || []).forEach((a) => attendanceSet.add(a.session_id));
    } catch {
      // ignore
    }
  }

  // Fetch student task completions (with localStorage fallback)
  const taskCompletedSet = new Set<string>();
  if (user && sessionIds.length > 0) {
    try {
      const { data: tc } = await supabase
        .from('task_completions')
        .select('session_id, completed')
        .eq('user_id', user.id)
        .eq('completed', true)
        .in('session_id', sessionIds);
      (tc || []).forEach((t) => taskCompletedSet.add(t.session_id));
    } catch {
      // Check user-scoped local storage fallback
      sessionIds.forEach((id) => {
        if (typeof window !== 'undefined' && localStorage.getItem(`task_done_${user.id}_${id}`) === 'true') {
          taskCompletedSet.add(id);
        }
      });
    }
  }

  const enrichedSessions: EnrolledSession[] = publicDetail.sessions.map((s) => {
    const linkMeta = linksMap.get(s.id);
    return {
      ...s,
      attended: attendanceSet.has(s.id),
      task_completed: taskCompletedSet.has(s.id),
      has_recording: linkMeta?.has_rec || false,
      has_live_link: linkMeta?.has_live || false,
    };
  });

  // Find today's or closest upcoming session
  const now = new Date();
  const todaySession =
    enrichedSessions.find((s) => s.status === 'live') ||
    enrichedSessions.find((s) => new Date(s.scheduled_at).toDateString() === now.toDateString()) ||
    enrichedSessions.find((s) => new Date(s.scheduled_at) >= now) ||
    enrichedSessions[0] ||
    null;

  const totalSessions = enrichedSessions.length;
  const attendedCount = attendanceSet.size;
  const taskCount = taskCompletedSet.size;
  const progressPct = totalSessions > 0 ? Math.min(100, Math.round((Math.max(attendedCount, taskCount) / totalSessions) * 100)) : 0;

  return {
    is_enrolled: isEnrolled,
    enrollment: enrollmentInfo
      ? {
          id: enrollmentInfo.id,
          status: enrollmentInfo.status,
          enrolled_at: enrollmentInfo.enrolled_at,
          access_until: enrollmentInfo.access_until,
          source: enrollmentInfo.source,
        }
      : undefined,
    program: publicDetail,
    sessions: enrichedSessions,
    today_session: todaySession,
    stats: {
      total_sessions: totalSessions,
      attended_sessions: attendedCount,
      completed_tasks: taskCount,
      progress_pct: progressPct,
    },
  };
}

/**
 * Request real-time live link on click.
 * Strictly adheres to the join window (opens 60m before, closes 6h after).
 * Automatically logs attendance.
 */
export async function requestSessionLiveLink(
  supabase: SupabaseClient,
  sessionId: string
): Promise<SessionLinkResult> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return { ok: false, reason: 'unauthenticated' };
  }

  // Session links must always go through get_session_link RPC (never direct table queries)
  try {
    const { data, error } = await supabase.rpc('get_session_link', { p_session_id: sessionId });
    if (!error && data) {
      return data as SessionLinkResult;
    }
    return { ok: false, reason: 'not_published' };
  } catch {
    return { ok: false, reason: 'not_published' };
  }
}

/**
 * Request recording URL on click for a completed session.
 */
export async function requestSessionRecording(
  supabase: SupabaseClient,
  sessionId: string
): Promise<SessionRecordingResult> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return { ok: false, reason: 'unauthenticated' };
  }

  // Recordings must always go through get_session_recording RPC
  try {
    const { data, error } = await supabase.rpc('get_session_recording', { p_session_id: sessionId });
    if (!error && data) {
      return data as SessionRecordingResult;
    }
    return { ok: false, reason: 'no_recording' };
  } catch {
    return { ok: false, reason: 'no_recording' };
  }
}

/**
 * Toggle task completion state for a session.
 */
export async function toggleTaskCompletion(
  supabase: SupabaseClient,
  sessionId: string,
  completed: boolean
): Promise<boolean> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error('Authentication required');

  try {
    const { data, error } = await supabase.rpc('complete_task', {
      p_session_id: sessionId,
      p_completed: completed,
    });
    if (!error && data?.ok) {
      return completed;
    }
  } catch {
    // Fall back to table upsert or local storage
  }

  try {
    await supabase.from('task_completions').upsert({
      user_id: user.id,
      session_id: sessionId,
      completed,
      completed_at: completed ? new Date().toISOString() : null,
      updated_at: new Date().toISOString(),
    });
  } catch {
    if (typeof window !== 'undefined') {
      localStorage.setItem(`task_done_${user.id}_${sessionId}`, completed ? 'true' : 'false');
    }
  }

  return completed;
}

export interface FreeEnrollmentResult {
  ok: boolean;
  already_enrolled?: boolean;
  enrollment_id?: string;
  program_id?: string;
  program_title?: string;
  slug?: string;
  error?: string;
  code?: string;
  details?: string;
  hint?: string;
}

export class FreeEnrollmentError extends Error {
  code?: string;
  details?: string;
  hint?: string;

  constructor(
    message: string,
    options?: { code?: string; details?: string; hint?: string }
  ) {
    super(message);
    this.name = 'FreeEnrollmentError';
    this.code = options?.code;
    this.details = options?.details;
    this.hint = options?.hint;
  }
}

export type ProgramEnrollmentClosedReason =
  | 'program_ended'
  | 'deadline_passed'
  | 'seats_full'
  | 'not_open';

export interface ProgramEnrollmentAvailability {
  open: boolean;
  reason: ProgramEnrollmentClosedReason | null;
  formattedDeadline?: string;
}

/**
 * Evaluates whether a program is open for student enrollment on the client.
 * Server-side RPC / Edge checks (`enroll_free`, `create-order`) remain authoritative.
 */
export function getProgramEnrollmentAvailability(
  program:
    | {
        status?: string | null;
        enrollment_deadline?: string | null;
        ends_at?: string | null;
        max_seats?: number | null;
        seats_left?: number | null;
      }
    | null
    | undefined,
  nowMs = Date.now()
): ProgramEnrollmentAvailability {
  if (!program) {
    return { open: false, reason: 'not_open' };
  }
  if (program.status === 'ended') {
    return { open: false, reason: 'program_ended' };
  }
  if (program.status && program.status !== 'published' && program.status !== 'live') {
    return { open: false, reason: 'not_open' };
  }
  if (program.ends_at) {
    const endsMs = new Date(program.ends_at).getTime();
    if (!Number.isNaN(endsMs) && endsMs <= nowMs) {
      return { open: false, reason: 'program_ended' };
    }
  }
  if (program.enrollment_deadline) {
    const deadlineMs = new Date(program.enrollment_deadline).getTime();
    if (!Number.isNaN(deadlineMs) && deadlineMs <= nowMs) {
      return {
        open: false,
        reason: 'deadline_passed',
        formattedDeadline: formatDateIST(program.enrollment_deadline),
      };
    }
  }
  if (
    program.max_seats !== null &&
    typeof program.seats_left === 'number' &&
    program.seats_left <= 0
  ) {
    return { open: false, reason: 'seats_full' };
  }
  return { open: true, reason: null };
}

/**
 * Maps database, authorization, or network failures from `enroll_free` to
 * clear, user-friendly copy suitable for production display without exposing SQL internals.
 */
export function mapFreeEnrollmentError(err: unknown): string {
  const parsed = extractAppError(err, '');
  const combined = `${parsed.message} ${parsed.details || ''} ${parsed.hint || ''}`.toLowerCase();
  const code = (parsed.code || '').toUpperCase();

  if (isAccountSuspendedError(err) || combined.includes('suspended') || combined.includes('blocked')) {
    return 'Your account access is currently suspended. Please contact support for assistance.';
  }
  if (combined.includes('revoked') || combined.includes('refunded')) {
    return 'Your previous access to this program was revoked or refunded. Please contact support.';
  }
  if (
    combined.includes('authentication required') ||
    combined.includes('not authenticated') ||
    combined.includes('jwt expired') ||
    combined.includes('session expired') ||
    code === '42501'
  ) {
    return 'Please sign in with an active session to complete your enrollment.';
  }
  if (combined.includes('deadline') || code === 'ENROLLMENT_DEADLINE_PASSED') {
    return 'The enrollment deadline for this program has passed.';
  }
  if (combined.includes('already ended') || combined.includes('has ended') || code === 'PROGRAM_ENDED') {
    return 'This program has already ended and enrollment is closed.';
  }
  if (
    combined.includes('cohort is full') ||
    combined.includes('no seats remaining') ||
    combined.includes('seats are full') ||
    code === 'SEATS_FULL'
  ) {
    return 'All seats for this cohort are full.';
  }
  if (combined.includes('not currently open') || code === 'NOT_OPEN') {
    return 'This program is not currently open for enrollment.';
  }
  if (combined.includes('requires payment') || combined.includes('cannot be enrolled for free')) {
    return 'This program requires payment and cannot be enrolled for free.';
  }
  if (combined.includes('program not found') || code === 'P0002' || code === 'INVALID_PROGRAM_ID') {
    return 'This program could not be found or is no longer available.';
  }
  if (
    combined.includes('failed to fetch') ||
    combined.includes('networkerror') ||
    combined.includes('network request failed') ||
    combined.includes('load failed') ||
    combined.includes('timeout') ||
    combined.includes('unable to reach enrollment service') ||
    code === 'NETWORK_ERROR'
  ) {
    return 'Unable to connect to the enrollment service. Please check your internet connection and try again.';
  }

  return 'We could not complete your free enrollment right now. Please try again or contact support.';
}

/**
 * Atomic free program enrollment via SECURITY DEFINER `enroll_free` RPC.
 */
export async function enrollInFreeProgram(
  supabase: SupabaseClient,
  programId: string
): Promise<FreeEnrollmentResult> {
  if (!programId || !programId.trim()) {
    return {
      ok: false,
      error: 'Program ID is required for enrollment.',
      code: 'INVALID_PROGRAM_ID',
    };
  }

  try {
    const { data, error } = await supabase.rpc('enroll_free', { p_program_id: programId });
    if (error) {
      const parsed = extractAppError(error, 'Free enrollment failed');
      return {
        ok: false,
        error: parsed.message,
        code: parsed.code,
        details: parsed.details,
        hint: parsed.hint,
      };
    }

    if (data && typeof data === 'object' && (data as Record<string, unknown>).ok === false) {
      const row = data as Record<string, unknown>;
      return {
        ok: false,
        error:
          typeof row.error === 'string' && row.error.trim()
            ? row.error
            : typeof row.message === 'string' && row.message.trim()
              ? row.message
              : 'Free enrollment failed',
        code: typeof row.code === 'string' ? row.code : undefined,
        details: typeof row.details === 'string' ? row.details : undefined,
        hint: typeof row.hint === 'string' ? row.hint : undefined,
      };
    }

    const payload = (data && typeof data === 'object' ? data : {}) as Record<string, any>;
    return {
      ok: true,
      already_enrolled: Boolean(payload.already_enrolled),
      enrollment_id: payload.enrollment_id,
      program_id: payload.program_id,
      program_title: payload.program_title,
      slug: payload.slug || payload.program_slug,
    };
  } catch (err: unknown) {
    const parsed = extractAppError(
      err,
      'Unable to reach enrollment service. Please check your connection and try again.'
    );
    return {
      ok: false,
      error: parsed.message,
      code: parsed.code || 'NETWORK_ERROR',
      details: parsed.details,
      hint: parsed.hint,
    };
  }
}

/**
 * Calls `enrollInFreeProgram` and throws a structured `FreeEnrollmentError` whenever
 * enrollment fails, so mutation hooks enter error state cleanly instead of failing silently.
 */
export async function enrollInFreeProgramOrThrow(
  supabase: SupabaseClient,
  programId: string
): Promise<FreeEnrollmentResult> {
  const res = await enrollInFreeProgram(supabase, programId);
  if (!res.ok) {
    throw new FreeEnrollmentError(
      res.error || 'We could not complete your free enrollment.',
      {
        code: res.code,
        details: res.details,
        hint: res.hint,
      }
    );
  }
  return res;
}

/**
 * Register student interest when payments are on hold.
 */
export async function registerPaymentInterest(
  supabase: SupabaseClient,
  payload: PaymentInterestPayload
): Promise<{ ok: boolean; error?: string }> {
  const cleanEmail = payload.email.trim().toLowerCase();
  const cleanPhone = payload.phone?.trim() || null;

  try {
    // Prefer SECURITY DEFINER RPC so ON CONFLICT upserts succeed cleanly for both anon and logged-in leads
    const { error: rpcErr } = await supabase.rpc('register_payment_interest', {
      p_program_id: payload.program_id,
      p_email: cleanEmail,
      p_phone: cleanPhone,
    });

    if (!rpcErr) {
      return { ok: true };
    }

    // Fallback to direct insert if RPC is not yet deployed in a stale schema
    if (rpcErr.code !== 'PGRST202') {
      return { ok: false, error: rpcErr.message };
    }

    const { data: { user } } = await supabase.auth.getUser();
    const { error } = await supabase.from('payment_interest').insert({
      program_id: payload.program_id,
      email: cleanEmail,
      phone: cleanPhone,
      user_id: user?.id || null,
    });

    if (error) {
      // 23505 = duplicate key
      if (error.code === '23505') {
        return { ok: true };
      }
      // PGRST205 or table missing from PostgREST schema cache before user's db:push
      if (error.code === 'PGRST205' || error.message?.includes('schema cache')) {
        if (typeof window !== 'undefined' && user?.id) {
          localStorage.setItem(`interest_${user.id}_${payload.program_id}`, payload.email);
        }
        return { ok: true };
      }
      return { ok: false, error: error.message };
    }
    return { ok: true };
  } catch {
    // Graceful fallback for pre-push environments
    if (typeof window !== 'undefined') {
      localStorage.setItem(`interest_anon_${payload.program_id}`, payload.email);
    }
    return { ok: true };
  }
}

/**
 * Fetch inbox items (announcements + notifications).
 */
export async function fetchInbox(
  supabase: SupabaseClient,
  options?: { limit?: number; offset?: number }
): Promise<InboxItem[]> {
  const limit = options?.limit ?? 50;
  const offset = options?.offset ?? 0;

  try {
    const { data, error } = await supabase.rpc('get_inbox', { p_limit: limit, p_offset: offset });
    if (!error && Array.isArray(data)) {
      return data as InboxItem[];
    }
  } catch {
    // Proceed to fallback
  }

  // Fallback: Query notifications table
  const { data: notifs } = await supabase
    .from('notifications')
    .select('id, title, body, link_url, is_read, created_at')
    .order('created_at', { ascending: false })
    .limit(limit);

  return (notifs || []).map((n) => ({
    id: n.id,
    item_type: 'notification' as const,
    kind: 'info' as const,
    title: n.title,
    body: n.body,
    cta_label: 'View',
    cta_url: n.link_url,
    is_pinned: false,
    created_at: n.created_at,
    is_read: n.is_read,
  }));
}

/**
 * Fetch unread notification and announcement counts.
 */
export async function fetchUnreadCounts(supabase: SupabaseClient): Promise<UnreadCounts> {
  try {
    const { data, error } = await supabase.rpc('get_unread_counts');
    if (!error && data) {
      return data as UnreadCounts;
    }
  } catch {
    // Proceed to fallback
  }

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return { unread_announcements: 0, unread_notifications: 0, total_unread: 0 };
  }

  const { count } = await supabase
    .from('notifications')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', user.id)
    .eq('is_read', false);

  const notifCount = count || 0;
  return {
    unread_announcements: 0,
    unread_notifications: notifCount,
    total_unread: notifCount,
  };
}

/**
 * Mark a single item as read.
 */
export async function markItemAsRead(
  supabase: SupabaseClient,
  item: { id: string; item_type: 'announcement' | 'notification' }
): Promise<void> {
  if (item.item_type === 'announcement') {
    await supabase.rpc('mark_announcement_read', { p_announcement_id: item.id });
  } else {
    await supabase.rpc('mark_notification_read', { p_notification_id: item.id });
  }
}

/**
 * Mark all inbox items as read.
 */
export async function markAllItemsAsRead(supabase: SupabaseClient): Promise<void> {
  await supabase.rpc('mark_all_read');
}

/**
 * Admin: Enroll student manually.
 */
export async function adminEnrollStudent(
  supabase: SupabaseClient,
  params: {
    userEmailOrId: string;
    programId?: string | null;
    bundleId?: string | null;
    accessUntil?: string | null;
    sendNotification?: boolean;
  }
): Promise<{ ok: boolean; enrollmentId?: string; error?: string }> {
  try {
    const { data, error } = await supabase.rpc('admin_enroll', {
      p_user_email_or_id: params.userEmailOrId,
      p_program_id: params.programId || null,
      p_bundle_id: params.bundleId || null,
      p_access_until: params.accessUntil || null,
      p_send_notification: params.sendNotification ?? true,
    });

    if (error) {
      return { ok: false, error: error.message };
    }
    return { ok: true, enrollmentId: data?.enrollment_id };
  } catch (err: any) {
    return { ok: false, error: err.message || 'Admin enrollment failed' };
  }
}

/**
 * Admin: Revoke enrollment.
 */
export async function adminRevokeStudentEnrollment(
  supabase: SupabaseClient,
  params: { enrollmentId: string; reason?: string }
): Promise<{ ok: boolean; error?: string }> {
  try {
    const { error } = await supabase.rpc('admin_revoke_enrollment', {
      p_enrollment_id: params.enrollmentId,
      p_reason: params.reason || null,
    });

    if (error) {
      if (error.code === 'PGRST202' || error.message?.includes('admin_revoke_enrollment')) {
        const { error: updErr } = await supabase
          .from('enrollments')
          .update({
            status: 'revoked',
            revoked_at: new Date().toISOString(),
          })
          .eq('id', params.enrollmentId);

        if (!updErr) {
          return { ok: true };
        }
      }
      return { ok: false, error: error.message };
    }
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err.message || 'Enrollment revocation failed' };
  }
}

/**
 * Admin: Restore enrollment.
 */
export async function adminRestoreStudentEnrollment(
  supabase: SupabaseClient,
  params: { enrollmentId: string }
): Promise<{ ok: boolean; error?: string }> {
  try {
    const { error } = await supabase.rpc('admin_restore_enrollment', {
      p_enrollment_id: params.enrollmentId,
    });

    if (error) {
      if (error.code === 'PGRST202' || error.message?.includes('admin_restore_enrollment')) {
        const { error: updErr } = await supabase
          .from('enrollments')
          .update({
            status: 'active',
            revoked_at: null,
            updated_at: new Date().toISOString(),
          })
          .eq('id', params.enrollmentId);

        if (!updErr) {
          return { ok: true };
        }
      }
      return { ok: false, error: error.message };
    }
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err.message || 'Enrollment restoration failed' };
  }
}

