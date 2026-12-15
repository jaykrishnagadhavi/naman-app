import type { SupabaseClient } from '@supabase/supabase-js';
import { generateCsv } from './utils';

export type RazorpayMode = 'test' | 'live';

export interface PublicSiteSettings {
  brand_name: string;
  logo_url?: string | null;
  favicon_url?: string | null;
  support_email: string;
  support_whatsapp?: string | null;
  currency_display?: string;
  gst_enabled?: boolean;
  gst_rate_percent?: number;
  gst_number?: string | null;
  invoice_details?: {
    company_name?: string;
    address?: string;
    city?: string;
    state?: string;
    pincode?: string;
    pan?: string;
  } | null;
  terms_html?: string;
  privacy_html?: string;
  refund_policy_html?: string;
  medical_disclaimer_html?: string;
  maintenance_mode: boolean;
  payments_enabled: boolean;
  razorpay_mode: RazorpayMode;
  default_daily_session_time?: string;
}

export interface OrderBreakdown {
  subtotalPaise: number;
  discountPaise: number;
  taxablePaise: number;
  gstRatePercent: number;
  gstPaise: number;
  payablePaise: number;
}

export interface CreateOrderRequest {
  item_type: 'program' | 'bundle';
  item_id: string;
  coupon_code?: string | null;
  idempotency_key?: string;
}

export interface CreateOrderResponse {
  ok: boolean;
  error?: string;
  message?: string;
  reused?: boolean;
  already_paid?: boolean;
  free_via_coupon?: boolean;
  enrolled?: boolean;
  order_id: string;
  razorpay_order_id?: string | null;
  key_id?: string;
  razorpay_mode?: RazorpayMode;
  amount_paise: number;
  subtotal_paise: number;
  discount_paise: number;
  gst_paise: number;
  gst_rate_percent: number;
  currency: 'INR';
  item_type?: 'program' | 'bundle';
  item_title?: string;
  prefill?: {
    name?: string;
    email?: string;
  };
}

