import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useNavigate, useLocation, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Helmet } from 'react-helmet-async';
import { useAuth, Button, ErrorDetailsAlert } from '@abrainoconscious/ui';
import {
  calculateOrderBreakdown,
  createCheckoutOrder,
  enrollInFreeProgramOrThrow,
  fetchProgramEnrolled,
  fetchProgramPublicDetail,
  fetchPublicSiteSettings,
  formatInrFromPaise,
  formatPaise,
  FreeEnrollmentError,
  getProgramEnrollmentAvailability,
  loadRazorpayCheckoutScript,
  mapFreeEnrollmentError,
  reconcileStudentOrAdminOrders,
  registerPaymentInterest,
  validateCouponCode,
  verifyCheckoutPayment,
  PILLARS,
  type CreateOrderResponse,
} from '@abrainoconscious/shared';
import { isWebPaymentsEnabled } from '../lib/env';
import {
  AlertCircle,
  ArrowLeft,
  Bell,
  CheckCircle2,
  Clock,
  CreditCard,
  Info,
  Loader2,
  Package,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Tag,
  XCircle,
} from 'lucide-react';

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => {
      open: () => void;
      on?: (event: string, handler: (resp: Record<string, unknown>) => void) => void;
    };
  }
}

type CheckoutFlowState =
  | 'idle'
  | 'creating_order'
  | 'modal_open'
  | 'verifying'
  | 'pending_capture'
  | 'verification_pending'
  | 'dismissed'
  | 'failed'
  | 'success';

interface CheckoutReceiptSummary extends CreateOrderResponse {
  captured_amount_paise?: number;
  gateway_fee_paise?: number | null;
}

interface LoadedBundleDetail {
  id: string;
  title: string;
  slug: string;
  description: string;
  price_paise: number;
  compare_at_price_paise: number | null;
  thumbnail_url: string | null;
  poster_image_url: string | null;
  is_published: boolean;
  status: string;
  items: Array<{
    program_id: string;
    title: string;
    slug: string;
  }>;
}

