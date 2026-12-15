-- Forward Migration: 20261214000002_razorpay_cfb_amount_verification.sql
-- Supports authoritative Customer Fee Bearer (convenience fee) payment amount verification,
-- accurate gateway fee tracking (fee already includes tax in Razorpay API),
-- and full-refund calculations against original captured payment amounts.

-- ============================================================================
-- 1. Hardened Atomic Fulfillment (`grant_enrollment`) with Exact Fee-Bearer Check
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

  -- Lock order row so concurrent callbacks, webhooks, and reconcilers serialize cleanly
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

  -- Exact integer payment verification:
  -- 1. Standard Merchant Fee Bearer: captured payment amount == v_order.amount_paise
  -- 2. Customer Fee Bearer (Razorpay Convenience Fee): authoritative gateway order confirms
  --    order total & amount_paid == v_order.amount_paise, and captured payment.amount == v_order.amount_paise + fee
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
    THEN
      NULL;
    ELSE
      RAISE EXCEPTION 'AMOUNT_MISMATCH: Expected % paise, received % paise for order %',
        v_order.amount_paise, p_amount_paise, p_order_id
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Bind Razorpay payment strictly to this single order (prevent replay across unrelated orders)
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

  -- Check if order is already paid and fulfilled (both program and bundle cases!)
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

  -- Zero-cost coupon orders must respect seat limits atomically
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

  -- Redeem coupon idempotently (NEVER double-increment on retries/concurrent webhook+callback)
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
      payment_id = COALESCE(EXCLUDED.payment_id, public.enrollments.payment_id),
      order_id = EXCLUDED.order_id,
      enrolled_at = CASE
        WHEN public.enrollments.status IN ('refunded', 'revoked') THEN NOW()
        ELSE public.enrollments.enrolled_at
      END,
      access_until = EXCLUDED.access_until,
      source = EXCLUDED.source,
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
    ON CONFLICT (notification_dedupe_key) DO NOTHING;

    PERFORM write_audit(
      actor => v_order.user_id,
      action => 'order.fulfilled',
      entity => 'orders',
      entity_id => v_order.id::text,
      entity_name => COALESCE(v_program_title, 'Program Order'),
      diff => jsonb_build_object(
        'program_id', v_order.program_id,
        'amount_paise', v_order.amount_paise,
        'captured_amount_paise', COALESCE(v_payment.amount_paise, v_order.amount_paise),
        'razorpay_mode', v_order.razorpay_mode,
        'verified_via', v_verified_via
      )
    );

    RETURN v_enrollment;
  END IF;

  -- Bundle order: honor captured item_snapshot if present; fallback to current bundle_items
  v_snap_items := v_order.item_snapshot->'items';
  IF v_snap_items IS NOT NULL AND jsonb_typeof(v_snap_items) = 'array' AND jsonb_array_length(v_snap_items) > 0 THEN
    FOR v_snap_item IN SELECT value FROM jsonb_array_elements(v_snap_items)
    LOOP
      v_prog_id := NULLIF(trim(v_snap_item->>'program_id'), '')::uuid;
      IF v_prog_id IS NOT NULL THEN
        SELECT title, ends_at INTO v_program_title, v_program_ends
        FROM public.programs WHERE id = v_prog_id;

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
          v_prog_id,
          'active',
          v_payment.id,
          v_order.id,
          NOW(),
          v_program_ends,
          v_source
        )
        ON CONFLICT (user_id, program_id) DO UPDATE SET
          status = 'active',
          payment_id = COALESCE(EXCLUDED.payment_id, public.enrollments.payment_id),
          order_id = EXCLUDED.order_id,
          access_until = EXCLUDED.access_until,
          source = EXCLUDED.source,
          updated_at = NOW()
        RETURNING * INTO v_enrollment;

        IF v_first_enrollment.id IS NULL THEN
          v_first_enrollment := v_enrollment;
        END IF;
      END IF;
    END LOOP;
  ELSE
    FOR v_item IN
      SELECT bi.program_id, p.title, p.ends_at
      FROM public.bundle_items bi
      JOIN public.programs p ON bi.program_id = p.id
      WHERE bi.bundle_id = v_order.bundle_id
    LOOP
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
        v_item.program_id,
        'active',
        v_payment.id,
        v_order.id,
        NOW(),
        v_item.ends_at,
        v_source
      )
      ON CONFLICT (user_id, program_id) DO UPDATE SET
        status = 'active',
        payment_id = COALESCE(EXCLUDED.payment_id, public.enrollments.payment_id),
        order_id = EXCLUDED.order_id,
        access_until = EXCLUDED.access_until,
        source = EXCLUDED.source,
        updated_at = NOW()
      RETURNING * INTO v_enrollment;

      IF v_first_enrollment.id IS NULL THEN
        v_first_enrollment := v_enrollment;
      END IF;
    END LOOP;
  END IF;

  IF v_first_enrollment.id IS NOT NULL THEN
    INSERT INTO public.notifications (user_id, title, body, type, link_url, notification_dedupe_key)
    VALUES (
      v_order.user_id,
      'Bundle Enrollment Confirmed!',
      'All courses included in your bundle are now unlocked in My Programs.',
      'enrollment',
      '/my-programs',
      'grant_welcome:' || v_order.id::text || ':bundle:' || v_order.bundle_id::text
    )
    ON CONFLICT (notification_dedupe_key) DO NOTHING;

    PERFORM write_audit(
      actor => v_order.user_id,
      action => 'order.fulfilled',
      entity => 'orders',
      entity_id => v_order.id::text,
      entity_name => COALESCE(v_order.item_snapshot->>'title', 'Bundle Order'),
      diff => jsonb_build_object(
        'bundle_id', v_order.bundle_id,
        'amount_paise', v_order.amount_paise,
        'captured_amount_paise', COALESCE(v_payment.amount_paise, v_order.amount_paise),
        'razorpay_mode', v_order.razorpay_mode,
        'verified_via', v_verified_via
      )
    );
  END IF;

  RETURN COALESCE(v_first_enrollment, v_enrollment);