export interface VerifyPaymentRequest {
  order_id: string;
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

export interface VerifyPaymentResponse {
  ok: boolean;
  verified?: boolean;
  already_fulfilled?: boolean;
  pending_capture?: boolean;
  error?: string;
  message?: string;
  order_id?: string;
  order_amount_paise?: number;
  captured_amount_paise?: number;
  gateway_fee_paise?: number | null;
  status?: string;
  fulfillment_status?: string;
  program_id?: string | null;
  bundle_id?: string | null;
}

export interface ReconcileOrdersResponse {
  ok: boolean;
  mode?: 'batch' | 'single';
  skipped?: boolean;
  reason?: string;
  run_id?: string | null;
  error?: string;
  message?: string;
  checked?: number;
  fulfilled?: number;
  pending?: number;
  failed?: number;
  mismatch?: number;
  refunds_checked?: number;
  refunds_reconciled?: number;
  refunds_revoked?: number;
  disputes_checked?: number;
  disputes_updated?: number;
  disputes_api_status?: 'not_checked' | 'supported' | 'unsupported' | 'error';
  disputes_api_message?: string | null;
  api_errors_count?: number;
  results?: Array<{
    order_id: string;
    outcome: string;
    message?: string;
    order_amount_paise?: number;
    captured_amount_paise?: number;
    gateway_fee_paise?: number | null;
  }>;
}

export interface AdminReconciliationRun {
  id: string;
  trigger_source: 'scheduled' | 'manual' | 'webhook_fallback';
  razorpay_mode: RazorpayMode;
  status: 'running' | 'completed' | 'completed_with_errors' | 'failed' | 'skipped_locked';
  started_at: string;
  completed_at: string | null;
  duration_ms: number | null;
  orders_checked: number;
  orders_fulfilled: number;
  orders_pending: number;
  orders_failed: number;
  orders_mismatch: number;
  refunds_checked: number;
  refunds_updated: number;
  refunds_revoked: number;
  disputes_checked: number;
  disputes_updated: number;
  disputes_api_status: 'not_checked' | 'supported' | 'unsupported' | 'error';
  disputes_api_message: string | null;
  api_errors_count: number;
  error_summary: string | null;
}

export interface AdminReconciliationAttentionOrder {
  id: string;
  user_id: string;
  student_name: string | null;
  student_email: string | null;
  item_title: string;
  razorpay_order_id: string | null;
  amount_paise: number;
  status: string;
  fulfillment_status: string;
  reconciliation_status: string;
  refund_status: string;
  dispute_status: string;
  reconciliation_attempts: number;
  last_reconciliation_attempt_at: string | null;
  next_reconciliation_at: string | null;
  last_reconciliation_error: string | null;
  failure_reason: string | null;
  created_at: string;
}

export interface AdminPaymentDispute {
  id: string;
  razorpay_dispute_id: string;
  order_id: string;
  razorpay_payment_id: string;
  amount_paise: number;
  status: string;
  raw_gateway_status: string | null;
  phase: string | null;
  reason_code: string | null;
  respond_by: string | null;
  student_name: string | null;
  student_email: string | null;
  item_title: string;
  updated_at: string;
}

export interface AdminReconciliationOverview {
  razorpay_mode: RazorpayMode;
  payments_enabled: boolean;
  scheduler: {
    cron_scheduled: boolean;
    cron_active: boolean;
    cron_schedule: string | null;
    vault_cron_secret_set: boolean;
    vault_edge_url_set: boolean;
    webhook_dependency: 'optional';
  };
  counts: {
    pending_orders: number;
    failed_retryable_orders: number;
    mismatch_orders: number;
    errored_orders: number;
    pending_refunds: number;
    unresolved_disputes: number;
  };
  last_run: AdminReconciliationRun | null;
  last_success_run: AdminReconciliationRun | null;
  recent_runs: AdminReconciliationRun[];
  attention_orders: AdminReconciliationAttentionOrder[];
  unresolved_disputes: AdminPaymentDispute[];
}

export interface AdminOrderPayment {
  id: string;
  razorpay_payment_id: string | null;
  method: string | null;
  amount_paise: number;
  status: string;
  refunded_amount_paise: number;
  razorpay_fee_paise: number | null;
  razorpay_tax_paise: number | null;
  verified_via: string;
  captured_at: string | null;
  error_code: string | null;
  error_description: string | null;
}

export interface AdminOrderRefund {
  id: string;
  razorpay_refund_id: string | null;
  amount_paise: number;
  refund_type: 'full' | 'partial';
  reason: string;
  status: 'pending' | 'processed' | 'failed';
  failure_reason: string | null;
  processed_at: string | null;
  created_at: string;
}

export interface AdminOrderRecord {
  id: string;
  user_id: string;
  student_name: string | null;
  student_email: string | null;
  program_id: string | null;
  program_title: string | null;
  bundle_id: string | null;
  bundle_title: string | null;
  item_type: 'program' | 'bundle';
  item_title: string;
  razorpay_order_id: string | null;
  razorpay_payment_id: string | null;
  payment_method: string | null;
  verified_via: string | null;
  receipt: string | null;
  currency: string;
  subtotal_paise: number;
  discount_paise: number;
  gst_paise: number;
  gst_rate_percent: number;
  amount_paise: number;
  captured_amount_paise?: number | null;
  refunded_amount_paise: number;
  razorpay_fee_paise: number | null;
  razorpay_tax_paise: number | null;
  razorpay_mode: RazorpayMode;
  status: 'created' | 'paid' | 'failed' | 'refunded';
  fulfillment_status: 'pending' | 'fulfilled' | 'failed' | 'revoked' | 'refund_review';
  reconciliation_status: 'not_required' | 'pending' | 'reconciled' | 'mismatch' | 'failed';
  refund_status: 'none' | 'pending' | 'partial' | 'full' | 'failed';
  dispute_status: 'none' | 'created' | 'under_review' | 'won' | 'lost' | 'closed';
  failure_reason: string | null;
  item_snapshot: Record<string, unknown>;
  paid_at: string | null;
  reconciled_at: string | null;
  created_at: string;
  payments: AdminOrderPayment[];
  refunds: AdminOrderRefund[];
}

export interface AdminRevenueStats {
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
}

export interface CreateRefundRequest {
  order_id: string;
  payment_id?: string;
  amount_paise: number;
  reason: string;
  confirm: true;
  idempotency_key?: string;
}

export interface CreateRefundResponse {
  ok: boolean;
  error?: string;
  message?: string;
  duplicate?: boolean;
  is_full_refund?: boolean;
  total_refunded_paise?: number;
  revoked_enrollments?: number;
  refund?: AdminOrderRefund;
}

export type AdminRefundNoticeTone = 'success' | 'warning' | 'error';

export interface AdminRefundNotice {
  status: 'pending' | 'processed_full' | 'processed_partial' | 'failed';
  tone: AdminRefundNoticeTone;
  message: string;
}

/**
 * Classifies an Admin Studio create-refund response strictly by refund status
 * so pending and failed refunds are never mislabelled as partial refunds.
 */
export function formatAdminRefundNotice(res: CreateRefundResponse): AdminRefundNotice {
  if (!res.ok) {
    return {
      status: 'failed',
      tone: 'error',
      message: 'Refund failed. Please review the gateway response.',
    };
  }

  const refundStatus = String(res.refund?.status || '').toLowerCase();
  if (refundStatus === 'failed') {
    return {
      status: 'failed',
      tone: 'error',
      message: 'Refund failed. Please review the gateway response.',
    };
  }

  // Must evaluate pending before is_full_refund (which is false while un-processed).
  if (refundStatus === 'pending') {
    return {
      status: 'pending',
      tone: 'warning',
      message: 'Refund initiated. Awaiting Razorpay confirmation.',
    };
  }

  const isProcessedFull =
    res.is_full_refund === true ||
    (res.is_full_refund !== false && res.refund?.refund_type === 'full');

  if (refundStatus === 'processed' || refundStatus === '') {
    if (isProcessedFull) {
      return {
        status: 'processed_full',
        tone: 'success',
        message: 'Full refund successful. Enrollment access revoked.',
      };
    }
    if (
      refundStatus === 'processed' ||
      res.is_full_refund === false ||
      res.refund?.refund_type === 'partial'
    ) {
      return {
        status: 'processed_partial',
        tone: 'warning',
        message: 'Partial refund processed. Administrator review required.',
      };
    }
  }

  return {
    status: 'pending',
    tone: 'warning',
    message: 'Refund initiated. Awaiting Razorpay confirmation.',
  };
}

export function hasPendingOrderRefund(
  order: Pick<AdminOrderRecord, 'refund_status' | 'refunds'>
): boolean {
  if (order.refund_status === 'pending') return true;
  return Boolean(order.refunds?.some((r) => String(r.status || '').toLowerCase() === 'pending'));
}

export function getOrderCapturedAmountPaise(order: {
  amount_paise: number;
  captured_amount_paise?: number | null;
  payments?: Array<{ amount_paise?: number | null; status?: string | null }> | null;
}): number {
  const explicitCaptured = Number(order.captured_amount_paise || 0);
  if (Number.isFinite(explicitCaptured) && explicitCaptured > 0) {
    return explicitCaptured;
  }
  const paymentRow =
    order.payments?.find((p) =>
      ['captured', 'refunded', 'partially_refunded'].includes(String(p.status || '').toLowerCase())
    ) || order.payments?.[0];
  const paymentAmount = Number(paymentRow?.amount_paise || 0);
  if (Number.isFinite(paymentAmount) && paymentAmount > 0) {
    return paymentAmount;
  }
  return Math.max(0, Number(order.amount_paise || 0));
}

export function formatInrFromPaise(paise: number | null | undefined): string {
  const safe = Number.isFinite(Number(paise)) ? Number(paise) : 0;
  const rupees = safe / 100;
  const hasFraction = safe % 100 !== 0;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: hasFraction ? 2 : 0,
  }).format(rupees);
}

