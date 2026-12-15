import React, { useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  useAuth,
  Button,
  Badge,
  ErrorDetailsAlert,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogBody,
  DialogFooter,
} from '@abrainoconscious/ui';
import {
  adminCreateRefund,
  buildOrdersCsvContent,
  downloadCsv,
  fetchAdminOrders,
  fetchAdminReconciliationOverview,
  fetchAdminRevenueStats,
  fetchPublicSiteSettings,
  formatAdminRefundNotice,
  formatDateIST,
  formatInrFromPaise,
  getOrderCapturedAmountPaise,
  hasPendingOrderRefund,
  reconcileStudentOrAdminOrders,
  type AdminOrderRecord,
  type AdminRefundNoticeTone,
} from '@abrainoconscious/shared';
import { isAdminPaymentsEnabled } from '../lib/env';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Bell,
  CheckCircle2,
  Clock,
  CreditCard,
  Download,
  Eye,
  Info,
  Loader2,
  Lock,
  Package,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  TrendingUp,
  XCircle,
} from 'lucide-react';

export const AdminPaymentsPage: React.FC = () => {
  const { supabase, profile } = useAuth();
  const queryClient = useQueryClient();
  const clientPaymentsFlag = isAdminPaymentsEnabled();

  // Filter & Pagination States
  const [dateRange, setDateRange] = useState<'today' | '7d' | '30d' | '90d' | 'all'>('30d');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [refundFilter, setRefundFilter] = useState<string>('all');
  const [itemTypeFilter, setItemTypeFilter] = useState<string>('all');
  const [modeFilter, setModeFilter] = useState<string>('all');
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [page, setPage] = useState(0);
  const pageSize = 20;

  // Detail & Refund Dialog States
  const [selectedOrder, setSelectedOrder] = useState<AdminOrderRecord | null>(null);
  const [refundTargetOrder, setRefundTargetOrder] = useState<AdminOrderRecord | null>(null);
  const [refundMode, setRefundMode] = useState<'full' | 'partial'>('full');
  const [refundAmountRupees, setRefundAmountRupees] = useState<string>('');
  const [refundReason, setRefundReason] = useState<string>('');
  const [refundConfirmed, setRefundConfirmed] = useState<boolean>(false);
  const [refundError, setRefundError] = useState<string | null>(null);
  const [reconcileNotice, setReconcileNotice] = useState<string | null>(null);
  const [reconcileTone, setReconcileTone] = useState<AdminRefundNoticeTone>('warning');

  const isAdmin = profile?.role === 'admin';

  // Fetch public site settings (shows backend payments toggle & mode)
  const { data: siteSettings } = useQuery({
    queryKey: ['admin-public-site-settings'],
    queryFn: () => fetchPublicSiteSettings(supabase),
    enabled: Boolean(isAdmin),
    staleTime: 1000 * 30,
  });

  // 1. Fetch Real Revenue & Order Telemetry
  const {
    data: revenueStats,
    isLoading: isLoadingStats,
    isError: isStatsError,
    error: statsError,
    refetch: refetchStats,
  } = useQuery({
    queryKey: ['admin-revenue-stats', dateRange],
    queryFn: () => fetchAdminRevenueStats(supabase, dateRange),
    enabled: Boolean(isAdmin),
    staleTime: 1000 * 30,
  });

  // 2. Fetch Filtered Orders & Payments Ledger
  const {
    data: ordersData,
    isLoading: isLoadingOrders,
    isError: isOrdersError,
    error: ordersError,
    refetch: refetchOrders,
    isFetching: isFetchingOrders,
  } = useQuery({
    queryKey: [
      'admin-orders-ledger',
      searchQuery,
      statusFilter,
      refundFilter,
      itemTypeFilter,
      modeFilter,
      dateFrom,
      dateTo,
      page,
    ],
    queryFn: () =>
      fetchAdminOrders(supabase, {
        search: searchQuery || undefined,
        status: statusFilter !== 'all' ? statusFilter : undefined,
        refundStatus: refundFilter !== 'all' ? refundFilter : undefined,
        itemType: itemTypeFilter !== 'all' ? itemTypeFilter : undefined,
        razorpayMode: modeFilter !== 'all' ? modeFilter : undefined,
        dateFrom: dateFrom ? new Date(`${dateFrom}T00:00:00+05:30`).toISOString() : undefined,
        dateTo: dateTo ? new Date(`${dateTo}T23:59:59+05:30`).toISOString() : undefined,
        limit: pageSize,
        offset: page * pageSize,
      }),
    enabled: Boolean(isAdmin),
    staleTime: 1000 * 20,
  });

  // 3. Fetch Waitlist / Payment Interest Signups
  const {
    data: waitlistData = [],
    isLoading: isLoadingWaitlist,
    refetch: refetchWaitlist,
  } = useQuery({
    queryKey: ['admin-payment-interest'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('payment_interest')
        .select('id, email, phone, notified_at, created_at, program_id, programs ( id, title, slug )')
        .order('created_at', { ascending: false })
        .limit(100);
      if (error) return [];
      return data || [];
    },
    enabled: Boolean(isAdmin),
    staleTime: 1000 * 60,
  });

  // 4. Fetch Scheduled Reconciliation Health, Attention Queue, and Disputes
  const {
    data: reconciliationOverview,
    isLoading: isLoadingReconcileHealth,
    refetch: refetchReconcileHealth,
  } = useQuery({
    queryKey: ['admin-reconciliation-overview'],
    queryFn: () => fetchAdminReconciliationOverview(supabase),
    enabled: Boolean(isAdmin),
    staleTime: 1000 * 20,
  });

  // Reconcile single or batch open orders
  const reconcileMutation = useMutation({
    mutationFn: async (orderId?: string) =>
      reconcileStudentOrAdminOrders(supabase, orderId ? { order_id: orderId } : { limit: 20 }),
    onSuccess: async (res, orderId) => {
      if (!res.ok) {
        setReconcileTone('error');
        setReconcileNotice(res.message || 'Gateway reconciliation failed.');
        return;
      }
      if (res.skipped) {
        setReconcileTone('warning');
        setReconcileNotice(
          `Another reconciliation run is currently executing (${res.reason || 'locked'}). Please retry in a few seconds.`
        );
        return;
      }
      const fulfilled =
        typeof res.fulfilled === 'number'
          ? res.fulfilled
          : (res.results || []).filter((r) => r.outcome === 'fulfilled').length;
      const disputesNote =
        res.disputes_api_status === 'unsupported'
          ? ' Disputes API is unavailable on this Razorpay account.'
          : typeof res.disputes_updated === 'number' && res.disputes_updated > 0
            ? ` Disputes updated: ${res.disputes_updated}.`
            : '';
      const targetNote = orderId ? `Order ${orderId.slice(0, 8)}: ` : '';
      setReconcileTone('success');
      setReconcileNotice(
        `${targetNote}Checked ${res.checked || 0} order(s) and reconciled ${res.refunds_reconciled || 0} refund update(s). Newly fulfilled: ${fulfilled}.${disputesNote}`
      );
      await queryClient.invalidateQueries({ queryKey: ['admin-orders-ledger'] });
      await queryClient.invalidateQueries({ queryKey: ['admin-revenue-stats'] });
      await queryClient.invalidateQueries({ queryKey: ['admin-overview-stats'] });
      await queryClient.invalidateQueries({ queryKey: ['admin-reconciliation-overview'] });
    },
  });

  // Refund mutation (admin-only Edge Function with explicit confirmation & idempotency)
  const refundMutation = useMutation({
    mutationFn: async () => {
      if (!refundTargetOrder) throw new Error('No target order selected.');
      const parsedRupees = Number(refundAmountRupees);
      if (!Number.isFinite(parsedRupees) || parsedRupees <= 0) {
        throw new Error('Enter a valid positive refund amount in INR.');
      }
      const amountPaise = Math.round(parsedRupees * 100);
      return adminCreateRefund(supabase, {
        order_id: refundTargetOrder.id,
        payment_id: refundTargetOrder.payments?.[0]?.id,
        amount_paise: amountPaise,
        reason: refundReason.trim(),
        confirm: true,
        idempotency_key: `admin_rf_${refundTargetOrder.id}_${amountPaise}_${Date.now()}`,
      });
    },
    onSuccess: async (res) => {
      const notice = formatAdminRefundNotice(res);
      if (!res.ok) {
        const detail = res.message ? `${notice.message} (${res.message})` : notice.message;
        setRefundError(detail);
        setReconcileTone('error');
        setReconcileNotice(notice.message);
        return;
      }
      setRefundTargetOrder(null);
      setSelectedOrder(null);
      setRefundReason('');
      setRefundConfirmed(false);
      setRefundError(null);
      setReconcileTone(notice.tone);
      setReconcileNotice(notice.message);
      await queryClient.invalidateQueries({ queryKey: ['admin-orders-ledger'] });
      await queryClient.invalidateQueries({ queryKey: ['admin-revenue-stats'] });
      await queryClient.invalidateQueries({ queryKey: ['admin-overview-stats'] });
      await queryClient.invalidateQueries({ queryKey: ['admin-reconciliation-overview'] });
    },
    onError: (err: any) => {
      const message = err?.message || '';
      const notice = formatAdminRefundNotice({ ok: false, message });
      setRefundError(message ? `${notice.message} (${message})` : notice.message);
      setReconcileTone('error');
      setReconcileNotice(notice.message);
    },
  });

  // Toggle backend site_settings.payments_enabled (requires backend Edge secrets as well)
  const toggleBackendPaymentsMutation = useMutation({
    mutationFn: async (nextEnabled: boolean) => {
      const { error } = await (supabase.rpc as any)('admin_update_site_settings', {
        p_settings: { payments_enabled: nextEnabled },
      });
      if (error) throw error;
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['admin-public-site-settings'] });
    },
  });

  const orders: AdminOrderRecord[] = ordersData?.orders || [];
  const totalOrdersCount = ordersData?.total_count || 0;

  const remainingRefundablePaise = useMemo(() => {
    if (!refundTargetOrder) return 0;
    const capturedPaise = getOrderCapturedAmountPaise(refundTargetOrder);
    return Math.max(
      0,
      capturedPaise - Number(refundTargetOrder.refunded_amount_paise || 0)
    );
  }, [refundTargetOrder]);

  if (profile && profile.role !== 'admin') {
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center p-6 text-center text-white">
        <div className="max-w-md rounded-2xl border border-rose-500/30 bg-[#081619] p-8 shadow-2xl space-y-4">
          <div className="h-12 w-12 rounded-full bg-rose-500/20 text-rose-400 mx-auto flex items-center justify-center">
            <Lock className="h-6 w-6" />
          </div>
          <h2 className="font-serif text-2xl font-bold text-white">Administrator Access Required</h2>
          <p className="text-xs text-[#8D9FA4] leading-relaxed">
            Payment ledger records, revenue metrics, and refunds are restricted exclusively to Super Administrators. Staff accounts cannot access financial details.
          </p>
        </div>
      </div>
    );
  }

  const handleOpenRefundModal = (order: AdminOrderRecord) => {
    const remaining = Math.max(
      0,
      getOrderCapturedAmountPaise(order) - (order.refunded_amount_paise || 0)
    );
    setRefundTargetOrder(order);
    setRefundMode('full');
    setRefundAmountRupees((remaining / 100).toFixed(remaining % 100 === 0 ? 0 : 2));
    setRefundReason('');
    setRefundConfirmed(false);
    setRefundError(null);
  };

  const handleExportCsv = () => {
    if (orders.length === 0) return;
    const csv = buildOrdersCsvContent(orders);
    downloadCsv(`abraino-orders-${new Date().toISOString().slice(0, 10)}.csv`, csv);
  };

  const getOrderStatusBadge = (o: AdminOrderRecord) => {
    const pendingRefund = hasPendingOrderRefund(o);
    if (o.status === 'paid' && o.refund_status === 'partial') {
      return (
        <div className="flex flex-wrap items-center gap-1">
          <Badge variant="amber">Partial Refund</Badge>
          {pendingRefund && <Badge variant="amber">Refund Pending</Badge>}
        </div>
      );
    }
    if (o.status === 'paid' && pendingRefund) {
      return <Badge variant="amber">Refund Pending</Badge>;
    }
    switch (o.status) {
      case 'paid':
        return (
          <Badge variant="teal" className="flex items-center gap-1 w-fit">
            <CheckCircle2 className="h-3 w-3" /> Captured
          </Badge>
        );
      case 'created':
        return <Badge variant="amber">Pending</Badge>;
      case 'failed':
        return (
          <Badge variant="outline" className="flex items-center gap-1 w-fit border-rose-500/40 bg-rose-500/10 text-rose-300">
            <XCircle className="h-3 w-3" /> Failed
          </Badge>
        );
      case 'refunded':
        return <Badge variant="neutral">Refunded</Badge>;
      default:
        return <Badge variant="neutral">{o.status}</Badge>;
    }
  };

  const refreshAll = () => {
    refetchStats();
    refetchOrders();
    refetchWaitlist();
    refetchReconcileHealth();
  };

  const totalPages = Math.max(1, Math.ceil(totalOrdersCount / pageSize));

  return (
    <div className="space-y-6 pb-20">
      {/* Page Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[#1A373E] pb-6">
        <div className="min-w-0">
          <h1 className="font-serif text-2xl sm:text-3xl font-bold text-white flex flex-wrap items-center gap-2">
            <CreditCard className="h-7 w-7 text-amber-500 shrink-0" />
            <span>Payments & Orders Ledger</span>
          </h1>
          <p className="text-xs text-[#8D9FA4] mt-1">
            Razorpay transactions, fulfillment verification, reconciliation, CSV export, and controlled refunds.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button
            variant="outline"
            size="sm"
            onClick={() => reconcileMutation.mutate(undefined)}
            disabled={reconcileMutation.isPending}
            className="border-[#1A373E] bg-[#0E2024] text-xs text-[#E1E8EA]"
          >
            {reconcileMutation.isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
            ) : (
              <ShieldCheck className="h-3.5 w-3.5 mr-1.5 text-amber-400" />
            )}
            <span>Reconcile Pending</span>
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={handleExportCsv}
            disabled={orders.length === 0}
            className="border-[#1A373E] bg-[#0E2024] text-xs text-[#E1E8EA]"
          >
            <Download className="h-3.5 w-3.5 mr-1.5" />
            <span>Export CSV</span>
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={refreshAll}
            disabled={isFetchingOrders}
            className="border-[#1A373E] bg-[#0E2024] text-xs text-[#8D9FA4] hover:text-white"
          >
            <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${isFetchingOrders ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </Button>
        </div>
      </div>

      {/* Environment & Kill-Switch Banner */}
      <div className="rounded-xl border border-[#1A373E] bg-[#081619] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <Info className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1 text-xs">
            <div className="font-semibold text-white flex flex-wrap items-center gap-2">
              <span>Checkout Controls Status:</span>
              <Badge variant={clientPaymentsFlag ? 'teal' : 'amber'}>
                Frontend Build: {clientPaymentsFlag ? 'ENABLED' : 'PAUSED'}
              </Badge>
              <Badge variant={siteSettings?.payments_enabled ? 'teal' : 'amber'}>
                Backend Switch: {siteSettings?.payments_enabled ? 'ENABLED' : 'PAUSED'}
              </Badge>
              <Badge
                variant={siteSettings?.razorpay_mode === 'live' ? 'outline' : 'neutral'}
                className={
                  siteSettings?.razorpay_mode === 'live'
                    ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                    : undefined
                }
              >
                Gateway Mode: {(siteSettings?.razorpay_mode || 'test').toUpperCase()}
              </Badge>
            </div>
            <p className="text-[11px] text-[#8D9FA4]">
              Paid checkout requires both the backend Edge secret (`PAYMENTS_ENABLED=true`), the platform database toggle, and a `VITE_PAYMENTS_ENABLED=true` build.
            </p>
          </div>
        </div>

        {siteSettings && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => toggleBackendPaymentsMutation.mutate(!siteSettings.payments_enabled)}
            disabled={toggleBackendPaymentsMutation.isPending}
            className="border-[#1A373E] text-xs shrink-0"
          >
            {siteSettings.payments_enabled ? 'Pause Backend Payments' : 'Enable Backend Payments'}
          </Button>
        )}
      </div>

      {reconcileNotice && (
        <div
          role={reconcileTone === 'error' ? 'alert' : 'status'}
          data-testid="admin-reconcile-notice"
          className={`rounded-xl border p-3.5 text-xs flex items-center justify-between gap-3 ${
            reconcileTone === 'success'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
              : reconcileTone === 'error'
                ? 'border-rose-500/30 bg-rose-500/10 text-rose-200'
                : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
          }`}
        >
          <span>{reconcileNotice}</span>
          <button
            type="button"
            onClick={() => setReconcileNotice(null)}
            className="font-semibold text-white hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Scheduled Server-Side Reconciliation & Disputes Health */}
      <div className="rounded-2xl border border-[#1A373E] bg-[#081619] p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <h2 className="font-serif text-base font-bold text-white flex flex-wrap items-center gap-2">
              <Activity className="h-4 w-4 text-emerald-400 shrink-0" />
              <span>Automated Reconciliation Health</span>
              {reconciliationOverview?.scheduler.cron_active ? (
                <Badge variant="teal">
                  pg_cron {reconciliationOverview.scheduler.cron_schedule || '*/2 * * * *'}
                </Badge>
              ) : (
                <Badge variant="amber">Scheduler Inactive / Local</Badge>
              )}
              <Badge
                variant={
                  reconciliationOverview?.scheduler.vault_cron_secret_set &&
                  reconciliationOverview?.scheduler.vault_edge_url_set
                    ? 'teal'
                    : 'amber'
                }
              >
                {reconciliationOverview?.scheduler.vault_cron_secret_set &&
                reconciliationOverview?.scheduler.vault_edge_url_set
                  ? 'Vault Secrets Ready'
                  : 'Vault Setup Pending'}
              </Badge>
              <Badge variant="neutral">Webhooks Optional</Badge>
            </h2>
            <p className="text-[11px] text-[#8D9FA4]">
              Checks unresolved payments, refunds, and supported disputes directly against Razorpay APIs every 2 minutes even if Checkout callbacks drop or new purchases are paused.
            </p>
          </div>

          <Button
            variant="outline"
            size="sm"
            onClick={() => reconcileMutation.mutate(undefined)}
            disabled={reconcileMutation.isPending}
            className="border-[#1A373E] bg-[#040C0E] text-xs text-[#E1E8EA] shrink-0"
          >
            {reconcileMutation.isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5 mr-1.5 text-amber-400" />
            )}
            <span>Run Full Reconciliation</span>
          </Button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-3.5 space-y-1">
            <div className="text-[11px] text-[#8D9FA4] flex items-center gap-1.5">
              <Clock className="h-3.5 w-3.5 text-cyan-400" />
              <span>Last Execution</span>
            </div>
            <div className="font-semibold text-white">
              {isLoadingReconcileHealth
                ? '...'
                : reconciliationOverview?.last_run?.started_at
                  ? formatDateIST(reconciliationOverview.last_run.started_at)
                  : 'Not run yet'}
            </div>
            <div className="text-[10px] text-[#8D9FA4]">
              {reconciliationOverview?.last_run
                ? `${reconciliationOverview.last_run.trigger_source} · ${reconciliationOverview.last_run.status}`
                : 'Awaiting first run'}
            </div>
          </div>

          <div className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-3.5 space-y-1">
            <div className="text-[11px] text-[#8D9FA4] flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              <span>Last Successful Run</span>
            </div>
            <div className="font-semibold text-white">
              {isLoadingReconcileHealth
                ? '...'
                : reconciliationOverview?.last_success_run?.completed_at
                  ? formatDateIST(reconciliationOverview.last_success_run.completed_at)
                  : 'None recorded yet'}
            </div>
            <div className="text-[10px] text-[#8D9FA4]">
              {reconciliationOverview?.last_success_run
                ? `Fulfilled ${reconciliationOverview.last_success_run.orders_fulfilled} · Refunds ${reconciliationOverview.last_success_run.refunds_updated}`
                : 'Trigger Run Full Reconciliation or schedule cron'}
            </div>
          </div>

          <div className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-3.5 space-y-1">
            <div className="text-[11px] text-[#8D9FA4]">Pending Queue</div>
            <div className="font-semibold text-amber-300">
              {reconciliationOverview?.counts.pending_orders ?? 0} Pending ·{' '}
              {reconciliationOverview?.counts.pending_refunds ?? 0} Refunds
            </div>
            <div className="text-[10px] text-[#8D9FA4]">
              {reconciliationOverview?.counts.failed_retryable_orders ?? 0} recent failed awaiting delayed-capture check
            </div>
          </div>

          <div className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-3.5 space-y-1">
            <div className="text-[11px] text-[#8D9FA4]">Errors &amp; Disputes</div>
            <div className="font-semibold text-rose-300">
              {(reconciliationOverview?.counts.mismatch_orders ?? 0) +
                (reconciliationOverview?.counts.errored_orders ?? 0)}{' '}
              Error/Mismatch · {reconciliationOverview?.counts.unresolved_disputes ?? 0} Disputes
            </div>
            <div className="text-[10px] text-[#8D9FA4]">
              Disputes API: {reconciliationOverview?.last_run?.disputes_api_status || 'not_checked'}
            </div>
          </div>
        </div>

        {(reconciliationOverview?.last_run?.disputes_api_status === 'unsupported' ||
          reconciliationOverview?.last_run?.disputes_api_status === 'error') &&
          reconciliationOverview.last_run.disputes_api_message && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
              <span>{reconciliationOverview.last_run.disputes_api_message}</span>
            </div>
          )}

        {reconciliationOverview?.last_run?.error_summary && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200 flex items-start gap-2">
            <AlertCircle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
            <span>Last Run Errors: {reconciliationOverview.last_run.error_summary}</span>
          </div>
        )}

        {reconciliationOverview && reconciliationOverview.unresolved_disputes.length > 0 && (
          <div className="rounded-xl border border-rose-500/30 bg-[#040C0E] p-4 space-y-2 text-xs">
            <div className="font-bold text-rose-300 flex items-center gap-1.5">
              <AlertTriangle className="h-4 w-4" />
              <span>Unresolved Gateway Disputes ({reconciliationOverview.unresolved_disputes.length})</span>
            </div>
            <div className="divide-y divide-[#1A373E]/60">
              {reconciliationOverview.unresolved_disputes.map((d) => (
                <div key={d.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-mono text-white">
                      {d.razorpay_dispute_id} · {d.status.toUpperCase()}
                      {d.phase ? ` (${d.phase})` : ''}
                    </div>
                    <div className="text-[11px] text-[#8D9FA4]">
                      {d.student_name || d.student_email || 'Student'} · {d.item_title} · Pay{' '}
                      {d.razorpay_payment_id}
                      {d.reason_code ? ` · Reason ${d.reason_code}` : ''}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-bold text-rose-300">{formatInrFromPaise(d.amount_paise)}</div>
                    {d.respond_by && (
                      <div className="text-[10px] text-amber-300">
                        Respond by {formatDateIST(d.respond_by)}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {reconciliationOverview && reconciliationOverview.attention_orders.length > 0 && (
          <div className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-4 space-y-2 text-xs">
            <div className="font-bold text-white">
              Pending, Errored &amp; Review Queue ({reconciliationOverview.attention_orders.length})
            </div>
            <div className="divide-y divide-[#1A373E]/60">
              {reconciliationOverview.attention_orders.map((att) => (
                <div
                  key={att.id}
                  className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-white">
                        {att.student_name || att.student_email || 'Student'}
                      </span>
                      <span className="text-[#8D9FA4]">{att.item_title}</span>
                      <span className="font-mono text-[11px] text-amber-300">
                        {formatInrFromPaise(att.amount_paise)}
                      </span>
                      <Badge variant="outline" className="text-[10px]">
                        {att.status} / {att.reconciliation_status}
                      </Badge>
                    </div>
                    <div className="text-[11px] font-mono text-[#8D9FA4]">
                      Order {att.id.slice(0, 8)} · RZP {att.razorpay_order_id || '—'} · Attempts{' '}
                      {att.reconciliation_attempts}
                    </div>
                    {(att.last_reconciliation_error || att.failure_reason) && (
                      <div className="text-[11px] text-rose-300">
                        {att.last_reconciliation_error || att.failure_reason}
                      </div>
                    )}
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => reconcileMutation.mutate(att.id)}
                    disabled={reconcileMutation.isPending || !att.razorpay_order_id}
                    className="h-7 text-[11px] border-[#1A373E] shrink-0"
                  >
                    <RefreshCw className="h-3 w-3 mr-1" /> Retry
                  </Button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Range Filter Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex rounded-lg border border-[#1A373E] bg-[#0E2024] p-1 text-xs">
          {(['today', '7d', '30d', '90d', 'all'] as const).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setDateRange(r)}
              className={`px-3 py-1 rounded font-medium transition-colors uppercase ${
                dateRange === r ? 'bg-amber-500 text-black font-semibold' : 'text-[#8D9FA4] hover:text-white'
              }`}
            >
              {r === 'all' ? 'All Time' : r}
            </button>
          ))}
        </div>

        <p className="text-[11px] text-[#8D9FA4]">
          All revenue figures are calculated exclusively from verified captured orders and processed refund rows.
        </p>
      </div>

      {isStatsError && <ErrorDetailsAlert title="Unable to Load Financial Summary" error={statsError} />}

      {/* Financial Metrics Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-[#1A373E] bg-[#081619] p-5">
          <div className="flex items-center justify-between text-xs text-[#8D9FA4]">
            <span>Gross Captured Revenue</span>
            <TrendingUp className="h-4 w-4 text-emerald-400" />
          </div>
          <div className="font-serif text-3xl font-bold text-white mt-2">
            {isLoadingStats ? '...' : formatInrFromPaise(revenueStats?.range_gross_paise ?? 0)}
          </div>
          <div className="text-[10px] text-[#8D9FA4] mt-1">
            All-time gross: {formatInrFromPaise(revenueStats?.gross_revenue_paise ?? 0)}
          </div>
        </div>

        <div className="rounded-xl border border-[#1A373E] bg-[#081619] p-5">
          <div className="flex items-center justify-between text-xs text-[#8D9FA4]">
            <span>Refunded Amount</span>
            <RotateCcw className="h-4 w-4 text-rose-400" />
          </div>
          <div className="font-serif text-3xl font-bold text-rose-400 mt-2">
            {isLoadingStats ? '...' : formatInrFromPaise(revenueStats?.range_refunded_paise ?? 0)}
          </div>
          <div className="text-[10px] text-[#8D9FA4] mt-1">
            {revenueStats?.refunded_count || 0} refunded order(s) in range
          </div>
        </div>

        <div className="rounded-xl border border-[#1A373E] bg-[#081619] p-5">
          <div className="flex items-center justify-between text-xs text-[#8D9FA4]">
            <span>Net Collected Revenue</span>
            <CheckCircle2 className="h-4 w-4 text-amber-400" />
          </div>
          <div className="font-serif text-3xl font-bold text-amber-400 mt-2">
            {isLoadingStats ? '...' : formatInrFromPaise(revenueStats?.range_net_paise ?? 0)}
          </div>
          <div className="text-[10px] text-[#8D9FA4] mt-1">
            Gross minus processed refunds (excl. payouts)
          </div>
        </div>

        <div className="rounded-xl border border-[#1A373E] bg-[#081619] p-5">
          <div className="flex items-center justify-between text-xs text-[#8D9FA4]">
            <span>Recorded Gateway Fees</span>
            <CreditCard className="h-4 w-4 text-cyan-400" />
          </div>
          <div className="font-serif text-3xl font-bold text-white mt-2">
            {isLoadingStats ? '...' : formatInrFromPaise(revenueStats?.range_gateway_fee_paise ?? 0)}
          </div>
          <div className="text-[10px] text-[#8D9FA4] mt-1">
            Total Razorpay fee reported (incl. GST on fee); bank settlement in Razorpay Dashboard
          </div>
        </div>
      </div>

      {/* Status Counts Bar */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
        <div className="rounded-xl border border-[#1A373E] bg-[#081619] p-3.5 flex items-center justify-between">
          <span className="text-[#8D9FA4]">Successful</span>
          <span className="font-bold text-emerald-400">{revenueStats?.captured_count ?? 0}</span>
        </div>
        <div className="rounded-xl border border-[#1A373E] bg-[#081619] p-3.5 flex items-center justify-between">
          <span className="text-[#8D9FA4]">Pending</span>
          <span className="font-bold text-amber-400">{revenueStats?.pending_count ?? 0}</span>
        </div>
        <div className="rounded-xl border border-[#1A373E] bg-[#081619] p-3.5 flex items-center justify-between">
          <span className="text-[#8D9FA4]">Failed</span>
          <span className="font-bold text-rose-400">{revenueStats?.failed_count ?? 0}</span>
        </div>
        <div className="rounded-xl border border-[#1A373E] bg-[#081619] p-3.5 flex items-center justify-between">
          <span className="text-[#8D9FA4]">Checkout Success Rate</span>
          <span className="font-bold text-white">{revenueStats?.conversion_rate ?? 0}%</span>
        </div>
      </div>

      {/* Search & Multi-Facet Filter Bar */}
      <div className="rounded-xl border border-[#1A373E] bg-[#081619] p-4 grid grid-cols-1 md:grid-cols-6 gap-3 text-xs">
        <div className="md:col-span-2 relative">
          <Search className="h-3.5 w-3.5 text-[#8D9FA4] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setPage(0);
            }}
            placeholder="Search student, email, order or pay ID..."
            className="w-full rounded-lg border border-[#1A373E] bg-[#040C0E] pl-9 pr-3 py-2 text-xs text-white placeholder-[#556B71] focus:outline-none focus:border-amber-500/50"
          />
        </div>

        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(0);
          }}
          className="rounded-lg border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-xs text-white"
          aria-label="Filter by order status"
        >
          <option value="all">All Statuses</option>
          <option value="paid">Captured (Paid)</option>
          <option value="created">Pending</option>
          <option value="failed">Failed</option>
          <option value="refunded">Refunded</option>
        </select>

        <select
          value={refundFilter}
          onChange={(e) => {
            setRefundFilter(e.target.value);
            setPage(0);
          }}
          className="rounded-lg border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-xs text-white"
          aria-label="Filter by refund status"
        >
          <option value="all">All Refund States</option>
          <option value="none">No Refund</option>
          <option value="partial">Partial Refund</option>
          <option value="full">Full Refund</option>
          <option value="pending">Pending Refund</option>
        </select>

        <select
          value={modeFilter}
          onChange={(e) => {
            setModeFilter(e.target.value);
            setPage(0);
          }}
          className="rounded-lg border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-xs text-white"
          aria-label="Filter by Razorpay mode"
        >
          <option value="all">All Modes</option>
          <option value="live">Live Mode</option>
          <option value="test">Test Mode</option>
        </select>

        <select
          value={itemTypeFilter}
          onChange={(e) => {
            setItemTypeFilter(e.target.value);
            setPage(0);
          }}
          className="rounded-lg border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-xs text-white"
          aria-label="Filter by item type"
        >
          <option value="all">Courses & Bundles</option>
          <option value="program">Courses Only</option>
          <option value="bundle">Bundles Only</option>
        </select>

        <div className="md:col-span-6 flex flex-wrap items-center gap-3 pt-1">
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-[#8D9FA4]">From</span>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setPage(0);
              }}
              className="rounded-lg border border-[#1A373E] bg-[#040C0E] px-2.5 py-1.5 text-xs text-white"
            />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-[#8D9FA4]">To</span>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setPage(0);
              }}
              className="rounded-lg border border-[#1A373E] bg-[#040C0E] px-2.5 py-1.5 text-xs text-white"
            />
          </div>
          {(searchQuery || statusFilter !== 'all' || refundFilter !== 'all' || modeFilter !== 'all' || itemTypeFilter !== 'all' || dateFrom || dateTo) && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setSearchQuery('');
                setStatusFilter('all');
                setRefundFilter('all');
                setModeFilter('all');
                setItemTypeFilter('all');
                setDateFrom('');
                setDateTo('');
                setPage(0);
              }}
            >
              Reset Filters
            </Button>
          )}
        </div>
      </div>

      {isOrdersError && <ErrorDetailsAlert title="Unable to Load Orders" error={ordersError} />}

      {/* Orders Ledger Table */}
      <div className="rounded-2xl border border-[#1A373E] bg-[#081619] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[#1A373E] bg-[#040C0E] text-[#8D9FA4] uppercase text-[10px] tracking-wider">
                <th className="p-3.5">Date & Mode</th>
                <th className="p-3.5">Student</th>
                <th className="p-3.5">Item</th>
                <th className="p-3.5">Gateway IDs & Method</th>
                <th className="p-3.5 text-right">Amount / Refund</th>
                <th className="p-3.5">Fulfillment</th>
                <th className="p-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1A373E]">
              {isLoadingOrders ? (
                <tr>
                  <td colSpan={7} className="p-8 text-center text-[#8D9FA4]">
                    Loading transactions...
                  </td>
                </tr>
              ) : orders.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-10 text-center text-[#8D9FA4]">
                    No payment orders match the current filters.
                  </td>
                </tr>
              ) : (
                orders.map((order) => (
                  <tr key={order.id} className="hover:bg-[#0E2024]/40 transition-colors">
                    <td className="p-3.5 whitespace-nowrap">
                      <div className="text-white font-mono text-[11px]">
                        {formatDateIST(order.created_at)}
                      </div>
                      <div className="mt-1 flex items-center gap-1.5">
                        {getOrderStatusBadge(order)}
                        <span
                          className={`text-[9px] font-mono uppercase px-1.5 py-0.5 rounded ${
                            order.razorpay_mode === 'live'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-amber-500/15 text-amber-300'
                          }`}
                        >
                          {order.razorpay_mode}
                        </span>
                      </div>
                    </td>

                    <td className="p-3.5">
                      <div className="font-semibold text-white">
                        {order.student_name || 'Student'}
                      </div>
                      <div className="text-[11px] text-[#8D9FA4]">{order.student_email || '—'}</div>
                    </td>

                    <td className="p-3.5">
                      <div className="flex items-center gap-1.5 font-medium text-white">
                        {order.item_type === 'bundle' && (
                          <Package className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                        )}
                        <span>{order.item_title}</span>
                      </div>
                      <div className="text-[10px] font-mono text-[#8D9FA4]">
                        Order {order.id.slice(0, 8)}
                      </div>
                    </td>

                    <td className="p-3.5 font-mono text-[11px]">
                      <div className="text-[#E1E8EA]">{order.razorpay_order_id || '—'}</div>
                      <div className="text-[#8D9FA4]">
                        {order.razorpay_payment_id || '—'}
                        {order.payment_method ? ` · ${order.payment_method.toUpperCase()}` : ''}
                      </div>
                    </td>

                    <td className="p-3.5 text-right whitespace-nowrap">
                      <div className="font-bold text-white">
                        {formatInrFromPaise(order.amount_paise)}
                      </div>
                      {getOrderCapturedAmountPaise(order) > order.amount_paise && (
                        <div className="text-[10px] text-[#8D9FA4]">
                          Captured {formatInrFromPaise(getOrderCapturedAmountPaise(order))}
                        </div>
                      )}
                      {order.refunded_amount_paise > 0 && (
                        <div className="text-[10px] text-rose-400">
                          Refunded {formatInrFromPaise(order.refunded_amount_paise)}
                        </div>
                      )}
                    </td>

                    <td className="p-3.5 whitespace-nowrap">
                      <div className="capitalize text-white font-medium">
                        {order.fulfillment_status.replace('_', ' ')}
                      </div>
                      <div className="text-[10px] text-[#8D9FA4]">
                        Sync: {order.reconciliation_status}
                      </div>
                    </td>

                    <td className="p-3.5 text-right whitespace-nowrap">
                      <div className="flex items-center justify-end gap-1.5">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setSelectedOrder(order)}
                          className="h-7 text-[11px] border-[#1A373E]"
                        >
                          <Eye className="h-3 w-3 mr-1" /> Details
                        </Button>
                        {order.status === 'paid' &&
                          order.razorpay_payment_id &&
                          getOrderCapturedAmountPaise(order) >
                            (order.refunded_amount_paise || 0) && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => handleOpenRefundModal(order)}
                              className="h-7 text-[11px] border-rose-500/40 text-rose-300 hover:bg-rose-500/10"
                            >
                              Refund
                            </Button>
                          )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {totalOrdersCount > pageSize && (
          <div className="p-3.5 border-t border-[#1A373E] flex items-center justify-between text-xs text-[#8D9FA4]">
            <span>
              Page {page + 1} of {totalPages} ({totalOrdersCount} orders)
            </span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={page === 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
              >
                Previous
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={page + 1 >= totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Upcoming Cohort Waitlist Interest */}
      <div className="rounded-2xl border border-[#1A373E] bg-[#081619] p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-serif text-lg font-bold text-white flex items-center gap-2">
              <Bell className="h-5 w-5 text-amber-400" />
              <span>Waitlist & Payment Interest ({waitlistData.length})</span>
            </h2>
            <p className="text-xs text-[#8D9FA4] mt-0.5">
              Learners who requested notifications on paused programs.
            </p>
          </div>
        </div>

        {isLoadingWaitlist ? (
          <div className="text-xs text-[#8D9FA4]">Loading waitlist entries...</div>
        ) : waitlistData.length === 0 ? (
          <div className="text-xs text-[#8D9FA4]">No waitlist interest entries yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#1A373E] text-[10px] uppercase text-[#8D9FA4]">
                  <th className="py-2 pr-4">Program</th>
                  <th className="py-2 pr-4">Email</th>
                  <th className="py-2 pr-4">Phone</th>
                  <th className="py-2">Registered</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1A373E]/60">
                {waitlistData.slice(0, 25).map((item: any) => (
                  <tr key={item.id}>
                    <td className="py-2 pr-4 text-white font-medium">
                      {item.programs?.title || 'Program'}
                    </td>
                    <td className="py-2 pr-4 text-[#E1E8EA]">{item.email}</td>
                    <td className="py-2 pr-4 text-[#8D9FA4] font-mono">{item.phone || '—'}</td>
                    <td className="py-2 text-[#8D9FA4] font-mono">{formatDateIST(item.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Payment Details Modal */}
      <Dialog
        open={Boolean(selectedOrder)}
        onOpenChange={(open) => {
          if (!open) setSelectedOrder(null);
        }}
      >
        <DialogContent className="max-w-2xl bg-[#081619] border border-[#1A373E] text-white">
          <DialogHeader>
            <DialogTitle className="font-serif text-xl font-bold text-white">
              Order & Gateway Details
            </DialogTitle>
            <DialogDescription className="text-xs text-[#8D9FA4]">
              Complete server ledger, payment breakdown, enrollment fulfillment, and refund timeline
            </DialogDescription>
          </DialogHeader>

          {selectedOrder && (
            <DialogBody className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-3.5 space-y-1.5">
                  <div className="text-[10px] uppercase text-[#8D9FA4]">Student & Item</div>
                  <div className="font-bold text-white">{selectedOrder.student_name || 'Student'}</div>
                  <div className="text-[#8D9FA4]">{selectedOrder.student_email}</div>
                  <div className="pt-1 text-amber-300 font-semibold">{selectedOrder.item_title}</div>
                </div>

                <div className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-3.5 space-y-1.5 font-mono">
                  <div className="text-[10px] font-sans uppercase text-[#8D9FA4]">Identifiers</div>
                  <div>Order: {selectedOrder.id}</div>
                  <div>RZP Order: {selectedOrder.razorpay_order_id || '—'}</div>
                  <div>RZP Pay: {selectedOrder.razorpay_payment_id || '—'}</div>
                  <div>Mode: {selectedOrder.razorpay_mode.toUpperCase()}</div>
                </div>
              </div>

              <div className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-4 space-y-2">
                <div className="flex justify-between text-[#8D9FA4]">
                  <span>Subtotal</span>
                  <span>{formatInrFromPaise(selectedOrder.subtotal_paise)}</span>
                </div>
                <div className="flex justify-between text-emerald-400">
                  <span>Discount</span>
                  <span>- {formatInrFromPaise(selectedOrder.discount_paise)}</span>
                </div>
                <div className="flex justify-between text-[#8D9FA4]">
                  <span>GST ({selectedOrder.gst_rate_percent}%)</span>
                  <span>{formatInrFromPaise(selectedOrder.gst_paise)}</span>
                </div>
                <div className="flex justify-between font-bold text-white pt-1.5 border-t border-[#1A373E]">
                  <span>Order Total</span>
                  <span>{formatInrFromPaise(selectedOrder.amount_paise)}</span>
                </div>
                {getOrderCapturedAmountPaise(selectedOrder) !== selectedOrder.amount_paise && (
                  <div className="flex justify-between font-semibold text-emerald-300">
                    <span>Captured at Gateway</span>
                    <span>
                      {formatInrFromPaise(getOrderCapturedAmountPaise(selectedOrder))}
                    </span>
                  </div>
                )}
                {selectedOrder.razorpay_fee_paise !== null && (
                  <div className="flex justify-between text-[#8D9FA4]">
                    <span>
                      Razorpay Fee (incl. GST
                      {selectedOrder.razorpay_tax_paise
                        ? ` ${formatInrFromPaise(selectedOrder.razorpay_tax_paise)}`
                        : ''}
                      )
                    </span>
                    <span>{formatInrFromPaise(selectedOrder.razorpay_fee_paise || 0)}</span>
                  </div>
                )}
                <div className="flex justify-between text-rose-300">
                  <span>Refunded Total</span>
                  <span>{formatInrFromPaise(selectedOrder.refunded_amount_paise)}</span>
                </div>
              </div>

              {selectedOrder.failure_reason && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-rose-200 flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>Failure Reason: {selectedOrder.failure_reason}</span>
                </div>
              )}

              {selectedOrder.refunds && selectedOrder.refunds.length > 0 && (
                <div className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-4 space-y-2">
                  <div className="font-bold text-white">Refund History</div>
                  {selectedOrder.refunds.map((rf) => (
                    <div
                      key={rf.id}
                      className="flex flex-wrap items-center justify-between gap-2 border-t border-[#1A373E]/60 pt-2"
                    >
                      <div>
                        <span className="font-semibold text-white uppercase">{rf.refund_type}</span>{' '}
                        <span className="text-[#8D9FA4]">({rf.status})</span>
                        <div className="text-[11px] text-[#8D9FA4]">{rf.reason}</div>
                      </div>
                      <div className="font-mono text-rose-300">
                        {formatInrFromPaise(rf.amount_paise)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </DialogBody>
          )}

          <DialogFooter>
            {selectedOrder?.status === 'created' && selectedOrder.razorpay_order_id && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => reconcileMutation.mutate(selectedOrder.id)}
                disabled={reconcileMutation.isPending}
              >
                Reconcile with Razorpay
              </Button>
            )}
            {selectedOrder?.status === 'paid' &&
              selectedOrder.razorpay_payment_id &&
              getOrderCapturedAmountPaise(selectedOrder) >
                (selectedOrder.refunded_amount_paise || 0) && (
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => handleOpenRefundModal(selectedOrder)}
                >
                  Issue Refund
                </Button>
              )}
            <Button variant="outline" size="sm" onClick={() => setSelectedOrder(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Refund Confirmation Modal */}
      <Dialog
        open={Boolean(refundTargetOrder)}
        onOpenChange={(open) => {
          if (!open) {
            setRefundTargetOrder(null);
            setRefundError(null);
          }
        }}
      >
        <DialogContent className="max-w-lg bg-[#081619] border border-[#1A373E] text-white">
          <DialogHeader>
            <DialogTitle className="font-serif text-xl font-bold text-white flex items-center gap-2">
              <RotateCcw className="h-5 w-5 text-rose-400" />
              <span>Issue Razorpay Refund</span>
            </DialogTitle>
            <DialogDescription className="text-xs text-[#8D9FA4]">
              Action is idempotent and audited. Confirmed full refunds immediately revoke paid enrollment access and end active playback sessions.
            </DialogDescription>
          </DialogHeader>

          {refundTargetOrder && (
            <DialogBody className="space-y-4 text-xs">
              {refundError && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-rose-200 flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>{refundError}</span>
                </div>
              )}

              <div className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-3.5 space-y-1">
                <div className="flex justify-between">
                  <span className="text-[#8D9FA4]">Student</span>
                  <span className="text-white font-semibold">
                    {refundTargetOrder.student_name} ({refundTargetOrder.student_email})
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#8D9FA4]">Remaining Refundable</span>
                  <span className="text-amber-400 font-bold">
                    {formatInrFromPaise(remainingRefundablePaise)}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setRefundMode('full');
                    setRefundAmountRupees(
                      (remainingRefundablePaise / 100).toFixed(
                        remainingRefundablePaise % 100 === 0 ? 0 : 2
                      )
                    );
                  }}
                  className={`rounded-xl border p-3 text-left transition-colors ${
                    refundMode === 'full'
                      ? 'border-rose-500/60 bg-rose-500/10 text-white'
                      : 'border-[#1A373E] bg-[#040C0E] text-[#8D9FA4]'
                  }`}
                >
                  <div className="font-bold">Full Refund</div>
                  <div className="text-[11px] mt-0.5">
                    {formatInrFromPaise(remainingRefundablePaise)} · Auto-revokes course access
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setRefundMode('partial')}
                  className={`rounded-xl border p-3 text-left transition-colors ${
                    refundMode === 'partial'
                      ? 'border-amber-500/60 bg-amber-500/10 text-white'
                      : 'border-[#1A373E] bg-[#040C0E] text-[#8D9FA4]'
                  }`}
                >
                  <div className="font-bold">Partial Refund</div>
                  <div className="text-[11px] mt-0.5">Flags order for manual access review</div>
                </button>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#8D9FA4] mb-1">
                  Refund Amount (INR) *
                </label>
                <input
                  type="number"
                  min={1}
                  max={remainingRefundablePaise / 100}
                  step="0.01"
                  disabled={refundMode === 'full'}
                  value={refundAmountRupees}
                  onChange={(e) => setRefundAmountRupees(e.target.value)}
                  className="w-full rounded-lg border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-500/50"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#8D9FA4] mb-1">
                  Refund Reason (min 5 characters, audited) *
                </label>
                <textarea
                  rows={3}
                  value={refundReason}
                  onChange={(e) => setRefundReason(e.target.value)}
                  placeholder="State clearly why this refund is being issued..."
                  className="w-full rounded-lg border border-[#1A373E] bg-[#040C0E] px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-500/50"
                />
              </div>

              <label className="flex items-start gap-2 cursor-pointer text-xs text-[#E1E8EA]">
                <input
                  type="checkbox"
                  checked={refundConfirmed}
                  onChange={(e) => setRefundConfirmed(e.target.checked)}
                  className="mt-0.5 rounded border-[#1A373E] bg-[#040C0E] text-rose-500"
                />
                <span>
                  I confirm I have verified the payment reference and want to initiate a ₹
                  {refundAmountRupees || '0'} refund via Razorpay (
                  {refundTargetOrder.razorpay_mode.toUpperCase()} mode).
                </span>
              </label>
            </DialogBody>
          )}

          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setRefundTargetOrder(null)}
              disabled={refundMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => refundMutation.mutate()}
              disabled={
                refundMutation.isPending ||
                !refundConfirmed ||
                refundReason.trim().length < 5
              }
            >
              {refundMutation.isPending ? 'Submitting...' : 'Confirm & Issue Refund'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default AdminPaymentsPage;