END;
$$;

-- ============================================================================
-- 2. Refund Full-Refund Threshold Against Original Captured Payment Amount
-- ============================================================================

CREATE OR REPLACE FUNCTION public.apply_razorpay_refund(
  p_order_id UUID,
  p_payment_id UUID,
  p_razorpay_refund_id TEXT,
  p_idempotency_key TEXT,
  p_amount_paise INTEGER,
  p_refund_type TEXT,
  p_reason TEXT,
  p_status TEXT,
  p_initiated_by UUID DEFAULT NULL,
  p_raw_payload JSONB DEFAULT '{}'::jsonb,
  p_failure_reason TEXT DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_payment public.payments%ROWTYPE;
  v_refund public.payment_refunds%ROWTYPE;
  v_total_refunded INTEGER := 0;
  v_refundable_target INTEGER := 0;
  v_is_full BOOLEAN := false;
  v_revoked_count INTEGER := 0;
BEGIN
  IF auth.role() IS NOT NULL AND (auth.jwt() ->> 'role') IS DISTINCT FROM 'service_role' AND NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order % not found', p_order_id USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_payment FROM public.payments WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND OR v_payment.order_id <> v_order.id THEN
    RAISE EXCEPTION 'Payment % does not belong to order %', p_payment_id, p_order_id USING ERRCODE = 'P0001';
  END IF;

  IF NULLIF(trim(p_razorpay_refund_id), '') IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.payment_refunds WHERE razorpay_refund_id = p_razorpay_refund_id
  ) THEN
    UPDATE public.payment_refunds
    SET
      status = CASE
        WHEN public.payment_refunds.status = 'processed' THEN 'processed'
        ELSE p_status
      END,
      failure_reason = COALESCE(NULLIF(trim(p_failure_reason), ''), public.payment_refunds.failure_reason),
      raw_payload = CASE WHEN p_raw_payload = '{}'::jsonb THEN public.payment_refunds.raw_payload ELSE p_raw_payload END,
      processed_at = CASE WHEN p_status = 'processed' THEN COALESCE(public.payment_refunds.processed_at, NOW()) ELSE public.payment_refunds.processed_at END,
      updated_at = NOW()
    WHERE razorpay_refund_id = p_razorpay_refund_id
    RETURNING * INTO v_refund;
  ELSE
    INSERT INTO public.payment_refunds (
      payment_id,
      order_id,
      razorpay_refund_id,
      idempotency_key,
      amount_paise,
      currency,
      refund_type,
      reason,
      status,
      razorpay_mode,
      initiated_by,
      raw_payload,
      failure_reason,
      processed_at
    )
    VALUES (
      v_payment.id,
      v_order.id,
      NULLIF(trim(p_razorpay_refund_id), ''),
      p_idempotency_key,
      p_amount_paise,
      'INR',
      p_refund_type,
      COALESCE(NULLIF(trim(p_reason), ''), 'Admin refund'),
      p_status,
      v_order.razorpay_mode,
      p_initiated_by,
      COALESCE(p_raw_payload, '{}'::jsonb),
      NULLIF(trim(p_failure_reason), ''),
      CASE WHEN p_status = 'processed' THEN NOW() ELSE NULL END
    )
    ON CONFLICT (idempotency_key) DO UPDATE SET
      razorpay_refund_id = COALESCE(public.payment_refunds.razorpay_refund_id, EXCLUDED.razorpay_refund_id),
      status = CASE
        WHEN public.payment_refunds.status = 'processed' THEN 'processed'
        ELSE EXCLUDED.status
      END,
      failure_reason = COALESCE(EXCLUDED.failure_reason, public.payment_refunds.failure_reason),
      raw_payload = CASE WHEN EXCLUDED.raw_payload = '{}'::jsonb THEN public.payment_refunds.raw_payload ELSE EXCLUDED.raw_payload END,
      processed_at = CASE WHEN EXCLUDED.status = 'processed' THEN COALESCE(public.payment_refunds.processed_at, NOW()) ELSE public.payment_refunds.processed_at END,
      updated_at = NOW()
    RETURNING * INTO v_refund;
  END IF;

  SELECT COALESCE(SUM(amount_paise), 0)::integer INTO v_total_refunded
  FROM public.payment_refunds
  WHERE payment_id = v_payment.id AND status = 'processed';

  -- Full refund compares cumulative refunds against the original captured gateway amount
  v_refundable_target := GREATEST(COALESCE(v_payment.amount_paise, 0), v_order.amount_paise);
  v_is_full := (v_refundable_target > 0 AND v_total_refunded >= v_refundable_target);

  IF v_refund.status = 'processed' THEN
    UPDATE public.payments
    SET
      refunded_amount_paise = v_total_refunded,
      status = CASE WHEN v_is_full THEN 'refunded' ELSE 'partially_refunded' END,
      updated_at = NOW()
    WHERE id = v_payment.id;

    IF v_is_full THEN
      UPDATE public.orders
      SET
        status = 'refunded',
        refund_status = 'full',
        refunded_amount_paise = v_total_refunded,
        fulfillment_status = 'revoked',
        updated_at = NOW()
      WHERE id = v_order.id;

      PERFORM set_config('app.trusted_enrollment', 'true', true);

      UPDATE public.enrollments e
      SET
        status = 'refunded',
        updated_at = NOW()
      WHERE e.user_id = v_order.user_id
        AND e.order_id = v_order.id
        AND e.status = 'active';

      GET DIAGNOSTICS v_revoked_count = ROW_COUNT;

      UPDATE public.video_sessions vs
      SET
        is_active = false,
        ended_at = NOW(),
        end_reason = 'refunded'
      WHERE vs.user_id = v_order.user_id
        AND vs.is_active = true
        AND vs.lesson_id IN (
          SELECT l.id
          FROM public.lessons l
          JOIN public.course_sections cs ON cs.id = l.section_id
          JOIN public.enrollments en ON en.program_id = COALESCE(l.program_id, cs.program_id)
          WHERE en.user_id = v_order.user_id
            AND en.order_id = v_order.id
            AND en.status = 'refunded'
        );
    ELSE
      UPDATE public.orders
      SET
        refund_status = 'partial',
        refunded_amount_paise = v_total_refunded,
        fulfillment_status = 'refund_review',
        updated_at = NOW()
      WHERE id = v_order.id;
    END IF;
  ELSIF v_refund.status = 'pending' THEN
    UPDATE public.orders
    SET
      refund_status = CASE WHEN v_order.refunded_amount_paise > 0 THEN 'partial' ELSE 'pending' END,
      updated_at = NOW()
    WHERE id = v_order.id;
  ELSIF v_refund.status = 'failed' THEN
    UPDATE public.orders
    SET
      refund_status = CASE
        WHEN v_refundable_target > 0 AND v_order.refunded_amount_paise >= v_refundable_target THEN 'full'
        WHEN v_order.refunded_amount_paise > 0 THEN 'partial'
        ELSE 'failed'
      END,
      updated_at = NOW()
    WHERE id = v_order.id;
  END IF;

  PERFORM write_audit(
    actor => COALESCE(p_initiated_by, v_order.user_id),
    action => 'refund.' || v_refund.status,
    entity => 'payment_refunds',
    entity_id => v_refund.id::text,
    entity_name => COALESCE(v_order.item_snapshot->>'title', 'Order Refund'),
    diff => jsonb_build_object(
      'order_id', v_order.id,
      'razorpay_refund_id', v_refund.razorpay_refund_id,
      'amount_paise', v_refund.amount_paise,
      'refund_type', v_refund.refund_type,
      'total_refunded_paise', v_total_refunded,
      'revoked_enrollments', v_revoked_count,
      'reason', v_refund.reason
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'refund', to_jsonb(v_refund),
    'total_refunded_paise', v_total_refunded,
    'is_full_refund', v_is_full,
    'revoked_enrollments', v_revoked_count
  );
END;
$$;

-- ============================================================================
-- 3. Expose Captured Gateway Amount & Non-Double-Counted Gateway Fees in Admin RPCs
-- ============================================================================

CREATE OR REPLACE FUNCTION public.admin_list_orders(
  p_filters JSONB DEFAULT '{}'::jsonb,
  p_search TEXT DEFAULT NULL,
  p_limit INT DEFAULT 20,
  p_offset INT DEFAULT 0
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_limit INT;
  v_offset INT;
  v_status TEXT;
  v_refund_status TEXT;
  v_reconciliation_status TEXT;
  v_mode TEXT;
  v_item_type TEXT;
  v_date_from TIMESTAMPTZ;
  v_date_to TIMESTAMPTZ;
  v_search TEXT;
  v_total_count BIGINT;
  v_orders JSONB;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'ACCESS_DENIED: Administrator role required to view orders and financial records' USING ERRCODE = '42501';
  END IF;

  v_limit := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 100);
  v_offset := GREATEST(COALESCE(p_offset, 0), 0);
  v_status := NULLIF(trim(COALESCE(p_filters->>'status', '')), '');
  v_refund_status := NULLIF(trim(COALESCE(p_filters->>'refund_status', '')), '');
  v_reconciliation_status := NULLIF(trim(COALESCE(p_filters->>'reconciliation_status', '')), '');
  v_mode := NULLIF(trim(COALESCE(p_filters->>'razorpay_mode', '')), '');
  v_item_type := NULLIF(trim(COALESCE(p_filters->>'item_type', '')), '');
  v_date_from := NULLIF(trim(COALESCE(p_filters->>'date_from', '')), '')::timestamptz;
  v_date_to := NULLIF(trim(COALESCE(p_filters->>'date_to', '')), '')::timestamptz;
  v_search := NULLIF(trim(COALESCE(p_search, '')), '');

  SELECT COUNT(*)
  INTO v_total_count
  FROM public.orders o
  LEFT JOIN public.profiles p ON p.id = o.user_id
  LEFT JOIN auth.users u ON u.id = o.user_id
  LEFT JOIN public.programs prog ON prog.id = o.program_id
  LEFT JOIN public.bundles bun ON bun.id = o.bundle_id
  WHERE (v_status IS NULL OR o.status::text = v_status)
    AND (v_refund_status IS NULL OR o.refund_status = v_refund_status)
    AND (v_reconciliation_status IS NULL OR o.reconciliation_status = v_reconciliation_status)
    AND (v_mode IS NULL OR o.razorpay_mode = v_mode)
    AND (
      v_item_type IS NULL OR
      (v_item_type = 'program' AND o.program_id IS NOT NULL) OR
      (v_item_type = 'bundle' AND o.bundle_id IS NOT NULL)
    )
    AND (v_date_from IS NULL OR o.created_at >= v_date_from)
    AND (v_date_to IS NULL OR o.created_at <= v_date_to)
    AND (
      v_search IS NULL OR
      p.full_name ILIKE '%' || v_search || '%' OR
      COALESCE(p.email::text, u.email) ILIKE '%' || v_search || '%' OR
      o.id::text ILIKE '%' || v_search || '%' OR
      o.razorpay_order_id ILIKE '%' || v_search || '%' OR
      COALESCE(prog.title, bun.title, o.item_snapshot->>'title', '') ILIKE '%' || v_search || '%' OR
      EXISTS (
        SELECT 1 FROM public.payments pay
        WHERE pay.order_id = o.id AND pay.razorpay_payment_id ILIKE '%' || v_search || '%'
      )
    );

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', r.id,
        'user_id', r.user_id,
        'student_name', r.full_name,
        'student_email', r.student_email,
        'program_id', r.program_id,
        'program_title', r.program_title,
        'bundle_id', r.bundle_id,
        'bundle_title', r.bundle_title,
        'item_type', CASE WHEN r.bundle_id IS NOT NULL THEN 'bundle' ELSE 'program' END,
        'item_title', COALESCE(r.program_title, r.bundle_title, r.item_snapshot->>'title', 'Program'),
        'razorpay_order_id', r.razorpay_order_id,
        'razorpay_payment_id', r.primary_payment_id,
        'payment_method', r.primary_method,
        'verified_via', r.verified_via,
        'receipt', r.receipt,
        'currency', r.currency,
        'subtotal_paise', r.subtotal_paise,
        'discount_paise', r.discount_paise,
        'gst_paise', r.gst_paise,
        'gst_rate_percent', r.gst_rate_percent,
        'amount_paise', r.amount_paise,
        'captured_amount_paise', COALESCE(r.primary_captured_amount_paise, r.amount_paise),
        'refunded_amount_paise', r.refunded_amount_paise,
        'razorpay_fee_paise', r.razorpay_fee_paise,
        'razorpay_tax_paise', r.razorpay_tax_paise,
        'razorpay_mode', r.razorpay_mode,
        'status', r.status,
        'fulfillment_status', r.fulfillment_status,
        'reconciliation_status', r.reconciliation_status,
        'refund_status', r.refund_status,
        'dispute_status', r.dispute_status,
        'failure_reason', r.failure_reason,
        'item_snapshot', r.item_snapshot,
        'paid_at', r.paid_at,
        'reconciled_at', r.reconciled_at,
        'created_at', r.created_at,
        'payments', r.payments_json,
        'refunds', r.refunds_json
      )
      ORDER BY r.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_orders
  FROM (
    SELECT
      o.*,
      p.full_name,
      COALESCE(p.email::text, u.email) AS student_email,
      prog.title AS program_title,
      bun.title AS bundle_title,
      lp.id AS primary_payment_row_id,
      lp.razorpay_payment_id AS primary_payment_id,
      lp.method AS primary_method,
      lp.amount_paise AS primary_captured_amount_paise,
      lp.verified_via,
      lp.razorpay_fee_paise,
      lp.razorpay_tax_paise,
      COALESCE((
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', pay.id,
            'razorpay_payment_id', pay.razorpay_payment_id,
            'method', pay.method,
            'amount_paise', pay.amount_paise,
            'status', pay.status,
            'refunded_amount_paise', pay.refunded_amount_paise,
            'razorpay_fee_paise', pay.razorpay_fee_paise,
            'razorpay_tax_paise', pay.razorpay_tax_paise,
            'verified_via', pay.verified_via,
            'captured_at', pay.captured_at,
            'error_code', pay.error_code,
            'error_description', pay.error_description
          )
          ORDER BY pay.created_at DESC
        )
        FROM public.payments pay
        WHERE pay.order_id = o.id
      ), '[]'::jsonb) AS payments_json,
      COALESCE((
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', prf.id,
            'razorpay_refund_id', prf.razorpay_refund_id,
            'amount_paise', prf.amount_paise,
            'refund_type', prf.refund_type,
            'reason', prf.reason,
            'status', prf.status,
            'failure_reason', prf.failure_reason,
            'processed_at', prf.processed_at,
            'created_at', prf.created_at
          )
          ORDER BY prf.created_at DESC
        )
        FROM public.payment_refunds prf
        WHERE prf.order_id = o.id
      ), '[]'::jsonb) AS refunds_json
    FROM public.orders o
    LEFT JOIN public.profiles p ON p.id = o.user_id
    LEFT JOIN auth.users u ON u.id = o.user_id
    LEFT JOIN public.programs prog ON prog.id = o.program_id
    LEFT JOIN public.bundles bun ON bun.id = o.bundle_id
    LEFT JOIN LATERAL (
      SELECT pay.*
      FROM public.payments pay
      WHERE pay.order_id = o.id
      ORDER BY
        CASE WHEN pay.status IN ('captured', 'refunded', 'partially_refunded') THEN 0 ELSE 1 END ASC,
        pay.created_at DESC
      LIMIT 1
    ) lp ON true
    WHERE (v_status IS NULL OR o.status::text = v_status)
      AND (v_refund_status IS NULL OR o.refund_status = v_refund_status)
      AND (v_reconciliation_status IS NULL OR o.reconciliation_status = v_reconciliation_status)
      AND (v_mode IS NULL OR o.razorpay_mode = v_mode)
      AND (
        v_item_type IS NULL OR
        (v_item_type = 'program' AND o.program_id IS NOT NULL) OR
        (v_item_type = 'bundle' AND o.bundle_id IS NOT NULL)
      )
      AND (v_date_from IS NULL OR o.created_at >= v_date_from)
      AND (v_date_to IS NULL OR o.created_at <= v_date_to)
      AND (
        v_search IS NULL OR
        p.full_name ILIKE '%' || v_search || '%' OR
        COALESCE(p.email::text, u.email) ILIKE '%' || v_search || '%' OR
        o.id::text ILIKE '%' || v_search || '%' OR
        o.razorpay_order_id ILIKE '%' || v_search || '%' OR
        COALESCE(prog.title, bun.title, o.item_snapshot->>'title', '') ILIKE '%' || v_search || '%' OR
        EXISTS (
          SELECT 1 FROM public.payments pay2
          WHERE pay2.order_id = o.id AND pay2.razorpay_payment_id ILIKE '%' || v_search || '%'
        )
      )
    ORDER BY o.created_at DESC
    LIMIT v_limit
    OFFSET v_offset
  ) r;

  RETURN jsonb_build_object(
    'total_count', v_total_count,
    'orders', v_orders,
    'limit', v_limit,
    'offset', v_offset
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_revenue_stats(p_range TEXT DEFAULT '30d')
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_since TIMESTAMPTZ := NULL;
  v_total_gross BIGINT := 0;
  v_total_refunded BIGINT := 0;
  v_total_net_offset BIGINT := 0;
  v_today_gross BIGINT := 0;
  v_seven_gross BIGINT := 0;
  v_thirty_gross BIGINT := 0;
  v_range_gross BIGINT := 0;
  v_range_refunded BIGINT := 0;
  v_range_net_offset BIGINT := 0;
  v_range_fees BIGINT := 0;
  v_total_orders BIGINT := 0;
  v_captured_count BIGINT := 0;
  v_pending_count BIGINT := 0;
  v_failed_count BIGINT := 0;
  v_refunded_count BIGINT := 0;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'ACCESS_DENIED: Administrator role required to view revenue statistics' USING ERRCODE = '42501';
  END IF;

  v_since := CASE COALESCE(p_range, '30d')
    WHEN 'today' THEN NOW() - INTERVAL '1 day'
    WHEN '1d' THEN NOW() - INTERVAL '1 day'
    WHEN '7d' THEN NOW() - INTERVAL '7 days'
    WHEN '30d' THEN NOW() - INTERVAL '30 days'
    WHEN '90d' THEN NOW() - INTERVAL '90 days'
    ELSE NULL
  END;

  SELECT
    COALESCE(SUM(o.amount_paise) FILTER (WHERE o.status IN ('paid', 'refunded')), 0),
    COALESCE(SUM(o.refunded_amount_paise) FILTER (WHERE o.status IN ('paid', 'refunded')), 0),
    COALESCE(SUM(LEAST(o.refunded_amount_paise, o.amount_paise)) FILTER (WHERE o.status IN ('paid', 'refunded')), 0),
    COUNT(*) FILTER (WHERE o.status IN ('paid', 'refunded'))
  INTO v_total_gross, v_total_refunded, v_total_net_offset, v_total_orders
  FROM public.orders o;

  SELECT COALESCE(SUM(o.amount_paise), 0) INTO v_today_gross
  FROM public.orders o WHERE o.status IN ('paid', 'refunded') AND o.created_at >= (NOW() - INTERVAL '1 day');

  SELECT COALESCE(SUM(o.amount_paise), 0) INTO v_seven_gross
  FROM public.orders o WHERE o.status IN ('paid', 'refunded') AND o.created_at >= (NOW() - INTERVAL '7 days');

  SELECT COALESCE(SUM(o.amount_paise), 0) INTO v_thirty_gross
  FROM public.orders o WHERE o.status IN ('paid', 'refunded') AND o.created_at >= (NOW() - INTERVAL '30 days');

  SELECT
    COALESCE(SUM(o.amount_paise) FILTER (WHERE o.status IN ('paid', 'refunded')), 0),
    COALESCE(SUM(o.refunded_amount_paise) FILTER (WHERE o.status IN ('paid', 'refunded')), 0),
    COALESCE(SUM(LEAST(o.refunded_amount_paise, o.amount_paise)) FILTER (WHERE o.status IN ('paid', 'refunded')), 0),
    COUNT(*) FILTER (WHERE o.status = 'paid'),
    COUNT(*) FILTER (WHERE o.status = 'created'),
    COUNT(*) FILTER (WHERE o.status = 'failed'),
    COUNT(*) FILTER (WHERE o.status = 'refunded' OR o.refunded_amount_paise > 0)
  INTO v_range_gross, v_range_refunded, v_range_net_offset, v_captured_count, v_pending_count, v_failed_count, v_refunded_count
  FROM public.orders o
  WHERE (v_since IS NULL OR o.created_at >= v_since);

  -- Razorpay `fee` already includes `tax` (GST component on fee); never sum fee + tax.
  SELECT
    COALESCE(SUM(COALESCE(pay.razorpay_fee_paise, 0)), 0)
  INTO v_range_fees
  FROM public.payments pay
  JOIN public.orders o ON o.id = pay.order_id
  WHERE pay.status IN ('captured', 'refunded', 'partially_refunded')
    AND (v_since IS NULL OR o.created_at >= v_since);

  RETURN jsonb_build_object(
    'range', COALESCE(p_range, '30d'),
    'total_revenue_paise', GREATEST(0, v_total_gross - v_total_net_offset),
    'gross_revenue_paise', v_total_gross,
    'refunded_revenue_paise', v_total_refunded,
    'net_revenue_paise', GREATEST(0, v_total_gross - v_total_net_offset),
    'today_revenue_paise', v_today_gross,
    'seven_days_revenue_paise', v_seven_gross,
    'thirty_days_revenue_paise', v_thirty_gross,
    'range_gross_paise', v_range_gross,
    'range_refunded_paise', v_range_refunded,
    'range_net_paise', GREATEST(0, v_range_gross - v_range_net_offset),
    'range_gateway_fee_paise', v_range_fees,
    'total_orders', v_total_orders,
    'captured_count', v_captured_count,
    'pending_count', v_pending_count,
    'failed_count', v_failed_count,
    'refunded_count', v_refunded_count,
    'conversion_rate', CASE
      WHEN (v_captured_count + v_pending_count + v_failed_count) > 0
      THEN ROUND(((v_captured_count::numeric / (v_captured_count + v_pending_count + v_failed_count)::numeric) * 100), 1)
      ELSE 0.0
    END
  );
END;
$$;