export function calculateOrderBreakdown(params: {
  subtotalPaise: number;
  discountPaise?: number;
  gstEnabled?: boolean;
  gstRatePercent?: number;
}): OrderBreakdown {
  const subtotalPaise = Math.max(0, Math.round(params.subtotalPaise || 0));
  const rawDiscount = Math.max(0, Math.round(params.discountPaise || 0));
  const discountPaise = Math.min(subtotalPaise, rawDiscount);
  const taxablePaise = Math.max(0, subtotalPaise - discountPaise);
  const gstEnabled = Boolean(params.gstEnabled);
  const gstRatePercent = gstEnabled ? Math.max(0, Number(params.gstRatePercent || 0)) : 0;
  const gstPaise =
    gstEnabled && taxablePaise > 0 && gstRatePercent > 0
      ? Math.round((taxablePaise * gstRatePercent) / 100)
      : 0;
  return {
    subtotalPaise,
    discountPaise,
    taxablePaise,
    gstRatePercent,
    gstPaise,
    payablePaise: taxablePaise + gstPaise,
  };
}

let razorpayScriptPromise: Promise<boolean> | null = null;
export const RAZORPAY_CHECKOUT_SCRIPT_URL = 'https://checkout.razorpay.com/v1/checkout.js';

export function resetRazorpayScriptLoaderForTests(): void {
  razorpayScriptPromise = null;
}

