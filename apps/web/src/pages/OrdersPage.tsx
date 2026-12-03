import React from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Helmet } from 'react-helmet-async';
import { useAuth, Badge, Button, ErrorDetailsAlert } from '@abrainoconscious/ui';
import type { Database } from '@abrainoconscious/shared';
import { Receipt, RefreshCw, Compass, CheckCircle2, Clock, AlertCircle, RotateCcw } from 'lucide-react';

type OrderRow = Pick<
  Database['public']['Tables']['orders']['Row'],
  'id' | 'program_id' | 'bundle_id' | 'razorpay_order_id' | 'amount_paise' | 'discount_paise' | 'status' | 'created_at'
>;

type PaymentRow = Pick<
  Database['public']['Tables']['payments']['Row'],
  'id' | 'razorpay_payment_id' | 'method' | 'amount_paise' | 'status' | 'captured_at' | 'refunded_amount_paise' | 'created_at'
>;

interface OrderWithRelations extends OrderRow {
  programs: { id: string; title: string; slug: string } | null;
  bundles: { id: string; title: string; slug: string } | null;
  payments: PaymentRow[];
}

function formatInrFromPaise(paise: number): string {
  return `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

function formatDateIst(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });
}

function getOrderStatusDisplay(status: OrderRow['status']): {
  label: string;
  variant: 'teal' | 'amber' | 'neutral' | 'outline';
  icon: React.ReactNode;
} {
  switch (status) {
    case 'paid':
      return {
        label: 'Paid',
        variant: 'teal',
        icon: <CheckCircle2 className="h-3 w-3" />,
      };
    case 'refunded':
      return {
        label: 'Refunded',
        variant: 'outline',
        icon: <RotateCcw className="h-3 w-3" />,
      };
    case 'failed':
      return {
        label: 'Failed',
        variant: 'amber',
        icon: <AlertCircle className="h-3 w-3" />,
      };
    default:
      return {
        label: 'Pending',
        variant: 'neutral',
        icon: <Clock className="h-3 w-3" />,
      };
  }
}

export const OrdersPage: React.FC = () => {
  const { supabase, user } = useAuth();

  const {
    data: orders = [],
    isLoading,
    isError,
    error,
    refetch,
    isFetching,
  } = useQuery<OrderWithRelations[]>({
    queryKey: ['student-orders-history', user?.id],
    enabled: Boolean(user?.id),
    queryFn: async () => {
      if (!user?.id) return [];

      const { data, error: queryError } = await supabase
        .from('orders')
        .select(
          `
          id,
          program_id,
          bundle_id,
          razorpay_order_id,
          amount_paise,
          discount_paise,
          status,
          created_at,
          programs ( id, title, slug ),
          bundles ( id, title, slug ),
          payments (
            id,
            razorpay_payment_id,
            method,
            amount_paise,
            status,
            captured_at,
            refunded_amount_paise,
            created_at
          )
        `
        )
        .eq('user_id', user.id)
        .order('created_at', { ascending: false });

      if (queryError) {
        throw queryError;
      }

      return (data || []) as unknown as OrderWithRelations[];
    },
    staleTime: 1000 * 30,
  });

  return (
    <div className="space-y-6 pb-16">
      <Helmet>
        <title>Orders &amp; Payments | ABrainoConscious</title>
      </Helmet>

      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#1A373E] pb-6">
        <div className="space-y-1.5">
          <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-amber-400">
            <Receipt className="h-3.5 w-3.5" />
            <span>Billing History</span>
          </div>
          <h1 className="font-serif text-3xl font-bold text-white">Orders &amp; Payments</h1>
          <p className="text-xs text-[#8D9FA4]">
            Review your programme orders and recorded payment receipts.
          </p>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => refetch()}
          disabled={isFetching}
          className="self-start sm:self-auto gap-1.5 text-xs"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </Button>
      </div>

      {isError && (
        <div className="space-y-3">
          <ErrorDetailsAlert
            title="Could not load your orders"
            error={error}
          />
          <Button type="button" variant="outline" size="sm" onClick={() => refetch()} className="gap-1.5 text-xs">
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Try Again</span>
          </Button>
        </div>
      )}

      {isLoading ? (
        <div className="space-y-4">
          {[1, 2].map((idx) => (
            <div
              key={idx}
              className="rounded-2xl border border-[#1A373E] bg-[#081619] p-6 animate-pulse space-y-3"
            >
              <div className="h-4 w-48 rounded bg-[#10252A]" />
              <div className="h-3 w-32 rounded bg-[#10252A]" />
              <div className="h-10 w-full rounded bg-[#0C1D22]" />
            </div>
          ))}
        </div>
      ) : !isError && orders.length === 0 ? (
        <div className="rounded-2xl border border-[#1A373E] bg-[#081619] p-10 text-center space-y-4">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-400">
            <Receipt className="h-6 w-6" />
          </div>
          <div className="space-y-1.5">
            <p className="text-sm font-medium text-white">No payments yet. Payments open soon.</p>
            <p className="text-xs text-[#8D9FA4] max-w-md mx-auto">
              You can explore published challenges and courses or join free cohorts from the catalogue.
            </p>
          </div>
          <div className="pt-1">
            <Link to="/explore">
              <Button variant="secondary" size="sm" className="gap-1.5 text-xs">
                <Compass className="h-3.5 w-3.5" />
                <span>Explore Programmes</span>
              </Button>
            </Link>
          </div>
        </div>
      ) : !isError ? (
        <div className="space-y-4">
          {orders.map((order) => {
            const itemTitle =
              order.programs?.title ||
              order.bundles?.title ||
              'Programme Enrolment';
            const itemHref = order.programs?.slug
              ? `/programs/${order.programs.slug}`
              : '/explore';
            const statusInfo = getOrderStatusDisplay(order.status);
            const paymentsList = Array.isArray(order.payments) ? order.payments : [];

            return (
              <div
                key={order.id}
                className="rounded-2xl border border-[#1A373E] bg-[#081619] p-5 sm:p-6 space-y-4"
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Link
                        to={itemHref}
                        className="font-serif text-lg font-bold text-white hover:text-amber-400 transition-colors"
                      >
                        {itemTitle}
                      </Link>
                      <Badge variant={statusInfo.variant} size="sm" className="inline-flex items-center gap-1">
                        {statusInfo.icon}
                        <span>{statusInfo.label}</span>
                      </Badge>
                    </div>
                    <p className="text-xs text-[#8D9FA4]">
                      Ordered on {formatDateIst(order.created_at)}
                      {order.razorpay_order_id ? ` · Ref ${order.razorpay_order_id}` : ''}
                    </p>
                  </div>

                  <div className="sm:text-right shrink-0">
                    <div className="text-lg font-bold text-white">
                      {formatInrFromPaise(order.amount_paise)}
                    </div>
                    {order.discount_paise > 0 && (
                      <div className="text-[11px] text-emerald-400">
                        Discount saved: {formatInrFromPaise(order.discount_paise)}
                      </div>
                    )}
                  </div>
                </div>

                {paymentsList.length > 0 && (
                  <div className="border-t border-[#1A373E] pt-3 space-y-2">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[#8D9FA4]">
                      Payment Receipts
                    </div>
                    <div className="divide-y divide-[#13292E] rounded-xl bg-[#040C0E] border border-[#13292E]">
                      {paymentsList.map((payment) => (
                        <div
                          key={payment.id}
                          className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                        >
                          <div className="space-y-0.5">
                            <div className="text-white font-medium capitalize">
                              {payment.method || 'Online'} payment · {payment.status}
                            </div>
                            <div className="text-[11px] text-[#8D9FA4] font-mono">
                              {payment.razorpay_payment_id || payment.id.slice(0, 8)}
                              {' · '}
                              {formatDateIst(payment.captured_at || payment.created_at)}
                            </div>
                          </div>
                          <div className="sm:text-right">
                            <span className="font-semibold text-white">
                              {formatInrFromPaise(payment.amount_paise)}
                            </span>
                            {payment.refunded_amount_paise > 0 && (
                              <span className="block text-[11px] text-amber-300">
                                Refunded: {formatInrFromPaise(payment.refunded_amount_paise)}
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
};
