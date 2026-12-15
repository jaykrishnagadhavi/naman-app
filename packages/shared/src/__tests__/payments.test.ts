import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  adminCreateRefund,
  buildOrdersCsvContent,
  calculateOrderBreakdown,
  createCheckoutOrder,
  fetchAdminReconciliationOverview,
  formatAdminRefundNotice,
  formatInrFromPaise,
  getOrderCapturedAmountPaise,
  hasPendingOrderRefund,
  reconcileStudentOrAdminOrders,
  verifyCheckoutPayment,
  type AdminOrderRecord,
} from '../payments';
import { escapeCsvCell } from '../utils';

describe('Razorpay shared helpers', () => {
  it('computes integer-paise subtotal, coupon discount, and GST deterministically', () => {
    const noGst = calculateOrderBreakdown({
      subtotalPaise: 299900,
      discountPaise: 59980,
      gstEnabled: false,
      gstRatePercent: 18,
    });
    expect(noGst).toEqual({
      subtotalPaise: 299900,
      discountPaise: 59980,
      taxablePaise: 239920,
      gstRatePercent: 0,
      gstPaise: 0,
      payablePaise: 239920,
    });

    const withGst = calculateOrderBreakdown({
      subtotalPaise: 200000,
      discountPaise: 50000,
      gstEnabled: true,
      gstRatePercent: 18,
    });
    expect(withGst.taxablePaise).toBe(150000);
    expect(withGst.gstPaise).toBe(27000);
    expect(withGst.payablePaise).toBe(177000);

    const hundredRupees = calculateOrderBreakdown({
      subtotalPaise: 10000,
      discountPaise: 0,
      gstEnabled: false,
      gstRatePercent: 18,
    });
    expect(hundredRupees).toEqual({
      subtotalPaise: 10000,
      discountPaise: 0,
      taxablePaise: 10000,
      gstRatePercent: 0,
      gstPaise: 0,
      payablePaise: 10000,
    });

    // Percentage coupon + integer-paise rounding + GST-exclusive 18%
    const roundedWithGst = calculateOrderBreakdown({
      subtotalPaise: 9999,
      discountPaise: 1000,
      gstEnabled: true,
      gstRatePercent: 18,
    });
    // Math.round((8999 * 18) / 100) = Math.round(1619.82) = 1620
    expect(roundedWithGst).toEqual({
      subtotalPaise: 9999,
      discountPaise: 1000,
      taxablePaise: 8999,
      gstRatePercent: 18,
      gstPaise: 1620,
      payablePaise: 10619,
    });

    const fullDiscount = calculateOrderBreakdown({
      subtotalPaise: 149900,
      discountPaise: 999999,
      gstEnabled: true,
      gstRatePercent: 18,
    });
    expect(fullDiscount.discountPaise).toBe(149900);
    expect(fullDiscount.gstPaise).toBe(0);
    expect(fullDiscount.payablePaise).toBe(0);
  });

  it('formats paise into INR currency cleanly', () => {
    expect(formatInrFromPaise(299900)).toBe('₹2,999');
    expect(formatInrFromPaise(1550)).toBe('₹15.50');
    expect(formatInrFromPaise(0)).toBe('₹0');
  });

  it('neutralizes CSV spreadsheet formula injection payloads', () => {
    expect(escapeCsvCell('=CMD("calc")')).toBe('"\'=CMD(""calc"")"');
    expect(escapeCsvCell('+1234')).toBe("'+1234");
    expect(escapeCsvCell('Arjun "AJ"')).toBe('"Arjun ""AJ"""');

    const csv = buildOrdersCsvContent([
      {
        id: 'ord-1',
        user_id: 'usr-1',
        student_name: '=EvilStudent',
        student_email: 'student@example.com',
        program_id: 'prog-1',
        program_title: 'Mindset Mastery',
        bundle_id: null,
        bundle_title: null,
        item_type: 'program',
        item_title: 'Mindset Mastery',
        razorpay_order_id: 'order_123',
        razorpay_payment_id: 'pay_123',
        payment_method: 'upi',
        verified_via: 'callback',
        receipt: 'abc_ord1',
        currency: 'INR',
        subtotal_paise: 299900,
        discount_paise: 0,
        gst_paise: 0,
        gst_rate_percent: 0,
        amount_paise: 299900,
        captured_amount_paise: 299900,
        refunded_amount_paise: 0,
        razorpay_fee_paise: 826,
        razorpay_tax_paise: 126,
        razorpay_mode: 'test',
        status: 'paid',
        fulfillment_status: 'fulfilled',
        reconciliation_status: 'reconciled',
        refund_status: 'none',
        dispute_status: 'none',
        failure_reason: null,
        item_snapshot: {},
        paid_at: '2026-12-14T10:00:00Z',
        reconciled_at: '2026-12-14T10:00:00Z',
        created_at: '2026-12-14T10:00:00Z',
        payments: [],
        refunds: [],
      } satisfies AdminOrderRecord,
    ]);
    expect(csv).toContain("'=EvilStudent");
    expect(csv).toContain('2999.00');
    expect(csv).toContain('8.26');
    // Razorpay fee already includes GST component; must not double-count fee + tax (826 + 126 = 952)
    expect(csv).not.toContain('9.52');
  });

  it('resolves authoritative captured gateway amount for standard and customer-fee-bearer payments', () => {
    expect(
      getOrderCapturedAmountPaise({
        amount_paise: 10000,
        captured_amount_paise: 10236,
      })
    ).toBe(10236);

    expect(
      getOrderCapturedAmountPaise({
        amount_paise: 10000,
        payments: [{ amount_paise: 10236, status: 'captured' }],
      })
    ).toBe(10236);

    expect(
      getOrderCapturedAmountPaise({
        amount_paise: 10000,
        payments: [],
      })
    ).toBe(10000);
  });

  it('attaches explicit Bearer token and idempotency header when invoking create-order', async () => {
    const futureExp = Math.floor(Date.now() / 1000) + 1800;
    const invokeMock = vi.fn().mockResolvedValue({
      data: { ok: true, order_id: 'ord-123', amount_paise: 199900, subtotal_paise: 199900, discount_paise: 0, gst_paise: 0, gst_rate_percent: 0, currency: 'INR' },
      error: null,
    });
    const fakeClient = {
      auth: {
        getSession: vi.fn().mockResolvedValue({
          data: { session: { access_token: 'tok-valid-1', expires_at: futureExp } },
          error: null,
        }),
        refreshSession: vi.fn(),
      },
      functions: { invoke: invokeMock },
    } as unknown as SupabaseClient;

    const res = await createCheckoutOrder(fakeClient, {
      item_type: 'program',
      item_id: 'prog-1',
      idempotency_key: 'idem_12345678',
    });

    expect(res.ok).toBe(true);
    expect(invokeMock).toHaveBeenCalledWith('create-order', {
      body: { item_type: 'program', item_id: 'prog-1', idempotency_key: 'idem_12345678' },
      headers: {
        'x-idempotency-key': 'idem_12345678',
        Authorization: 'Bearer tok-valid-1',
      },
    });
  });

  it('refreshes expiring session proactively and retries once on HTTP 401 before succeeding', async () => {
    const expiringSoon = Math.floor(Date.now() / 1000) + 15;
    const refreshMock = vi
      .fn()
      .mockResolvedValueOnce({
        data: { session: { access_token: 'tok-refreshed-1' } },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { session: { access_token: 'tok-refreshed-2' } },
        error: null,
      });

    const invokeMock = vi
      .fn()
      .mockResolvedValueOnce({
        data: null,
        error: {
          message: 'Edge Function returned a non-2xx status code',
          context: new Response(JSON.stringify({ ok: false, error: 'UNAUTHORIZED', message: 'Expired' }), { status: 401 }),
        },
      })
      .mockResolvedValueOnce({
        data: { ok: true, verified: true, order_id: 'ord-1' },
        error: null,
      });

    const fakeClient = {
      auth: {
        getSession: vi.fn().mockResolvedValue({
          data: { session: { access_token: 'tok-stale', expires_at: expiringSoon } },
          error: null,
        }),
        refreshSession: refreshMock,
      },
      functions: { invoke: invokeMock },
    } as unknown as SupabaseClient;

    const res = await verifyCheckoutPayment(fakeClient, {
      order_id: 'ord-1',
      razorpay_order_id: 'order_123456',
      razorpay_payment_id: 'pay_123456',
      razorpay_signature: 'a'.repeat(64),
    });

    expect(res.ok).toBe(true);
    expect(refreshMock).toHaveBeenCalledTimes(2);
    expect(invokeMock).toHaveBeenNthCalledWith(1, 'verify-payment', {
      body: {
        order_id: 'ord-1',
        razorpay_order_id: 'order_123456',
        razorpay_payment_id: 'pay_123456',
        razorpay_signature: 'a'.repeat(64),
      },
      headers: { Authorization: 'Bearer tok-refreshed-1' },
    });
    expect(invokeMock).toHaveBeenNthCalledWith(2, 'verify-payment', {
      body: {
        order_id: 'ord-1',
        razorpay_order_id: 'order_123456',
        razorpay_payment_id: 'pay_123456',
        razorpay_signature: 'a'.repeat(64),
      },
      headers: { Authorization: 'Bearer tok-refreshed-2' },
    });
  });

  it('returns clean UNAUTHORIZED without invoking functions when session is missing and unrecoverable', async () => {
    const invokeMock = vi.fn();
    const fakeClient = {
      auth: {
        getSession: vi.fn().mockResolvedValue({ data: { session: null }, error: null }),
        refreshSession: vi.fn().mockResolvedValue({ data: { session: null }, error: null }),
      },
      functions: { invoke: invokeMock },
    } as unknown as SupabaseClient;

    const r1 = await reconcileStudentOrAdminOrders(fakeClient, { order_id: 'ord-1' });
    const r2 = await adminCreateRefund(fakeClient, {
      order_id: 'ord-1',
      amount_paise: 1000,
      reason: 'Customer request',
      confirm: true,
    });

    expect(r1.ok).toBe(false);
    expect(r1.error).toBe('UNAUTHORIZED');
    expect(r2.ok).toBe(false);
    expect(r2.error).toBe('UNAUTHORIZED');
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('fetches admin reconciliation overview via RPC and surfaces real RPC errors', async () => {
    const sampleOverview = {
      razorpay_mode: 'test',
      payments_enabled: false,
      scheduler: {
        cron_scheduled: true,
        cron_active: true,
        cron_schedule: '*/2 * * * *',
        vault_cron_secret_set: true,
        vault_edge_url_set: true,
        webhook_dependency: 'optional',
      },
      counts: {
        pending_orders: 1,
        failed_retryable_orders: 0,
        mismatch_orders: 0,
        errored_orders: 0,
        pending_refunds: 0,
        unresolved_disputes: 0,
      },
      last_run: null,
      last_success_run: null,
      recent_runs: [],
      attention_orders: [],
      unresolved_disputes: [],
    };
    const okClient = {
      rpc: vi.fn().mockResolvedValue({ data: sampleOverview, error: null }),
    } as unknown as SupabaseClient;

    const overview = await fetchAdminReconciliationOverview(okClient);
    expect(overview.scheduler.cron_schedule).toBe('*/2 * * * *');
    expect(overview.scheduler.webhook_dependency).toBe('optional');
    expect((okClient.rpc as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith('admin_reconciliation_overview');

    const failClient = {
      rpc: vi.fn().mockResolvedValue({ data: null, error: { message: 'Only administrators can inspect payment reconciliation health' } }),
    } as unknown as SupabaseClient;
    await expect(fetchAdminReconciliationOverview(failClient)).rejects.toThrow(/Only administrators/);
  });

  it('distinguishes pending, processed full, processed partial, and failed admin refund notifications accurately', () => {
    expect(
      formatAdminRefundNotice({
        ok: true,
        is_full_refund: false,
        total_refunded_paise: 0,
        revoked_enrollments: 0,
        refund: {
          id: 'rf-pending-full',
          razorpay_refund_id: 'rfnd_pending_1',
          amount_paise: 199900,
          refund_type: 'full',
          reason: 'Customer cancellation',
          status: 'pending',
          failure_reason: null,
          processed_at: null,
          created_at: '2026-12-15T10:00:00Z',
        },
      })
    ).toEqual({
      status: 'pending',
      tone: 'warning',
      message: 'Refund initiated. Awaiting Razorpay confirmation.',
    });

    expect(
      formatAdminRefundNotice({
        ok: true,
        is_full_refund: false,
        refund: {
          id: 'rf-pending-partial',
          razorpay_refund_id: 'rfnd_pending_2',
          amount_paise: 50000,
          refund_type: 'partial',
          reason: 'Partial fee adjustment',
          status: 'pending',
          failure_reason: null,
          processed_at: null,
          created_at: '2026-12-15T10:00:00Z',
        },
      })
    ).toEqual({
      status: 'pending',
      tone: 'warning',
      message: 'Refund initiated. Awaiting Razorpay confirmation.',
    });

    expect(
      formatAdminRefundNotice({
        ok: true,
        is_full_refund: true,
        total_refunded_paise: 199900,
        revoked_enrollments: 1,
        refund: {
          id: 'rf-processed-full',
          razorpay_refund_id: 'rfnd_full_1',
          amount_paise: 199900,
          refund_type: 'full',
          reason: 'Full cancellation',
          status: 'processed',
          failure_reason: null,
          processed_at: '2026-12-15T10:01:00Z',
          created_at: '2026-12-15T10:00:00Z',
        },
      })
    ).toEqual({
      status: 'processed_full',
      tone: 'success',
      message: 'Full refund successful. Enrollment access revoked.',
    });

    expect(
      formatAdminRefundNotice({
        ok: true,
        duplicate: true,
        refund: {
          id: 'rf-dup-full',
          razorpay_refund_id: 'rfnd_full_dup',
          amount_paise: 199900,
          refund_type: 'full',
          reason: 'Retry same idempotency key',
          status: 'processed',
          failure_reason: null,
          processed_at: '2026-12-15T10:01:00Z',
          created_at: '2026-12-15T10:00:00Z',
        },
      })
    ).toEqual({
      status: 'processed_full',
      tone: 'success',
      message: 'Full refund successful. Enrollment access revoked.',
    });

    expect(
      formatAdminRefundNotice({
        ok: true,
        is_full_refund: false,
        total_refunded_paise: 50000,
        revoked_enrollments: 0,
        refund: {
          id: 'rf-processed-partial',
          razorpay_refund_id: 'rfnd_part_1',
          amount_paise: 50000,
          refund_type: 'partial',
          reason: 'Goodwill partial credit',
          status: 'processed',
          failure_reason: null,
          processed_at: '2026-12-15T10:01:00Z',
          created_at: '2026-12-15T10:00:00Z',
        },
      })
    ).toEqual({
      status: 'processed_partial',
      tone: 'warning',
      message: 'Partial refund processed. Administrator review required.',
    });

    expect(
      formatAdminRefundNotice({
        ok: true,
        is_full_refund: false,
        refund: {
          id: 'rf-failed-row',
          razorpay_refund_id: 'rfnd_fail_1',
          amount_paise: 199900,
          refund_type: 'full',
          reason: 'Attempted refund',
          status: 'failed',
          failure_reason: 'Gateway rejected refund request',
          processed_at: null,
          created_at: '2026-12-15T10:00:00Z',
        },
      })
    ).toEqual({
      status: 'failed',
      tone: 'error',
      message: 'Refund failed. Please review the gateway response.',
    });

    expect(
      formatAdminRefundNotice({
        ok: false,
        error: 'GATEWAY_REFUND_FAILED',
        message: 'Razorpay returned 502',
      })
    ).toEqual({
      status: 'failed',
      tone: 'error',
      message: 'Refund failed. Please review the gateway response.',
    });
  });

  it('detects pending order refunds without misclassifying failed or processed refunds', () => {
    expect(hasPendingOrderRefund({ refund_status: 'pending', refunds: [] })).toBe(true);
    expect(
      hasPendingOrderRefund({
        refund_status: 'none',
        refunds: [
          {
            id: 'rf-1',
            razorpay_refund_id: 'rfnd_1',
            amount_paise: 1000,
            refund_type: 'full',
            reason: 'Pending gateway settlement',
            status: 'pending',
            failure_reason: null,
            processed_at: null,
            created_at: '2026-12-15T10:00:00Z',
          },
        ],
      })
    ).toBe(true);
    expect(
      hasPendingOrderRefund({
        refund_status: 'failed',
        refunds: [
          {
            id: 'rf-2',
            razorpay_refund_id: 'rfnd_2',
            amount_paise: 1000,
            refund_type: 'full',
            reason: 'Failed settlement',
            status: 'failed',
            failure_reason: 'Declined',
            processed_at: null,
            created_at: '2026-12-15T10:00:00Z',
          },
        ],
      })
    ).toBe(false);
  });
});
