import { describe, it, expect, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  escapeCsvCell,
  generateCsv,
  calculateCouponDiscount,
  CouponFormSchema,
  BlockStudentSchema,
  AddTeamMemberSchema,
  ChangeTeamRoleSchema,
  ROLE_PERMISSIONS,
  isActiveCatalogProgram,
  isEligibleLiveControlProgram,
  isValidActiveEnrollment,
  selectAdminLiveControlSessions,
  fetchAdminLiveControlSessions,
  fetchAdminDashboardStats,
} from '../index';

describe('Admin Business & Security Unit Tests (Step 9)', () => {
  // =========================================================================
  // 1. CSV Formula Injection Protection Tests (CWE-1236)
  // =========================================================================
  describe('CSV Formula Injection Escaping', () => {
    it('prefixes formula trigger characters with a single quote', () => {
      expect(escapeCsvCell('=1+1')).toBe("'=1+1");
      expect(escapeCsvCell('+SUM(A1:A10)')).toBe("'+SUM(A1:A10)");
      expect(escapeCsvCell('-20')).toBe("'-20");
      expect(escapeCsvCell('@cmd|/c')).toBe("'@cmd|/c");
      expect(escapeCsvCell('\tmalicious')).toBe("'\tmalicious");
    });

    it('handles standard RFC 4180 commas, quotes, and newlines', () => {
      expect(escapeCsvCell('Hello, World')).toBe('"Hello, World"');
      expect(escapeCsvCell('He said "Hello"')).toBe('"He said ""Hello"""');
      expect(escapeCsvCell('Line 1\nLine 2')).toBe('"Line 1\nLine 2"');
    });

    it('safely processes normal non-malicious values', () => {
      expect(escapeCsvCell('Naman Sharma')).toBe('Naman Sharma');
      expect(escapeCsvCell(12345)).toBe('12345');
      expect(escapeCsvCell(true)).toBe('true');
      expect(escapeCsvCell(null)).toBe('');
      expect(escapeCsvCell(undefined)).toBe('');
    });

    it('generates well-formed CSV rows with injection immunity', () => {
      const headers = ['Name', 'Email', 'Formula Attack'];
      const rows = [
        ['John Doe', 'john@example.com', '=cmd|calc.exe'],
        ['Jane Smith', 'jane@example.com', '+123456'],
      ];

      const csv = generateCsv(headers, rows);
      expect(csv).toContain("Name,Email,Formula Attack\r\n");
      expect(csv).toContain("John Doe,john@example.com,'=cmd|calc.exe\r\n");
      expect(csv).toContain("Jane Smith,jane@example.com,'+123456");
    });
  });

  // =========================================================================
  // 2. Paise and Percent Coupon Calculations
  // =========================================================================
  describe('Coupon Discount Engine Calculations', () => {
    it('correctly calculates percentage discounts in integer paise', () => {
      // ₹1,000 (100,000 paise) with 20% discount = ₹200 (20,000 paise)
      const res20 = calculateCouponDiscount({ discount_type: 'percent', value: 20 }, 100000);
      expect(res20.discountPaise).toBe(20000);
      expect(res20.finalPricePaise).toBe(80000);

      // 100% discount reduces price to 0
      const res100 = calculateCouponDiscount({ discount_type: 'percent', value: 100 }, 100000);
      expect(res100.discountPaise).toBe(100000);
      expect(res100.finalPricePaise).toBe(0);
    });

    it('correctly calculates flat rupee discounts in integer paise', () => {
      // ₹2,999 (299,900 paise) with ₹500 flat discount (50,000 paise)
      const resFlat = calculateCouponDiscount({ discount_type: 'flat', value: 50000 }, 299900);
      expect(resFlat.discountPaise).toBe(50000);
      expect(resFlat.finalPricePaise).toBe(249900);
    });

    it('caps flat discount at original program price (never negative)', () => {
      // ₹500 (50,000 paise) with ₹1,000 flat discount (100,000 paise)
      const resOver = calculateCouponDiscount({ discount_type: 'flat', value: 100000 }, 50000);
      expect(resOver.discountPaise).toBe(50000);
      expect(resOver.finalPricePaise).toBe(0);
    });

    it('handles zero or negative program prices gracefully', () => {
      const resZero = calculateCouponDiscount({ discount_type: 'percent', value: 50 }, 0);
      expect(resZero.discountPaise).toBe(0);
      expect(resZero.finalPricePaise).toBe(0);
    });
  });

  // =========================================================================
  // 3. Coupon Form Zod Validation
  // =========================================================================
  describe('Coupon Form Zod Schema', () => {
    it('normalizes coupon code to uppercase and validates alphanumeric characters', () => {
      const parsed = CouponFormSchema.parse({
        code: 'mindset-2026',
        discount_type: 'percent',
        value: 25,
        valid_from: '2026-11-01T00:00:00Z',
        valid_until: '2026-12-01T00:00:00Z',
      });
      expect(parsed.code).toBe('MINDSET-2026');
      expect(parsed.value).toBe(25);
    });

    it('rejects percentage discount greater than 100%', () => {
      const result = CouponFormSchema.safeParse({
        code: 'OVER100',
        discount_type: 'percent',
        value: 120,
        valid_from: '2026-11-01T00:00:00Z',
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues[0].message).toContain('between 1% and 100%');
      }
    });

    it('rejects expiry date earlier than start date', () => {
      const result = CouponFormSchema.safeParse({
        code: 'DATEFAIL',
        discount_type: 'percent',
        value: 10,
        valid_from: '2026-12-01T00:00:00Z',
        valid_until: '2026-11-01T00:00:00Z',
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues[0].message).toContain('on or after the start date');
      }
    });
  });

  // =========================================================================
  // 4. Student Account Moderation & Block Schema
  // =========================================================================
  describe('Student Account Block Schema', () => {
    it('requires a clear reason when blocking an account', () => {
      const failResult = BlockStudentSchema.safeParse({
        user_id: '00000000-0000-0000-0000-000000000001',
        is_blocked: true,
        reason: '',
      });
      expect(failResult.success).toBe(false);

      const passResult = BlockStudentSchema.safeParse({
        user_id: '00000000-0000-0000-0000-000000000001',
        is_blocked: true,
        reason: 'Payment chargeback dispute investigation',
      });
      expect(passResult.success).toBe(true);
    });

    it('permits unblocking without requiring a new reason', () => {
      const unblockResult = BlockStudentSchema.safeParse({
        user_id: '00000000-0000-0000-0000-000000000001',
        is_blocked: false,
      });
      expect(unblockResult.success).toBe(true);
    });
  });

  // =========================================================================
  // 5. Team RBAC & Safety Rules Verification
  // =========================================================================
  describe('Team Management Safety Rules', () => {
    it('validates team addition payloads', () => {
      const valid = AddTeamMemberSchema.parse({
        email: 'STAFF@ABRAINOCONSCIOUS.COM',
        role: 'staff',
      });
      expect(valid.email).toBe('staff@abrainoconscious.com');
      expect(valid.role).toBe('staff');

      const changeRole = ChangeTeamRoleSchema.parse({
        user_id: '00000000-0000-0000-0000-000000000001',
        new_role: 'admin',
      });
      expect(changeRole.new_role).toBe('admin');
    });

    it('enforces RBAC separation matrix for Staff vs Admin', () => {
      const paymentsPerm = ROLE_PERMISSIONS.find((p) => p.feature === 'Orders, Revenue & Invoices');
      expect(paymentsPerm?.admin).toBe(true);
      expect(paymentsPerm?.staff).toBe(false);

      const couponsPerm = ROLE_PERMISSIONS.find((p) => p.feature === 'Discount Coupons Engine');
      expect(couponsPerm?.admin).toBe(true);
      expect(couponsPerm?.staff).toBe(false);

      const teamPerm = ROLE_PERMISSIONS.find((p) => p.feature === 'Team & RBAC Management');
      expect(teamPerm?.admin).toBe(true);
      expect(teamPerm?.staff).toBe(false);

      const sessionsPerm = ROLE_PERMISSIONS.find((p) => p.feature === 'Live Sessions & Recordings');
      expect(sessionsPerm?.admin).toBe(true);
      expect(sessionsPerm?.staff).toBe(true);
    });
  });

  // =========================================================================
  // 6. Admin Dashboard Live-Control & Counter Filtering Regression Tests
  // =========================================================================
  describe('Admin Dashboard Active Programme & Enrollment Filtering', () => {
    const FIXED_NOW = new Date('2026-12-16T06:00:00.000Z'); // 11:30 IST
    const TODAY_IST_SESSION = '2026-12-16T07:00:00.000Z'; // 12:30 IST (same IST day)
    const FUTURE_SESSION = '2026-12-18T01:30:00.000Z';
    const PAST_ENDED_SESSION = '2026-12-10T01:30:00.000Z';

    it('restricts live-control eligibility strictly to non-deleted published/live challenges and unexpired active enrollments', () => {
      expect(
        isEligibleLiveControlProgram({ type: 'challenge', status: 'published', deleted_at: null })
      ).toBe(true);
      expect(
        isEligibleLiveControlProgram({ type: 'challenge', status: 'live', deleted_at: null })
      ).toBe(true);

      for (const ineligible of [
        { type: 'challenge', status: 'archived', deleted_at: null },
        { type: 'challenge', status: 'draft', deleted_at: null },
        { type: 'challenge', status: 'completed', deleted_at: null },
        { type: 'challenge', status: 'published', deleted_at: '2026-12-15T00:00:00Z' },
        { type: 'course', status: 'live', deleted_at: null },
        null,
      ]) {
        expect(isEligibleLiveControlProgram(ineligible)).toBe(false);
      }

      expect(isActiveCatalogProgram({ status: 'published', deleted_at: null })).toBe(true);
      expect(isActiveCatalogProgram({ status: 'archived', deleted_at: null })).toBe(false);
      expect(isActiveCatalogProgram({ status: 'published', deleted_at: '2026-12-15T00:00:00Z' })).toBe(false);

      expect(isValidActiveEnrollment({ status: 'active', access_until: null }, FIXED_NOW)).toBe(true);
      expect(
        isValidActiveEnrollment({ status: 'active', access_until: '2026-12-20T00:00:00Z' }, FIXED_NOW)
      ).toBe(true);
      expect(
        isValidActiveEnrollment({ status: 'active', access_until: '2026-12-15T00:00:00Z' }, FIXED_NOW)
      ).toBe(false);
      expect(isValidActiveEnrollment({ status: 'refunded', access_until: null }, FIXED_NOW)).toBe(false);
      expect(isValidActiveEnrollment({ status: 'revoked', access_until: null }, FIXED_NOW)).toBe(false);
    });

    it('excludes archived, deleted, draft, completed, and course sessions while returning empty list for an empty catalogue', () => {
      const onlyArchivedAndDeletedRows = [
        {
          id: 's-arch',
          program_id: 'p-arch',
          day_number: 1,
          title: 'Archived Challenge Session',
          description: null,
          scheduled_at: TODAY_IST_SESSION,
          live_platform: 'zoom',
          status: 'scheduled',
          task_title: null,
          task_body: null,
          resources: [],
          programs: { id: 'p-arch', title: 'Archived', slug: 'arch', type: 'challenge', status: 'archived', deleted_at: null },
        },
        {
          id: 's-del',
          program_id: 'p-del',
          day_number: 1,
          title: 'Soft-Deleted Session',
          description: null,
          scheduled_at: TODAY_IST_SESSION,
          live_platform: 'zoom',
          status: 'live',
          task_title: null,
          task_body: null,
          resources: [],
          programs: { id: 'p-del', title: 'Deleted', slug: 'del', type: 'challenge', status: 'live', deleted_at: '2026-12-15T10:00:00Z' },
        },
        {
          id: 's-draft',
          program_id: 'p-draft',
          day_number: 1,
          title: 'Draft Upcoming Session',
          description: null,
          scheduled_at: FUTURE_SESSION,
          live_platform: 'zoom',
          status: 'scheduled',
          task_title: null,
          task_body: null,
          resources: [],
          programs: { id: 'p-draft', title: 'Draft', slug: 'draft', type: 'challenge', status: 'draft', deleted_at: null },
        },
        {
          id: 's-comp',
          program_id: 'p-comp',
          day_number: 21,
          title: 'Completed Cohort Session',
          description: null,
          scheduled_at: FUTURE_SESSION,
          live_platform: 'zoom',
          status: 'scheduled',
          task_title: null,
          task_body: null,
          resources: [],
          programs: { id: 'p-comp', title: 'Completed', slug: 'comp', type: 'challenge', status: 'completed', deleted_at: null },
        },
        {
          id: 's-course',
          program_id: 'p-course',
          day_number: 1,
          title: 'Course Live Event',
          description: null,
          scheduled_at: TODAY_IST_SESSION,
          live_platform: 'zoom',
          status: 'scheduled',
          task_title: null,
          task_body: null,
          resources: [],
          programs: { id: 'p-course', title: 'Course', slug: 'course', type: 'course', status: 'published', deleted_at: null },
        },
      ];

      // Even if archived/deleted/draft/completed/course rows are returned by a mock/query, output is []
      expect(selectAdminLiveControlSessions(onlyArchivedAndDeletedRows, { now: FIXED_NOW })).toEqual([]);
      // Completely empty catalogue returns []
      expect(selectAdminLiveControlSessions([], { now: FIXED_NOW })).toEqual([]);

      // Adds an eligible live challenge with past ended + future upcoming sessions: only future upcoming shows
      const withEligibleFuture = [
        ...onlyArchivedAndDeletedRows,
        {
          id: 's-past-ended',
          program_id: 'p-live',
          day_number: 1,
          title: 'Past Ended Day 1',
          description: null,
          scheduled_at: PAST_ENDED_SESSION,
          live_platform: 'zoom',
          status: 'ended',
          task_title: null,
          task_body: null,
          resources: [],
          programs: { id: 'p-live', title: 'Active 21-Day Challenge', slug: 'active-21', type: 'challenge', status: 'live', deleted_at: null },
        },
        {
          id: 's-future-live',
          program_id: 'p-live',
          day_number: 2,
          title: 'Day 2 Upcoming Live Control',
          description: null,
          scheduled_at: FUTURE_SESSION,
          live_platform: 'zoom',
          status: 'scheduled',
          task_title: null,
          task_body: null,
          resources: [],
          programs: { id: 'p-live', title: 'Active 21-Day Challenge', slug: 'active-21', type: 'challenge', status: 'live', deleted_at: null },
        },
      ];
      const enrollmentMap = new Map([['p-live', 14]]);
      const picked = selectAdminLiveControlSessions(withEligibleFuture, { enrollmentMap, now: FIXED_NOW });
      expect(picked.map((s) => s.id)).toEqual(['s-future-live']);
      expect(picked[0].enrolled_count).toBe(14);
    });

    it('applies PostgREST deleted_at and published/live filters and short-circuits empty catalogues without extra queries', async () => {
      const recordedOps: Array<{ table: string; op: string; args: unknown[] }> = [];

      const createBuilder = (table: string, resolvedData: unknown[]) => {
        const builder: Record<string, any> = {};
        const chain = (op: string) => (...args: unknown[]) => {
          recordedOps.push({ table, op, args });
          return builder;
        };
        for (const op of ['select', 'is', 'eq', 'in', 'or', 'order']) {
          builder[op] = chain(op);
        }
        builder.then = (resolve: (val: unknown) => unknown) =>
          resolve({ data: resolvedData, count: resolvedData.length, error: null });
        return builder;
      };

      const emptyClient = {
        from: vi.fn((table: string) => createBuilder(table, [])),
      } as unknown as SupabaseClient;

      const emptyRes = await fetchAdminLiveControlSessions(emptyClient, { now: FIXED_NOW });
      expect(emptyRes).toEqual([]);
      expect(recordedOps.some((o) => o.table === 'program_sessions' && o.op === 'is' && o.args[0] === 'programs.deleted_at')).toBe(true);
      expect(
        recordedOps.some(
          (o) =>
            o.table === 'program_sessions' &&
            o.op === 'in' &&
            o.args[0] === 'programs.status' &&
            Array.isArray(o.args[1]) &&
            (o.args[1] as string[]).join(',') === 'published,live'
        )
      ).toBe(true);
      expect(recordedOps.some((o) => o.table === 'session_links')).toBe(false);
      expect(recordedOps.some((o) => o.table === 'enrollments')).toBe(false);

      // Now test valid unexpired enrollment counting vs expired row
      const dataByTable: Record<string, unknown[]> = {
        program_sessions: [
          {
            id: 's-1',
            program_id: 'p-1',
            day_number: 1,
            title: 'Live Morning Session',
            description: null,
            scheduled_at: TODAY_IST_SESSION,
            live_platform: 'zoom',
            status: 'scheduled',
            task_title: null,
            task_body: null,
            resources: [],
            programs: { id: 'p-1', title: 'Morning Clarity Challenge', slug: 'morning-clarity', type: 'challenge', status: 'published', deleted_at: null },
          },
          {
            id: 's-arch-leak',
            program_id: 'p-arch',
            day_number: 1,
            title: 'Old Archived Session',
            description: null,
            scheduled_at: TODAY_IST_SESSION,
            live_platform: 'zoom',
            status: 'scheduled',
            task_title: null,
            task_body: null,
            resources: [],
            programs: { id: 'p-arch', title: 'Archived Cohort', slug: 'arch', type: 'challenge', status: 'archived', deleted_at: null },
          },
        ],
        session_links: [{ session_id: 's-1', live_url: 'https://zoom.us/j/111', recording_url: null, link_published_at: null, recording_visible: false }],
        enrollments: [
          { program_id: 'p-1', status: 'active', access_until: null },
          { program_id: 'p-1', status: 'active', access_until: '2026-12-20T00:00:00Z' },
          { program_id: 'p-1', status: 'active', access_until: '2026-12-10T00:00:00Z' }, // expired
        ],
      };
      const liveClient = {
        from: vi.fn((table: string) => createBuilder(table, dataByTable[table] || [])),
      } as unknown as SupabaseClient;

      const liveSessions = await fetchAdminLiveControlSessions(liveClient, { now: FIXED_NOW });
      expect(liveSessions).toHaveLength(1);
      expect(liveSessions[0].id).toBe('s-1');
      expect(liveSessions[0].enrolled_count).toBe(2);
    });

    it('excludes archived programmes and counts zero active enrollments on empty/archived catalogue in fetchAdminDashboardStats fallback', async () => {
      const mkFallbackClient = (
        programs: unknown[],
        enrollments: unknown[],
        interest: unknown[]
      ) =>
        ({
          rpc: vi.fn().mockRejectedValue(new Error('RPC unavailable')),
          from: vi.fn((table: string) => {
            const rows =
              table === 'programs'
                ? programs
                : table === 'enrollments'
                  ? enrollments
                  : table === 'payment_interest'
                    ? interest
                    : [];
            const builder: Record<string, any> = {};
            for (const op of ['select', 'is', 'eq', 'in', 'or']) {
              builder[op] = () => builder;
            }
            builder.then = (resolve: (val: unknown) => unknown) =>
              resolve({ data: rows, count: 0, error: null });
            return builder;
          }),
        }) as unknown as SupabaseClient;

      const archivedOnlyStats = await fetchAdminDashboardStats(
        mkFallbackClient(
          [{ id: 'p-arch', status: 'archived', title: 'Archived Cohort', category: 'mental', type: 'challenge', price_paise: 0, deleted_at: null }],
          [{ program_id: 'p-arch', status: 'active', access_until: null }],
          [{ program_id: 'p-arch', programs: { title: 'Archived Cohort', status: 'archived', deleted_at: null, type: 'challenge', price_paise: 0 } }]
        )
      );
      expect(archivedOnlyStats.programs_by_status.archived).toBe(1);
      expect(archivedOnlyStats.active_enrolments_total).toBe(0);
      expect(archivedOnlyStats.top_programs).toEqual([]);
      expect(archivedOnlyStats.payment_interest_by_program).toEqual([]);
      expect(archivedOnlyStats.sessions_today).toEqual([]);
      expect(archivedOnlyStats.missing_links_count).toBe(0);

      const emptyStats = await fetchAdminDashboardStats(mkFallbackClient([], [], []));
      expect(emptyStats.active_enrolments_total).toBe(0);
      expect(emptyStats.top_programs).toEqual([]);
      expect(emptyStats.sessions_today).toEqual([]);
    });
  });
});
