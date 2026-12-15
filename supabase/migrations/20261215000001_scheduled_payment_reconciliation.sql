-- Migration: 20261215000001_scheduled_payment_reconciliation.sql
-- Description: Production webhook-optional Razorpay architecture with scheduled server-side reconciliation
--              via pg_cron + pg_net + Supabase Vault, durable concurrency locks & retries,
--              refund polling, disputes tracking, and Admin reconciliation observability.

-- ============================================================================
-- 1. Extensions (pg_cron, pg_net, supabase_vault)
-- ============================================================================

DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS "pg_cron";
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_cron extension notice: %', SQLERRM;
END $$;

DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS "pg_net";
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_net extension notice: %', SQLERRM;
END $$;

DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS "supabase_vault" WITH SCHEMA vault;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'supabase_vault extension notice: %', SQLERRM;
END $$;

-- ============================================================================
-- 2. Durable Reconciliation State, Concurrency Locks, & Disputes Ledger
-- ============================================================================

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS reconciliation_attempts INTEGER NOT NULL DEFAULT 0 CHECK (reconciliation_attempts >= 0),
  ADD COLUMN IF NOT EXISTS last_reconciliation_attempt_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS next_reconciliation_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_reconciliation_error TEXT,
  ADD COLUMN IF NOT EXISTS reconciliation_lock_until TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_orders_scheduled_reconcile
  ON public.orders (razorpay_mode, next_reconciliation_at, created_at)
  WHERE razorpay_order_id IS NOT NULL AND status IN ('created', 'failed');

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS last_refund_sync_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_payments_refund_sync
  ON public.payments (razorpay_mode, last_refund_sync_at NULLS FIRST, created_at DESC)
  WHERE razorpay_payment_id IS NOT NULL AND status IN ('captured', 'partially_refunded');

CREATE TABLE IF NOT EXISTS public.payment_reconciliation_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trigger_source TEXT NOT NULL CHECK (trigger_source IN ('scheduled', 'manual', 'webhook_fallback')),
  triggered_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  razorpay_mode TEXT NOT NULL CHECK (razorpay_mode IN ('test', 'live')),
  status TEXT NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'completed', 'completed_with_errors', 'failed', 'skipped_locked')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
  orders_checked INTEGER NOT NULL DEFAULT 0,
  orders_fulfilled INTEGER NOT NULL DEFAULT 0,
  orders_pending INTEGER NOT NULL DEFAULT 0,
  orders_failed INTEGER NOT NULL DEFAULT 0,
  orders_mismatch INTEGER NOT NULL DEFAULT 0,
  refunds_checked INTEGER NOT NULL DEFAULT 0,
  refunds_updated INTEGER NOT NULL DEFAULT 0,
  refunds_revoked INTEGER NOT NULL DEFAULT 0,
  disputes_checked INTEGER NOT NULL DEFAULT 0,
  disputes_updated INTEGER NOT NULL DEFAULT 0,
  disputes_api_status TEXT NOT NULL DEFAULT 'not_checked'
    CHECK (disputes_api_status IN ('not_checked', 'supported', 'unsupported', 'error')),
  disputes_api_message TEXT,
  api_errors_count INTEGER NOT NULL DEFAULT 0,
  error_summary TEXT,
  details JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_payment_reconcile_runs_started
  ON public.payment_reconciliation_runs (razorpay_mode, started_at DESC);

ALTER TABLE public.payment_reconciliation_runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "payment_reconciliation_runs_select_admin" ON public.payment_reconciliation_runs;
CREATE POLICY "payment_reconciliation_runs_select_admin"
  ON public.payment_reconciliation_runs FOR SELECT
  USING (is_admin());

CREATE TABLE IF NOT EXISTS public.payment_disputes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  razorpay_dispute_id TEXT NOT NULL UNIQUE,
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  payment_id UUID REFERENCES public.payments(id) ON DELETE SET NULL,
  razorpay_payment_id TEXT NOT NULL,
  razorpay_mode TEXT NOT NULL CHECK (razorpay_mode IN ('test', 'live')),
  amount_paise INTEGER NOT NULL DEFAULT 0 CHECK (amount_paise >= 0),
  currency TEXT NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  status TEXT NOT NULL CHECK (status IN ('created', 'under_review', 'won', 'lost', 'closed')),
  raw_gateway_status TEXT,
  phase TEXT,
  reason_code TEXT,
  respond_by TIMESTAMPTZ,
  gateway_created_at TIMESTAMPTZ,
  raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_payment_disputes_updated_at ON public.payment_disputes;