export const CheckoutPage: React.FC = () => {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { supabase, user, profile } = useAuth();
  const queryClient = useQueryClient();

  const searchParams = new URLSearchParams(location.search);
  const isBundleRoute =
    location.pathname.startsWith('/checkout/bundle/') ||
    searchParams.get('type') === 'bundle';
  const itemType: 'program' | 'bundle' = isBundleRoute ? 'bundle' : 'program';

  const paymentsFlagEnabled = isWebPaymentsEnabled();

  // Coupon state
  const [couponInput, setCouponInput] = useState('');
  const [appliedCoupon, setAppliedCoupon] = useState<{
    valid: boolean;
    coupon_id?: string;
    code?: string;
    discount_paise?: number;
    final_price_paise?: number;
    gst_paise?: number;
    payable_paise?: number;
    message?: string;
  } | null>(null);
  const [couponLoading, setCouponLoading] = useState(false);

  // Payment lifecycle state
  const [flowState, setFlowState] = useState<CheckoutFlowState>('idle');
  const [flowError, setFlowError] = useState<string | null>(null);
  const [activeOrderId, setActiveOrderId] = useState<string | null>(null);
  const [activePaymentId, setActivePaymentId] = useState<string | null>(null);
  const [receiptSummary, setReceiptSummary] = useState<CheckoutReceiptSummary | null>(null);
  const idempotencyKeyRef = useRef<string | null>(null);

  // Free waitlist interest form states (shown only when payments paused)
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [interestEmail, setInterestEmail] = useState(user?.email || '');
  const [interestPhone, setInterestPhone] = useState(profile?.phone || '');
  const [interestLoading, setInterestLoading] = useState(false);
  const [interestSuccess, setInterestSuccess] = useState(false);
  const [interestError, setInterestError] = useState<string | null>(null);
  const [alreadyWaitlisted, setAlreadyWaitlisted] = useState(false);

  useEffect(() => {
    if (user?.email && !interestEmail) setInterestEmail(user.email);
    if (profile?.phone && !interestPhone) setInterestPhone(profile.phone);
  }, [user?.email, profile?.phone, interestEmail, interestPhone]);

  // Reset coupon & idempotency key when item or coupon changes
  useEffect(() => {
    idempotencyKeyRef.current = null;
  }, [slug, itemType, appliedCoupon?.code]);

  const { data: siteSettings } = useQuery({
    queryKey: ['public-site-settings'],
    queryFn: () => fetchPublicSiteSettings(supabase),
    staleTime: 1000 * 60,
  });

  const {
    data: program,
    isLoading: programLoading,
    isError: programError,
    error: programErrObj,
    refetch: refetchProgram,
  } = useQuery({
    queryKey: ['checkout-program', slug, user?.id],
    queryFn: () => fetchProgramPublicDetail(supabase, slug!),
    enabled: Boolean(slug) && itemType === 'program',
  });

  const {
    data: enrolledProgram,
    isLoading: enrolledProgramLoading,
  } = useQuery({
    queryKey: ['checkout-program-enrolled', slug, user?.id],
    queryFn: () => fetchProgramEnrolled(supabase, slug!),
    enabled: Boolean(slug) && itemType === 'program' && Boolean(user),
  });

  const {
    data: bundle,
    isLoading: bundleLoading,
    isError: bundleError,
    error: bundleErrObj,
    refetch: refetchBundle,
  } = useQuery<LoadedBundleDetail | null>({
    queryKey: ['checkout-bundle', slug, user?.id],
    queryFn: async () => {
      const { data: row, error } = await supabase
        .from('bundles')
        .select('id, title, slug, description, price_paise, compare_at_price_paise, thumbnail_url, poster_image_url, is_published, status')
        .eq('slug', slug!)
        .maybeSingle();
      if (error) throw error;
      if (!row || !row.is_published || row.status === 'draft') return null;

      const { data: bundleItems } = await supabase
        .from('bundle_items')
        .select('program_id, programs(id, title, slug)')
        .eq('bundle_id', row.id);

      const items = (bundleItems || [])
        .map((bi: any) => ({
          program_id: bi.program_id,
          title: bi.programs?.title || 'Included Course',
          slug: bi.programs?.slug || '',
        }))
        .filter((i: { slug: string }) => Boolean(i.slug));

      return {
        ...row,
        items,
      } as LoadedBundleDetail;
    },
    enabled: Boolean(slug) && itemType === 'bundle',
  });

  const isLoading =
    itemType === 'program'
      ? programLoading || (Boolean(user) && enrolledProgramLoading)
      : bundleLoading;
  const isError = itemType === 'program' ? programError : bundleError;
  const errorObj = itemType === 'program' ? programErrObj : bundleErrObj;
  const item = itemType === 'program' ? program : bundle;

  // Check if user is already registered for waitlist
  useEffect(() => {
    const checkInterest = async () => {
      if (!user || !program?.id || program.price_paise === 0) return;
      try {
        const { data } = await supabase
          .from('payment_interest')
          .select('id')
          .eq('program_id', program.id)
          .eq('user_id', user.id)
          .maybeSingle();
        if (data) setAlreadyWaitlisted(true);
      } catch {
        // non-critical
      }
    };
    checkInterest();
  }, [user, program?.id, program?.price_paise, supabase]);

  // Free challenge enrollment mutation
  const freeEnrollMutation = useMutation({
    mutationFn: async () => {
      if (!program?.id) {
        throw new FreeEnrollmentError('Program ID unavailable.', { code: 'INVALID_PROGRAM_ID' });
      }
      const currentAvailability = getProgramEnrollmentAvailability(program);
      if (!currentAvailability.open) {
        if (currentAvailability.reason === 'deadline_passed') {
          throw new FreeEnrollmentError('Enrollment deadline for this program has passed.', {
            code: 'ENROLLMENT_DEADLINE_PASSED',
          });
        }
        if (currentAvailability.reason === 'program_ended') {
          throw new FreeEnrollmentError('This program has already ended.', {
            code: 'PROGRAM_ENDED',
          });
        }
        if (currentAvailability.reason === 'seats_full') {
          throw new FreeEnrollmentError('Cohort is full. No seats remaining.', {
            code: 'SEATS_FULL',
          });
        }
        throw new FreeEnrollmentError('Program is not currently open for enrollment.', {
          code: 'NOT_OPEN',
        });
      }
      return enrollInFreeProgramOrThrow(supabase, program.id);
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['my-enrolled-programs'] }),
        queryClient.invalidateQueries({ queryKey: ['home-my-programs'] }),
        queryClient.invalidateQueries({ queryKey: ['public-program', slug] }),
        queryClient.invalidateQueries({ queryKey: ['enrolled-program', slug] }),
        queryClient.invalidateQueries({ queryKey: ['checkout-program', slug] }),
      ]);
      navigate(`/my-programs?welcome=${slug}`);
    },
  });

  const isFree = itemType === 'program' && program?.price_paise === 0;
  const programAvailability =
    itemType === 'program' ? getProgramEnrollmentAvailability(program) : { open: true, reason: null };
  const isSeatsFull = programAvailability.reason === 'seats_full';
  const isDeadlinePassed = programAvailability.reason === 'deadline_passed';
  const hasProgramEnded = programAvailability.reason === 'program_ended';
  const isProgramClosed = itemType === 'program' && !programAvailability.open;
  const isEnrolled = itemType === 'program' && Boolean(program?.is_enrolled);
  const enrolledStatus = itemType === 'program' ? enrolledProgram?.enrollment?.status : undefined;
  const isManuallyRevoked = itemType === 'program' && enrolledStatus === 'revoked';
  const isPreviouslyRefunded = itemType === 'program' && enrolledStatus === 'refunded';

  const backendPaymentsEnabled = siteSettings?.payments_enabled ?? false;
  const canProcessOnlinePayments = paymentsFlagEnabled && backendPaymentsEnabled;

  const subtotalPaise = item?.price_paise ?? 0;
  const discountPaise = appliedCoupon?.valid ? Number(appliedCoupon.discount_paise || 0) : 0;
  const breakdown = useMemo(
    () =>
      calculateOrderBreakdown({
        subtotalPaise,
        discountPaise,
        gstEnabled: Boolean(siteSettings?.gst_enabled),
        gstRatePercent: Number(siteSettings?.gst_rate_percent || 0),
      }),
    [subtotalPaise, discountPaise, siteSettings?.gst_enabled, siteSettings?.gst_rate_percent]
  );

  const invalidatePostPaymentCaches = async () => {
    await queryClient.invalidateQueries({ queryKey: ['my-enrolled-programs'] });
    await queryClient.invalidateQueries({ queryKey: ['home-my-programs'] });
    await queryClient.invalidateQueries({ queryKey: ['explore-catalog'] });
    await queryClient.invalidateQueries({ queryKey: ['student-orders'] });
    await queryClient.invalidateQueries({ queryKey: ['public-program'] });
    await queryClient.invalidateQueries({ queryKey: ['enrolled-program'] });
    await queryClient.invalidateQueries({ queryKey: ['checkout-program'] });
    await queryClient.invalidateQueries({ queryKey: ['checkout-program-enrolled'] });
  };

  const handleApplyCoupon = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!item?.id || !couponInput.trim()) return;
    setCouponLoading(true);
    setFlowError(null);
    try {
      const res = await validateCouponCode(supabase, {
        code: couponInput.trim().toUpperCase(),
        programId: itemType === 'program' ? item.id : null,
        bundleId: itemType === 'bundle' ? item.id : null,
        userId: user?.id,
      });
      setAppliedCoupon(res);
    } catch (err: any) {
      setAppliedCoupon({
        valid: false,
        message: err?.message || 'Unable to validate coupon code.',
      });
    } finally {
      setCouponLoading(false);
    }
  };

  const handleRemoveCoupon = () => {
    setAppliedCoupon(null);
    setCouponInput('');
    setFlowError(null);
  };

  const handleVerifyGatewayCallback = async (
    orderResp: CreateOrderResponse,
    rzpResponse: {
      razorpay_order_id?: string;
      razorpay_payment_id?: string;
      razorpay_signature?: string;
    }
  ) => {
    setFlowState('verifying');
    setFlowError(null);
    setActivePaymentId(rzpResponse.razorpay_payment_id || null);

    const verified = await verifyCheckoutPayment(supabase, {
      order_id: orderResp.order_id,
      razorpay_order_id: rzpResponse.razorpay_order_id || orderResp.razorpay_order_id || '',
      razorpay_payment_id: rzpResponse.razorpay_payment_id || '',
      razorpay_signature: rzpResponse.razorpay_signature || '',
    });

    if (verified.ok && verified.verified) {
      await invalidatePostPaymentCaches();
      setReceiptSummary({
        ...orderResp,
        captured_amount_paise: verified.captured_amount_paise ?? orderResp.amount_paise,
        gateway_fee_paise: verified.gateway_fee_paise ?? null,
      });
      setFlowState('success');
      return;
    }

    if (verified.pending_capture) {
      setFlowState('pending_capture');
      setFlowError(
        verified.message ||
          'Your bank or UPI authorization is complete and waiting for capture confirmation.'
      );
      return;
    }

    const hardRejectedErrors = new Set([
      'INVALID_SIGNATURE',
      'ORDER_MISMATCH',
      'AMOUNT_MISMATCH',
      'CURRENCY_MISMATCH',
      'PAYMENT_NOT_CAPTURED',
      'PAYMENT_REFUNDED',
      'ORDER_REFUNDED',
      'FORBIDDEN_ORDER',
      'ORDER_NOT_FOUND',
    ]);
    const isTransientVerificationIssue =
      !verified.error || !hardRejectedErrors.has(verified.error);

    if (isTransientVerificationIssue) {
      setFlowState('verification_pending');
      setFlowError(
        'Your payment confirmation was submitted, but our server could not finish verification immediately. Do NOT pay a second time — automatic background verification runs every 2 minutes and unlocks your course once confirmed.'
      );
      return;
    }

    setFlowState('failed');
    setFlowError(
      verified.message || 'Payment verification failed. Your account has not been charged twice.'
    );
  };

  const handleCheckPendingStatus = async () => {
    if (!activeOrderId) return;
    setFlowState('verifying');
    setFlowError(null);

    const rec = await reconcileStudentOrAdminOrders(supabase, { order_id: activeOrderId });
    const firstResult = rec.results?.[0];
    const outcome = firstResult?.outcome;
    if (rec.ok && (outcome === 'fulfilled' || outcome === 'already_paid')) {
      await invalidatePostPaymentCaches();
      if (firstResult?.captured_amount_paise) {
        setReceiptSummary((prev) =>
          prev
            ? {
                ...prev,
                captured_amount_paise: firstResult.captured_amount_paise,
                gateway_fee_paise: firstResult.gateway_fee_paise ?? prev.gateway_fee_paise ?? null,
              }
            : prev
        );
      }
      setFlowState('success');
      return;
    }
    if (outcome === 'pending_capture' || outcome === 'awaiting_payment') {
      setFlowState('pending_capture');
      setFlowError(
        'Capture confirmation is still pending at the gateway. Background reconciliation checks automatically every 2 minutes — please do not pay twice.'
      );
      return;
    }
    if (!rec.ok || outcome === 'gateway_error' || outcome === 'fulfillment_error') {
      setFlowState('verification_pending');
      setFlowError(
        'Status check is temporarily unavailable while talking to the gateway. Do NOT pay a second time — automatic reconciliation checks every 2 minutes and unlocks access as soon as capture is confirmed.'
      );
      return;
    }
    setFlowState('failed');
    setFlowError(
      rec.results?.[0]?.message ||
        'Payment did not complete at the gateway. You can retry safely below.'
    );
  };

  const handleStartRazorpayCheckout = async () => {
    if (!item?.id || !user) return;
    setFlowState('creating_order');
    setFlowError(null);

    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = `chk_${crypto.randomUUID()}`;
    }

    const orderResp = await createCheckoutOrder(supabase, {
      item_type: itemType,
      item_id: item.id,
      coupon_code: appliedCoupon?.valid && appliedCoupon.code ? appliedCoupon.code : null,
      idempotency_key: idempotencyKeyRef.current,
    });

    if (!orderResp.ok) {
      if (orderResp.already_paid) {
        await invalidatePostPaymentCaches();
        setFlowState('success');
        return;
      }
      setFlowState('failed');
      setFlowError(orderResp.message || 'Could not initiate payment checkout.');
      return;
    }

    setActiveOrderId(orderResp.order_id);
    setReceiptSummary(orderResp);

    // Zero-value order (100% coupon): fulfilled atomically server-side without Razorpay UI
    if (orderResp.free_via_coupon && orderResp.enrolled) {
      await invalidatePostPaymentCaches();
      setFlowState('success');
      return;
    }

    if (!orderResp.razorpay_order_id || !orderResp.key_id) {
      setFlowState('failed');
      setFlowError('Missing Razorpay order details from checkout server.');
      return;
    }

    // Lazy-load Razorpay checkout script strictly when starting paid checkout
    const loaded = await loadRazorpayCheckoutScript();
    if (!loaded || typeof window.Razorpay !== 'function') {
      setFlowState('failed');
      setFlowError(
        'Could not load Razorpay Checkout script. Check your network connection or content blocker and retry.'
      );
      return;
    }

    setFlowState('modal_open');

    const rzp = new window.Razorpay({
      key: orderResp.key_id,
      amount: orderResp.amount_paise,
      currency: orderResp.currency || 'INR',
      name: siteSettings?.brand_name || 'ABrainoConscious',
      description: orderResp.item_title || item.title,
      order_id: orderResp.razorpay_order_id,
      prefill: {
        name: orderResp.prefill?.name || profile?.full_name || '',
        email: orderResp.prefill?.email || user.email || '',
        contact: profile?.phone || undefined,
      },
      notes: {
        internal_order_id: orderResp.order_id,
      },
      theme: {
        color: '#F5871F',
      },
      handler: (response: {
        razorpay_order_id?: string;
        razorpay_payment_id?: string;
        razorpay_signature?: string;
      }) => {
        void handleVerifyGatewayCallback(orderResp, response);
      },
      modal: {
        ondismiss: () => {
          setFlowState((prev) => (prev === 'modal_open' ? 'dismissed' : prev));
        },
      },
    });

    rzp.on?.('payment.failed', (failureEvt: any) => {
      const desc =
        failureEvt?.error?.description ||
        failureEvt?.error?.reason ||
        'Payment failed at the bank or UPI app.';
      setFlowState('failed');
      setFlowError(`${desc} Please try again or pick another payment method.`);
      idempotencyKeyRef.current = null;
    });

    rzp.open();
  };

  const handleInterestSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!program) return;
    setInterestLoading(true);
    setInterestError(null);
    const res = await registerPaymentInterest(supabase, {
      program_id: program.id,
      email: interestEmail,
      phone: interestPhone,
    });
    setInterestLoading(false);
    if (res.ok) {
      setInterestSuccess(true);
      setAlreadyWaitlisted(true);
    } else {
      setInterestError(res.error || 'Could not register your interest. Please retry.');
    }
  };

  if (isLoading) {
    return (
      <div className="max-w-3xl mx-auto py-12 px-4 space-y-6 animate-pulse">
        <div className="h-8 w-40 rounded-lg bg-[#081619]" />
        <div className="h-72 rounded-2xl bg-[#081619] border border-[#1A373E]" />
      </div>
    );
  }

  if (isError || !item) {
    return (
      <div className="max-w-xl mx-auto py-16 px-4 text-center space-y-4">
        <ErrorDetailsAlert
          title="Unable to Load Checkout Details"
          error={errorObj || new Error('The requested program or bundle could not be found.')}
        />
        <Button
          variant="outline"
          onClick={() => (itemType === 'program' ? refetchProgram() : refetchBundle())}
        >
          Retry
        </Button>
      </div>
    );
  }

  const pillar =
    itemType === 'program' && program
      ? PILLARS[program.category as keyof typeof PILLARS] || PILLARS.emotional
      : PILLARS.mental;

  const successDestination =
    itemType === 'program' ? `/programs/${item.slug}` : '/my-programs';

  return (
    <div className="max-w-3xl mx-auto py-6 sm:py-10 px-4 space-y-6 pb-20">
      <Helmet>
        <title>Checkout: {item.title} — ABrainoConscious</title>
        <meta name="robots" content="noindex, nofollow" />
      </Helmet>

      {/* Back Button */}
      <button
        type="button"
        onClick={() => navigate(itemType === 'program' ? `/programs/${item.slug}` : '/explore')}
        className="flex items-center gap-2 text-xs text-[#8D9FA4] hover:text-white transition-colors"
      >
        <ArrowLeft className="h-4 w-4" />
        <span>Back to {itemType === 'program' ? 'Program Details' : 'Catalog'}</span>
      </button>

      {/* Verified Payment Success Screen */}
      {flowState === 'success' ? (
        <div className="rounded-2xl border border-emerald-500/40 bg-[#081619] p-8 text-center space-y-6 shadow-2xl">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/40">
            <CheckCircle2 className="h-9 w-9" />
          </div>
          <div className="space-y-2">
            <span className="inline-block rounded-full bg-emerald-500/10 border border-emerald-500/30 px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-emerald-400">
              {receiptSummary?.free_via_coupon ? '100% Coupon Applied' : 'Payment Verified & Enrolled'}
            </span>
            <h1 className="font-serif text-2xl sm:text-3xl font-bold text-white">
              Welcome to {item.title}!
            </h1>
            <p className="text-xs sm:text-sm text-[#A0B1B5] max-w-md mx-auto leading-relaxed">
              Your enrollment is confirmed and active. Start learning right away or review your itemized receipt in Orders.
            </p>
          </div>

          {receiptSummary && (
            <div className="max-w-md mx-auto rounded-xl border border-[#1A373E] bg-[#040C0E] p-4 text-left text-xs space-y-2">
              <div className="flex justify-between text-[#8D9FA4]">
                <span>Order Reference</span>
                <span className="font-mono text-white">{receiptSummary.order_id.slice(0, 12)}…</span>
              </div>
              {receiptSummary.captured_amount_paise &&
              receiptSummary.captured_amount_paise > receiptSummary.amount_paise ? (
                <>
                  <div className="flex justify-between text-[#8D9FA4]">
                    <span>Order Total</span>
                    <span className="text-white">
                      {formatInrFromPaise(receiptSummary.amount_paise)}
                    </span>
                  </div>
                  <div className="flex justify-between text-[#8D9FA4]">
                    <span>Gateway Convenience Fee (incl. GST)</span>
                    <span className="text-white">
                      +{' '}
                      {formatInrFromPaise(
                        receiptSummary.captured_amount_paise - receiptSummary.amount_paise
                      )}
                    </span>
                  </div>
                  <div className="flex justify-between text-[#8D9FA4] pt-1 border-t border-[#1A373E]/60">
                    <span>Total Paid at Gateway</span>
                    <span className="font-bold text-emerald-400">
                      {formatInrFromPaise(receiptSummary.captured_amount_paise)}
                    </span>
                  </div>
                </>
              ) : (
                <div className="flex justify-between text-[#8D9FA4]">
                  <span>Amount Paid</span>
                  <span className="font-bold text-emerald-400">
                    {formatInrFromPaise(receiptSummary.amount_paise)}
                  </span>
                </div>
              )}
              {activePaymentId && (
                <div className="flex justify-between text-[#8D9FA4]">
                  <span>Razorpay Payment ID</span>
                  <span className="font-mono text-white">{activePaymentId}</span>
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <Button
              variant="cta"
              size="lg"
              onClick={() => navigate(successDestination)}
              className="font-bold"
            >
              Continue Learning &rarr;
            </Button>
            <Button variant="outline" size="lg" onClick={() => navigate('/orders')}>
              View Order Receipt
            </Button>
          </div>
        </div>
      ) : (
        <div className="rounded-2xl border border-[#1A373E] bg-[#081619] overflow-hidden shadow-2xl">
          {/* Header Banner */}
          <div className="p-6 sm:p-8 border-b border-[#1A373E] bg-[#0E2024]/50 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="inline-block rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-black"
                  style={{ backgroundColor: pillar.accentColor }}
                >
                  {itemType === 'bundle' ? 'Course Bundle' : pillar.title}
                </span>
                {siteSettings?.razorpay_mode === 'test' && canProcessOnlinePayments && (
                  <span className="inline-block rounded-full bg-amber-500/15 border border-amber-500/30 px-2.5 py-0.5 text-[10px] font-bold uppercase text-amber-300">
                    Test Mode
                  </span>
                )}
              </div>
              <h1 className="font-serif text-xl sm:text-2xl font-bold text-white leading-tight">
                {item.title}
              </h1>
              <p className="text-xs text-[#8D9FA4] leading-relaxed">
                {itemType === 'program' ? program?.short_description : bundle?.description}
              </p>
            </div>

            <div className="text-left sm:text-right shrink-0">
              {isFree ? (
                <div>
                  <span className="text-2xl font-bold text-emerald-400">FREE</span>
                  <div className="text-[10px] text-[#8D9FA4]">Zero Cost</div>
                </div>
              ) : (
                <div>
                  {item.compare_at_price_paise && item.compare_at_price_paise > item.price_paise && (
                    <div className="text-xs text-[#8D9FA4] line-through">
                      {formatPaise(item.compare_at_price_paise)}
                    </div>
                  )}
                  <span className="text-2xl font-bold text-amber-400">
                    {formatInrFromPaise(breakdown.payablePaise)}
                  </span>
                  <div className="text-[10px] text-[#8D9FA4]">
                    {siteSettings?.gst_enabled ? 'Total Payable (Incl. GST)' : 'Total Payable'}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="p-6 sm:p-8 space-y-6">
            {/* Bundle Included Courses Summary */}
            {itemType === 'bundle' && bundle && (
              <div className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-4 space-y-2">
                <div className="flex items-center gap-2 text-xs font-bold text-amber-400 uppercase tracking-wider">
                  <Package className="h-4 w-4" />
                  <span>Included in This Bundle ({bundle.items.length})</span>
                </div>
                <ul className="space-y-1.5 text-xs text-[#E1E8EA]">
                  {bundle.items.map((bi) => (
                    <li key={bi.program_id} className="flex items-center gap-2">
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                      <span>{bi.title}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Case 1: Already Enrolled */}
            {isEnrolled ? (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-6 text-center space-y-4">
                <CheckCircle2 className="h-10 w-10 text-emerald-400 mx-auto" />
                <div className="space-y-1">
                  <h2 className="font-serif text-lg font-bold text-white">
                    You Are Already Enrolled!
                  </h2>
                  <p className="text-xs text-[#A0B1B5]">
                    You already hold an active enrollment for {item.title}.
                  </p>
                </div>
                <Button
                  variant="cta"
                  onClick={() => navigate(`/programs/${item.slug}`)}
                  className="font-bold"
                >
                  Open Learning Dashboard &rarr;
                </Button>
              </div>
            ) : /* Case 1b: Manually Revoked Access */ isManuallyRevoked ? (
              <div
                data-testid="checkout-revoked-block"
                className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-6 text-center space-y-4"
              >
                <AlertCircle className="h-10 w-10 text-rose-400 mx-auto" />
                <div className="space-y-1">
                  <h2 className="font-serif text-lg font-bold text-white">
                    Access Has Been Revoked
                  </h2>
                  <p className="text-xs text-[#A0B1B5]">
                    Your previous enrollment in {item.title} was manually revoked. Please contact
                    support if you believe this is an error.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <Button variant="outline" size="sm" onClick={() => navigate('/my-programs')}>
                    Return to My Programs
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => navigate('/support')}>
                    Contact Support
                  </Button>
                </div>
              </div>
            ) : /* Case 2: Enrollment Closed (Ended, Deadline Passed, Full, or Not Open) */ isProgramClosed ? (
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-6 text-center space-y-3">
                <AlertCircle className="h-10 w-10 text-red-400 mx-auto" />
                <h2 className="font-serif text-lg font-bold text-white">
                  {hasProgramEnded
                    ? 'Cohort Has Ended'
                    : isDeadlinePassed
                      ? 'Enrollment Deadline Passed'
                      : isSeatsFull
                        ? 'Cohort Seats Are Full'
                        : 'Enrollment Unavailable'}
                </h2>
                <p className="text-xs text-[#A0B1B5]">
                  {hasProgramEnded
                    ? 'This cohort has already ended and enrollment is closed. Explore other open cohorts in the library.'
                    : isDeadlinePassed
                      ? `Registration for this cohort closed${programAvailability.formattedDeadline && programAvailability.formattedDeadline !== '—' ? ` on ${programAvailability.formattedDeadline}` : ''}. Explore other upcoming cohorts in the library.`
                      : isSeatsFull
                        ? 'Registration has reached capacity. Explore other open cohorts in the library.'
                        : 'This program is not currently open for enrollment. Explore other available cohorts in the library.'}
                </p>
                <Button variant="outline" size="sm" onClick={() => navigate('/explore')}>
                  Browse Other Cohorts
                </Button>
              </div>
            ) : /* Case 3: Free Program -> Instant 1-Click Enrol */ isFree ? (
              <div className="space-y-6">
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-5 space-y-3">
                  <div className="flex items-center gap-2 text-emerald-400 text-xs font-bold uppercase tracking-wider">
                    <Sparkles className="h-4 w-4" />
                    <span>Free Community Cohort Enrolment</span>
                  </div>
                  <p className="text-xs text-[#E1E8EA] leading-relaxed">
                    Join at ₹0 fee and get instant access to live sessions, community discussions,
                    and daily reflection exercises.
                  </p>
                </div>

                {freeEnrollMutation.isError && (
                  <ErrorDetailsAlert
                    title="Enrollment Failed"
                    error={freeEnrollMutation.error}
                    fallbackMessage={mapFreeEnrollmentError(freeEnrollMutation.error)}
                    onDismiss={() => freeEnrollMutation.reset()}
                  />
                )}

                <label
                  htmlFor="terms-check"
                  className="flex items-start gap-2.5 text-xs text-[#A0B1B5] cursor-pointer"
                >
                  <input
                    id="terms-check"
                    type="checkbox"
                    checked={termsAccepted}
                    onChange={(e) => setTermsAccepted(e.target.checked)}
                    className="mt-0.5 rounded border-[#1A373E] bg-[#040C0E] text-amber-500 focus:ring-amber-500"
                  />
                  <span>
                    I have read and agree to the{' '}
                    <Link to="/terms" className="text-amber-400 hover:underline">
                      Terms &amp; Conditions
                    </Link>{' '}
                    and{' '}
                    <Link to="/privacy" className="text-amber-400 hover:underline">
                      Privacy Policy
                    </Link>
                    .
                  </span>
                </label>

                <Button
                  type="submit"
                  variant="cta"
                  size="lg"
                  onClick={() => freeEnrollMutation.mutate()}
                  disabled={freeEnrollMutation.isPending || !termsAccepted}
                  className="w-full font-bold shadow-lg"
                >
                  {freeEnrollMutation.isPending
                    ? 'Confirming Seat...'
                    : 'Confirm Free Enrollment ->'}
                </Button>
              </div>
            ) : /* Case 4: Live/Test Razorpay Checkout */ canProcessOnlinePayments ? (
              <div className="space-y-6">
                {isPreviouslyRefunded && (
                  <div
                    data-testid="checkout-refunded-repurchase-notice"
                    className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-200 leading-relaxed"
                  >
                    Your previous enrollment in {item.title} was refunded. Completing checkout
                    below creates a new order and restores access once payment is verified.
                  </div>
                )}
                {/* Coupon Entry */}
                <form onSubmit={handleApplyCoupon} className="space-y-2">
                  <label className="block text-xs font-semibold text-[#8D9FA4]">
                    Have a Coupon Code?
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <div className="relative flex-1">
                      <Tag className="h-3.5 w-3.5 text-[#8D9FA4] absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={couponInput}
                        onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
                        disabled={Boolean(appliedCoupon?.valid)}
                        placeholder="Enter coupon code"
                        className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] pl-9 pr-3 py-2.5 text-xs font-mono text-white placeholder-[#556B71] uppercase focus:outline-none focus:border-amber-500/50"
                      />
                    </div>
                    {appliedCoupon?.valid ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleRemoveCoupon}
                        className="border-red-500/30 text-red-300"
                      >
                        Remove ({appliedCoupon.code})
                      </Button>
                    ) : (
                      <Button
                        type="submit"
                        variant="outline"
                        size="sm"
                        disabled={couponLoading || !couponInput.trim()}
                      >
                        {couponLoading ? 'Checking...' : 'Apply Coupon'}
                      </Button>
                    )}
                  </div>

                  {appliedCoupon && (
                    <div
                      className={`text-xs flex items-center gap-1.5 ${
                        appliedCoupon.valid ? 'text-emerald-400' : 'text-red-400'
                      }`}
                    >
                      {appliedCoupon.valid ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <XCircle className="h-3.5 w-3.5 shrink-0" />
                      )}
                      <span>{appliedCoupon.message}</span>
                    </div>
                  )}
                </form>

                {/* Transparent Price Breakdown */}
                <div className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-4 sm:p-5 space-y-2.5 text-xs">
                  <div className="flex justify-between text-[#8D9FA4]">
                    <span>Course / Bundle Fee</span>
                    <span className="text-white font-medium">
                      {formatInrFromPaise(breakdown.subtotalPaise)}
                    </span>
                  </div>
                  {breakdown.discountPaise > 0 && (
                    <div className="flex justify-between text-emerald-400">
                      <span>Coupon Discount ({appliedCoupon?.code})</span>
                      <span>- {formatInrFromPaise(breakdown.discountPaise)}</span>
                    </div>
                  )}
                  {siteSettings?.gst_enabled && breakdown.gstPaise > 0 && (
                    <div className="flex justify-between text-[#8D9FA4]">
                      <span>GST ({breakdown.gstRatePercent}%)</span>
                      <span className="text-white">
                        + {formatInrFromPaise(breakdown.gstPaise)}
                      </span>
                    </div>
                  )}
                  <div className="pt-2.5 border-t border-[#1A373E] flex justify-between items-center text-sm font-bold text-white">
                    <span>Total Payable</span>
                    <span className="text-lg text-amber-400">
                      {formatInrFromPaise(breakdown.payablePaise)}
                    </span>
                  </div>
                  {siteSettings?.gst_number && (
                    <p className="text-[10px] text-[#556B71]">
                      GSTIN: {siteSettings.gst_number}
                    </p>
                  )}
                </div>

                {/* Live Gateway Feedback States */}
                {flowState === 'verifying' && (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 flex items-center gap-3 text-xs text-amber-200">
                    <Loader2 className="h-4 w-4 animate-spin text-amber-400 shrink-0" />
                    <span>
                      Verifying your Razorpay signature and capture confirmation on our server…
                    </span>
                  </div>
                )}

                {flowState === 'pending_capture' && (
                  <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 space-y-3 text-xs text-amber-200">
                    <div className="flex items-start gap-2.5">
                      <Clock className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
                      <div className="space-y-1">
                        <div className="font-bold text-white">Payment Pending Confirmation</div>
                        <p className="text-[#E1E8EA] leading-relaxed">
                          {flowError ||
                            'Payment was authorized and is awaiting bank capture confirmation. Your access unlocks automatically once captured — please do not pay a second time.'}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleCheckPendingStatus}
                      >
                        <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
                        Check Payment Status
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => navigate('/orders')}
                      >
                        View Orders
                      </Button>
                    </div>
                  </div>
                )}

                {flowState === 'verification_pending' && (
                  <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 space-y-3 text-xs text-amber-200">
                    <div className="flex items-start gap-2.5">
                      <Clock className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
                      <div className="space-y-1">
                        <div className="font-bold text-white">
                          Payment Processing — Please Do Not Pay Again
                        </div>
                        <p className="text-[#E1E8EA] leading-relaxed">
                          {flowError ||
                            'Your payment is being verified with Razorpay. Background reconciliation checks every 2 minutes and unlocks your course automatically once confirmed.'}
                        </p>
                        {activePaymentId && (
                          <p className="text-[11px] font-mono text-amber-300">
                            Reference Payment ID: {activePaymentId}
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleCheckPendingStatus}
                      >
                        <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
                        Check Payment Status
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => navigate('/orders')}
                      >
                        Go to Orders &amp; Receipts
                      </Button>
                    </div>
                  </div>
                )}

                {flowState === 'dismissed' && (
                  <div className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-4 flex items-center gap-3 text-xs text-[#A0B1B5]">
                    <Info className="h-4 w-4 text-amber-400 shrink-0" />
                    <span>
                      Razorpay checkout was closed before completion. No charge was confirmed. You can retry safely whenever ready.
                    </span>
                  </div>
                )}

                {flowState === 'failed' && flowError && (
                  <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-4 flex items-start gap-2.5 text-xs text-red-200">
                    <AlertCircle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <div className="font-bold text-white">Payment Could Not Be Completed</div>
                      <p>{flowError}</p>
                    </div>
                  </div>
                )}

                {/* Refund policy & terms disclosure */}
                <div className="rounded-xl border border-[#1A373E] bg-[#040C0E]/60 p-4 text-[11px] text-[#8D9FA4] leading-relaxed flex items-start gap-2.5">
                  <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
                  <p>
                    Payments are processed securely via Razorpay (UPI, Cards, Netbanking). We never collect or store card numbers, CVVs, or UPI PINs. By proceeding, you agree to our{' '}
                    <Link to="/terms" className="text-amber-400 hover:underline">
                      Terms
                    </Link>
                    ,{' '}
                    <Link to="/refund-policy" className="text-amber-400 hover:underline">
                      Refund Policy
                    </Link>
                    , and{' '}
                    <Link to="/privacy" className="text-amber-400 hover:underline">
                      Privacy Policy
                    </Link>
                    .
                  </p>
                </div>

                {flowState !== 'pending_capture' && flowState !== 'verification_pending' ? (
                  <Button
                    type="button"
                    variant="cta"
                    size="lg"
                    onClick={handleStartRazorpayCheckout}
                    disabled={
                      flowState === 'creating_order' ||
                      flowState === 'modal_open' ||
                      flowState === 'verifying'
                    }
                    className="w-full font-bold shadow-lg flex items-center justify-center gap-2"
                  >
                    {flowState === 'creating_order' || flowState === 'verifying' ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>
                          {flowState === 'verifying' ? 'Confirming Payment...' : 'Preparing Checkout...'}
                        </span>
                      </>
                    ) : breakdown.payablePaise === 0 ? (
                      <>
                        <Sparkles className="h-4 w-4" />
                        <span>Complete ₹0 Enrollment with Coupon</span>
                      </>
                    ) : (
                      <>
                        <CreditCard className="h-4 w-4" />
                        <span>
                          Pay {formatInrFromPaise(breakdown.payablePaise)} Securely with Razorpay
                        </span>
                      </>
                    )}
                  </Button>
                ) : (
                  <div className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-3 text-center text-[11px] text-[#8D9FA4]">
                    Duplicate checkout is locked while this payment attempt finishes confirmation.
                  </div>
                )}
              </div>
            ) : (
              /* Case 5: Paid Checkout Paused (Feature flag OR Admin backend toggle off) */
              <div className="space-y-6">
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-5 space-y-2.5">
                  <div className="flex items-center gap-2 text-amber-400 text-xs font-bold uppercase tracking-wider">
                    <Info className="h-4 w-4" />
                    <span>Paid Checkout Temporarily Unavailable</span>
                  </div>
                  <p className="text-xs text-[#E1E8EA] leading-relaxed">
                    Paid cohort enrollments are currently paused. Leave your contact details below to get notified first when enrollment opens.
                  </p>
                </div>

                {interestSuccess || alreadyWaitlisted ? (
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-6 text-center space-y-3">
                    <CheckCircle2 className="h-10 w-10 text-emerald-400 mx-auto" />
                    <h3 className="font-serif text-lg font-bold text-white">You Are on the Waitlist!</h3>
                    <p className="text-xs text-[#A0B1B5]">
                      We will reach out as soon as paid admissions open.
                    </p>
                  </div>
                ) : itemType === 'program' ? (
                  <form
                    onSubmit={handleInterestSubmit}
                    className="space-y-4 rounded-xl border border-[#1A373E] bg-[#040C0E] p-5"
                  >
                    <h3 className="font-serif text-base font-bold text-white flex items-center gap-2">
                      <Bell className="h-4 w-4 text-amber-400" />
                      <span>Notify Me When Cohort Opens</span>
                    </h3>

                    {interestError && (
                      <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-400">
                        {interestError}
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-[#8D9FA4] mb-1">
                          Email Address *
                        </label>
                        <input
                          type="email"
                          required
                          value={interestEmail}
                          onChange={(e) => setInterestEmail(e.target.value)}
                          placeholder="you@example.com"
                          className="w-full rounded-xl border border-[#1A373E] bg-[#081619] px-3 py-2 text-xs text-white placeholder-[#556B71] focus:outline-none focus:border-amber-500/50"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-[#8D9FA4] mb-1">
                          WhatsApp / Phone
                        </label>
                        <input
                          type="tel"
                          value={interestPhone}
                          onChange={(e) => setInterestPhone(e.target.value)}
                          placeholder="+91 98XXXXXXXX"
                          className="w-full rounded-xl border border-[#1A373E] bg-[#081619] px-3 py-2 text-xs text-white placeholder-[#556B71] focus:outline-none focus:border-amber-500/50"
                        />
                      </div>
                    </div>

                    <Button
                      type="submit"
                      variant="primary"
                      size="lg"
                      disabled={interestLoading}
                      className="w-full font-bold"
                    >
                      {interestLoading ? 'Registering...' : 'Notify Me When Payments Open'}
                    </Button>
                  </form>
                ) : null}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default CheckoutPage;