export function loadRazorpayCheckoutScript(): Promise<boolean> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(false);
  }
  if ((window as unknown as { Razorpay?: unknown }).Razorpay) {
    return Promise.resolve(true);
  }
  if (razorpayScriptPromise) {
    return razorpayScriptPromise;
  }

  razorpayScriptPromise = new Promise<boolean>((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${RAZORPAY_CHECKOUT_SCRIPT_URL}"]`
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(Boolean((window as unknown as { Razorpay?: unknown }).Razorpay)));
      existing.addEventListener('error', () => {
        razorpayScriptPromise = null;
        resolve(false);
      });
      return;
    }

    const script = document.createElement('script');
    script.src = RAZORPAY_CHECKOUT_SCRIPT_URL;
    script.async = true;
    script.onload = () => {
      resolve(Boolean((window as unknown as { Razorpay?: unknown }).Razorpay));
    };
    script.onerror = () => {
      razorpayScriptPromise = null;
      resolve(false);
    };
    document.head.appendChild(script);
  });

  return razorpayScriptPromise;
}

export async function fetchPublicSiteSettings(
  supabase: SupabaseClient
): Promise<PublicSiteSettings | null> {
  try {
    const { data, error } = await (supabase.rpc as any)('get_public_site_settings');
    if (error || !data) return null;
    return data as PublicSiteSettings;
  } catch {
    return null;
  }
}

const SESSION_EXPIRY_BUFFER_SECONDS = 60;

async function getValidAccessToken(
  supabase: SupabaseClient,
  forceRefresh = false
): Promise<string | null> {
  const auth = (supabase as unknown as { auth?: SupabaseClient['auth'] })?.auth;
  if (!auth) return null;

  if (!forceRefresh && typeof auth.getSession === 'function') {
    const { data, error } = await auth.getSession();
    const session = data?.session;
    if (!error && session?.access_token) {
      const nowSec = Math.floor(Date.now() / 1000);
      const isExpiringSoon =
        typeof session.expires_at === 'number' &&
        session.expires_at <= nowSec + SESSION_EXPIRY_BUFFER_SECONDS;
      if (!isExpiringSoon) {
        return session.access_token;
      }
    }
  }

  if (typeof auth.refreshSession === 'function') {
    const { data: refreshed, error: refreshErr } = await auth.refreshSession();
    if (!refreshErr && refreshed?.session?.access_token) {
      return refreshed.session.access_token;
    }
  }

  if (!forceRefresh && typeof auth.getSession === 'function') {
    const { data } = await auth.getSession();
    if (data?.session?.access_token) {
      return data.session.access_token;
    }
  }

  return null;
}

async function parseFunctionResponse<T extends { ok?: boolean; error?: string; message?: string }>(
  invokeRes: { data: unknown; error: { message?: string; context?: Response } | null },
  fallbackError: string
): Promise<T> {
  if (invokeRes.error) {
    let parsedBody: Record<string, unknown> | null = null;
    try {
      const ctx = invokeRes.error.context;
      if (ctx) {
        const readable = typeof ctx.clone === 'function' ? ctx.clone() : ctx;
        if (typeof readable.json === 'function') {
          parsedBody = (await readable.json()) as Record<string, unknown>;
        }
      }
    } catch {
      // ignore non-JSON body
    }
    return {
      ok: false,
      error: (parsedBody?.error as string) || 'FUNCTION_ERROR',
      message: (parsedBody?.message as string) || invokeRes.error.message || fallbackError,
    } as T;
  }
  return (invokeRes.data || { ok: false, message: fallbackError }) as T;
}

async function invokeAuthenticatedPaymentFunction<
  T extends { ok?: boolean; error?: string; message?: string }