CREATE TRIGGER trg_payment_disputes_updated_at
  BEFORE UPDATE ON public.payment_disputes
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE INDEX IF NOT EXISTS idx_payment_disputes_order
  ON public.payment_disputes (order_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_disputes_unresolved
  ON public.payment_disputes (razorpay_mode, updated_at DESC)
  WHERE status IN ('created', 'under_review');

ALTER TABLE public.payment_disputes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "payment_disputes_select_admin" ON public.payment_disputes;
CREATE POLICY "payment_disputes_select_admin"
  ON public.payment_disputes FOR SELECT
  USING (is_admin());

-- ============================================================================
-- 3. Harden grant_enrollment: Preserve Independent Valid Entitlements & Clear Locks
-- ============================================================================

CREATE OR REPLACE FUNCTION public.grant_enrollment(
  p_order_id UUID,
  p_razorpay_payment_id TEXT DEFAULT NULL,
  p_razorpay_signature TEXT DEFAULT NULL,
  p_amount_paise INTEGER DEFAULT NULL,
  p_method TEXT DEFAULT 'razorpay',
  p_raw_payload JSONB DEFAULT '{}'::jsonb
)
RETURNS public.enrollments
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_payment public.payments%ROWTYPE;
  v_existing_payment public.payments%ROWTYPE;
  v_enrollment public.enrollments%ROWTYPE;
  v_first_enrollment public.enrollments%ROWTYPE;
  v_coupon public.coupons%ROWTYPE;
  v_redemption_id UUID;
  v_program_title TEXT;
  v_program_ends TIMESTAMPTZ;
  v_program_max_seats INTEGER;
  v_active_seats INTEGER := 0;
  v_source enrollment_source;
  v_verified_via TEXT;
  v_fee_paise INTEGER;
  v_tax_paise INTEGER;
  v_item RECORD;
  v_snap_item JSONB;
  v_snap_items JSONB;
  v_prog_id UUID;
  v_already_fulfilled BOOLEAN := false;
BEGIN
  IF auth.role() IS NOT NULL
     AND (auth.jwt() ->> 'role') IS DISTINCT FROM 'service_role'
     AND NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only checkout services and administrators may grant enrollments'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found with ID %', p_order_id;
  END IF;

  IF v_order.status = 'refunded' OR v_order.refund_status = 'full' THEN
    RAISE EXCEPTION 'REFUNDED_ORDER: Order % has already been refunded and cannot be fulfilled', p_order_id
      USING ERRCODE = 'P0001';
  END IF;

  v_verified_via := COALESCE(NULLIF(trim(p_raw_payload->>'verified_via'), ''), 'callback');
  IF v_verified_via NOT IN ('callback', 'webhook', 'reconcile', 'admin', 'free_coupon', 'seed') THEN
    v_verified_via := 'callback';
  END IF;

  v_fee_paise := CASE
    WHEN p_raw_payload ? 'fee' AND (p_raw_payload->>'fee') ~ '^[0-9]+$' THEN (p_raw_payload->>'fee')::integer
    WHEN p_raw_payload ? 'razorpay_fee_paise' AND (p_raw_payload->>'razorpay_fee_paise') ~ '^[0-9]+$' THEN (p_raw_payload->>'razorpay_fee_paise')::integer
    ELSE NULL
  END;

  v_tax_paise := CASE
    WHEN p_raw_payload ? 'tax' AND (p_raw_payload->>'tax') ~ '^[0-9]+$' THEN (p_raw_payload->>'tax')::integer
    WHEN p_raw_payload ? 'razorpay_tax_paise' AND (p_raw_payload->>'razorpay_tax_paise') ~ '^[0-9]+$' THEN (p_raw_payload->>'razorpay_tax_paise')::integer
    ELSE NULL
  END;

  IF v_order.amount_paise > 0 AND p_amount_paise IS NULL THEN
    RAISE EXCEPTION 'AMOUNT_MISMATCH: Paid order % requires explicit positive captured amount', p_order_id
      USING ERRCODE = 'P0001';
  END IF;

  -- Exact integer payment verification against immutable v_order.amount_paise:
  -- 1. Merchant Fee Bearer: captured payment amount == v_order.amount_paise
  -- 2. Customer Fee Bearer (Razorpay Convenience Fee): authoritative gateway order confirms
  --    status='paid', amount == v_order.amount_paise, amount_paid == v_order.amount_paise,
  --    amount_due == 0, and captured payment.amount == v_order.amount_paise + fee
  IF p_amount_paise IS NOT NULL THEN
    IF p_amount_paise = v_order.amount_paise THEN
      NULL;
    ELSIF COALESCE(p_raw_payload->>'fee_bearer', '') = 'customer'
      AND v_fee_paise IS NOT NULL
      AND v_fee_paise > 0
      AND p_amount_paise = (v_order.amount_paise + v_fee_paise)
      AND (p_raw_payload->>'gateway_order_status') = 'paid'
      AND (p_raw_payload->>'gateway_order_amount') ~ '^[0-9]+$'
      AND (p_raw_payload->>'gateway_order_amount')::integer = v_order.amount_paise
      AND (p_raw_payload->>'gateway_order_amount_paid') ~ '^[0-9]+$'
      AND (p_raw_payload->>'gateway_order_amount_paid')::integer = v_order.amount_paise
      AND (
        NOT (p_raw_payload ? 'gateway_order_amount_due')
        OR (p_raw_payload->>'gateway_order_amount_due') IS NULL
        OR ((p_raw_payload->>'gateway_order_amount_due') ~ '^[0-9]+$'
            AND (p_raw_payload->>'gateway_order_amount_due')::integer = 0)
      )
    THEN
      NULL;
    ELSE
      RAISE EXCEPTION 'AMOUNT_MISMATCH: Expected % paise, received % paise for order %',
        v_order.amount_paise, p_amount_paise, p_order_id
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF p_razorpay_payment_id IS NOT NULL THEN
    SELECT * INTO v_existing_payment
    FROM public.payments
    WHERE razorpay_payment_id = p_razorpay_payment_id
    FOR UPDATE;

    IF FOUND AND v_existing_payment.order_id <> v_order.id THEN
      RAISE EXCEPTION 'PAYMENT_ORDER_CONFLICT: Razorpay payment % is already bound to another order', p_razorpay_payment_id
        USING ERRCODE = '42501';
    END IF;

    INSERT INTO public.payments (
      order_id,
      razorpay_payment_id,
      razorpay_signature,
      method,
      amount_paise,
      currency,
      status,
      razorpay_mode,
      razorpay_fee_paise,
      razorpay_tax_paise,
      verified_via,
      raw_payload,
      captured_at
    )
    VALUES (
      v_order.id,
      p_razorpay_payment_id,
      p_razorpay_signature,
      NULLIF(trim(p_method), ''),
      COALESCE(p_amount_paise, v_order.amount_paise),
      COALESCE(v_order.currency, 'INR'),
      'captured',
      v_order.razorpay_mode,
      v_fee_paise,
      v_tax_paise,
      v_verified_via,
      COALESCE(p_raw_payload, '{}'::jsonb),
      NOW()
    )
    ON CONFLICT (razorpay_payment_id) DO UPDATE SET
      status = 'captured',
      amount_paise = EXCLUDED.amount_paise,
      razorpay_signature = COALESCE(public.payments.razorpay_signature, EXCLUDED.razorpay_signature),
      method = COALESCE(EXCLUDED.method, public.payments.method),
      razorpay_fee_paise = COALESCE(EXCLUDED.razorpay_fee_paise, public.payments.razorpay_fee_paise),
      razorpay_tax_paise = COALESCE(EXCLUDED.razorpay_tax_paise, public.payments.razorpay_tax_paise),
      verified_via = CASE WHEN public.payments.verified_via = 'callback' THEN public.payments.verified_via ELSE EXCLUDED.verified_via END,
      raw_payload = CASE WHEN EXCLUDED.raw_payload = '{}'::jsonb THEN public.payments.raw_payload ELSE EXCLUDED.raw_payload END,
      captured_at = COALESCE(public.payments.captured_at, NOW()),
      updated_at = NOW()
    RETURNING * INTO v_payment;
  ELSE
    SELECT * INTO v_payment
    FROM public.payments
    WHERE order_id = v_order.id AND status IN ('captured', 'paid')
    ORDER BY captured_at DESC NULLS LAST, created_at DESC
    LIMIT 1;
  END IF;

  v_already_fulfilled := (v_order.status = 'paid' AND v_order.fulfillment_status = 'fulfilled');
  IF v_already_fulfilled THEN
    IF v_order.program_id IS NOT NULL THEN
      SELECT * INTO v_enrollment
      FROM public.enrollments
      WHERE user_id = v_order.user_id AND program_id = v_order.program_id;
      IF FOUND THEN
        RETURN v_enrollment;
      END IF;
    ELSIF v_order.bundle_id IS NOT NULL THEN
      SELECT e.* INTO v_enrollment
      FROM public.enrollments e
      WHERE e.user_id = v_order.user_id
        AND e.order_id = v_order.id
        AND e.status = 'active'
      ORDER BY e.enrolled_at DESC
      LIMIT 1;
      IF FOUND THEN
        RETURN v_enrollment;
      END IF;
    END IF;
  END IF;

  IF v_order.amount_paise = 0 AND v_order.program_id IS NOT NULL THEN
    SELECT max_seats INTO v_program_max_seats
    FROM public.programs
    WHERE id = v_order.program_id
    FOR UPDATE;

    IF v_program_max_seats IS NOT NULL THEN
      SELECT COUNT(*) INTO v_active_seats
      FROM public.enrollments
      WHERE program_id = v_order.program_id
        AND status = 'active'
        AND (access_until IS NULL OR access_until > NOW());

      IF v_active_seats >= v_program_max_seats
         AND NOT EXISTS (
           SELECT 1 FROM public.enrollments
           WHERE user_id = v_order.user_id AND program_id = v_order.program_id AND status = 'active'
         ) THEN
        RAISE EXCEPTION 'COHORT_FULL: No seats remaining for this program' USING ERRCODE = 'P0001';
      END IF;
    END IF;
  END IF;

  IF v_order.coupon_id IS NOT NULL THEN
    SELECT * INTO v_coupon FROM public.coupons WHERE id = v_order.coupon_id FOR UPDATE;
    IF FOUND THEN
      INSERT INTO public.coupon_redemptions (
        coupon_id,
        user_id,
        order_id,
        discount_paise
      )
      VALUES (
        v_coupon.id,
        v_order.user_id,
        v_order.id,
        v_order.discount_paise
      )
      ON CONFLICT (order_id, coupon_id) DO NOTHING
      RETURNING id INTO v_redemption_id;

      IF v_redemption_id IS NOT NULL THEN
        IF v_coupon.max_uses IS NOT NULL AND v_coupon.used_count >= v_coupon.max_uses THEN
          RAISE EXCEPTION 'COUPON_EXHAUSTED: Coupon % reached max redemptions', v_coupon.code
            USING ERRCODE = 'P0001';
        END IF;

        UPDATE public.coupons
        SET used_count = used_count + 1, updated_at = NOW()
        WHERE id = v_coupon.id;
      END IF;
    END IF;
  END IF;

  v_source := CASE
    WHEN v_order.amount_paise = 0 THEN 'coupon_free'::enrollment_source
    ELSE 'paid'::enrollment_source
  END;

  UPDATE public.orders
  SET
    status = 'paid',
    fulfillment_status = 'fulfilled',
    reconciliation_status = 'reconciled',
    paid_at = COALESCE(paid_at, NOW()),
    reconciled_at = NOW(),
    reconciliation_lock_until = NULL,
    next_reconciliation_at = NULL,
    last_reconciliation_error = NULL,
    failure_reason = NULL,
    updated_at = NOW()
  WHERE id = v_order.id;

  PERFORM set_config('app.trusted_enrollment', 'true', true);

  IF v_order.program_id IS NOT NULL THEN
    SELECT title, ends_at INTO v_program_title, v_program_ends
    FROM public.programs
    WHERE id = v_order.program_id;

    INSERT INTO public.enrollments (
      user_id,
      program_id,
      status,
      payment_id,
      order_id,
      enrolled_at,
      access_until,
      source
    )
    VALUES (
      v_order.user_id,
      v_order.program_id,
      'active',
      v_payment.id,
      v_order.id,
      NOW(),
      v_program_ends,
      v_source
    )
    ON CONFLICT (user_id, program_id) DO UPDATE SET
      status = 'active',
      payment_id = CASE
        WHEN public.enrollments.status = 'active'
             AND (public.enrollments.access_until IS NULL OR public.enrollments.access_until > NOW())
             AND public.enrollments.order_id IS DISTINCT FROM EXCLUDED.order_id
        THEN public.enrollments.payment_id
        ELSE COALESCE(EXCLUDED.payment_id, public.enrollments.payment_id)
      END,
      order_id = CASE
        WHEN public.enrollments.status = 'active'
             AND (public.enrollments.access_until IS NULL OR public.enrollments.access_until > NOW())
             AND public.enrollments.order_id IS DISTINCT FROM EXCLUDED.order_id
        THEN public.enrollments.order_id
        ELSE EXCLUDED.order_id
      END,
      enrolled_at = CASE
        WHEN public.enrollments.status IN ('refunded', 'revoked') THEN NOW()
        ELSE public.enrollments.enrolled_at
      END,
      access_until = CASE
        WHEN public.enrollments.status = 'active'
             AND (public.enrollments.access_until IS NULL OR public.enrollments.access_until > NOW())
             AND (public.enrollments.access_until IS NULL OR EXCLUDED.access_until IS NULL)
        THEN NULL
        WHEN public.enrollments.status = 'active'
             AND (public.enrollments.access_until IS NULL OR public.enrollments.access_until > NOW())
        THEN GREATEST(public.enrollments.access_until, EXCLUDED.access_until)
        ELSE EXCLUDED.access_until
      END,
      source = CASE
        WHEN public.enrollments.status = 'active'
             AND (public.enrollments.access_until IS NULL OR public.enrollments.access_until > NOW())
             AND public.enrollments.order_id IS DISTINCT FROM EXCLUDED.order_id
        THEN public.enrollments.source
        ELSE EXCLUDED.source
      END,
      updated_at = NOW()
    RETURNING * INTO v_enrollment;

    INSERT INTO public.notifications (user_id, title, body, type, link_url, notification_dedupe_key)
    VALUES (
      v_order.user_id,
      'Welcome to ' || COALESCE(v_program_title, 'your program') || '!',
      'Your enrollment is now active. Visit My Programs to start learning.',
      'enrollment',
      '/my-programs',
      'grant_welcome:' || v_order.id::text || ':' || v_order.program_id::text
    )
    ON CONFLICT (notification_dedupe_key) WHERE notification_dedupe_key IS NOT NULL DO NOTHING;

    v_first_enrollment := v_enrollment;
  ELSIF v_order.bundle_id IS NOT NULL THEN
    v_snap_items := v_order.item_snapshot->'items';

    IF v_snap_items IS NOT NULL AND jsonb_typeof(v_snap_items) = 'array' AND jsonb_array_length(v_snap_items) > 0 THEN
      FOR v_snap_item IN SELECT * FROM jsonb_array_elements(v_snap_items) LOOP
        v_prog_id := (v_snap_item->>'program_id')::uuid;
        SELECT title, ends_at INTO v_program_title, v_program_ends
        FROM public.programs WHERE id = v_prog_id;

        INSERT INTO public.enrollments (
          user_id, program_id, status, payment_id, order_id, enrolled_at, access_until, source
        )
        VALUES (
          v_order.user_id, v_prog_id, 'active', v_payment.id, v_order.id, NOW(), v_program_ends, v_source
        )
        ON CONFLICT (user_id, program_id) DO UPDATE SET
          status = 'active',
          payment_id = CASE
            WHEN public.enrollments.status = 'active'
                 AND (public.enrollments.access_until IS NULL OR public.enrollments.access_until > NOW())
                 AND public.enrollments.order_id IS DISTINCT FROM EXCLUDED.order_id
            THEN public.enrollments.payment_id
            ELSE COALESCE(EXCLUDED.payment_id, public.enrollments.payment_id)
          END,
          order_id = CASE
            WHEN public.enrollments.status = 'active'
                 AND (public.enrollments.access_until IS NULL OR public.enrollments.access_until > NOW())
                 AND public.enrollments.order_id IS DISTINCT FROM EXCLUDED.order_id
            THEN public.enrollments.order_id
            ELSE EXCLUDED.order_id
          END,
          enrolled_at = CASE
            WHEN public.enrollments.status IN ('refunded', 'revoked') THEN NOW()
            ELSE public.enrollments.enrolled_at
          END,
          access_until = CASE
            WHEN public.enrollments.status = 'active'
                 AND (public.enrollments.access_until IS NULL OR public.enrollments.access_until > NOW())
                 AND (public.enrollments.access_until IS NULL OR EXCLUDED.access_until IS NULL)
            THEN NULL
            WHEN public.enrollments.status = 'active'
                 AND (public.enrollments.access_until IS NULL OR public.enrollments.access_until > NOW())
            THEN GREATEST(public.enrollments.access_until, EXCLUDED.access_until)
            ELSE EXCLUDED.access_until
          END,
          source = CASE
            WHEN public.enrollments.status = 'active'
                 AND (public.enrollments.access_until IS NULL OR public.enrollments.access_until > NOW())
                 AND public.enrollments.order_id IS DISTINCT FROM EXCLUDED.order_id
            THEN public.enrollments.source
            ELSE EXCLUDED.source
          END,
          updated_at = NOW()
        RETURNING * INTO v_enrollment;

        IF v_first_enrollment.id IS NULL THEN
          v_first_enrollment := v_enrollment;
        END IF;

        INSERT INTO public.notifications (user_id, title, body, type, link_url, notification_dedupe_key)
        VALUES (
          v_order.user_id,
          'Welcome to ' || COALESCE(v_program_title, 'your program') || '!',
          'Your bundle enrollment is active. Visit My Programs to begin.',
          'enrollment',
          '/my-programs',
          'grant_welcome:' || v_order.id::text || ':' || v_prog_id::text
        )
        ON CONFLICT (notification_dedupe_key) WHERE notification_dedupe_key IS NOT NULL DO NOTHING;
      END LOOP;
    ELSE
      FOR v_item IN
        SELECT bi.program_id, p.title, p.ends_at
        FROM public.bundle_items bi
        JOIN public.programs p ON p.id = bi.program_id
        WHERE bi.bundle_id = v_order.bundle_id
          AND p.deleted_at IS NULL
      LOOP
        INSERT INTO public.enrollments (
          user_id, program_id, status, payment_id, order_id, enrolled_at, access_until, source
        )
        VALUES (
          v_order.user_id, v_item.program_id, 'active', v_payment.id, v_order.id, NOW(), v_item.ends_at, v_source
        )
        ON CONFLICT (user_id, program_id) DO UPDATE SET
          status = 'active',
          payment_id = CASE
            WHEN public.enrollments.status = 'active'
                 AND (public.enrollments.access_until IS NULL OR public.enrollments.access_until > NOW())
                 AND public.enrollments.order_id IS DISTINCT FROM EXCLUDED.order_id
            THEN public.enrollments.payment_id
            ELSE COALESCE(EXCLUDED.payment_id, public.enrollments.payment_id)
          END,
          order_id = CASE
            WHEN public.enrollments.status = 'active'
                 AND (public.enrollments.access_until IS NULL OR public.enrollments.access_until > NOW())
                 AND public.enrollments.order_id IS DISTINCT FROM EXCLUDED.order_id
            THEN public.enrollments.order_id
            ELSE EXCLUDED.order_id
          END,
          enrolled_at = CASE
            WHEN public.enrollments.status IN ('refunded', 'revoked') THEN NOW()
            ELSE public.enrollments.enrolled_at
          END,
          access_until = CASE
            WHEN public.enrollments.status = 'active'
                 AND (public.enrollments.access_until IS NULL OR public.enrollments.access_until > NOW())
                 AND (public.enrollments.access_until IS NULL OR EXCLUDED.access_until IS NULL)
            THEN NULL
            WHEN public.enrollments.status = 'active'
                 AND (public.enrollments.access_until IS NULL OR public.enrollments.access_until > NOW())
            THEN GREATEST(public.enrollments.access_until, EXCLUDED.access_until)
            ELSE EXCLUDED.access_until
          END,
          source = CASE
            WHEN public.enrollments.status = 'active'
                 AND (public.enrollments.access_until IS NULL OR public.enrollments.access_until > NOW())
                 AND public.enrollments.order_id IS DISTINCT FROM EXCLUDED.order_id
            THEN public.enrollments.source
            ELSE EXCLUDED.source
          END,
          updated_at = NOW()
        RETURNING * INTO v_enrollment;

        IF v_first_enrollment.id IS NULL THEN
          v_first_enrollment := v_enrollment;
        END IF;

        INSERT INTO public.notifications (user_id, title, body, type, link_url, notification_dedupe_key)
        VALUES (
          v_order.user_id,
          'Welcome to ' || COALESCE(v_item.title, 'your program') || '!',
          'Your bundle enrollment is active. Visit My Programs to begin.',
          'enrollment',
          '/my-programs',
          'grant_welcome:' || v_order.id::text || ':' || v_item.program_id::text
        )
        ON CONFLICT (notification_dedupe_key) WHERE notification_dedupe_key IS NOT NULL DO NOTHING;
      END LOOP;
    END IF;
  END IF;

  IF NOT v_already_fulfilled THEN
    PERFORM write_audit(
      actor => v_order.user_id,
      action => CASE WHEN v_order.amount_paise = 0 THEN 'enrollment.free_coupon' ELSE 'enrollment.paid' END,
      entity => 'orders',
      entity_id => v_order.id::text,
      entity_name => COALESCE(v_order.item_snapshot->>'title', v_program_title, 'Paid Enrollment'),
      diff => jsonb_build_object(
        'order_id', v_order.id,
        'razorpay_payment_id', p_razorpay_payment_id,
        'order_amount_paise', v_order.amount_paise,
        'captured_amount_paise', COALESCE(p_amount_paise, v_order.amount_paise),
        'gateway_fee_paise', v_fee_paise,
        'fee_bearer', COALESCE(p_raw_payload->>'fee_bearer', 'merchant'),
        'verified_via', v_verified_via
      )
    );
  END IF;

  RETURN v_first_enrollment;
END;
$$;

REVOKE ALL ON FUNCTION public.grant_enrollment(UUID, TEXT, TEXT, INTEGER, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grant_enrollment(UUID, TEXT, TEXT, INTEGER, TEXT, JSONB) TO service_role;

-- ============================================================================
-- 4. Upgrade record_razorpay_dispute for Idempotent Polling + Rich Metadata
-- ============================================================================

DROP FUNCTION IF EXISTS public.record_razorpay_dispute(UUID, UUID, TEXT, TEXT, JSONB);
CREATE FUNCTION public.record_razorpay_dispute(
  p_order_id UUID,
  p_payment_id UUID,
  p_dispute_status TEXT,
  p_event_name TEXT,
  p_raw_payload JSONB DEFAULT '{}'::jsonb,
  p_razorpay_dispute_id TEXT DEFAULT NULL,
  p_razorpay_payment_id TEXT DEFAULT NULL,
  p_amount_paise INTEGER DEFAULT NULL,
  p_reason_code TEXT DEFAULT NULL,
  p_phase TEXT DEFAULT NULL,
  p_respond_by TIMESTAMPTZ DEFAULT NULL,
  p_gateway_created_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_payment public.payments%ROWTYPE;
  v_status TEXT;
  v_raw_status TEXT;
  v_dispute_id TEXT;
  v_rzp_pay_id TEXT;
  v_prev_dispute_status TEXT;
  v_changed BOOLEAN := false;
BEGIN
  IF auth.role() IS NOT NULL AND (auth.jwt() ->> 'role') IS DISTINCT FROM 'service_role' AND NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'order_not_found');
  END IF;

  IF p_payment_id IS NOT NULL THEN
    SELECT * INTO v_payment FROM public.payments WHERE id = p_payment_id;
  END IF;

  v_raw_status := COALESCE(NULLIF(trim(p_dispute_status), ''), 'under_review');
  v_status := CASE
    WHEN v_raw_status IN ('open', 'created') THEN 'created'
    WHEN v_raw_status IN ('under_review', 'won', 'lost', 'closed') THEN v_raw_status
    ELSE 'under_review'
  END;

  v_dispute_id := NULLIF(trim(COALESCE(p_razorpay_dispute_id, p_raw_payload->>'dispute_id', p_raw_payload->>'id', '')), '');
  v_rzp_pay_id := COALESCE(
    NULLIF(trim(p_razorpay_payment_id), ''),
    v_payment.razorpay_payment_id,
    NULLIF(trim(p_raw_payload->>'payment_id'), ''),
    'unknown'
  );

  v_prev_dispute_status := v_order.dispute_status;
  v_changed := (v_prev_dispute_status IS DISTINCT FROM v_status);

  IF v_dispute_id IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM public.payment_disputes
      WHERE razorpay_dispute_id = v_dispute_id
        AND (
          status IS DISTINCT FROM v_status
          OR phase IS DISTINCT FROM p_phase
          OR respond_by IS DISTINCT FROM p_respond_by
        )
    ) OR NOT EXISTS (
      SELECT 1 FROM public.payment_disputes WHERE razorpay_dispute_id = v_dispute_id
    ) THEN
      v_changed := true;
    END IF;

    INSERT INTO public.payment_disputes (
      razorpay_dispute_id,
      order_id,
      payment_id,
      razorpay_payment_id,
      razorpay_mode,
      amount_paise,
      currency,
      status,
      raw_gateway_status,
      phase,
      reason_code,
      respond_by,
      gateway_created_at,
      raw_payload,
      resolved_at
    )
    VALUES (
      v_dispute_id,
      v_order.id,
      COALESCE(v_payment.id, p_payment_id),
      v_rzp_pay_id,
      v_order.razorpay_mode,
      GREATEST(0, COALESCE(p_amount_paise, v_payment.amount_paise, v_order.amount_paise, 0)),
      'INR',
      v_status,
      v_raw_status,
      NULLIF(trim(p_phase), ''),
      NULLIF(trim(p_reason_code), ''),
      p_respond_by,
      p_gateway_created_at,
      COALESCE(p_raw_payload, '{}'::jsonb),
      CASE WHEN v_status IN ('won', 'lost', 'closed') THEN NOW() ELSE NULL END
    )
    ON CONFLICT (razorpay_dispute_id) DO UPDATE SET
      payment_id = COALESCE(EXCLUDED.payment_id, public.payment_disputes.payment_id),
      amount_paise = CASE WHEN EXCLUDED.amount_paise > 0 THEN EXCLUDED.amount_paise ELSE public.payment_disputes.amount_paise END,
      status = EXCLUDED.status,
      raw_gateway_status = EXCLUDED.raw_gateway_status,
      phase = COALESCE(EXCLUDED.phase, public.payment_disputes.phase),
      reason_code = COALESCE(EXCLUDED.reason_code, public.payment_disputes.reason_code),
      respond_by = COALESCE(EXCLUDED.respond_by, public.payment_disputes.respond_by),
      gateway_created_at = COALESCE(EXCLUDED.gateway_created_at, public.payment_disputes.gateway_created_at),
      raw_payload = CASE WHEN EXCLUDED.raw_payload = '{}'::jsonb THEN public.payment_disputes.raw_payload ELSE EXCLUDED.raw_payload END,
      resolved_at = CASE
        WHEN EXCLUDED.status IN ('won', 'lost', 'closed') THEN COALESCE(public.payment_disputes.resolved_at, NOW())
        ELSE NULL
      END,
      updated_at = NOW();
  END IF;

  UPDATE public.orders
  SET
    dispute_status = v_status,
    fulfillment_status = CASE
      WHEN v_status IN ('created', 'under_review', 'lost') AND fulfillment_status <> 'revoked' THEN 'refund_review'
      WHEN v_status = 'won' AND status = 'paid' AND refund_status = 'none' THEN 'fulfilled'
      ELSE fulfillment_status
    END,
    reconciled_at = NOW(),
    updated_at = NOW()
  WHERE id = v_order.id;

  IF v_changed THEN
    PERFORM write_audit(
      actor => v_order.user_id,
      action => COALESCE(NULLIF(trim(p_event_name), ''), 'dispute.' || v_status),
      entity => 'orders',
      entity_id => v_order.id::text,
      entity_name => COALESCE(v_order.item_snapshot->>'title', 'Order Dispute'),
      diff => jsonb_build_object(
        'payment_id', p_payment_id,
        'razorpay_dispute_id', v_dispute_id,
        'dispute_status', v_status,
        'phase', p_phase,
        'reason_code', p_reason_code
      )
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'order_id', v_order.id,
    'dispute_status', v_status,
    'changed', v_changed
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_razorpay_dispute(UUID, UUID, TEXT, TEXT, JSONB, TEXT, TEXT, INTEGER, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_razorpay_dispute(UUID, UUID, TEXT, TEXT, JSONB, TEXT, TEXT, INTEGER, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ) TO service_role;

-- ============================================================================
-- 5. Coordinator, Locking, & Claim RPCs for Scheduled Reconciliation
-- ============================================================================

CREATE OR REPLACE FUNCTION public.start_payment_reconciliation_run(
  p_trigger_source TEXT,
  p_razorpay_mode TEXT,
  p_triggered_by UUID DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_active_id UUID;
  v_run_id UUID;
BEGIN
  IF auth.role() IS NOT NULL AND (auth.jwt() ->> 'role') IS DISTINCT FROM 'service_role' AND NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  IF p_razorpay_mode NOT IN ('test', 'live') THEN
    RAISE EXCEPTION 'Invalid razorpay_mode' USING ERRCODE = '22023';
  END IF;

  IF p_trigger_source NOT IN ('scheduled', 'manual', 'webhook_fallback') THEN
    RAISE EXCEPTION 'Invalid trigger_source' USING ERRCODE = '22023';
  END IF;

  -- Serialize run start cleanly inside transaction
  IF NOT pg_try_advisory_xact_lock(hashtext('payment_reconcile_start:' || p_razorpay_mode)) THEN
    RETURN jsonb_build_object('acquired', false, 'reason', 'lock_contention');
  END IF;

  -- Expire stuck runs older than 3 minutes so a crashed worker never stalls future ticks
  UPDATE public.payment_reconciliation_runs
  SET
    status = 'failed',
    completed_at = NOW(),
    duration_ms = GREATEST(0, EXTRACT(EPOCH FROM (NOW() - started_at))::integer * 1000),
    error_summary = COALESCE(error_summary, 'Previous run exceeded 3-minute lease and was superseded')
  WHERE razorpay_mode = p_razorpay_mode
    AND status = 'running'
    AND started_at < NOW() - INTERVAL '3 minutes';

  SELECT id INTO v_active_id
  FROM public.payment_reconciliation_runs
  WHERE razorpay_mode = p_razorpay_mode
    AND status = 'running'
    AND started_at >= NOW() - INTERVAL '90 seconds'
  ORDER BY started_at DESC
  LIMIT 1;

  IF v_active_id IS NOT NULL THEN
    RETURN jsonb_build_object('acquired', false, 'reason', 'already_running', 'active_run_id', v_active_id);
  END IF;

  INSERT INTO public.payment_reconciliation_runs (
    trigger_source,
    triggered_by,
    razorpay_mode,
    status
  )
  VALUES (
    p_trigger_source,
    p_triggered_by,
    p_razorpay_mode,
    'running'
  )
  RETURNING id INTO v_run_id;

  RETURN jsonb_build_object('acquired', true, 'run_id', v_run_id);
END;
$$;

REVOKE ALL ON FUNCTION public.start_payment_reconciliation_run(TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_payment_reconciliation_run(TEXT, TEXT, UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.claim_orders_for_reconciliation(
  p_razorpay_mode TEXT,
  p_limit INT DEFAULT 15,
  p_order_id UUID DEFAULT NULL,
  p_ignore_backoff BOOLEAN DEFAULT false
)
RETURNS SETOF public.orders
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_limit INT := LEAST(GREATEST(COALESCE(p_limit, 15), 1), 25);
BEGIN
  IF auth.role() IS NOT NULL AND (auth.jwt() ->> 'role') IS DISTINCT FROM 'service_role' AND NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  IF p_order_id IS NOT NULL THEN
    RETURN QUERY
    WITH locked AS (
      SELECT o.id
      FROM public.orders o
      WHERE o.id = p_order_id
        AND o.razorpay_mode = p_razorpay_mode
        AND o.razorpay_order_id IS NOT NULL
      FOR UPDATE OF o SKIP LOCKED
    )
    UPDATE public.orders ord
    SET
      reconciliation_lock_until = NOW() + INTERVAL '90 seconds',
      reconciliation_attempts = ord.reconciliation_attempts + 1,
      last_reconciliation_attempt_at = NOW()
    FROM locked
    WHERE ord.id = locked.id
    RETURNING ord.*;
    RETURN;
  END IF;

  RETURN QUERY
  WITH candidate_ids AS (
    SELECT o.id
    FROM public.orders o
    WHERE o.razorpay_mode = p_razorpay_mode
      AND o.razorpay_order_id IS NOT NULL
      AND (o.reconciliation_lock_until IS NULL OR o.reconciliation_lock_until <= NOW())
      AND o.reconciliation_status <> 'mismatch'
      AND (
        (o.status = 'created' AND o.created_at >= NOW() - INTERVAL '30 days')
        OR (
          o.status = 'failed'
          AND o.created_at >= NOW() - INTERVAL '24 hours'
          AND o.reconciliation_attempts < 8
        )
      )
      AND (p_ignore_backoff IS TRUE OR o.next_reconciliation_at IS NULL OR o.next_reconciliation_at <= NOW())
    ORDER BY
      CASE WHEN o.status = 'created' THEN 0 ELSE 1 END ASC,
      COALESCE(o.last_reconciliation_attempt_at, '1970-01-01'::timestamptz) ASC,
      o.created_at ASC
    LIMIT v_limit
    FOR UPDATE OF o SKIP LOCKED
  )
  UPDATE public.orders ord
  SET
    reconciliation_lock_until = NOW() + INTERVAL '90 seconds',
    reconciliation_attempts = ord.reconciliation_attempts + 1,
    last_reconciliation_attempt_at = NOW()
  FROM candidate_ids
  WHERE ord.id = candidate_ids.id
  RETURNING ord.*;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_orders_for_reconciliation(TEXT, INT, UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_orders_for_reconciliation(TEXT, INT, UUID, BOOLEAN) TO service_role;

CREATE OR REPLACE FUNCTION public.claim_payments_for_refund_sync(
  p_razorpay_mode TEXT,
  p_limit INT DEFAULT 15
)
RETURNS TABLE (
  payment_id UUID,
  order_id UUID,
  razorpay_payment_id TEXT,
  amount_paise INTEGER,
  refunded_amount_paise INTEGER,
  payment_status TEXT,
  has_pending_refund BOOLEAN
)
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_limit INT := LEAST(GREATEST(COALESCE(p_limit, 15), 1), 25);
BEGIN
  IF auth.role() IS NOT NULL AND (auth.jwt() ->> 'role') IS DISTINCT FROM 'service_role' AND NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH candidates AS (
    SELECT
      p.id,
      EXISTS (
        SELECT 1 FROM public.payment_refunds pr
        WHERE pr.payment_id = p.id AND pr.status = 'pending'
      ) AS pending_ref
    FROM public.payments p
    JOIN public.orders o ON o.id = p.order_id
    WHERE p.razorpay_mode = p_razorpay_mode
      AND o.razorpay_mode = p_razorpay_mode
      AND p.razorpay_payment_id IS NOT NULL
      AND (
        EXISTS (
          SELECT 1 FROM public.payment_refunds pr
          WHERE pr.payment_id = p.id AND pr.status = 'pending'
        )
        OR (
          p.status IN ('captured', 'partially_refunded')
          AND p.created_at >= NOW() - INTERVAL '90 days'
          AND (p.last_refund_sync_at IS NULL OR p.last_refund_sync_at <= NOW() - INTERVAL '2 minutes')
        )
      )
    ORDER BY
      CASE WHEN EXISTS (
        SELECT 1 FROM public.payment_refunds pr
        WHERE pr.payment_id = p.id AND pr.status = 'pending'
      ) THEN 0 ELSE 1 END ASC,
      COALESCE(p.last_refund_sync_at, '1970-01-01'::timestamptz) ASC,
      p.created_at DESC
    LIMIT v_limit
    FOR UPDATE OF p SKIP LOCKED
  ),
  upd AS (
    UPDATE public.payments pay
    SET last_refund_sync_at = NOW()
    FROM candidates c
    WHERE pay.id = c.id
    RETURNING pay.id, pay.order_id, pay.razorpay_payment_id, pay.amount_paise, pay.refunded_amount_paise, pay.status, c.pending_ref
  )
  SELECT
    u.id AS payment_id,
    u.order_id,
    u.razorpay_payment_id,
    u.amount_paise,
    u.refunded_amount_paise,
    u.status AS payment_status,
    u.pending_ref AS has_pending_refund
  FROM upd u;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_payments_for_refund_sync(TEXT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_payments_for_refund_sync(TEXT, INT) TO service_role;

CREATE OR REPLACE FUNCTION public.update_order_reconciliation_state(
  p_order_id UUID,
  p_reconciliation_status TEXT DEFAULT NULL,
  p_next_reconciliation_at TIMESTAMPTZ DEFAULT NULL,
  p_last_error TEXT DEFAULT NULL,
  p_clear_error BOOLEAN DEFAULT false
)
RETURNS VOID
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
BEGIN
  IF auth.role() IS NOT NULL AND (auth.jwt() ->> 'role') IS DISTINCT FROM 'service_role' AND NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  UPDATE public.orders
  SET
    reconciliation_status = CASE
      WHEN p_reconciliation_status IN ('not_required', 'pending', 'reconciled', 'mismatch', 'failed')
      THEN p_reconciliation_status
      ELSE reconciliation_status
    END,
    reconciliation_lock_until = NULL,
    next_reconciliation_at = p_next_reconciliation_at,
    last_reconciliation_error = CASE
      WHEN p_clear_error THEN NULL
      WHEN p_last_error IS NOT NULL THEN LEFT(trim(p_last_error), 500)
      ELSE last_reconciliation_error
    END,
    reconciled_at = NOW(),
    updated_at = NOW()
  WHERE id = p_order_id;
END;
$$;

REVOKE ALL ON FUNCTION public.update_order_reconciliation_state(UUID, TEXT, TIMESTAMPTZ, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_order_reconciliation_state(UUID, TEXT, TIMESTAMPTZ, TEXT, BOOLEAN) TO service_role;

CREATE OR REPLACE FUNCTION public.complete_payment_reconciliation_run(
  p_run_id UUID,
  p_status TEXT,
  p_orders_checked INTEGER DEFAULT 0,
  p_orders_fulfilled INTEGER DEFAULT 0,
  p_orders_pending INTEGER DEFAULT 0,
  p_orders_failed INTEGER DEFAULT 0,
  p_orders_mismatch INTEGER DEFAULT 0,
  p_refunds_checked INTEGER DEFAULT 0,
  p_refunds_updated INTEGER DEFAULT 0,
  p_refunds_revoked INTEGER DEFAULT 0,
  p_disputes_checked INTEGER DEFAULT 0,
  p_disputes_updated INTEGER DEFAULT 0,
  p_disputes_api_status TEXT DEFAULT 'not_checked',
  p_disputes_api_message TEXT DEFAULT NULL,
  p_api_errors_count INTEGER DEFAULT 0,
  p_error_summary TEXT DEFAULT NULL,
  p_details JSONB DEFAULT '{}'::jsonb
)
RETURNS VOID
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
BEGIN
  IF auth.role() IS NOT NULL AND (auth.jwt() ->> 'role') IS DISTINCT FROM 'service_role' AND NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  UPDATE public.payment_reconciliation_runs
  SET
    status = CASE
      WHEN p_status IN ('completed', 'completed_with_errors', 'failed', 'skipped_locked') THEN p_status
      ELSE 'completed_with_errors'
    END,
    completed_at = NOW(),
    duration_ms = GREATEST(0, EXTRACT(EPOCH FROM (NOW() - started_at))::integer * 1000),
    orders_checked = GREATEST(0, COALESCE(p_orders_checked, 0)),
    orders_fulfilled = GREATEST(0, COALESCE(p_orders_fulfilled, 0)),
    orders_pending = GREATEST(0, COALESCE(p_orders_pending, 0)),
    orders_failed = GREATEST(0, COALESCE(p_orders_failed, 0)),
    orders_mismatch = GREATEST(0, COALESCE(p_orders_mismatch, 0)),
    refunds_checked = GREATEST(0, COALESCE(p_refunds_checked, 0)),
    refunds_updated = GREATEST(0, COALESCE(p_refunds_updated, 0)),
    refunds_revoked = GREATEST(0, COALESCE(p_refunds_revoked, 0)),
    disputes_checked = GREATEST(0, COALESCE(p_disputes_checked, 0)),
    disputes_updated = GREATEST(0, COALESCE(p_disputes_updated, 0)),
    disputes_api_status = CASE
      WHEN p_disputes_api_status IN ('not_checked', 'supported', 'unsupported', 'error') THEN p_disputes_api_status
      ELSE 'error'
    END,
    disputes_api_message = CASE WHEN p_disputes_api_message IS NULL THEN NULL ELSE LEFT(trim(p_disputes_api_message), 500) END,
    api_errors_count = GREATEST(0, COALESCE(p_api_errors_count, 0)),
    error_summary = CASE WHEN p_error_summary IS NULL THEN NULL ELSE LEFT(trim(p_error_summary), 1000) END,
    details = COALESCE(p_details, '{}'::jsonb)
  WHERE id = p_run_id;
END;
$$;

REVOKE ALL ON FUNCTION public.complete_payment_reconciliation_run(UUID, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, TEXT, TEXT, INTEGER, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_payment_reconciliation_run(UUID, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, TEXT, TEXT, INTEGER, TEXT, JSONB) TO service_role;

-- ============================================================================
-- 6. Admin Reconciliation Health, Disputes & Error Queue RPC (Admin Only)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.admin_reconciliation_overview()
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, vault, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_mode TEXT := 'test';
  v_payments_enabled BOOLEAN := false;
  v_cron_secret_set BOOLEAN := false;
  v_edge_url_set BOOLEAN := false;
  v_cron_scheduled BOOLEAN := false;
  v_cron_active BOOLEAN := false;
  v_cron_schedule TEXT := NULL;
  v_last_run JSONB := NULL;
  v_last_success_run JSONB := NULL;
  v_recent_runs JSONB := '[]'::jsonb;
  v_attention_orders JSONB := '[]'::jsonb;
  v_unresolved_disputes JSONB := '[]'::jsonb;
  v_pending_orders BIGINT := 0;
  v_failed_retryable BIGINT := 0;
  v_mismatch_orders BIGINT := 0;
  v_errored_orders BIGINT := 0;
  v_pending_refunds BIGINT := 0;
  v_unresolved_disputes_cnt BIGINT := 0;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'ACCESS_DENIED: Administrator role required to view reconciliation status' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(razorpay_mode, 'test'), COALESCE(payments_enabled, false)
  INTO v_mode, v_payments_enabled
  FROM public.site_settings
  WHERE id = true;

  -- Check Vault configuration presence ONLY (never return secret material)
  BEGIN
    SELECT EXISTS (
      SELECT 1 FROM vault.decrypted_secrets
      WHERE name = 'reconcile_cron_secret' AND char_length(trim(COALESCE(decrypted_secret, ''))) >= 32
    ) INTO v_cron_secret_set;

    SELECT EXISTS (
      SELECT 1 FROM vault.decrypted_secrets
      WHERE name = 'reconcile_edge_function_url' AND trim(COALESCE(decrypted_secret, '')) LIKE 'http%'
    ) INTO v_edge_url_set;
  EXCEPTION WHEN OTHERS THEN
    v_cron_secret_set := false;
    v_edge_url_set := false;
  END;

  -- Check pg_cron schedule status safely
  BEGIN
    SELECT true, active, schedule
    INTO v_cron_scheduled, v_cron_active, v_cron_schedule
    FROM cron.job
    WHERE jobname = 'reconcile-razorpay-payments'
    LIMIT 1;
    v_cron_scheduled := COALESCE(v_cron_scheduled, false);
    v_cron_active := COALESCE(v_cron_active, false);
  EXCEPTION WHEN OTHERS THEN
    v_cron_scheduled := false;
    v_cron_active := false;
    v_cron_schedule := NULL;
  END;

  SELECT to_jsonb(r) INTO v_last_run
  FROM public.payment_reconciliation_runs r
  WHERE r.razorpay_mode = v_mode
  ORDER BY r.started_at DESC
  LIMIT 1;

  SELECT to_jsonb(r) INTO v_last_success_run
  FROM public.payment_reconciliation_runs r
  WHERE r.razorpay_mode = v_mode
    AND r.status IN ('completed', 'completed_with_errors')
  ORDER BY r.completed_at DESC NULLS LAST, r.started_at DESC
  LIMIT 1;

  SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.started_at DESC), '[]'::jsonb)
  INTO v_recent_runs
  FROM (
    SELECT *
    FROM public.payment_reconciliation_runs
    WHERE razorpay_mode = v_mode
    ORDER BY started_at DESC
    LIMIT 10
  ) r;

  SELECT
    COUNT(*) FILTER (WHERE status = 'created' AND razorpay_order_id IS NOT NULL),
    COUNT(*) FILTER (WHERE status = 'failed' AND created_at >= NOW() - INTERVAL '24 hours' AND reconciliation_attempts < 8 AND razorpay_order_id IS NOT NULL),
    COUNT(*) FILTER (WHERE reconciliation_status = 'mismatch'),
    COUNT(*) FILTER (WHERE last_reconciliation_error IS NOT NULL AND status IN ('created', 'failed'))
  INTO v_pending_orders, v_failed_retryable, v_mismatch_orders, v_errored_orders
  FROM public.orders
  WHERE razorpay_mode = v_mode;

  SELECT COUNT(*) INTO v_pending_refunds
  FROM public.payment_refunds
  WHERE razorpay_mode = v_mode AND status = 'pending';

  SELECT COUNT(*) INTO v_unresolved_disputes_cnt
  FROM public.payment_disputes
  WHERE razorpay_mode = v_mode AND status IN ('created', 'under_review');

  SELECT COALESCE(jsonb_agg(row_json ORDER BY sort_ts DESC), '[]'::jsonb)
  INTO v_attention_orders
  FROM (
    SELECT
      o.created_at AS sort_ts,
      jsonb_build_object(
        'id', o.id,
        'user_id', o.user_id,
        'student_name', p.full_name,
        'student_email', COALESCE(p.email::text, u.email),
        'item_title', COALESCE(o.item_snapshot->>'title', prog.title, bun.title, 'Program'),
        'razorpay_order_id', o.razorpay_order_id,
        'amount_paise', o.amount_paise,
        'status', o.status,
        'fulfillment_status', o.fulfillment_status,
        'reconciliation_status', o.reconciliation_status,
        'refund_status', o.refund_status,
        'dispute_status', o.dispute_status,
        'reconciliation_attempts', o.reconciliation_attempts,
        'last_reconciliation_attempt_at', o.last_reconciliation_attempt_at,
        'next_reconciliation_at', o.next_reconciliation_at,
        'last_reconciliation_error', o.last_reconciliation_error,
        'failure_reason', o.failure_reason,
        'created_at', o.created_at
      ) AS row_json
    FROM public.orders o
    LEFT JOIN public.profiles p ON p.id = o.user_id
    LEFT JOIN auth.users u ON u.id = o.user_id
    LEFT JOIN public.programs prog ON prog.id = o.program_id
    LEFT JOIN public.bundles bun ON bun.id = o.bundle_id
    WHERE o.razorpay_mode = v_mode
      AND (
        (o.status = 'created' AND o.razorpay_order_id IS NOT NULL)
        OR o.reconciliation_status IN ('mismatch', 'failed')
        OR o.fulfillment_status = 'refund_review'
        OR o.dispute_status IN ('created', 'under_review')
        OR (o.last_reconciliation_error IS NOT NULL AND o.status IN ('created', 'failed'))
      )
    ORDER BY
      CASE
        WHEN o.dispute_status IN ('created', 'under_review') THEN 0
        WHEN o.reconciliation_status = 'mismatch' THEN 1
        WHEN o.status = 'created' THEN 2
        ELSE 3
      END ASC,
      o.created_at DESC
    LIMIT 15
  ) q;

  SELECT COALESCE(jsonb_agg(disp_json ORDER BY d_updated DESC), '[]'::jsonb)
  INTO v_unresolved_disputes
  FROM (
    SELECT
      pd.updated_at AS d_updated,
      jsonb_build_object(
        'id', pd.id,
        'razorpay_dispute_id', pd.razorpay_dispute_id,
        'order_id', pd.order_id,
        'razorpay_payment_id', pd.razorpay_payment_id,
        'amount_paise', pd.amount_paise,
        'status', pd.status,
        'raw_gateway_status', pd.raw_gateway_status,
        'phase', pd.phase,
        'reason_code', pd.reason_code,
        'respond_by', pd.respond_by,
        'student_name', p.full_name,
        'student_email', COALESCE(p.email::text, u.email),
        'item_title', COALESCE(o.item_snapshot->>'title', 'Order'),
        'updated_at', pd.updated_at
      ) AS disp_json
    FROM public.payment_disputes pd
    JOIN public.orders o ON o.id = pd.order_id
    LEFT JOIN public.profiles p ON p.id = o.user_id
    LEFT JOIN auth.users u ON u.id = o.user_id
    WHERE pd.razorpay_mode = v_mode
      AND pd.status IN ('created', 'under_review')
    ORDER BY pd.updated_at DESC
    LIMIT 20
  ) dq;

  RETURN jsonb_build_object(
    'razorpay_mode', v_mode,
    'payments_enabled', v_payments_enabled,
    'scheduler', jsonb_build_object(
      'cron_scheduled', v_cron_scheduled,
      'cron_active', v_cron_active,
      'cron_schedule', v_cron_schedule,
      'vault_cron_secret_set', v_cron_secret_set,
      'vault_edge_url_set', v_edge_url_set,
      'webhook_dependency', 'optional'
    ),
    'counts', jsonb_build_object(
      'pending_orders', v_pending_orders,
      'failed_retryable_orders', v_failed_retryable,
      'mismatch_orders', v_mismatch_orders,
      'errored_orders', v_errored_orders,
      'pending_refunds', v_pending_refunds,
      'unresolved_disputes', v_unresolved_disputes_cnt
    ),
    'last_run', v_last_run,
    'last_success_run', v_last_success_run,
    'recent_runs', v_recent_runs,
    'attention_orders', v_attention_orders,
    'unresolved_disputes', v_unresolved_disputes
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_reconciliation_overview() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_reconciliation_overview() TO authenticated, service_role;

-- ============================================================================
-- 7. Vault-Backed Scheduled Invoker (pg_cron -> pg_net -> Edge Function)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.invoke_scheduled_payment_reconciliation()
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, vault, net, extensions
LANGUAGE plpgsql
AS $$
DECLARE
  v_cron_secret TEXT;
  v_edge_url TEXT;
  v_request_id BIGINT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
    RETURN jsonb_build_object('ok', false, 'skipped', true, 'reason', 'pg_net_not_installed');
  END IF;

  SELECT trim(decrypted_secret) INTO v_cron_secret
  FROM vault.decrypted_secrets
  WHERE name = 'reconcile_cron_secret'
  LIMIT 1;

  SELECT trim(decrypted_secret) INTO v_edge_url
  FROM vault.decrypted_secrets
  WHERE name = 'reconcile_edge_function_url'
  LIMIT 1;

  IF v_cron_secret IS NULL OR char_length(v_cron_secret) < 32 OR v_cron_secret LIKE '%replace%' THEN
    RETURN jsonb_build_object('ok', false, 'skipped', true, 'reason', 'vault_cron_secret_not_configured');
  END IF;

  IF v_edge_url IS NULL OR (v_edge_url NOT LIKE 'https://%' AND v_edge_url NOT LIKE 'http://%') THEN
    RETURN jsonb_build_object('ok', false, 'skipped', true, 'reason', 'vault_edge_url_not_configured');
  END IF;

  SELECT net.http_post(
    url => v_edge_url,
    headers => jsonb_build_object(
      'Content-Type', 'application/json',
      'X-Reconcile-Cron-Secret', v_cron_secret
    ),
    body => jsonb_build_object('trigger_source', 'scheduled'),
    timeout_milliseconds => 10000
  ) INTO v_request_id;

  RETURN jsonb_build_object('ok', true, 'dispatched', true, 'request_id', v_request_id);
EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('ok', false, 'error', 'scheduler_dispatch_failed', 'detail', LEFT(SQLERRM, 200));
END;
$$;

REVOKE ALL ON FUNCTION public.invoke_scheduled_payment_reconciliation() FROM PUBLIC, anon, authenticated;

-- Register 2-minute cron job (safely idempotent)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'reconcile-razorpay-payments') THEN
      PERFORM cron.unschedule('reconcile-razorpay-payments');
    END IF;

    PERFORM cron.schedule(
      'reconcile-razorpay-payments',
      '*/2 * * * *',
      'SELECT public.invoke_scheduled_payment_reconciliation();'
    );
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Could not schedule reconcile-razorpay-payments cron job: %', SQLERRM;
END $$;
