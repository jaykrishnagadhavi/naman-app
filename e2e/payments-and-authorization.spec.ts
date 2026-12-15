import { test, expect, type Page } from '@playwright/test';

const WEB_URL = 'http://127.0.0.1:5173';
const ADMIN_URL = 'http://127.0.0.1:5174';
const SUPABASE_TEST_ORIGIN = 'http://127.0.0.1:54321';

function createMockJwt(sub: string, email: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({
      aud: 'authenticated',
      exp: now + 3600,
      iat: now,
      iss: `${SUPABASE_TEST_ORIGIN}/auth/v1`,
      sub,
      email,
      role: 'authenticated',
      aal: 'aal1',
      session_id: '00000000-0000-0000-0000-000000000001',
    })
  ).toString('base64url');
  return `${header}.${payload}.${Buffer.from('mock-sig').toString('base64url')}`;
}

interface ScenarioState {
  currentUserKey: 'studentA' | 'studentB' | 'admin' | 'staff';
  studentAPurchasedCourse: boolean;
  studentARefundedCourse: boolean;
  studentAManuallyRevoked?: boolean;
  studentAEnrolledFree?: boolean;
  repurchaseMode?: boolean;
  repurchaseCompleted?: boolean;
  courseClosedReason?: 'deadline_passed' | 'seats_full' | 'program_ended' | null;
  dashboardCatalogMode?: 'archived_only' | 'empty' | 'mixed_active';
  refundGatewayOutcome?:
    | 'processed_full'
    | 'processed_partial'
    | 'pending_full'
    | 'pending_partial'
    | 'failed_record'
    | 'failed_error';
  paymentsEnabledOverride?: boolean;
  enrollFreeOutcome?: 'succeed' | 'deadline_passed' | 'full' | 'auth_failed' | 'network_error';
  pendingCaptureMode: boolean;
  gatewayVerifyUnavailable?: boolean;
  batchReconcileExecuted?: boolean;
  createOrderPayloads: Array<Record<string, unknown>>;
  lastOrderId: string;
}

const USERS = {
  studentA: {
    id: '33333333-3333-3333-3333-333333333333',
    email: 'buyer.a@example.com',
    full_name: 'Buyer A',
    role: 'student',
  },
  studentB: {
    id: '44444444-4444-4444-4444-444444444444',
    email: 'learner.b@example.com',
    full_name: 'Learner B',
    role: 'student',
  },
  admin: {
    id: '11111111-1111-1111-1111-111111111111',
    email: 'admin@abrainoconscious.com',
    full_name: 'Naman Admin',
    role: 'admin',
  },
  staff: {
    id: '22222222-2222-2222-2222-222222222222',
    email: 'staff@abrainoconscious.com',
    full_name: 'Rohit Staff',
    role: 'staff',
  },
};

const COURSE_ID = 'c2222222-2222-2222-2222-222222222222';
const FREE_CHALLENGE_ID = 'f2222222-2222-2222-2222-222222222222';
const BUNDLE_ID = 'b2222222-2222-2222-2222-222222222222';
const LESSON_ID = 'l2222222-2222-2222-2222-222222222222';
const ORDER_UUID = '0ad22222-2222-2222-2222-222222222222';
const ORDER_2_UUID = '0ad33333-3333-3333-3333-333333333333';

