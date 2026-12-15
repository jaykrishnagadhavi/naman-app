import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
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
  formatDateIST,
  formatInrFromPaise,
  getOrderCapturedAmountPaise,
  reconcileStudentOrAdminOrders,
} from '@abrainoconscious/shared';
import {
  CreditCard,
  Receipt,
  RefreshCw,
  ArrowRight,
  Clock,
  CheckCircle2,
  XCircle,
  AlertCircle,
  Loader2,
  Package,
} from 'lucide-react';

interface StudentOrderRow {
  id: string;
  user_id: string;
  program_id: string | null;
  bundle_id: string | null;
  razorpay_order_id: string | null;
  subtotal_paise: number;
  discount_paise: number;
  gst_paise: number;
  gst_rate_percent: number;
  amount_paise: number;
  refunded_amount_paise: number;
  status: 'created' | 'paid' | 'failed' | 'refunded';
  fulfillment_status: string;
  refund_status: string;
  failure_reason: string | null;
  razorpay_mode: string;
  item_snapshot: Record<string, any>;
  paid_at: string | null;
  created_at: string;
  programs?: { id: string; title: string; slug: string } | null;
  bundles?: { id: string; title: string; slug: string } | null;
  payments?: Array<{
    id: string;
    razorpay_payment_id: string | null;
    method: string | null;
    amount_paise: number;
    status: string;
    captured_at: string | null;
  }>;
  payment_refunds?: Array<{
    id: string;
    razorpay_refund_id: string | null;
    amount_paise: number;
    refund_type: string;
    status: string;
    reason: string;
    created_at: string;
  }>;
}