>(
  supabase: SupabaseClient,
  functionName: string,
  payload: unknown,
  fallbackError: string,
  extraHeaders?: Record<string, string>
): Promise<T> {
  const token = await getValidAccessToken(supabase, false);
  if (!token) {
    return {
      ok: false,
      error: 'UNAUTHORIZED',
      message: 'Your session has expired. Please sign in again.',
    } as T;
  }

  const invokeWithToken = (accessToken: string) =>
    supabase.functions.invoke(functionName, {
      body: payload as Record<string, unknown>,
      headers: {
        ...(extraHeaders ?? {}),
        Authorization: `Bearer ${accessToken}`,
      },
    });

  let res = await invokeWithToken(token);
  const errStatus = (res.error as { context?: { status?: number } } | null)?.context?.status;
  if (res.error && errStatus === 401) {
    const refreshedToken = await getValidAccessToken(supabase, true);
    if (refreshedToken && refreshedToken !== token) {
      res = await invokeWithToken(refreshedToken);
    }
  }

  return parseFunctionResponse<T>(res, fallbackError);
}

export async function createCheckoutOrder(
  supabase: SupabaseClient,
  payload: CreateOrderRequest
): Promise<CreateOrderResponse> {
  return invokeAuthenticatedPaymentFunction<CreateOrderResponse>(
    supabase,
    'create-order',
    payload,
    'Unable to initialize checkout order.',
    payload.idempotency_key ? { 'x-idempotency-key': payload.idempotency_key } : undefined
  );
}

export async function verifyCheckoutPayment(
  supabase: SupabaseClient,
  payload: VerifyPaymentRequest
): Promise<VerifyPaymentResponse> {
  return invokeAuthenticatedPaymentFunction<VerifyPaymentResponse>(
    supabase,
    'verify-payment',
    payload,
    'Unable to verify payment with gateway.'
  );
}

export async function fetchAdminReconciliationOverview(
  supabase: SupabaseClient
): Promise<AdminReconciliationOverview> {
  const { data, error } = await (supabase.rpc as any)('admin_reconciliation_overview');
  if (error || !data) {
    throw new Error(error?.message || 'Unable to load payment reconciliation health overview.');
  }
  return data as AdminReconciliationOverview;
}

export async function reconcileStudentOrAdminOrders(
  supabase: SupabaseClient,
  payload: { order_id?: string; limit?: number }
): Promise<ReconcileOrdersResponse> {
  return invokeAuthenticatedPaymentFunction<ReconcileOrdersResponse>(
    supabase,
    'reconcile-orders',
    payload,
    'Unable to reconcile order status.'
  );
}

export async function adminCreateRefund(
  supabase: SupabaseClient,
  payload: CreateRefundRequest
): Promise<CreateRefundResponse> {
  return invokeAuthenticatedPaymentFunction<CreateRefundResponse>(
    supabase,
    'create-refund',
    payload,
    'Refund initiation failed.',
    payload.idempotency_key ? { 'x-idempotency-key': payload.idempotency_key } : undefined
  );
}

export function buildOrdersCsvContent(orders: AdminOrderRecord[]): string {
  const headers = [
    'Order ID',
    'Created At',
    'Student Name',
    'Student Email',
    'Item Type',
    'Course / Bundle',
    'Razorpay Mode',
    'Razorpay Order ID',
    'Razorpay Payment ID',
    'Method',
    'Subtotal (INR)',
    'Discount (INR)',
    'GST (INR)',
    'Order Total (INR)',
    'Captured at Gateway (INR)',
    'Refunded (INR)',
    'Gateway Fee (incl. GST) (INR)',
    'Order Status',
    'Fulfillment Status',
    'Reconciliation Status',
    'Refund Status',
  ];

  const paiseToInr = (p: number | null | undefined) =>
    p === null || p === undefined ? '' : (Number(p) / 100).toFixed(2);

  const rows = orders.map((o) => {
    const capturedPaise = getOrderCapturedAmountPaise(o);
    return [
      o.id,
      o.created_at,
      o.student_name || '',
      o.student_email || '',
      o.item_type || 'program',
      o.item_title || o.program_title || o.bundle_title || '',
      o.razorpay_mode || 'test',
      o.razorpay_order_id || '',
      o.razorpay_payment_id || '',
      o.payment_method || '',
      paiseToInr(o.subtotal_paise),
      paiseToInr(o.discount_paise),
      paiseToInr(o.gst_paise),
      paiseToInr(o.amount_paise),
      paiseToInr(capturedPaise),
      paiseToInr(o.refunded_amount_paise),
      // Razorpay payment.fee already includes payment.tax (GST on fee)
      o.razorpay_fee_paise !== null && o.razorpay_fee_paise !== undefined
        ? paiseToInr(o.razorpay_fee_paise)
        : '',
      o.status,
      o.fulfillment_status,
      o.reconciliation_status,
      o.refund_status,
    ];
  });

  return generateCsv(headers, rows);
}