async function installMockBackend(page: Page, state: ScenarioState) {
  await page.route('https://checkout.razorpay.com/v1/checkout.js', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: `
        window.Razorpay = function(opts) {
          window.__LAST_RZP_OPTS__ = opts;
          return {
            on: function(ev, cb) {
              window.__RZP_EVENTS__ = window.__RZP_EVENTS__ || {};
              window.__RZP_EVENTS__[ev] = cb;
            },
            open: function() {
              if (window.__RZP_ACTION__ === 'dismiss') {
                setTimeout(() => opts.modal && opts.modal.ondismiss && opts.modal.ondismiss(), 20);
              } else {
                setTimeout(() => opts.handler && opts.handler({
                  razorpay_order_id: opts.order_id,
                  razorpay_payment_id: 'pay_MockE2E001',
                  razorpay_signature: 'a'.repeat(64)
                }), 20);
              }
            }
          };
        };
      `,
    });
  });

  await page.route(`${SUPABASE_TEST_ORIGIN}/**`, async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    const user = USERS[state.currentUserKey];
    const token = createMockJwt(user.id, user.email);

    if (u.pathname.endsWith('/auth/v1/token') || u.pathname.endsWith('/auth/v1/user')) {
      if (req.method() === 'POST' && u.pathname.endsWith('/auth/v1/token')) {
        let email = user.email;
        try {
          const b = req.postDataJSON() as { email?: string };
          if (b?.email === USERS.studentB.email) state.currentUserKey = 'studentB';
          else if (b?.email === USERS.admin.email) state.currentUserKey = 'admin';
          else if (b?.email === USERS.staff.email) state.currentUserKey = 'staff';
          else state.currentUserKey = 'studentA';
        } catch {
          // ignore
        }
        const activeUser = USERS[state.currentUserKey];
        email = activeUser.email;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            access_token: createMockJwt(activeUser.id, email),
            refresh_token: 'mock-refresh-token',
            token_type: 'bearer',
            expires_in: 3600,
            user: {
              id: activeUser.id,
              email,
              email_confirmed_at: '2026-01-01T00:00:00Z',
              user_metadata: { full_name: activeUser.full_name, role: activeUser.role },
            },
          }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: user.id,
          email: user.email,
          email_confirmed_at: '2026-01-01T00:00:00Z',
          user_metadata: { full_name: user.full_name, role: user.role },
        }),
      });
    }

    if (u.pathname.includes('/auth/v1/logout')) {
      return route.fulfill({ status: 204, body: '' });
    }

    if (u.pathname.includes('/rest/v1/profiles')) {
      const accept = req.headers()['accept'] || '';
      const row = {
        id: user.id,
        full_name: user.full_name,
        email: user.email,
        phone: '+919876543210',
        role: user.role,
        is_blocked: false,
        must_change_password: false,
        onboarding_completed_at: '2026-01-01T00:00:00Z',
        goal_pillars: ['mental'],
      };
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: accept.includes('vnd.pgrst.object') ? JSON.stringify(row) : JSON.stringify([row]),
      });
    }

    // Edge Functions
    if (u.pathname.endsWith('/functions/v1/create-order')) {
      const body = (req.postDataJSON() || {}) as Record<string, unknown>;
      state.createOrderPayloads.push(body);

      if (body.coupon_code === 'FREE100') {
        state.studentAPurchasedCourse = true;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            free_via_coupon: true,
            enrolled: true,
            order_id: ORDER_UUID,
            amount_paise: 0,
            subtotal_paise: 199900,
            discount_paise: 199900,
            gst_paise: 0,
            gst_rate_percent: 0,
            currency: 'INR',
            item_type: body.item_type || 'program',
            item_title: 'Deep Focus Course',
          }),
        });
      }

      const isBundle = body.item_type === 'bundle';
      const base = isBundle ? 249900 : 199900;
      const discount = body.coupon_code === 'SAVE20' ? Math.round(base * 0.2) : 0;
      const finalAmt = base - discount;
      const createdOrderId = state.repurchaseMode ? ORDER_2_UUID : ORDER_UUID;
      const createdRzpOrderId = state.repurchaseMode ? 'order_MockRzpE2E02' : 'order_MockRzpE2E01';
      state.lastOrderId = createdOrderId;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          free_via_coupon: false,
          order_id: createdOrderId,
          razorpay_order_id: createdRzpOrderId,
          key_id: 'rzp_test_MockKeyId001',
          razorpay_mode: 'test',
          amount_paise: finalAmt,
          subtotal_paise: base,
          discount_paise: discount,
          gst_paise: 0,
          gst_rate_percent: 0,
          currency: 'INR',
          item_type: body.item_type || 'program',
          item_title: isBundle ? 'All-Access Mastery Bundle' : 'Deep Focus Course',
          prefill: { name: user.full_name, email: user.email },
        }),
      });
    }

    if (u.pathname.endsWith('/functions/v1/verify-payment')) {
      if (state.gatewayVerifyUnavailable) {
        return route.fulfill({
          status: 502,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: false,
            error: 'GATEWAY_VERIFY_UNAVAILABLE',
            message: 'Razorpay verification API timed out transiently.',
          }),
        });
      }
      if (state.pendingCaptureMode) {
        return route.fulfill({
          status: 202,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: false,
            pending_capture: true,
            error: 'PAYMENT_PENDING_CAPTURE',
            message: 'Payment is authorized and awaiting capture.',
          }),
        });
      }
      state.studentAPurchasedCourse = true;
      if (state.repurchaseMode) {
        state.repurchaseCompleted = true;
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          verified: true,
          order_id: state.lastOrderId || ORDER_UUID,
          status: 'paid',
          fulfillment_status: 'fulfilled',
        }),
      });
    }

    if (u.pathname.endsWith('/functions/v1/reconcile-orders')) {
      const body = (req.postDataJSON() || {}) as { order_id?: string };
      if (!body.order_id) {
        state.batchReconcileExecuted = true;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            mode: 'batch',
            run_id: 'run-e2e-manual-1',
            checked: 1,
            fulfilled: state.repurchaseCompleted ? 0 : 1,
            pending: 0,
            failed: 0,
            mismatch: 0,
            refunds_checked: 1,
            refunds_reconciled: state.repurchaseCompleted ? 1 : 0,
            refunds_revoked: 0,
            disputes_checked: 0,
            disputes_updated: 0,
            disputes_api_status: 'supported',
            disputes_api_message: null,
            api_errors_count: 0,
            results: [
              {
                order_id: ORDER_UUID,
                outcome: state.repurchaseCompleted
                  ? 'refund_already_settled_new_order_active'
                  : 'fulfilled',
              },
            ],
          }),
        });
      }
      if (state.repurchaseCompleted && body.order_id === ORDER_UUID) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            checked: 1,
            refunds_reconciled: 1,
            refunds_revoked: 0,
            results: [{ order_id: ORDER_UUID, outcome: 'refund_already_settled_new_order_active' }],
          }),
        });
      }
      state.studentAPurchasedCourse = true;
      state.pendingCaptureMode = false;
      state.gatewayVerifyUnavailable = false;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          checked: 1,
          refunds_reconciled: 0,
          results: [{ order_id: body.order_id || ORDER_UUID, outcome: 'fulfilled' }],
        }),
      });
    }

    if (u.pathname.endsWith('/functions/v1/create-refund')) {
      const outcome = state.refundGatewayOutcome || 'processed_full';
      if (outcome === 'failed_error') {
        return route.fulfill({
          status: 502,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: false,
            error: 'GATEWAY_REFUND_FAILED',
            message: 'Bank declined refund settlement',
          }),
        });
      }
      if (outcome === 'failed_record') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            is_full_refund: false,
            total_refunded_paise: 0,
            revoked_enrollments: 0,
            refund: {
              id: 'rf-e2e-failed',
              razorpay_refund_id: 'rfnd_Failed01',
              amount_paise: 159920,
              refund_type: 'full',
              reason: 'Gateway rejected refund',
              status: 'failed',
              failure_reason: 'Gateway rejected settlement',
              processed_at: null,
              created_at: '2026-12-15T10:05:00Z',
            },
          }),
        });
      }
      if (outcome === 'pending_full' || outcome === 'pending_partial') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            is_full_refund: false,
            total_refunded_paise: 0,
            revoked_enrollments: 0,
            refund: {
              id: 'rf-e2e-pending',
              razorpay_refund_id: 'rfnd_Pending01',
              amount_paise: outcome === 'pending_partial' ? 50000 : 159920,
              refund_type: outcome === 'pending_partial' ? 'partial' : 'full',
              reason: 'Awaiting bank processing',
              status: 'pending',
              failure_reason: null,
              processed_at: null,
              created_at: '2026-12-15T10:05:00Z',
            },
          }),
        });
      }
      if (outcome === 'processed_partial') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            is_full_refund: false,
            total_refunded_paise: 50000,
            revoked_enrollments: 0,
            refund: {
              id: 'rf-e2e-partial',
              razorpay_refund_id: 'rfnd_Partial01',
              amount_paise: 50000,
              refund_type: 'partial',
              reason: 'Goodwill partial credit',
              status: 'processed',
              failure_reason: null,
              processed_at: '2026-12-15T10:05:00Z',
              created_at: '2026-12-15T10:04:00Z',
            },
          }),
        });
      }
      state.studentARefundedCourse = true;
      state.studentAPurchasedCourse = false;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          is_full_refund: true,
          total_refunded_paise: 159920,
          revoked_enrollments: 1,
          refund: {
            id: 'rf-e2e-full',
            razorpay_refund_id: 'rfnd_Full01',
            amount_paise: 159920,
            refund_type: 'full',
            reason: 'Full cancellation',
            status: 'processed',
            failure_reason: null,
            processed_at: '2026-12-15T10:05:00Z',
            created_at: '2026-12-15T10:04:00Z',
          },
        }),
      });
    }

    // RPC routes
    if (u.pathname.includes('/rest/v1/rpc/get_public_site_settings')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          brand_name: 'ABrainoConscious',
          maintenance_mode: false,
          payments_enabled: state.paymentsEnabledOverride ?? true,
          razorpay_mode: 'test',
          gst_enabled: false,
          gst_rate_percent: 0,
        }),
      });
    }

    if (u.pathname.includes('/rest/v1/rpc/enroll_free')) {
      const outcome = state.enrollFreeOutcome || 'succeed';
      if (outcome === 'network_error') {
        return route.abort('failed');
      }
      if (outcome === 'deadline_passed') {
        return route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({
            code: 'P0001',
            message: 'Enrollment deadline for this program has passed',
            details: null,
            hint: null,
          }),
        });
      }
      if (outcome === 'full') {
        return route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({
            code: 'P0001',
            message: 'Cohort is full. No seats remaining',
            details: null,
            hint: null,
          }),
        });
      }
      if (outcome === 'auth_failed') {
        return route.fulfill({
          status: 403,
          contentType: 'application/json',
          body: JSON.stringify({
            code: '42501',
            message: 'Your access to this program was revoked or refunded. Please contact support.',
            details: null,
            hint: null,
          }),
        });
      }
      state.studentAEnrolledFree = true;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          already_enrolled: false,
          enrollment_id: 'enr-free-1',
          program_id: FREE_CHALLENGE_ID,
          program_title: '21-Day Free Focus Challenge',
          slug: 'free-challenge',
          program_slug: 'free-challenge',
        }),
      });
    }

    if (u.pathname.includes('/rest/v1/rpc/get_my_programs')) {
      const hasCourse =
        state.currentUserKey === 'studentA' &&
        state.studentAPurchasedCourse &&
        (!state.studentARefundedCourse || Boolean(state.repurchaseCompleted)) &&
        !state.studentAManuallyRevoked;
      const hasFree = state.currentUserKey === 'studentA' && Boolean(state.studentAEnrolledFree);
      const list = [];
      if (hasCourse) {
        list.push({
          enrollment_id: 'enr-mock-1',
          enrolled_at: '2026-12-14T10:00:00Z',
          status: 'active',
          source: 'paid',
          is_expired: false,
          program: {
            id: COURSE_ID,
            type: 'course',
            category: 'mental',
            title: 'Deep Focus Course',
            slug: 'deep-focus-course',
            short_description: 'Deep work mastery',
            status: 'published',
          },
          course_progress: {
            total_lessons: 2,
            completed_lessons: 0,
            progress_percent: 0,
            continue_lesson: {
              id: LESSON_ID,
              title: 'Lesson 1',
              position_seconds: 0,
              duration_seconds: 300,
            },
          },
        });
      }
      if (hasFree) {
        list.push({
          enrollment_id: 'enr-free-1',
          enrolled_at: '2026-12-15T10:00:00Z',
          status: 'active',
          source: 'coupon_free',
          is_expired: false,
          program: {
            id: FREE_CHALLENGE_ID,
            type: 'challenge',
            category: 'mental',
            title: '21-Day Free Focus Challenge',
            slug: 'free-challenge',
            short_description: 'Open free challenge',
            status: 'published',
          },
          total_sessions: 1,
          completed_sessions: 0,
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(list),
      });
    }

    if (u.pathname.includes('/rest/v1/rpc/get_program_public')) {
      let requestedSlug = 'deep-focus-course';
      try {
        requestedSlug = ((req.postDataJSON() as { p_slug?: string })?.p_slug || requestedSlug).trim();
      } catch {
        // default
      }

      if (
        ['free-challenge', 'expired-challenge', 'ended-challenge', 'full-challenge'].includes(
          requestedSlug
        )
      ) {
        const isExpired = requestedSlug === 'expired-challenge';
        const isEnded = requestedSlug === 'ended-challenge';
        const isFull = requestedSlug === 'full-challenge';
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            id: FREE_CHALLENGE_ID,
            slug: requestedSlug,
            type: 'challenge',
            category: 'mental',
            title: '21-Day Free Focus Challenge',
            short_description: 'Free challenge cohort.',
            description: '<p>Free cohort curriculum.</p>',
            price_paise: 0,
            compare_at_price_paise: null,
            status: 'published',
            starts_at: new Date(Date.now() + 86400000).toISOString(),
            ends_at: isEnded
              ? new Date(Date.now() - 3600000).toISOString()
              : new Date(Date.now() + 21 * 86400000).toISOString(),
            enrollment_deadline: isExpired
              ? new Date(Date.now() - 3600000).toISOString()
              : new Date(Date.now() + 12 * 3600000).toISOString(),
            is_enrolled: Boolean(state.studentAEnrolledFree && requestedSlug === 'free-challenge'),
            max_seats: 50,
            seats_left: isFull ? 0 : 12,
            sessions: [],
            modules: [],
            reviews: [],
            rating_summary: { average_rating: 5, review_count: 0 },
            related_programs: [],
          }),
        });
      }

      const hasCourse =
        state.currentUserKey === 'studentA' &&
        state.studentAPurchasedCourse &&
        (!state.studentARefundedCourse || Boolean(state.repurchaseCompleted)) &&
        !state.studentAManuallyRevoked;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: COURSE_ID,
          slug: 'deep-focus-course',
          type: 'course',
          category: 'mental',
          title: 'Deep Focus Course',
          short_description: 'Structured deep focus training.',
          description: '<p>Full deep work curriculum.</p>',
          price_paise: 199900,
          compare_at_price_paise: 299900,
          status: 'published',
          promo_video_url: 'https://youtube.com/watch?v=dQw4w9WgXcQ',
          is_enrolled: hasCourse,
          max_seats: state.courseClosedReason === 'seats_full' ? 25 : null,
          seats_left: state.courseClosedReason === 'seats_full' ? 0 : null,
          ends_at:
            state.courseClosedReason === 'program_ended'
              ? new Date(Date.now() - 3600000).toISOString()
              : null,
          enrollment_deadline:
            state.courseClosedReason === 'deadline_passed'
              ? new Date(Date.now() - 3600000).toISOString()
              : new Date(Date.now() + 7 * 86400000).toISOString(),
          sessions: [],
          modules: [
            {
              id: 'mod-1',
              title: 'Module 1: Foundations',
              sort_order: 1,
              release_mode: 'immediate',
              lessons: [
                {
                  id: LESSON_ID,
                  title: 'Lesson 1: Cognitive Reset',
                  duration_seconds: 300,
                  sort_order: 1,
                  is_free_preview: true,
                  release_mode: 'immediate',
                },
              ],
            },
          ],
          reviews: [],
          rating_summary: { average_rating: 5, review_count: 0 },
          related_programs: [],
        }),
      });
    }

    if (u.pathname.includes('/rest/v1/rpc/get_program_enrolled')) {
      const isEnrolled =
        state.currentUserKey === 'studentA' &&
        state.studentAPurchasedCourse &&
        (!state.studentARefundedCourse || Boolean(state.repurchaseCompleted)) &&
        !state.studentAManuallyRevoked;
      const enrollmentStatus = state.studentAManuallyRevoked
        ? 'revoked'
        : isEnrolled
          ? 'active'
          : state.studentARefundedCourse
            ? 'refunded'
            : null;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          is_enrolled: isEnrolled,
          enrollment: enrollmentStatus
            ? {
                id: 'enr-mock-1',
                status: enrollmentStatus,
                enrolled_at: '2026-12-14T10:00:00Z',
                access_until: null,
                source: 'paid',
              }
            : null,
          program: {
            id: COURSE_ID,
            slug: 'deep-focus-course',
            type: 'course',
            category: 'mental',
            title: 'Deep Focus Course',
            status: 'published',
          },
          sessions: [],
          today_session: null,
          stats: { total_sessions: 0, completed_tasks: 0, attended_sessions: 0, progress_pct: 0 },
        }),
      });
    }

    if (u.pathname.includes('/rest/v1/rpc/get_lesson_playback_access')) {
      const allowed =
        state.currentUserKey === 'studentA' &&
        state.studentAPurchasedCourse &&
        !state.studentARefundedCourse;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          allowed,
          reason: allowed ? null : 'not_enrolled',
          video_id: allowed ? 'vid-1' : null,
        }),
      });
    }

    if (u.pathname.includes('/rest/v1/rpc/validate_coupon')) {
      const body = req.postDataJSON() as { p_code?: string; p_program_id?: string | null };
      const orig = body.p_program_id ? 199900 : 249900;
      if (body.p_code === 'FREE100') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            valid: true,
            coupon_id: 'cpn-free100',
            code: 'FREE100',
            discount_type: 'percent',
            value: 100,
            original_price_paise: orig,
            discount_paise: orig,
            final_price_paise: 0,
            gst_paise: 0,
            payable_paise: 0,
            message: 'Coupon applied! 100% discount.',
          }),
        });
      }
      if (body.p_code === 'SAVE20') {
        const disc = Math.round(orig * 0.2);
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            valid: true,
            coupon_id: 'cpn-save20',
            code: 'SAVE20',
            discount_type: 'percent',
            value: 20,
            original_price_paise: orig,
            discount_paise: disc,
            final_price_paise: orig - disc,
            gst_paise: 0,
            payable_paise: orig - disc,
            message: 'Coupon applied! 20% off.',
          }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ valid: false, message: 'Invalid coupon code' }),
      });
    }

    if (u.pathname.includes('/rest/v1/rpc/get_catalog')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          total_count: 1,
          items: [
            {
              id: COURSE_ID,
              slug: 'deep-focus-course',
              type: 'course',
              category: 'mental',
              title: 'Deep Focus Course',
              short_description: 'Structured deep focus training.',
              price_paise: 199900,
              compare_at_price_paise: 299900,
              status: 'published',
              enrollment_deadline:
                state.courseClosedReason === 'deadline_passed'
                  ? new Date(Date.now() - 3600000).toISOString()
                  : new Date(Date.now() + 7 * 86400000).toISOString(),
              max_seats: state.courseClosedReason === 'seats_full' ? 25 : null,
              seats_left: state.courseClosedReason === 'seats_full' ? 0 : null,
            },
          ],
        }),
      });
    }

    if (u.pathname.includes('/rest/v1/orders')) {
      const baseOrders = [
        {
          id: ORDER_UUID,
          user_id: USERS.studentA.id,
          program_id: COURSE_ID,
          bundle_id: null,
          razorpay_order_id: 'order_MockRzpE2E01',
          subtotal_paise: 199900,
          discount_paise: 0,
          gst_paise: 0,
          gst_rate_percent: 0,
          amount_paise: 199900,
          refunded_amount_paise: state.studentARefundedCourse ? 199900 : 0,
          status: state.studentARefundedCourse ? 'refunded' : 'paid',
          fulfillment_status: state.studentARefundedCourse ? 'revoked' : 'fulfilled',
          refund_status: state.studentARefundedCourse ? 'full' : 'none',
          failure_reason: null,
          razorpay_mode: 'test',
          item_snapshot: { type: 'program', id: COURSE_ID, title: 'Deep Focus Course' },
          paid_at: '2026-12-14T10:00:00Z',
          created_at: '2026-12-14T10:00:00Z',
          programs: { id: COURSE_ID, title: 'Deep Focus Course', slug: 'deep-focus-course' },
          bundles: null,
          payments: [
            {
              id: 'pay-row-1',
              razorpay_payment_id: 'pay_MockE2E001',
              method: 'upi',
              amount_paise: 199900,
              status: state.studentARefundedCourse ? 'refunded' : 'captured',
              captured_at: '2026-12-14T10:00:00Z',
            },
          ],
          payment_refunds: state.studentARefundedCourse
            ? [
                {
                  id: 'rf-1',
                  razorpay_refund_id: 'rfnd_1',
                  amount_paise: 199900,
                  refund_type: 'full',
                  status: 'processed',
                  reason: 'E2E Refund',
                  created_at: '2026-12-14T10:05:00Z',
                },
              ]
            : [],
        },
      ];
      if (state.repurchaseCompleted) {
        baseOrders.unshift({
          id: ORDER_2_UUID,
          user_id: USERS.studentA.id,
          program_id: COURSE_ID,
          bundle_id: null,
          razorpay_order_id: 'order_MockRzpE2E02',
          subtotal_paise: 199900,
          discount_paise: 0,
          gst_paise: 0,
          gst_rate_percent: 0,
          amount_paise: 199900,
          refunded_amount_paise: 0,
          status: 'paid',
          fulfillment_status: 'fulfilled',
          refund_status: 'none',
          failure_reason: null,
          razorpay_mode: 'test',
          item_snapshot: { type: 'program', id: COURSE_ID, title: 'Deep Focus Course' },
          paid_at: '2026-12-15T10:00:00Z',
          created_at: '2026-12-15T10:00:00Z',
          programs: { id: COURSE_ID, title: 'Deep Focus Course', slug: 'deep-focus-course' },
          bundles: null,
          payments: [
            {
              id: 'pay-row-2',
              razorpay_payment_id: 'pay_MockE2E002',
              method: 'upi',
              amount_paise: 199900,
              status: 'captured',
              captured_at: '2026-12-15T10:00:00Z',
            },
          ],
          payment_refunds: [],
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(baseOrders),
      });
    }

    if (u.pathname.includes('/rest/v1/bundles')) {
      const accept = req.headers()['accept'] || '';
      const row = {
        id: BUNDLE_ID,
        title: 'All-Access Mastery Bundle',
        slug: 'all-access-bundle',
        description: 'Combined deep work bundle',
        price_paise: 249900,
        compare_at_price_paise: 399900,
        is_published: true,
        status: 'published',
      };
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: accept.includes('vnd.pgrst.object') ? JSON.stringify(row) : JSON.stringify([row]),
      });
    }

    if (u.pathname.includes('/rest/v1/bundle_items')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            program_id: COURSE_ID,
            programs: { id: COURSE_ID, title: 'Deep Focus Course', slug: 'deep-focus-course' },
          },
        ]),
      });
    }

    if (u.pathname.includes('/rest/v1/rpc/admin_revenue_stats')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          total_revenue_paise: state.studentARefundedCourse ? 0 : 159920,
          gross_revenue_paise: 159920,
          refunded_revenue_paise: state.studentARefundedCourse ? 159920 : 0,
          net_revenue_paise: state.studentARefundedCourse ? 0 : 159920,
          range_gross_paise: 159920,
          range_refunded_paise: state.studentARefundedCourse ? 159920 : 0,
          range_net_paise: state.studentARefundedCourse ? 0 : 159920,
          range_gateway_fee_paise: 3774,
          today_revenue_paise: 159920,
          seven_days_revenue_paise: 159920,
          thirty_days_revenue_paise: 159920,
          total_orders: 1,
          captured_count: state.studentARefundedCourse ? 0 : 1,
          pending_count: 0,
          failed_count: 0,
          refunded_count: state.studentARefundedCourse ? 1 : 0,
          conversion_rate: 100.0,
        }),
      });
    }

    if (u.pathname.includes('/rest/v1/rpc/admin_list_orders')) {
      const refunded = state.studentARefundedCourse;
      const isPending =
        state.refundGatewayOutcome === 'pending_full' ||
        state.refundGatewayOutcome === 'pending_partial';
      const isPartialProcessed = state.refundGatewayOutcome === 'processed_partial';
      const orders = [
        {
          id: ORDER_UUID,
          user_id: USERS.studentA.id,
          student_name: USERS.studentA.full_name,
          student_email: USERS.studentA.email,
          program_id: COURSE_ID,
          program_title: 'Deep Focus Course',
          bundle_id: null,
          bundle_title: null,
          item_type: 'program',
          item_title: 'Deep Focus Course',
          razorpay_order_id: 'order_MockRzpE2E01',
          razorpay_payment_id: 'pay_MockE2E001',
          payment_method: 'upi',
          verified_via: 'callback',
          receipt: 'abc_mock01',
          currency: 'INR',
          subtotal_paise: 199900,
          discount_paise: 39980,
          gst_paise: 0,
          gst_rate_percent: 0,
          amount_paise: 159920,
          refunded_amount_paise: refunded ? 159920 : isPartialProcessed ? 50000 : 0,
          razorpay_fee_paise: 3200,
          razorpay_tax_paise: 574,
          razorpay_mode: 'test',
          status: refunded ? 'refunded' : 'paid',
          fulfillment_status: refunded ? 'revoked' : isPartialProcessed ? 'refund_review' : 'fulfilled',
          reconciliation_status: 'reconciled',
          refund_status: refunded ? 'full' : isPending ? 'pending' : isPartialProcessed ? 'partial' : 'none',
          dispute_status: 'none',
          failure_reason: null,
          item_snapshot: { title: 'Deep Focus Course' },
          paid_at: '2026-12-14T10:00:00Z',
          reconciled_at: '2026-12-14T10:00:00Z',
          created_at: '2026-12-14T10:00:00Z',
          payments: [
            {
              id: 'pay-row-1',
              razorpay_payment_id: 'pay_MockE2E001',
              method: 'upi',
              amount_paise: 159920,
              status: refunded ? 'refunded' : isPartialProcessed ? 'partially_refunded' : 'captured',
            },
          ],
          refunds: refunded
            ? [
                {
                  id: 'rf-1',
                  razorpay_refund_id: 'rfnd_1',
                  amount_paise: 159920,
                  refund_type: 'full',
                  reason: 'E2E Refund',
                  status: 'processed',
                  created_at: '2026-12-14T10:05:00Z',
                },
              ]
            : isPending
              ? [
                  {
                    id: 'rf-pending-1',
                    razorpay_refund_id: 'rfnd_Pending01',
                    amount_paise: 159920,
                    refund_type: 'full',
                    reason: 'Awaiting Razorpay settlement',
                    status: 'pending',
                    created_at: '2026-12-14T10:05:00Z',
                  },
                ]
              : [],
        },
      ];
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          total_count: orders.length,
          orders,
          limit: 20,
          offset: 0,
        }),
      });
    }

    if (u.pathname.includes('/rest/v1/rpc/admin_reconciliation_overview')) {
      const sampleRun = {
        id: 'run-e2e-1',
        trigger_source: state.batchReconcileExecuted ? 'manual' : 'scheduled',
        razorpay_mode: 'test',
        status: 'completed',
        orders_checked: state.batchReconcileExecuted ? 1 : 0,
        orders_fulfilled: state.batchReconcileExecuted ? 1 : 0,
        orders_pending: 0,
        orders_failed: 0,
        orders_mismatch: 0,
        refunds_checked: 1,
        refunds_updated: 0,
        refunds_revoked: 0,
        disputes_checked: 0,
        disputes_updated: 0,
        disputes_api_status: 'supported',
        disputes_api_message: null,
        api_errors_count: 0,
        error_summary: null,
        started_at: '2026-12-15T05:00:00Z',
        completed_at: '2026-12-15T05:00:02Z',
      };
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          razorpay_mode: 'test',
          payments_enabled: true,
          scheduler: {
            cron_scheduled: true,
            cron_active: true,
            cron_schedule: '*/2 * * * *',
            vault_cron_secret_set: true,
            vault_edge_url_set: true,
            webhook_dependency: 'optional',
          },
          counts: {
            pending_orders: 0,
            failed_retryable_orders: 0,
            mismatch_orders: 0,
            errored_orders: 0,
            pending_refunds: 0,
            unresolved_disputes: 0,
          },
          last_run: sampleRun,
          last_success_run: sampleRun,
          recent_runs: [sampleRun],
          attention_orders: [],
          unresolved_disputes: [],
        }),
      });
    }

    // Default safe JSON fallbacks for telemetry/lists
    if (u.pathname.includes('/rest/v1/program_sessions') && state.dashboardCatalogMode) {
      const nowIso = new Date(Date.now() + 10 * 60000).toISOString();
      const archivedRows = [
        {
          id: 'sess-arch-1',
          program_id: 'prog-arch-1',
          day_number: 1,
          title: 'Archived Morning Session',
          description: null,
          scheduled_at: nowIso,
          live_platform: 'zoom',
          status: 'scheduled',
          task_title: null,
          task_body: null,
          resources: [],
          programs: {
            id: 'prog-arch-1',
            title: 'Archived Cohort',
            slug: 'archived-cohort',
            type: 'challenge',
            status: 'archived',
            deleted_at: null,
          },
        },
        {
          id: 'sess-del-1',
          program_id: 'prog-del-1',
          day_number: 1,
          title: 'Soft Deleted Live Session',
          description: null,
          scheduled_at: nowIso,
          live_platform: 'zoom',
          status: 'live',
          task_title: null,
          task_body: null,
          resources: [],
          programs: {
            id: 'prog-del-1',
            title: 'Deleted Cohort',
            slug: 'deleted-cohort',
            type: 'challenge',
            status: 'live',
            deleted_at: '2026-12-10T00:00:00Z',
          },
        },
        {
          id: 'sess-comp-1',
          program_id: 'prog-comp-1',
          day_number: 21,
          title: 'Completed Cohort Session',
          description: null,
          scheduled_at: nowIso,
          live_platform: 'zoom',
          status: 'scheduled',
          task_title: null,
          task_body: null,
          resources: [],
          programs: {
            id: 'prog-comp-1',
            title: 'Completed Cohort',
            slug: 'completed-cohort',
            type: 'challenge',
            status: 'completed',
            deleted_at: null,
          },
        },
      ];
      const liveRows =
        state.dashboardCatalogMode === 'mixed_active'
          ? [
              ...archivedRows,
              {
                id: 'sess-live-1',
                program_id: 'prog-live-1',
                day_number: 1,
                title: 'Active Morning Clarity Live',
                description: null,
                scheduled_at: nowIso,
                live_platform: 'zoom',
                status: 'scheduled',
                task_title: null,
                task_body: null,
                resources: [],
                programs: {
                  id: 'prog-live-1',
                  title: 'Active 21-Day Live Challenge',
                  slug: 'active-live-challenge',
                  type: 'challenge',
                  status: 'live',
                  deleted_at: null,
                },
              },
            ]
          : state.dashboardCatalogMode === 'empty'
            ? []
            : archivedRows;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(liveRows),
      });
    }

    if (u.pathname.includes('/rest/v1/session_links') && state.dashboardCatalogMode) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    }

    if (u.pathname.includes('/rest/v1/enrollments') && state.dashboardCatalogMode) {
      const futureIso = new Date(Date.now() + 7 * 86400000).toISOString();
      const pastIso = new Date(Date.now() - 86400000).toISOString();
      const rows =
        state.dashboardCatalogMode === 'mixed_active'
          ? [
              { program_id: 'prog-live-1', status: 'active', access_until: null },
              { program_id: 'prog-live-1', status: 'active', access_until: futureIso },
              { program_id: 'prog-live-1', status: 'active', access_until: pastIso },
            ]
          : [];
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rows) });
    }

    if (u.pathname.includes('/rest/v1/rpc/admin_dashboard_stats')) {
      if (state.dashboardCatalogMode === 'empty' || state.dashboardCatalogMode === 'archived_only') {
        const isArchivedOnly = state.dashboardCatalogMode === 'archived_only';
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            programs_by_status: {
              draft: 0,
              published: 0,
              live: 0,
              completed: 0,
              archived: isArchivedOnly ? 1 : 0,
            },
            active_enrolments_total: 0,
            sessions_today: [],
            missing_links_count: 0,
            overall_attendance_rate: 0,
            payment_interest_by_program: [],
            top_programs: [],
            needs_attention: {
              missing_links_count: 0,
              pending_reviews_count: 0,
              pending_deletion_requests_count: 0,
              blocked_students_count: 0,
            },
          }),
        });
      }
      if (state.dashboardCatalogMode === 'mixed_active') {
        const nowIso = new Date().toISOString();
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            programs_by_status: { draft: 0, published: 0, live: 1, completed: 0, archived: 1 },
            active_enrolments_total: 2,
            sessions_today: [
              {
                id: 'sess-live-1',
                day_number: 1,
                title: 'Active Morning Clarity Live',
                scheduled_at: nowIso,
                status: 'scheduled',
                program_title: 'Active 21-Day Live Challenge',
                program_slug: 'active-live-challenge',
                program_type: 'challenge',
                program_status: 'live',
                has_link: false,
                live_url: null,
              },
            ],
            missing_links_count: 1,
            overall_attendance_rate: 0,
            payment_interest_by_program: [],
            top_programs: [
              {
                program_id: 'prog-live-1',
                title: 'Active 21-Day Live Challenge',
                category: 'mental',
                type: 'challenge',
                status: 'live',
                enrolments_count: 2,
              },
            ],
            needs_attention: {
              missing_links_count: 1,
              pending_reviews_count: 0,
              pending_deletion_requests_count: 0,
              blocked_students_count: 0,
            },
          }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          programs_by_status: { draft: 0, published: 2, live: 0, completed: 0, archived: 0 },
          active_enrolments_total: 1,
          sessions_today: [],
          missing_links_count: 0,
          overall_attendance_rate: 0,
          payment_interest_by_program: [],
          top_programs: [],
          needs_attention: {},
        }),
      });
    }

    if (u.pathname.includes('/rest/v1/rpc/get_unread_counts')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ total_unread: 0 }) });
    }

    if (req.method() === 'GET' || req.method() === 'HEAD') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]', headers: { 'content-range': '0-0/0' } });
    }

    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, token }) });
  });
}