export const OrdersPage: React.FC = () => {
  const navigate = useNavigate();
  const { supabase, user } = useAuth();
  const queryClient = useQueryClient();

  const [checkingOrderId, setCheckingOrderId] = useState<string | null>(null);
  const [statusFeedback, setStatusFeedback] = useState<string | null>(null);
  const [selectedReceiptOrder, setSelectedReceiptOrder] = useState<StudentOrderRow | null>(null);

  const {
    data: orders = [],
    isLoading,
    isError,
    error,
    refetch,
    isFetching,
  } = useQuery<StudentOrderRow[]>({
    queryKey: ['student-orders', user?.id],
    queryFn: async () => {
      if (!user) return [];
      const { data, error: err } = await supabase
        .from('orders')
        .select(`
          id,
          user_id,
          program_id,
          bundle_id,
          razorpay_order_id,
          subtotal_paise,
          discount_paise,
          gst_paise,
          gst_rate_percent,
          amount_paise,
          refunded_amount_paise,
          status,
          fulfillment_status,
          refund_status,
          failure_reason,
          razorpay_mode,
          item_snapshot,
          paid_at,
          created_at,
          programs ( id, title, slug ),
          bundles ( id, title, slug ),
          payments ( id, razorpay_payment_id, method, amount_paise, status, captured_at ),
          payment_refunds ( id, razorpay_refund_id, amount_paise, refund_type, status, reason, created_at )
        `)
        .eq('user_id', user.id)
        .order('created_at', { ascending: false });

      if (err) throw err;
      return (data as unknown as StudentOrderRow[]) || [];
    },
    enabled: Boolean(user),
    staleTime: 1000 * 30,
  });

  const handleCheckOrderStatus = async (orderId: string) => {
    setCheckingOrderId(orderId);
    setStatusFeedback(null);
    const res = await reconcileStudentOrAdminOrders(supabase, { order_id: orderId });
    setCheckingOrderId(null);

    const outcome = res.results?.[0]?.outcome;
    if (res.ok && (outcome === 'fulfilled' || outcome === 'already_paid')) {
      setStatusFeedback('Payment confirmed! Your course enrollment is now unlocked.');
      await queryClient.invalidateQueries({ queryKey: ['my-enrolled-programs'] });
      await queryClient.invalidateQueries({ queryKey: ['home-my-programs'] });
    } else if (outcome === 'pending_capture' || outcome === 'awaiting_payment') {
      setStatusFeedback(
        'Payment confirmation is in progress at the gateway. Background verification checks automatically every 2 minutes — please do not pay a second time.'
      );
    } else if (!res.ok || outcome === 'gateway_error' || outcome === 'fulfillment_error') {
      setStatusFeedback(
        'Status check is temporarily unavailable while talking to Razorpay. Do NOT pay again — automatic background reconciliation checks every 2 minutes.'
      );
    } else if (outcome === 'failed' || outcome === 'expired') {
      setStatusFeedback('This checkout attempt did not succeed. You can re-initiate checkout anytime.');
    } else {
      setStatusFeedback(res.message || 'Checked latest status with gateway.');
    }
    await refetch();
  };

  const getStatusBadge = (order: StudentOrderRow) => {
    if (order.status === 'paid' && order.refund_status === 'partial') {
      return (
        <Badge variant="amber" className="text-[10px]">
          Partially Refunded
        </Badge>
      );
    }
    switch (order.status) {
      case 'paid':
        return (
          <Badge variant="teal" className="flex items-center gap-1 text-[10px]">
            <CheckCircle2 className="h-3 w-3" /> Paid
          </Badge>
        );
      case 'created':
        return (
          <Badge variant="amber" className="flex items-center gap-1 text-[10px]">
            <Clock className="h-3 w-3" /> Pending Capture
          </Badge>
        );
      case 'failed':
        return (
          <Badge variant="outline" className="flex items-center gap-1 text-[10px] border-rose-500/40 bg-rose-500/10 text-rose-300">
            <XCircle className="h-3 w-3" /> Failed
          </Badge>
        );
      case 'refunded':
        return (
          <Badge variant="neutral" className="flex items-center gap-1 text-[10px]">
            <AlertCircle className="h-3 w-3" /> Refunded
          </Badge>
        );
      default:
        return <Badge variant="neutral">{order.status}</Badge>;
    }
  };

  return (
    <div className="max-w-4xl mx-auto py-8 px-4 space-y-6 pb-20">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#1A373E] pb-6">
        <div>
          <div className="flex items-center gap-2">
            <Receipt className="h-6 w-6 text-amber-500" />
            <h1 className="font-serif text-3xl font-bold text-white">Order History & Receipts</h1>
          </div>
          <p className="text-xs text-[#8D9FA4] mt-1">
            Review your verified payments, GST breakdowns, and refund confirmations.
          </p>
        </div>

        <Button
          variant="outline"
          size="sm"
          onClick={() => refetch()}
          disabled={isFetching}
        >
          <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${isFetching ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {statusFeedback && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-200 flex items-center justify-between gap-3">
          <span>{statusFeedback}</span>
          <button
            type="button"
            onClick={() => setStatusFeedback(null)}
            className="text-xs font-semibold text-white hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {isError && (
        <ErrorDetailsAlert title="Unable to load order history" error={error} />
      )}

      {isLoading ? (
        <div className="space-y-3 animate-pulse">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-28 rounded-xl bg-[#081619] border border-[#1A373E]" />
          ))}
        </div>
      ) : orders.length === 0 ? (
        <div className="rounded-2xl border border-[#1A373E] bg-[#081619] p-12 text-center space-y-4">
          <CreditCard className="h-12 w-12 text-[#556B71] mx-auto stroke-1" />
          <h2 className="font-serif text-2xl font-bold text-white">No Orders Yet</h2>
          <p className="text-xs text-[#8D9FA4] max-w-md mx-auto leading-relaxed">
            You haven’t completed any course or bundle purchases yet. Explore open cohorts and transformational courses in the library.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <Button variant="cta" onClick={() => navigate('/explore')}>
              Explore Courses &rarr;
            </Button>
            <Button variant="outline" onClick={() => navigate('/my-programs')}>
              My Programs
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {orders.map((order) => {
            const primaryPayment = order.payments?.find((p) => p.razorpay_payment_id) || order.payments?.[0];
            const capturedAmountPaise = getOrderCapturedAmountPaise(order);
            const itemTitle =
              order.programs?.title ||
              order.bundles?.title ||
              order.item_snapshot?.title ||
              'Program';
            const isBundle = Boolean(order.bundle_id);

            return (
              <div
                key={order.id}
                className="rounded-xl border border-[#1A373E] bg-[#081619] p-5 hover:border-amber-500/30 transition-all space-y-3"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      {getStatusBadge(order)}
                      {isBundle && (
                        <Badge variant="neutral" className="text-[10px] flex items-center gap-1">
                          <Package className="h-3 w-3" /> Bundle
                        </Badge>
                      )}
                      {order.razorpay_mode === 'test' && (
                        <span className="text-[10px] font-mono text-amber-400">TEST MODE</span>
                      )}
                      <span className="text-[11px] font-mono text-[#8D9FA4]">
                        {formatDateIST(order.created_at)}
                      </span>
                    </div>

                    <h3 className="font-serif text-lg font-bold text-white">{itemTitle}</h3>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[#8D9FA4] font-mono">
                      <span>Order: {order.id.slice(0, 8)}</span>
                      {order.razorpay_order_id && <span>RZP: {order.razorpay_order_id}</span>}
                      {primaryPayment?.razorpay_payment_id && (
                        <span>Pay: {primaryPayment.razorpay_payment_id}</span>
                      )}
                      {primaryPayment?.method && (
                        <span className="uppercase">{primaryPayment.method}</span>
                      )}
                    </div>

                    {order.status === 'created' && (
                      <p className="text-[11px] text-amber-300/90">
                        Verification in progress — background checks run automatically every 2 minutes. Please avoid paying twice for this attempt.
                      </p>
                    )}

                    {order.failure_reason && order.status === 'failed' && (
                      <p className="text-xs text-red-400">{order.failure_reason}</p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between sm:justify-end gap-3 shrink-0">
                    <div className="text-left sm:text-right">
                      <div className="text-lg font-bold text-white">
                        {order.amount_paise === 0 ? 'FREE' : formatInrFromPaise(order.amount_paise)}
                      </div>
                      {capturedAmountPaise > order.amount_paise && (
                        <div className="text-[10px] text-[#8D9FA4]">
                          Paid {formatInrFromPaise(capturedAmountPaise)} incl. gateway fee
                        </div>
                      )}
                      {order.discount_paise > 0 && (
                        <div className="text-[10px] text-emerald-400">
                          Saved {formatInrFromPaise(order.discount_paise)}
                        </div>
                      )}
                      {order.refunded_amount_paise > 0 && (
                        <div className="text-[10px] text-amber-300">
                          Refunded {formatInrFromPaise(order.refunded_amount_paise)}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      {order.status === 'created' && order.razorpay_order_id && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => handleCheckOrderStatus(order.id)}
                          disabled={checkingOrderId === order.id}
                        >
                          {checkingOrderId === order.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />
                          ) : (
                            <RefreshCw className="h-3.5 w-3.5 mr-1" />
                          )}
                          Check Status
                        </Button>
                      )}

                      {order.status === 'failed' && order.programs?.slug && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => navigate(`/checkout/${order.programs!.slug}`)}
                        >
                          Retry Checkout
                        </Button>
                      )}

                      {order.status === 'paid' && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setSelectedReceiptOrder(order)}
                        >
                          Receipt
                        </Button>
                      )}

                      {order.status === 'paid' && order.programs?.slug && (
                        <Button
                          variant="cta"
                          size="sm"
                          onClick={() => navigate(`/programs/${order.programs!.slug}`)}
                        >
                          Continue Learning
                          <ArrowRight className="h-3.5 w-3.5 ml-1" />
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Itemized Receipt Dialog */}
      <Dialog
        open={Boolean(selectedReceiptOrder)}
        onOpenChange={(open) => {
          if (!open) setSelectedReceiptOrder(null);
        }}
      >
        <DialogContent className="max-w-lg bg-[#081619] border border-[#1A373E] text-white">
          <DialogHeader>
            <DialogTitle className="font-serif text-xl font-bold text-white flex items-center gap-2">
              <Receipt className="h-5 w-5 text-amber-400" />
              <span>Order Receipt</span>
            </DialogTitle>
            <DialogDescription className="text-xs text-[#8D9FA4]">
              Verified payment & GST invoice breakdown
            </DialogDescription>
          </DialogHeader>
          {selectedReceiptOrder && (
            <DialogBody className="space-y-4 text-xs">
              <div className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-4 space-y-2">
                <div className="flex justify-between">
                  <span className="text-[#8D9FA4]">Program / Bundle</span>
                  <span className="font-semibold text-white">
                    {selectedReceiptOrder.programs?.title ||
                      selectedReceiptOrder.bundles?.title ||
                      selectedReceiptOrder.item_snapshot?.title}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#8D9FA4]">Internal Order ID</span>
                  <span className="font-mono text-white">{selectedReceiptOrder.id}</span>
                </div>
                {selectedReceiptOrder.razorpay_order_id && (
                  <div className="flex justify-between">
                    <span className="text-[#8D9FA4]">Razorpay Order ID</span>
                    <span className="font-mono text-white">
                      {selectedReceiptOrder.razorpay_order_id}
                    </span>
                  </div>
                )}
                {selectedReceiptOrder.payments?.[0]?.razorpay_payment_id && (
                  <div className="flex justify-between">
                    <span className="text-[#8D9FA4]">Payment ID</span>
                    <span className="font-mono text-white">
                      {selectedReceiptOrder.payments[0].razorpay_payment_id}
                    </span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-[#8D9FA4]">Date</span>
                  <span className="text-white">
                    {formatDateIST(selectedReceiptOrder.paid_at || selectedReceiptOrder.created_at)}
                  </span>
                </div>
              </div>

              <div className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-4 space-y-2">
                <div className="flex justify-between text-[#8D9FA4]">
                  <span>Subtotal</span>
                  <span>{formatInrFromPaise(selectedReceiptOrder.subtotal_paise)}</span>
                </div>
                {selectedReceiptOrder.discount_paise > 0 && (
                  <div className="flex justify-between text-emerald-400">
                    <span>Discount</span>
                    <span>- {formatInrFromPaise(selectedReceiptOrder.discount_paise)}</span>
                  </div>
                )}
                {selectedReceiptOrder.gst_paise > 0 && (
                  <div className="flex justify-between text-[#8D9FA4]">
                    <span>GST ({selectedReceiptOrder.gst_rate_percent}%)</span>
                    <span>+ {formatInrFromPaise(selectedReceiptOrder.gst_paise)}</span>
                  </div>
                )}
                <div className="flex justify-between pt-2 border-t border-[#1A373E] text-sm font-bold text-white">
                  <span>Order Total</span>
                  <span className="text-amber-400">
                    {formatInrFromPaise(selectedReceiptOrder.amount_paise)}
                  </span>
                </div>
                {getOrderCapturedAmountPaise(selectedReceiptOrder) > selectedReceiptOrder.amount_paise && (
                  <>
                    <div className="flex justify-between text-[#8D9FA4]">
                      <span>Gateway Convenience Fee</span>
                      <span>
                        +{' '}
                        {formatInrFromPaise(
                          getOrderCapturedAmountPaise(selectedReceiptOrder) -
                            selectedReceiptOrder.amount_paise
                        )}
                      </span>
                    </div>
                    <div className="flex justify-between font-bold text-emerald-400">
                      <span>Total Paid at Gateway</span>
                      <span>
                        {formatInrFromPaise(getOrderCapturedAmountPaise(selectedReceiptOrder))}
                      </span>
                    </div>
                  </>
                )}
              </div>

              {selectedReceiptOrder.payment_refunds &&
                selectedReceiptOrder.payment_refunds.length > 0 && (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 space-y-2">
                    <div className="font-bold text-amber-300">Refund Records</div>
                    {selectedReceiptOrder.payment_refunds.map((rf) => (
                      <div key={rf.id} className="flex justify-between text-[11px] text-[#E1E8EA]">
                        <span>
                          {rf.refund_type.toUpperCase()} ({rf.status}) — {rf.reason}
                        </span>
                        <span className="font-mono">{formatInrFromPaise(rf.amount_paise)}</span>
                      </div>
                    ))}
                  </div>
                )}
            </DialogBody>
          )}
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setSelectedReceiptOrder(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default OrdersPage;
