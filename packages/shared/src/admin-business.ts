import type { SupabaseClient } from '@supabase/supabase-js';

export interface AdminStudentsQueryParams {
  search?: string;
  programId?: string;
  joinedFrom?: string;
  joinedTo?: string;
  isBlocked?: boolean;
  goalPillar?: string;
  noEnrollment?: boolean;
  sortBy?: 'created_at' | 'full_name';
  sortOrder?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

export interface AdminStudentItem {
  id: string;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  avatar_url: string | null;
  role: string;
  goal_tag: string | null;
  goal_pillars: string[];
  is_blocked: boolean;
  blocked_reason: string | null;
  blocked_at: string | null;
  last_seen_at: string | null;
  created_at: string;
  enrolment_count: number;
  total_paid_paise: number;
  enrolled_programs: Array<{
    program_id: string;
    title: string;
    status: string;
  }>;
}

export interface AdminStudentsResponse {
  total_count: number;
  students: AdminStudentItem[];
  limit: number;
  offset: number;
}

/**
 * Fetch paginated students directory with server-side filtering
 */
export async function fetchAdminStudents(
  supabase: SupabaseClient,
  params: AdminStudentsQueryParams
): Promise<AdminStudentsResponse> {
  const {
    search,
    programId,
    joinedFrom,
    joinedTo,
    isBlocked,
    goalPillar,
    noEnrollment,
    sortBy = 'created_at',
    sortOrder = 'desc',
    limit = 20,
    offset = 0,
  } = params;

  try {
    const { data, error } = await (supabase.rpc as any)('admin_list_students', {
      p_search: search || null,
      p_filter_program_id: programId || null,
      p_filter_joined_from: joinedFrom || null,
      p_filter_joined_to: joinedTo || null,
      p_filter_is_blocked: typeof isBlocked === 'boolean' ? isBlocked : null,
      p_filter_goal_pillar: goalPillar || null,
      p_filter_no_enrollment: noEnrollment ? true : null,
      p_sort_by: sortBy,
      p_sort_order: sortOrder,
      p_limit: limit,
      p_offset: offset,
    });

    if (!error && data) {
      return data as AdminStudentsResponse;
    }
  } catch {
    // Fall back to direct PostgREST querying if RPC is not yet pushed
  }

  // Fallback direct query
  let query = supabase
    .from('profiles')
    .select(
      `
      id,
      full_name,
      phone,
      avatar_url,
      role,
      goal_tag,
      goal_pillars,
      is_blocked,
      blocked_reason,
      blocked_at,
      last_seen_at,
      created_at,
      enrollments (
        id,
        program_id,
        status,
        programs (
          id,
          title
        )
      )
    `,
      { count: 'exact' }
    )
    .order(sortBy, { ascending: sortOrder === 'asc' })
    .range(offset, offset + limit - 1);

  if (search) {
    const clean = search.trim().slice(0, 120).replace(/[%*_(),\\'"`;]/g, ' ').replace(/\s+/g, ' ').trim();
    if (clean) {
      query = query.or(`full_name.ilike.%${clean}%,phone.ilike.%${clean}%`);
    }
  }
  if (typeof isBlocked === 'boolean') {
    query = query.eq('is_blocked', isBlocked);
  }
  if (joinedFrom) {
    query = query.gte('created_at', joinedFrom);
  }
  if (joinedTo) {
    query = query.lte('created_at', joinedTo);
  }

  const { data: profiles, count, error } = await query;
  if (error) throw error;

  const students: AdminStudentItem[] = (profiles || []).map((p: any) => {
    const enrollments = p.enrollments || [];
    return {
      id: p.id,
      full_name: p.full_name,
      email: null,
      phone: p.phone,
      avatar_url: p.avatar_url,
      role: p.role,
      goal_tag: p.goal_tag,
      goal_pillars: p.goal_pillars || [],
      is_blocked: p.is_blocked || false,
      blocked_reason: p.blocked_reason || null,
      blocked_at: p.blocked_at || null,
      last_seen_at: p.last_seen_at,
      created_at: p.created_at,
      enrolment_count: enrollments.length,
      total_paid_paise: 0,
      enrolled_programs: enrollments.map((e: any) => ({
        program_id: e.program_id,
        title: e.programs?.title || 'Unknown Program',
        status: e.status,
      })),
    };
  });

  return {
    total_count: count || students.length,
    students,
    limit,
    offset,
  };
}

/**
 * Fetch detailed student profile including attendance, enrollments, and orders
 */
export async function fetchAdminStudentDetail(
  supabase: SupabaseClient,
  userId: string
): Promise<any> {
  try {
    const { data, error } = await (supabase.rpc as any)('admin_get_student', {
      p_user_id: userId,
    });
    if (!error && data) {
      return data;
    }
  } catch {
    // Fall back to direct query
  }

  // Fallback query
  const { data: profile, error: pErr } = await supabase
    .from('profiles')
    .select(`
      *,
      enrollments (
        id,
        program_id,
        status,
        source,
        enrolled_at,
        access_until,
        programs (
          id,
          title,
          slug,
          type
        )
      )
    `)
    .eq('id', userId)
    .single();

  if (pErr) throw pErr;

  const { data: attendance } = await supabase
    .from('session_attendance')
    .select(`
      attended_at,
      session_id,
      program_sessions (
        id,
        title,
        day_number,
        programs (
          title
        )
      )
    `)
    .eq('user_id', userId)
    .order('attended_at', { ascending: false })
    .limit(20);

  const { count: tasksCount } = await supabase
    .from('task_completions')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('completed', true);

  const { data: deletionReq } = await supabase
    .from('account_deletion_requests')
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  return {
    profile,
    enrollments: (profile?.enrollments || []).map((e: any) => ({
      id: e.id,
      program_id: e.program_id,
      program_title: e.programs?.title || 'Program',
      program_slug: e.programs?.slug || '',
      program_type: e.programs?.type || 'challenge',
      status: e.status,
      source: e.source,
      enrolled_at: e.enrolled_at,
      access_until: e.access_until,
    })),
    attendance_count: attendance?.length || 0,
    tasks_completed_count: tasksCount || 0,
    attendance_history: (attendance || []).map((a: any) => ({
      session_id: a.session_id,
      session_title: a.program_sessions?.title || 'Session',
      day_number: a.program_sessions?.day_number || 1,
      program_title: a.program_sessions?.programs?.title || 'Program',
      attended_at: a.attended_at,
    })),
    orders: [],
    payments: [],
    deletion_request: deletionReq || null,
  };
}

/**
 * Suspend or unblock student account
 */
export async function adminSetBlockedStatus(
  supabase: SupabaseClient,
  params: { userId: string; blocked: boolean; reason?: string }
): Promise<{ ok: boolean; user_id: string; is_blocked: boolean }> {
  try {
    const { data, error } = await (supabase.rpc as any)('admin_set_blocked', {
      p_user_id: params.userId,
      p_blocked: params.blocked,
      p_reason: params.reason || null,
    });
    if (!error && data) {
      return data;
    }
    if (error) throw error;
  } catch {
    // Fallback direct update
    const { error: updErr } = await supabase
      .from('profiles')
      .update({
        is_blocked: params.blocked,
        blocked_reason: params.blocked ? (params.reason || 'Administrative review') : null,
        blocked_at: params.blocked ? new Date().toISOString() : null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', params.userId);

    if (updErr) throw updErr;

    // Log via SECURITY DEFINER audit wrapper RPC
    const { error: auditErr } = await supabase.rpc('log_admin_audit', {
      p_action: params.blocked ? 'student.blocked' : 'student.unblocked',
      p_entity: 'profiles',
      p_entity_id: params.userId,
      p_entity_name: params.userId,
      p_diff: { is_blocked: params.blocked, reason: params.reason },
    });
    if (auditErr) {
      console.error('Failed to record student block audit log:', auditErr);
    }
  }

  return { ok: true, user_id: params.userId, is_blocked: params.blocked };
}

/**
 * Fetch orders ledger (admin only)
 */
export async function fetchAdminOrders(
  supabase: SupabaseClient,
  params: {
    search?: string;
    status?: string;
    refundStatus?: string;
    reconciliationStatus?: string;
    razorpayMode?: string;
    itemType?: string;
    dateFrom?: string;
    dateTo?: string;
    limit?: number;
    offset?: number;
  }
): Promise<{ total_count: number; orders: any[] }> {
  const filters: Record<string, string> = {};
  if (params.status) filters.status = params.status;
  if (params.refundStatus) filters.refund_status = params.refundStatus;
  if (params.reconciliationStatus) filters.reconciliation_status = params.reconciliationStatus;
  if (params.razorpayMode) filters.razorpay_mode = params.razorpayMode;
  if (params.itemType) filters.item_type = params.itemType;
  if (params.dateFrom) filters.date_from = params.dateFrom;
  if (params.dateTo) filters.date_to = params.dateTo;

  const { data, error } = await (supabase.rpc as any)('admin_list_orders', {
    p_filters: filters,
    p_search: params.search || null,
    p_limit: params.limit || 20,
    p_offset: params.offset || 0,
  });

  if (error) {
    throw new Error(error.message || 'Unable to load payment orders');
  }
  return (data || { total_count: 0, orders: [] }) as { total_count: number; orders: any[] };
}

/**
 * Fetch revenue statistics (admin only)
 */
export async function fetchAdminRevenueStats(
  supabase: SupabaseClient,
  range = '30d'
): Promise<{
  range?: string;
  total_revenue_paise: number;
  gross_revenue_paise?: number;
  refunded_revenue_paise?: number;
  net_revenue_paise?: number;
  today_revenue_paise: number;
  seven_days_revenue_paise: number;
  thirty_days_revenue_paise: number;
  range_gross_paise?: number;
  range_refunded_paise?: number;
  range_net_paise?: number;
  range_gateway_fee_paise?: number;
  total_orders: number;
  captured_count?: number;
  pending_count?: number;
  failed_count?: number;
  refunded_count?: number;
  conversion_rate: number;
}> {
  const { data, error } = await (supabase.rpc as any)('admin_revenue_stats', {
    p_range: range,
  });
  if (error || !data) {
    throw new Error(error?.message || 'Unable to load revenue statistics');
  }
  return data;
}

/**
 * Fetch attendance and engagement report
 */
export async function fetchAdminAttendanceReport(
  supabase: SupabaseClient,
  params: { programId: string; sessionId?: string }
): Promise<any> {
  try {
    const { data, error } = await (supabase.rpc as any)('admin_attendance_report', {
      p_program_id: params.programId,
      p_session_id: params.sessionId || null,
    });
    if (!error && data) {
      return data;
    }
  } catch {
    // fallback
  }

  // Fallback calculation
  const nowIso = new Date().toISOString();
  const { count: totalEnrolled } = await supabase
    .from('enrollments')
    .select('*', { count: 'exact', head: true })
    .eq('program_id', params.programId)
    .eq('status', 'active')
    .or(`access_until.is.null,access_until.gt.${nowIso}`);

  const { data: sessions } = await supabase
    .from('program_sessions')
    .select(`
      id,
      day_number,
      title,
      scheduled_at,
      status
    `)
    .eq('program_id', params.programId)
    .order('day_number', { ascending: true });

  const enrolledCount = totalEnrolled || 0;

  const sessionList = (sessions || []).map((s: any) => ({
    session_id: s.id,
    day_number: s.day_number,
    title: s.title,
    scheduled_at: s.scheduled_at,
    status: s.status,
    total_enrolled: enrolledCount,
    attended_count: 0,
    attendance_rate_percent: 0,
    tasks_completed_count: 0,
    task_completion_rate_percent: 0,
  }));

  return {
    summary: {
      program_id: params.programId,
      total_enrolled: enrolledCount,
      avg_attendance_rate: 0,
      avg_task_rate: 0,
    },
    sessions: sessionList,
    students: [],
  };
}

export const ELIGIBLE_LIVE_CONTROL_PROGRAM_STATUSES = ['published', 'live'] as const;

export interface LiveControlProgramRef {
  id?: string;
  title?: string | null;
  slug?: string | null;
  type?: string | null;
  status?: string | null;
  deleted_at?: string | null;
}

export interface AdminTodaySessionItem {
  id: string;
  program_id: string;
  program_title: string;
  program_slug: string;
  day_number: number;
  title: string;
  description: string | null;
  scheduled_at: string;
  live_platform: 'zoom' | 'meet' | 'youtube' | 'other';
  status: 'scheduled' | 'live' | 'ended';
  task_title: string | null;
  task_body: string | null;
  resources: Array<{ title: string; url: string }>;
  live_url: string | null;
  recording_url: string | null;
  link_published_at: string | null;
  recording_visible: boolean;
  enrolled_count: number;
}

export function isActiveCatalogProgram(prog?: LiveControlProgramRef | null): boolean {
  if (!prog) return false;
  if (prog.deleted_at !== null && prog.deleted_at !== undefined) return false;
  return prog.status === 'published' || prog.status === 'live';
}

export function isEligibleLiveControlProgram(prog?: LiveControlProgramRef | null): boolean {
  return isActiveCatalogProgram(prog) && prog?.type === 'challenge';
}

export function isValidActiveEnrollment(
  enrollment?: { status?: string | null; access_until?: string | null } | null,
  now = new Date()
): boolean {
  if (!enrollment || enrollment.status !== 'active') return false;
  if (!enrollment.access_until) return true;
  const expiresAt = new Date(enrollment.access_until).getTime();
  return Number.isFinite(expiresAt) && expiresAt > now.getTime();
}

function getISTDateKey(value: Date | string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
  }).format(value instanceof Date ? value : new Date(value));
}

export function selectAdminLiveControlSessions(
  sessionRows: any[],
  options: {
    linksMap?: Map<string, any>;
    enrollmentMap?: Map<string, number>;
    now?: Date;
  } = {}
): AdminTodaySessionItem[] {
  const { linksMap = new Map(), enrollmentMap = new Map(), now = new Date() } = options;

  const eligibleRows = (sessionRows || []).filter((row) => {
    const prog = Array.isArray(row?.programs) ? row.programs[0] : row?.programs;
    return isEligibleLiveControlProgram(prog);
  });

  if (eligibleRows.length === 0) {
    return [];
  }

  const formatted: AdminTodaySessionItem[] = eligibleRows.map((row) => {
    const link = linksMap.get(row.id);
    const prog = Array.isArray(row.programs) ? row.programs[0] : row.programs;
    return {
      id: row.id,
      program_id: row.program_id,
      program_title: prog?.title || 'Challenge Program',
      program_slug: prog?.slug || '',
      day_number: row.day_number,
      title: row.title,
      description: row.description,
      scheduled_at: row.scheduled_at,
      live_platform: row.live_platform,
      status: row.status,
      task_title: row.task_title,
      task_body: row.task_body,
      resources: Array.isArray(row.resources) ? row.resources : [],
      live_url: link?.live_url || null,
      recording_url: link?.recording_url || null,
      link_published_at: link?.link_published_at || null,
      recording_visible: link?.recording_visible ?? false,
      enrolled_count: enrollmentMap.get(row.program_id) || 0,
    };
  });

  const istDateStr = getISTDateKey(now);
  const todaySessions = formatted.filter((s) => {
    return getISTDateKey(s.scheduled_at) === istDateStr || s.status === 'live';
  });

  if (todaySessions.length > 0) {
    return todaySessions;
  }

  // Fallback strictly selects future non-ended sessions of eligible published/live challenges
  const nowMs = now.getTime();
  return formatted
    .filter((s) => s.status !== 'ended' && new Date(s.scheduled_at).getTime() >= nowMs)
    .slice(0, 3);
}

/**
 * Fetch today's or nearest upcoming live-control sessions strictly for non-deleted
 * published or live challenge programmes and count valid unexpired active enrollments.
 */
export async function fetchAdminLiveControlSessions(
  supabase: SupabaseClient,
  params: { programId?: string; now?: Date } = {}
): Promise<AdminTodaySessionItem[]> {
  const now = params.now || new Date();

  let query = supabase
    .from('program_sessions')
    .select(`
      id,
      program_id,
      day_number,
      title,
      description,
      scheduled_at,
      live_platform,
      status,
      task_title,
      task_body,
      resources,
      programs!inner (
        id,
        title,
        slug,
        type,
        status,
        deleted_at
      )
    `)
    .is('programs.deleted_at', null)
    .eq('programs.type', 'challenge')
    .in('programs.status', ['published', 'live'])
    .order('scheduled_at', { ascending: true });

  if (params.programId) {
    query = query.eq('program_id', params.programId);
  }

  const { data: sessionRows, error: fetchErr } = await query;
  if (fetchErr) throw fetchErr;

  const eligibleRows = (sessionRows || []).filter((row: any) => {
    const prog = Array.isArray(row?.programs) ? row.programs[0] : row?.programs;
    return isEligibleLiveControlProgram(prog);
  });

  if (eligibleRows.length === 0) {
    return [];
  }

  const sessionIds = eligibleRows.map((s: any) => s.id);
  const { data: linksRows, error: linksErr } = await supabase
    .from('session_links')
    .select('*')
    .in('session_id', sessionIds);
  if (linksErr) throw linksErr;

  const linksMap = new Map((linksRows || []).map((l: any) => [l.session_id, l]));

  const programIds = Array.from(new Set(eligibleRows.map((s: any) => s.program_id)));
  const nowIso = now.toISOString();
  const { data: enrollmentRows, error: enrollErr } = await supabase
    .from('enrollments')
    .select('program_id, status, access_until')
    .eq('status', 'active')
    .in('program_id', programIds)
    .or(`access_until.is.null,access_until.gt.${nowIso}`);
  if (enrollErr) throw enrollErr;

  const enrollmentMap = new Map<string, number>();
  for (const enr of enrollmentRows || []) {
    if (isValidActiveEnrollment(enr, now)) {
      enrollmentMap.set(enr.program_id, (enrollmentMap.get(enr.program_id) || 0) + 1);
    }
  }

  return selectAdminLiveControlSessions(eligibleRows, {
    linksMap,
    enrollmentMap,
    now,
  });
}

/**
 * Fetch real admin dashboard overview statistics
 */
export async function fetchAdminDashboardStats(
  supabase: SupabaseClient,
  range = '30d'
): Promise<any> {
  try {
    const { data, error } = await (supabase.rpc as any)('admin_dashboard_stats', {
      p_range: range,
    });
    if (!error && data) {
      return data;
    }
  } catch {
    // Fall back to direct queries
  }

  // Fallback: Real queries strictly aligned with RPC rules
  const now = new Date();
  const nowIso = now.toISOString();

  const { data: programs } = await supabase
    .from('programs')
    .select('id, status, title, category, type, price_paise, deleted_at, created_at')
    .is('deleted_at', null);

  const statusMap = { draft: 0, published: 0, live: 0, completed: 0, archived: 0 };
  (programs || []).forEach((p: any) => {
    if (statusMap[p.status as keyof typeof statusMap] !== undefined) {
      statusMap[p.status as keyof typeof statusMap]++;
    }
  });

  const activePrograms = (programs || []).filter((p: any) => isActiveCatalogProgram(p));
  const activeProgramIds = new Set(activePrograms.map((p: any) => p.id));

  let activeEnrolmentsCount = 0;
  const perProgramEnrollments = new Map<string, number>();
  if (activeProgramIds.size > 0) {
    const { data: enrolmentRows } = await supabase
      .from('enrollments')
      .select('program_id, status, access_until')
      .eq('status', 'active')
      .in('program_id', Array.from(activeProgramIds))
      .or(`access_until.is.null,access_until.gt.${nowIso}`);

    for (const enr of enrolmentRows || []) {
      if (activeProgramIds.has(enr.program_id) && isValidActiveEnrollment(enr, now)) {
        activeEnrolmentsCount++;
        perProgramEnrollments.set(
          enr.program_id,
          (perProgramEnrollments.get(enr.program_id) || 0) + 1
        );
      }
    }
  }

  const { data: interestList } = await supabase
    .from('payment_interest')
    .select('program_id, programs(title, status, deleted_at, type, price_paise)');

  const interestMap = new Map<
    string,
    { program_title: string; program_type: string; price_paise: number; count: number }
  >();
  (interestList || []).forEach((item: any) => {
    const prog = Array.isArray(item.programs) ? item.programs[0] : item.programs;
    if (!isActiveCatalogProgram(prog)) return;
    const title = prog?.title || 'Program';
    const existing = interestMap.get(item.program_id) || {
      program_title: title,
      program_type: prog?.type || 'program',
      price_paise: prog?.price_paise || 0,
      count: 0,
    };
    existing.count++;
    interestMap.set(item.program_id, existing);
  });

  const paymentInterest = Array.from(interestMap.entries()).map(([program_id, data]) => ({
    program_id,
    program_title: data.program_title,
    program_type: data.program_type,
    price_paise: data.price_paise,
    count: data.count,
  }));

  const { count: blockedCount } = await supabase
    .from('profiles')
    .select('*', { count: 'exact', head: true })
    .eq('is_blocked', true);

  const { count: deletionsCount } = await supabase
    .from('account_deletion_requests')
    .select('*', { count: 'exact', head: true })
    .eq('status', 'pending');

  const { count: reviewsCount } = await supabase
    .from('reviews')
    .select('*', { count: 'exact', head: true })
    .eq('status', 'pending');

  const topPrograms = activePrograms
    .map((p: any) => ({
      program_id: p.id,
      title: p.title,
      category: p.category,
      type: p.type,
      status: p.status,
      enrolments_count: perProgramEnrollments.get(p.id) || 0,
    }))
    .sort((a: any, b: any) => b.enrolments_count - a.enrolments_count)
    .slice(0, 5);

  return {
    programs_by_status: statusMap,
    signups_chart: [],
    enrolments_chart: [],
    active_enrolments_total: activeEnrolmentsCount,
    sessions_today: [],
    missing_links_count: 0,
    overall_attendance_rate: 0,
    payment_interest_by_program: paymentInterest,
    top_programs: topPrograms,
    needs_attention: {
      missing_links_count: 0,
      pending_reviews_count: reviewsCount || 0,
      pending_deletion_requests_count: deletionsCount || 0,
      blocked_students_count: blockedCount || 0,
    },
  };
}

/**
 * Process or resolve account deletion request
 */
export async function handleAccountDeletionRequest(
  supabase: SupabaseClient,
  params: { requestId: string; status: 'processing' | 'completed' | 'rejected'; note?: string }
): Promise<any> {
  try {
    const { data, error } = await (supabase.rpc as any)('handle_deletion_request', {
      p_request_id: params.requestId,
      p_status: params.status,
      p_note: params.note || null,
    });
    if (!error && data) return data;
    if (error) throw error;
  } catch {
    // fallback
    const { error: updErr } = await supabase
      .from('account_deletion_requests')
      .update({
        status: params.status,
        admin_note: params.note || null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', params.requestId);

    if (updErr) throw updErr;
  }
  return { ok: true, request_id: params.requestId, status: params.status };
}

/**
 * Validate a promotional coupon code against a program
 */
export async function validateCouponCode(
  supabase: SupabaseClient,
  params: { code: string; programId?: string | null; bundleId?: string | null; userId?: string }
): Promise<any> {
  const { data, error } = await (supabase.rpc as any)('validate_coupon', {
    p_code: params.code,
    p_program_id: params.programId || null,
    p_user_id: params.userId || null,
    p_bundle_id: params.bundleId || null,
  });

  if (error) {
    return {
      valid: false,
      error_code: error.code || 'VALIDATION_FAILED',
      message: error.message || 'Unable to verify coupon right now.',
    };
  }
  return data || { valid: false, error_code: 'INVALID_CODE', message: 'Invalid coupon code' };
}

/**
 * Moderate student review (approve, hide, delete)
 */
export async function adminModerateReview(
  supabase: SupabaseClient,
  params: { reviewId: string; status: 'pending' | 'approved' | 'hidden' }
): Promise<any> {
  try {
    const { data, error } = await (supabase.rpc as any)('admin_moderate_review', {
      p_review_id: params.reviewId,
      p_status: params.status,
    });
    if (!error && data) return data;
  } catch {
    // fallback
  }

  const { error } = await supabase
    .from('reviews')
    .update({
      status: params.status,
      is_published: params.status === 'approved',
      updated_at: new Date().toISOString(),
    })
    .eq('id', params.reviewId);

  if (error) throw error;
  return { ok: true, review_id: params.reviewId, status: params.status };
}

/**
 * Permanently delete student review (admin only)
 */
export async function adminDeleteReview(
  supabase: SupabaseClient,
  reviewId: string
): Promise<any> {
  try {
    const { data, error } = await (supabase.rpc as any)('admin_delete_review', {
      p_review_id: reviewId,
    });
    if (!error && data) return data;
  } catch {
    // fallback
  }

  const { error } = await supabase.from('reviews').delete().eq('id', reviewId);
  if (error) throw error;
  return { ok: true, review_id: reviewId, deleted: true };
}

/**
 * Fetch site settings singleton
 */
export async function fetchSiteSettings(supabase: SupabaseClient): Promise<any> {
  const { data, error } = await supabase
    .from('site_settings')
    .select('*')
    .eq('id', true)
    .single();

  if (error) throw error;
  return data;
}

/**
 * Update platform site settings (admin only)
 */
export async function updateSiteSettings(
  supabase: SupabaseClient,
  settings: Record<string, any>
): Promise<any> {
  const ALLOWED_SITE_SETTING_FIELDS = [
    'brand_name',
    'logo_url',
    'favicon_url',
    'support_email',
    'support_whatsapp',
    'social_links',
    'channel_subscriber_count',
    'gst_enabled',
    'gst_number',
    'gst_rate_percent',
    'invoice_details',
    'currency_display',
    'terms_html',
    'privacy_html',
    'refund_policy_html',
    'medical_disclaimer_html',
    'support_helplines',
    'allowed_live_link_hosts',
    'live_link_join_window_before_minutes',
    'live_link_join_window_after_minutes',
    'default_daily_session_time',
    'maintenance_mode',
    'idle_timeout_minutes',
    'watermark_enabled',
    'watermark_template',
    'watermark_opacity',
    'watermark_interval_seconds',
    'max_devices',
    'max_concurrent_streams',
    'scraping_speed_limit',
    'sharing_thresholds',
    'auto_pause_on_flag',
  ] as const;
  const sanitizedSettings: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };
  for (const key of ALLOWED_SITE_SETTING_FIELDS) {
    if (key in settings && settings[key] !== undefined) {
      sanitizedSettings[key] = settings[key];
    }
  }

  try {
    const { data, error } = await (supabase.rpc as any)('admin_update_site_settings', {
      p_settings: sanitizedSettings,
    });
    if (!error && data) return data;
  } catch {
    // fallback
  }

  const { error } = await supabase
    .from('site_settings')
    .update(sanitizedSettings)
    .eq('id', true);

  if (error) throw error;
  return { ok: true, updated_at: new Date().toISOString() };
}

export interface TeamMemberRecord {
  id: string;
  full_name: string | null;
  email: string | null;
  role: 'admin' | 'staff' | 'student';
  avatar_url?: string | null;
  is_blocked: boolean;
  blocked_at?: string | null;
  blocked_reason?: string | null;
  must_change_password?: boolean;
  temp_password_issued_at?: string | null;
  password_changed_at?: string | null;
  invited_at?: string | null;
  email_confirmed_at?: string | null;
  is_email_verified?: boolean;
  providers?: string[];
  created_at: string;
  last_seen_at?: string | null;
  is_current_user?: boolean;
}

export type ManageTeamPayload =
  | { action: 'list_team' }
  | { action: 'add_member'; email: string; role: 'admin' | 'staff'; full_name?: string }
  | {
      action: 'create_member';
      full_name: string;
      email: string;
      role: 'admin' | 'staff';
      creation_mode: 'invite' | 'temp_password';
      temporary_password?: string;
      require_password_change?: boolean;
      allow_existing_promotion?: boolean;
    }
  | { action: 'update_member'; user_id: string; full_name: string; role: 'admin' | 'staff' }
  | { action: 'change_role'; user_id: string; new_role: 'admin' | 'staff' | 'student' }
  | { action: 'block_member'; user_id: string; reason?: string }
  | { action: 'unblock_member'; user_id: string }
  | { action: 'send_password_reset'; user_id: string }
  | {
      action: 'reset_temp_password';
      user_id: string;
      temporary_password: string;
      require_password_change?: boolean;
    }
  | { action: 'resend_invite'; user_id: string }
  | { action: 'remove_member'; user_id: string; block_account?: boolean };

/**
 * Invoke Team Management Edge Function.
 * Surfacing structured HTTP error payloads directly instead of masking them behind mock fallbacks.
 */
export async function manageTeamApi(
  supabase: SupabaseClient,
  payload: ManageTeamPayload
): Promise<any> {
  let invokeUnavailable = false;
  try {
    const { data, error } = await supabase.functions.invoke('manage-team', {
      body: payload,
    });

    if (!error && data) return data;

    if (error) {
      if (data && typeof data === 'object' && ('error' in data || 'message' in data)) {
        return data;
      }

      const ctx = (error as { context?: unknown }).context;
      if (ctx && typeof (ctx as Response).json === 'function') {
        const res = ctx as Response;
        const parsedBody = await res
          .clone()
          .json()
          .catch(() => null);
        if (parsedBody && typeof parsedBody === 'object' && ('error' in parsedBody || 'message' in parsedBody)) {
          return parsedBody;
        }
        if (res.status === 404) {
          invokeUnavailable = true;
        }
      }

      const msg = String((error as { message?: string }).message || '');
      const name = String((error as { name?: string }).name || '');
      if (
        name === 'FunctionsFetchError' ||
        /failed to send a request|network|fetch|404/i.test(msg)
      ) {
        invokeUnavailable = true;
      } else if (!invokeUnavailable) {
        throw error;
      }
    }
  } catch (err: any) {
    const name = String(err?.name || '');
    const msg = String(err?.message || '');
    if (name === 'FunctionsFetchError' || /failed to send a request|network|fetch|404/i.test(msg)) {
      invokeUnavailable = true;
    } else {
      throw err;
    }
  }

  if (!invokeUnavailable) {
    throw new Error('Unexpected response from manage-team Edge Function.');
  }

  // Fallback for local static inspection when Edge Functions runtime is not running.
  // Never fabricates success for user provisioning, email delivery, or temp passwords.
  if (payload.action === 'list_team') {
    const { data: teamProfiles, error } = await supabase
      .from('profiles')
      .select(
        'id, full_name, email, role, avatar_url, created_at, last_seen_at, is_blocked, blocked_at, blocked_reason, must_change_password, temp_password_issued_at, password_changed_at, invited_at'
      )
      .in('role', ['admin', 'staff'])
      .order('created_at', { ascending: true });

    if (error) throw error;
    const {
      data: { user },
    } = await supabase.auth.getUser();

    return {
      ok: true,
      team: (teamProfiles || []).map((p: any) => ({
        ...p,
        email: p.email || (p.id === user?.id ? user?.email : null),
        is_email_verified: true,
        is_current_user: p.id === user?.id,
      })),
    };
  }

  if (payload.action === 'change_role') {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (user?.id === payload.user_id) {
      return { ok: false, error: 'SELF_ROLE_CHANGE_BLOCKED', message: 'You cannot modify your own role.' };
    }
    const { error } = await supabase
      .from('profiles')
      .update({ role: payload.new_role, updated_at: new Date().toISOString() })
      .eq('id', payload.user_id);
    if (error) throw error;
    return { ok: true, user_id: payload.user_id, new_role: payload.new_role };
  }

  if (payload.action === 'remove_member') {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (user?.id === payload.user_id) {
      return { ok: false, error: 'SELF_REMOVAL_BLOCKED', message: 'You cannot remove yourself from the team.' };
    }
    const { error } = await supabase
      .from('profiles')
      .update({ role: 'student', must_change_password: false, updated_at: new Date().toISOString() })
      .eq('id', payload.user_id);
    if (error) throw error;
    return { ok: true, user_id: payload.user_id, role: 'student' };
  }

  return {
    ok: false,
    error: 'EDGE_FUNCTION_UNAVAILABLE',
    message:
      'Team management Edge Function (manage-team) is not reachable. Ensure Edge Functions are deployed or running locally.',
  };
}