async function seedMockSession(page: Page, userKey: keyof typeof USERS, storageKey: 'sb-web-auth' | 'sb-admin-auth', originUrl: string) {
  const user = USERS[userKey];
  const jwt = createMockJwt(user.id, user.email);
  const storageValue = JSON.stringify({
    access_token: jwt,
    refresh_token: 'mock-refresh',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: {
      id: user.id,
      email: user.email,
      email_confirmed_at: '2026-01-01T00:00:00Z',
      user_metadata: { full_name: user.full_name, role: user.role },
    },
  });
  await page.addInitScript(
    ({ k, v }) => {
      try {
        if (!window.sessionStorage.getItem('mock_seed_applied')) {
          window.localStorage.setItem(k, v);
          window.sessionStorage.setItem('mock_seed_applied', '1');
        }
      } catch {
        // ignore
      }
    },
    { k: storageKey, v: storageValue }
  );
  await page.goto(originUrl);
}

test.describe('Razorpay Checkout, Strict Course Authorization & Admin Payments E2E', () => {
  test('1. Unenrolled student blocked from paid lessons, checkout coupons + dismiss/retry + capture grants access, and account switch clears cache', async ({
    browser,
  }) => {
    const state: ScenarioState = {
      currentUserKey: 'studentA',
      studentAPurchasedCourse: false,
      studentARefundedCourse: false,
      pendingCaptureMode: false,
      createOrderPayloads: [],
      lastOrderId: ORDER_UUID,
    };

    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await installMockBackend(page, state);
    await seedMockSession(page, 'studentA', 'sb-web-auth', WEB_URL);

    // 1. Empty My Programs shows attractive empty state with Explore Courses CTA
    await page.goto(`${WEB_URL}/my-programs`);
    await expect(page.getByText(/You Haven't Joined Any Programs Yet/i)).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('button', { name: /Explore Courses/i })).toBeVisible();

    // 2. Paid course page hides legacy Free Preview unlock while preserving promo trailer
    await page.goto(`${WEB_URL}/programs/deep-focus-course`);
    await expect(page.getByText('Free Preview')).toHaveCount(0);

    // 3. Navigate to checkout with coupon + dismiss recovery + verified capture
    await page.goto(`${WEB_URL}/checkout/deep-focus-course`);
    await expect(page.getByText('Deep Focus Course')).toBeVisible({ timeout: 15000 });

    await page.fill('input[placeholder="Enter coupon code"]', 'SAVE20');
    await page.getByRole('button', { name: 'Apply Coupon' }).click();
    await expect(page.getByText(/20% off/i)).toBeVisible();

    // Simulate user closing Razorpay modal before payment
    await page.evaluate(() => {
      (window as unknown as { __RZP_ACTION__: string }).__RZP_ACTION__ = 'dismiss';
    });
    await page.getByRole('button', { name: /Pay .* Securely with Razorpay/i }).click();
    await expect(page.getByText(/Razorpay checkout was closed before completion/i)).toBeVisible({
      timeout: 10000,
    });

    // Verify client never sends amount/price/user_id overrides in create-order
    expect(state.createOrderPayloads.length).toBe(1);
    expect(state.createOrderPayloads[0]).not.toHaveProperty('amount_paise');
    expect(state.createOrderPayloads[0]).not.toHaveProperty('price_paise');
    expect(state.createOrderPayloads[0]).not.toHaveProperty('user_id');

    // Now complete captured Razorpay checkout
    await page.evaluate(() => {
      (window as unknown as { __RZP_ACTION__: string }).__RZP_ACTION__ = 'succeed';
    });
    await page.getByRole('button', { name: /Pay .* Securely with Razorpay/i }).click();
    await expect(page.getByText(/Payment Verified & Enrolled/i)).toBeVisible({ timeout: 15000 });

    // Purchased course appears immediately in My Programs
    await page.goto(`${WEB_URL}/my-programs`);
    await expect(page.getByText('Deep Focus Course').first()).toBeVisible({ timeout: 15000 });

    // Switching to another student via logout + re-login clears cached Student A courses
    await page.evaluate(
      ({ k, v }) => {
        window.localStorage.removeItem(k);
        window.localStorage.setItem(k, v);
      },
      {
        k: 'sb-web-auth',
        v: JSON.stringify({
          access_token: createMockJwt(USERS.studentB.id, USERS.studentB.email),
          refresh_token: 'mock-refresh-b',
          token_type: 'bearer',
          expires_in: 3600,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: {
            id: USERS.studentB.id,
            email: USERS.studentB.email,
            email_confirmed_at: '2026-01-01T00:00:00Z',
            user_metadata: { full_name: USERS.studentB.full_name, role: 'student' },
          },
        }),
      }
    );
    state.currentUserKey = 'studentB';
    await page.goto(`${WEB_URL}/my-programs`);
    await expect(page.getByText(/You Haven't Joined Any Programs Yet/i)).toBeVisible({ timeout: 15000 });

    await ctx.close();
  });

  test('2. 100% coupon zero-value enrollment & pending capture reconciliation + bundle checkout', async ({
    browser,
  }) => {
    const state: ScenarioState = {
      currentUserKey: 'studentA',
      studentAPurchasedCourse: false,
      studentARefundedCourse: false,
      pendingCaptureMode: true,
      createOrderPayloads: [],
      lastOrderId: ORDER_UUID,
    };

    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await installMockBackend(page, state);
    await seedMockSession(page, 'studentA', 'sb-web-auth', WEB_URL);

    // Pending capture flow -> Check Payment Status reconciles cleanly
    await page.goto(`${WEB_URL}/checkout/bundle/all-access-bundle`);
    await expect(page.getByText('All-Access Mastery Bundle')).toBeVisible({ timeout: 15000 });
    await page.getByRole('button', { name: /Pay .* Securely with Razorpay/i }).click();
    await expect(page.getByText(/Payment Pending Confirmation/i)).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: /Check Payment Status/i }).click();
    await expect(page.getByText(/Payment Verified & Enrolled/i)).toBeVisible({ timeout: 10000 });

    // 100% coupon unlocks directly without Razorpay script load
    state.studentAPurchasedCourse = false;
    await page.goto(`${WEB_URL}/checkout/deep-focus-course`);
    await page.fill('input[placeholder="Enter coupon code"]', 'FREE100');
    await page.getByRole('button', { name: 'Apply Coupon' }).click();
    await expect(page.getByRole('button', { name: /Complete ₹0 Enrollment with Coupon/i })).toBeVisible();
    await page.getByRole('button', { name: /Complete ₹0 Enrollment with Coupon/i }).click();
    await expect(page.getByText(/100% Coupon Applied/i)).toBeVisible({ timeout: 10000 });

    await ctx.close();
  });

  test('3. Staff blocked from Admin Payments; Admin views real telemetry and issues confirmed full refund revoking student access', async ({
    browser,
  }) => {
    const state: ScenarioState = {
      currentUserKey: 'staff',
      studentAPurchasedCourse: true,
      studentARefundedCourse: false,
      pendingCaptureMode: false,
      createOrderPayloads: [],
      lastOrderId: ORDER_UUID,
    };

    // Staff blocked from financial ledger
    const staffCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const staffPage = await staffCtx.newPage();
    await installMockBackend(staffPage, state);
    await seedMockSession(staffPage, 'staff', 'sb-admin-auth', ADMIN_URL);
    await staffPage.goto(`${ADMIN_URL}/payments`);
    await expect(staffPage.getByText(/Administrator Access Required/i)).toBeVisible({ timeout: 15000 });
    await staffCtx.close();

    // Admin views real net revenue & issues confirmed full refund
    state.currentUserKey = 'admin';
    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const adminPage = await adminCtx.newPage();
    await installMockBackend(adminPage, state);
    await seedMockSession(adminPage, 'admin', 'sb-admin-auth', ADMIN_URL);
    await adminPage.goto(`${ADMIN_URL}/payments`);

    await expect(adminPage.getByText(/Payments & Orders Ledger/i)).toBeVisible({ timeout: 15000 });
    await expect(adminPage.getByText('Buyer A').first()).toBeVisible();
    await expect(adminPage.getByText('order_MockRzpE2E01').first()).toBeVisible();

    await adminPage.getByRole('button', { name: 'Refund' }).first().click();
    const dialog = adminPage.getByRole('dialog');
    await expect(dialog.getByText(/Issue Razorpay Refund/i)).toBeVisible();
    await dialog.locator('textarea').fill('Student requested full cancellation');
    await dialog.locator('input[type="checkbox"]').check();
    await dialog.getByRole('button', { name: /Confirm & Issue Refund/i }).click();

    await expect(adminPage.getByText(/Full refund successful\. Enrollment access revoked\./i)).toBeVisible({
      timeout: 10000,
    });
    await expect(adminPage.getByText('Refunded').first()).toBeVisible();
    await adminCtx.close();
  });

  test('4. Temporary verification outage prevents duplicate pay CTA and Admin reconciliation health triggers batch recovery', async ({
    browser,
  }) => {
    const state: ScenarioState = {
      currentUserKey: 'studentA',
      studentAPurchasedCourse: false,
      studentARefundedCourse: false,
      pendingCaptureMode: false,
      gatewayVerifyUnavailable: true,
      batchReconcileExecuted: false,
      createOrderPayloads: [],
      lastOrderId: ORDER_UUID,
    };

    const studentCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const studentPage = await studentCtx.newPage();
    await installMockBackend(studentPage, state);
    await seedMockSession(studentPage, 'studentA', 'sb-web-auth', WEB_URL);

    await studentPage.goto(`${WEB_URL}/checkout/deep-focus-course`);
    await expect(studentPage.getByText('Deep Focus Course')).toBeVisible({ timeout: 15000 });
    await studentPage.getByRole('button', { name: /Pay .* Securely with Razorpay/i }).click();

    await expect(studentPage.getByText(/Payment Processing — Please Do Not Pay Again/i)).toBeVisible({
      timeout: 10000,
    });
    await expect(
      studentPage.getByText(/Duplicate checkout is locked while this payment attempt finishes confirmation/i)
    ).toBeVisible();
    await expect(studentPage.getByRole('button', { name: /Pay .* Securely with Razorpay/i })).toHaveCount(0);

    // Recovery via Check Payment Status unlocks enrollment safely
    await studentPage.getByRole('button', { name: /Check Payment Status/i }).click();
    await expect(studentPage.getByText(/Payment Verified & Enrolled/i)).toBeVisible({ timeout: 10000 });
    await studentCtx.close();

    // Admin Payments Automated Reconciliation Health & Run Full Reconciliation
    state.currentUserKey = 'admin';
    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const adminPage = await adminCtx.newPage();
    await installMockBackend(adminPage, state);
    await seedMockSession(adminPage, 'admin', 'sb-admin-auth', ADMIN_URL);
    await adminPage.goto(`${ADMIN_URL}/payments`);

    await expect(adminPage.getByText(/Automated Reconciliation Health/i)).toBeVisible({ timeout: 15000 });
    await expect(adminPage.getByText(/pg_cron \*\/2 \* \* \* \*/i)).toBeVisible();
    await expect(adminPage.getByText('Vault Secrets Ready')).toBeVisible();
    await expect(adminPage.getByText('Webhooks Optional')).toBeVisible();

    await adminPage.getByRole('button', { name: /Run Full Reconciliation/i }).click();
    await expect(adminPage.getByText(/Checked 1 order/i)).toBeVisible({ timeout: 10000 });
    expect(state.batchReconcileExecuted).toBe(true);
    await adminCtx.close();
  });

  test('5. Free enrollment prevents expired/ended/full submissions, surfaces ErrorDetailsAlert on failures, and redirects cleanly on success even when payments are paused', async ({
    browser,
  }) => {
    const state: ScenarioState = {
      currentUserKey: 'studentA',
      studentAPurchasedCourse: false,
      studentARefundedCourse: false,
      studentAEnrolledFree: false,
      paymentsEnabledOverride: false,
      enrollFreeOutcome: 'deadline_passed',
      pendingCaptureMode: false,
      createOrderPayloads: [],
      lastOrderId: ORDER_UUID,
    };

    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await installMockBackend(page, state);
    await seedMockSession(page, 'studentA', 'sb-web-auth', WEB_URL);

    // 1. Expired deadline -> ProgramPage disables enrollment & CheckoutPage blocks attempt
    await page.goto(`${WEB_URL}/programs/expired-challenge`);
    await expect(page.getByText(/Admissions Closed/i)).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('button', { name: /ENROLLMENT CLOSED/i })).toBeDisabled();

    await page.goto(`${WEB_URL}/checkout/expired-challenge`);
    await expect(page.getByRole('heading', { name: /Enrollment Deadline Passed/i })).toBeVisible({
      timeout: 15000,
    });
    await expect(page.locator('#terms-check')).toHaveCount(0);

    // 2. Ended challenge & Full capacity -> CheckoutPage blocks enrollment cleanly
    await page.goto(`${WEB_URL}/checkout/ended-challenge`);
    await expect(page.getByRole('heading', { name: /Cohort Has Ended/i })).toBeVisible({
      timeout: 15000,
    });
    await expect(page.locator('#terms-check')).toHaveCount(0);

    await page.goto(`${WEB_URL}/checkout/full-challenge`);
    await expect(page.getByRole('heading', { name: /Cohort Seats Are Full/i })).toBeVisible({
      timeout: 15000,
    });
    await expect(page.locator('#terms-check')).toHaveCount(0);

    // 3. Authoritative DB / Network failures during free enrollment -> rendered cleanly via ErrorDetailsAlert (never silent)
    await page.goto(`${WEB_URL}/checkout/free-challenge`);
    await expect(page.locator('#terms-check')).toBeVisible({ timeout: 15000 });
    await page.check('#terms-check');

    // 3a. Server-side expired deadline rejection
    state.enrollFreeOutcome = 'deadline_passed';
    await page.getByRole('button', { name: /Confirm Free Enrollment/i }).click();
    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible({ timeout: 10000 });
    await expect(alert).toContainText(/Enrollment deadline/i);
    expect(page.url()).toContain('/checkout/free-challenge');

    // 3b. Authorization rejection (revoked/refunded)
    state.enrollFreeOutcome = 'auth_failed';
    await page.getByRole('button', { name: /Confirm Free Enrollment/i }).click();
    await expect(page.getByRole('alert')).toContainText(/revoked or refunded/i, { timeout: 10000 });

    // 3c. Full capacity race rejection
    state.enrollFreeOutcome = 'full';
    await page.getByRole('button', { name: /Confirm Free Enrollment/i }).click();
    await expect(page.getByRole('alert')).toContainText(/seats/i, { timeout: 10000 });

    // 3d. Network failure
    state.enrollFreeOutcome = 'network_error';
    await page.getByRole('button', { name: /Confirm Free Enrollment/i }).click();
    await expect(page.getByRole('alert')).toBeVisible({ timeout: 10000 });
    expect(page.url()).toContain('/checkout/free-challenge');

    // 4. Retry succeeds cleanly even when payments are disabled -> invalidates caches & navigates to /my-programs?welcome=free-challenge
    state.enrollFreeOutcome = 'succeed';
    await page.getByRole('button', { name: /Confirm Free Enrollment/i }).click();
    await page.waitForURL(/\/my-programs\?welcome=free-challenge/, { timeout: 15000 });
    await expect(page.getByText(/Enrollment Confirmed/i)).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('21-Day Free Focus Challenge').first()).toBeVisible();

    await ctx.close();
  });

  test('6. Refunded students can view public details and repurchase programmes cleanly while manual revocation, expired/sold-out cohorts remain blocked', async ({
    browser,
  }) => {
    const state: ScenarioState = {
      currentUserKey: 'studentA',
      studentAPurchasedCourse: false,
      studentARefundedCourse: true,
      studentAManuallyRevoked: false,
      repurchaseMode: true,
      repurchaseCompleted: false,
      courseClosedReason: null,
      pendingCaptureMode: false,
      createOrderPayloads: [],
      lastOrderId: ORDER_UUID,
    };

    const studentCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const studentPage = await studentCtx.newPage();
    await installMockBackend(studentPage, state);
    await seedMockSession(studentPage, 'studentA', 'sb-web-auth', WEB_URL);

    // 1. Navigate from Explore -> public programme page -> subtle refunded notice + Purchase Again CTA, NO protected dashboard content
    await studentPage.goto(`${WEB_URL}/explore`);
    await expect(studentPage.getByText('Deep Focus Course').first()).toBeVisible({ timeout: 15000 });
    await studentPage.getByText('Deep Focus Course').first().click();
    await studentPage.waitForURL(/\/programs\/deep-focus-course/, { timeout: 10000 });

    await expect(studentPage.getByTestId('refunded-repurchase-notice')).toBeVisible({ timeout: 10000 });
    await expect(studentPage.getByText(/Your Access Has Ended/i)).toHaveCount(0);
    await expect(studentPage.getByRole('button', { name: /Purchase Again/i })).toBeVisible();

    // 2. Expired deadline and sold-out cohorts prevent repurchase even for refunded students
    state.courseClosedReason = 'deadline_passed';
    await studentPage.reload();
    await expect(studentPage.getByRole('button', { name: /ENROLLMENT CLOSED/i })).toBeDisabled({
      timeout: 15000,
    });
    await expect(studentPage.getByRole('button', { name: /Purchase Again/i })).toHaveCount(0);
    await studentPage.goto(`${WEB_URL}/checkout/deep-focus-course`);
    await expect(studentPage.getByRole('heading', { name: /Enrollment Deadline Passed/i })).toBeVisible({
      timeout: 15000,
    });

    state.courseClosedReason = 'seats_full';
    await studentPage.goto(`${WEB_URL}/programs/deep-focus-course`);
    await expect(studentPage.getByRole('button', { name: /COHORT SOLD OUT/i })).toBeDisabled({
      timeout: 15000,
    });
    await expect(studentPage.getByRole('button', { name: /Purchase Again/i })).toHaveCount(0);
    await studentPage.goto(`${WEB_URL}/checkout/deep-focus-course`);
    await expect(studentPage.getByRole('heading', { name: /Cohort Seats Are Full/i })).toBeVisible({
      timeout: 15000,
    });

    // 3. Reopen cohort -> Purchase Again -> Checkout creates NEW order and restores enrollment
    state.courseClosedReason = null;
    await studentPage.goto(`${WEB_URL}/programs/deep-focus-course`);
    await studentPage.getByRole('button', { name: /Purchase Again/i }).click();
    await studentPage.waitForURL(/\/checkout\/deep-focus-course/, { timeout: 10000 });
    await expect(studentPage.getByTestId('checkout-refunded-repurchase-notice')).toBeVisible({
      timeout: 15000,
    });

    await studentPage.evaluate(() => {
      (window as unknown as { __RZP_ACTION__: string }).__RZP_ACTION__ = 'succeed';
    });
    await studentPage.getByRole('button', { name: /Pay .* Securely with Razorpay/i }).click();
    await expect(studentPage.getByText(/Payment Verified & Enrolled/i)).toBeVisible({ timeout: 15000 });
    expect(state.lastOrderId).toBe(ORDER_2_UUID);

    // 4. Student Orders history preserves both prior refunded order and new paid order
    await studentPage.goto(`${WEB_URL}/orders`);
    await expect(studentPage.getByText(/order_MockRzpE2E01/i)).toBeVisible({ timeout: 15000 });
    await expect(studentPage.getByText(/order_MockRzpE2E02/i)).toBeVisible();

    // 5. Repurchased access is active on ProgramPage
    await studentPage.goto(`${WEB_URL}/programs/deep-focus-course`);
    await expect(studentPage.getByTestId('refunded-repurchase-notice')).toHaveCount(0);
    await expect(studentPage.getByRole('button', { name: /Purchase Again/i })).toHaveCount(0);
    await expect(studentPage.getByText(/Course Curriculum|Lesson 1: Cognitive Reset/i).first()).toBeVisible({
      timeout: 15000,
    });

    // 6. Admin runs reconciliation against the account; old refunded order reconciliation does NOT revoke new enrollment
    state.currentUserKey = 'admin';
    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const adminPage = await adminCtx.newPage();
    await installMockBackend(adminPage, state);
    await seedMockSession(adminPage, 'admin', 'sb-admin-auth', ADMIN_URL);
    await adminPage.goto(`${ADMIN_URL}/payments`);
    await expect(adminPage.getByText(/Payments & Orders Ledger/i)).toBeVisible({ timeout: 15000 });
    await adminPage.getByRole('button', { name: /Run Full Reconciliation/i }).click();
    await expect(adminPage.getByText(/Checked 1 order/i)).toBeVisible({ timeout: 10000 });
    await adminCtx.close();

    state.currentUserKey = 'studentA';
    await studentPage.reload();
    await expect(studentPage.getByText(/Lesson 1: Cognitive Reset/i).first()).toBeVisible({
      timeout: 15000,
    });
    await expect(studentPage.getByText(/Your Access Has Ended/i)).toHaveCount(0);

    // 7. Manual revocation remains strictly blocked on both ProgramPage and CheckoutPage
    state.studentAPurchasedCourse = false;
    state.studentARefundedCourse = false;
    state.studentAManuallyRevoked = true;
    await studentPage.goto(`${WEB_URL}/programs/deep-focus-course`);
    await expect(studentPage.getByText(/Your Access Has Ended/i)).toBeVisible({ timeout: 15000 });
    await expect(studentPage.getByRole('button', { name: /Purchase Again/i })).toHaveCount(0);

    await studentPage.goto(`${WEB_URL}/checkout/deep-focus-course`);
    await expect(studentPage.getByTestId('checkout-revoked-block')).toBeVisible({ timeout: 15000 });

    await studentCtx.close();
  });

  test('7. Admin Studio refund notifications distinguish pending, processed full, processed partial, and failed without misclassifying pending as partial', async ({
    browser,
  }) => {
    const state: ScenarioState = {
      currentUserKey: 'admin',
      studentAPurchasedCourse: true,
      studentARefundedCourse: false,
      refundGatewayOutcome: 'pending_full',
      pendingCaptureMode: false,
      createOrderPayloads: [],
      lastOrderId: ORDER_UUID,
    };

    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const adminPage = await adminCtx.newPage();
    await installMockBackend(adminPage, state);
    await seedMockSession(adminPage, 'admin', 'sb-admin-auth', ADMIN_URL);
    await adminPage.goto(`${ADMIN_URL}/payments`);
    await expect(adminPage.getByText(/Payments & Orders Ledger/i)).toBeVisible({ timeout: 15000 });

    const submitRefund = async (reason: string, partialAmount?: string) => {
      await adminPage.getByRole('button', { name: 'Refund' }).first().click();
      const dialog = adminPage.getByRole('dialog');
      await expect(dialog.getByText(/Issue Razorpay Refund/i)).toBeVisible();
      if (partialAmount) {
        await dialog.getByRole('button', { name: /Partial Refund/i }).click();
        await dialog.locator('input[type="number"]').fill(partialAmount);
      }
      await dialog.locator('textarea').fill(reason);
      await dialog.locator('input[type="checkbox"]').check();
      await dialog.getByRole('button', { name: /Confirm & Issue Refund/i }).click();
    };

    // 1. Pending refund -> NOT misclassified as Partial Refund; table badge shows Refund Pending
    state.refundGatewayOutcome = 'pending_full';
    await submitRefund('Bank processing pending refund');
    const notice = adminPage.getByTestId('admin-reconcile-notice');
    await expect(notice).toHaveText(/Refund initiated\. Awaiting Razorpay confirmation\./i, {
      timeout: 10000,
    });
    await expect(adminPage.getByText('Refund Pending').first()).toBeVisible();

    // 2. Processed partial refund
    state.refundGatewayOutcome = 'processed_partial';
    await submitRefund('Partial fee adjustment', '500');
    await expect(notice).toHaveText(/Partial refund processed\. Administrator review required\./i, {
      timeout: 10000,
    });

    // 3. Gateway-recorded failed refund
    state.refundGatewayOutcome = 'failed_record';
    await submitRefund('Simulate gateway failed status');
    await expect(notice).toHaveText(/Refund failed\. Please review the gateway response\./i, {
      timeout: 10000,
    });

    // 4. Gateway API error refund keeps error visible cleanly
    state.refundGatewayOutcome = 'failed_error';
    await submitRefund('Simulate gateway HTTP error');
    await expect(
      adminPage.getByRole('dialog').getByText(/Refund failed\. Please review the gateway response\./i)
    ).toBeVisible({
      timeout: 10000,
    });
    await adminPage.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

    // 5. Processed full refund
    state.refundGatewayOutcome = 'processed_full';
    await submitRefund('Full refund processed cleanly');
    await expect(notice).toHaveText(/Full refund successful\. Enrollment access revoked\./i, {
      timeout: 10000,
    });

    await adminCtx.close();
  });

  test('8. Admin Studio Overview excludes archived, soft-deleted, draft, and completed sessions & renders empty state on empty catalog', async ({
    browser,
  }) => {
    const state: ScenarioState = {
      currentUserKey: 'admin',
      studentAPurchasedCourse: false,
      studentARefundedCourse: false,
      dashboardCatalogMode: 'archived_only',
      pendingCaptureMode: false,
      createOrderPayloads: [],
      lastOrderId: ORDER_UUID,
    };

    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const adminPage = await adminCtx.newPage();
    await installMockBackend(adminPage, state);
    await seedMockSession(adminPage, 'admin', 'sb-admin-auth', ADMIN_URL);

    // 1. Catalogue containing only archived, deleted, and completed programmes -> widget, banner alert & overview show empty states
    await adminPage.goto(`${ADMIN_URL}/`);
    await expect(adminPage.getByText(/No Live Sessions Scheduled for Today/i)).toBeVisible({ timeout: 15000 });
    await expect(adminPage.getByText(/Archived Morning Session|Soft Deleted Live Session|Completed Cohort Session/i)).toHaveCount(0);
    await expect(adminPage.getByText(/Action Required • Session Starts in < 2 Hours/i)).toHaveCount(0);
    await expect(adminPage.getByText(/No live cohort sessions scheduled for today/i)).toBeVisible();

    // 2. Empty production catalogue -> widget & dashboard counters show clean zero/empty states
    state.dashboardCatalogMode = 'empty';
    await adminPage.reload();
    await expect(adminPage.getByText(/No Live Sessions Scheduled for Today/i)).toBeVisible({ timeout: 15000 });
    await expect(adminPage.getByText(/Action Required • Session Starts in < 2 Hours/i)).toHaveCount(0);
    await expect(adminPage.getByText(/No live cohort sessions scheduled for today/i)).toBeVisible();

    // 3. Mixed catalogue -> only the non-deleted published/live challenge and unexpired enrollments render
    state.dashboardCatalogMode = 'mixed_active';
    await adminPage.reload();
    await expect(adminPage.getByText('Active Morning Clarity Live').first()).toBeVisible({ timeout: 15000 });
    await expect(adminPage.getByText(/2 Active Enrolled Students/i)).toBeVisible();
    await expect(adminPage.getByText(/Archived Morning Session|Soft Deleted Live Session|Completed Cohort Session/i)).toHaveCount(0);

    await adminCtx.close();
  });
});
