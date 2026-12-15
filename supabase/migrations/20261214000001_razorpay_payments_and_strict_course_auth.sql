-- Migration: 20261214000001_razorpay_payments_and_strict_course_auth.sql
-- Description: Production-grade Razorpay Standard Checkout, strict paid-course authorization,
--              refund & dispute accounting, coupon/bundle hardening, and Admin Studio financial telemetry.
--
-- Security & Correctness guarantees:
--   1. Independent backend payments kill-switch (`site_settings.payments_enabled`, defaults false).
--   2. Exclusive order target constraint: strictly one of `program_id` or `bundle_id`.
--   3. Idempotent coupon redemptions (`UNIQUE(order_id, coupon_id)`) & atomic `grant_enrollment()` locking.
--   4. Removal of free-preview bypass on protected course lessons (`can_view_lesson`, `get_lesson_playback_access`).
--   5. Active, non-expired entitlement filtering in `get_my_programs()` and `get_program_enrolled()`.
--   6. Dedicated `payment_refunds` table with admin-only writes, audit logging via `write_audit()`,
--      automatic entitlement + video_session revocation on confirmed full refunds, and manual-review state on partial refunds/disputes.

-- ============================================================================
-- 1. Schema Extensions
-- ============================================================================

-- 1A. Site settings payment switch
ALTER TABLE public.site_settings
  ADD COLUMN IF NOT EXISTS payments_enabled BOOLEAN NOT NULL DEFAULT false;

-- 1B. Coupons: bundle targeting, minimum order value, maximum discount cap
ALTER TABLE public.coupons
  ADD COLUMN IF NOT EXISTS applicable_bundle_ids UUID[] DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS min_order_paise INTEGER NOT NULL DEFAULT 0 CHECK (min_order_paise >= 0),
  ADD COLUMN IF NOT EXISTS max_discount_paise INTEGER CHECK (max_discount_paise IS NULL OR max_discount_paise > 0);

-- 1C. Orders: strict XOR item target, GST/snapshot fields, mode isolation, lifecycle tracking
ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS check_order_item;

ALTER TABLE public.orders
  ADD CONSTRAINT check_order_item CHECK ((program_id IS NOT NULL) <> (bundle_id IS NOT NULL));

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS subtotal_paise INTEGER NOT NULL DEFAULT 0 CHECK (subtotal_paise >= 0),
  ADD COLUMN IF NOT EXISTS gst_paise INTEGER NOT NULL DEFAULT 0 CHECK (gst_paise >= 0),
  ADD COLUMN IF NOT EXISTS gst_rate_percent NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (gst_rate_percent >= 0 AND gst_rate_percent <= 100),
  ADD COLUMN IF NOT EXISTS item_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS receipt TEXT,
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS razorpay_mode TEXT NOT NULL DEFAULT 'test',
  ADD COLUMN IF NOT EXISTS fulfillment_status TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS reconciliation_status TEXT NOT NULL DEFAULT 'not_required',
  ADD COLUMN IF NOT EXISTS refund_status TEXT NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS refunded_amount_paise INTEGER NOT NULL DEFAULT 0 CHECK (refunded_amount_paise >= 0),
  ADD COLUMN IF NOT EXISTS dispute_status TEXT NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reconciled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS failure_reason TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_currency_inr_check') THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_currency_inr_check CHECK (currency = 'INR');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_razorpay_mode_check') THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_razorpay_mode_check CHECK (razorpay_mode IN ('test', 'live'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_fulfillment_status_check') THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_fulfillment_status_check
      CHECK (fulfillment_status IN ('pending', 'fulfilled', 'failed', 'revoked', 'refund_review'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_reconciliation_status_check') THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_reconciliation_status_check
      CHECK (reconciliation_status IN ('not_required', 'pending', 'reconciled', 'mismatch', 'failed'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_refund_status_check') THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_refund_status_check
      CHECK (refund_status IN ('none', 'pending', 'partial', 'full', 'failed'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_dispute_status_check') THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_dispute_status_check
      CHECK (dispute_status IN ('none', 'created', 'under_review', 'won', 'lost', 'closed'));
  END IF;
END;
$$;

-- Backfill historical rows safely
UPDATE public.orders
SET
  fulfillment_status = 'fulfilled',
  reconciliation_status = 'reconciled',
  paid_at = COALESCE(paid_at, updated_at, created_at),
  subtotal_paise = CASE WHEN subtotal_paise = 0 THEN amount_paise + discount_paise ELSE subtotal_paise END
WHERE status = 'paid'
  AND fulfillment_status = 'pending';

UPDATE public.orders
SET
  fulfillment_status = 'revoked',
  refund_status = 'full',
  refunded_amount_paise = CASE WHEN refunded_amount_paise = 0 THEN amount_paise ELSE refunded_amount_paise END,
  subtotal_paise = CASE WHEN subtotal_paise = 0 THEN amount_paise + discount_paise ELSE subtotal_paise END
WHERE status = 'refunded'
  AND refund_status = 'none';

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_user_idempotency_unique
  ON public.orders (user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_receipt_unique
  ON public.orders (receipt)
  WHERE receipt IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_open_reconciliation
  ON public.orders (status, created_at DESC)
  WHERE status = 'created';

-- 1D. Payments: gateway metadata, mode, fees, error context
ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS razorpay_mode TEXT NOT NULL DEFAULT 'test',
  ADD COLUMN IF NOT EXISTS razorpay_fee_paise INTEGER CHECK (razorpay_fee_paise IS NULL OR razorpay_fee_paise >= 0),
  ADD COLUMN IF NOT EXISTS razorpay_tax_paise INTEGER CHECK (razorpay_tax_paise IS NULL OR razorpay_tax_paise >= 0),
  ADD COLUMN IF NOT EXISTS verified_via TEXT NOT NULL DEFAULT 'callback',
  ADD COLUMN IF NOT EXISTS error_code TEXT,
  ADD COLUMN IF NOT EXISTS error_description TEXT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_currency_inr_check') THEN
    ALTER TABLE public.payments ADD CONSTRAINT payments_currency_inr_check CHECK (currency = 'INR');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_razorpay_mode_check') THEN
    ALTER TABLE public.payments ADD CONSTRAINT payments_razorpay_mode_check CHECK (razorpay_mode IN ('test', 'live'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_verified_via_check') THEN
    ALTER TABLE public.payments ADD CONSTRAINT payments_verified_via_check
      CHECK (verified_via IN ('callback', 'webhook', 'reconcile', 'admin', 'free_coupon', 'seed'));
  END IF;
END;
$$;

-- 1E. Coupon redemptions idempotency guard
DELETE FROM public.coupon_redemptions cr
USING (
  SELECT id,
         ROW_NUMBER() OVER (PARTITION BY order_id, coupon_id ORDER BY created_at ASC, id ASC) AS rn
  FROM public.coupon_redemptions
) dup
WHERE cr.id = dup.id
  AND dup.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS idx_coupon_redemptions_order_coupon_unique
  ON public.coupon_redemptions (order_id, coupon_id);

-- 1F. Webhook events observability & idempotency
ALTER TABLE public.webhook_events
  ADD COLUMN IF NOT EXISTS event_name TEXT,
  ADD COLUMN IF NOT EXISTS razorpay_mode TEXT,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'received',
  ADD COLUMN IF NOT EXISTS related_order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS related_payment_id TEXT,
  ADD COLUMN IF NOT EXISTS delivery_attempts INTEGER NOT NULL DEFAULT 1;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'webhook_events_mode_check') THEN
    ALTER TABLE public.webhook_events ADD CONSTRAINT webhook_events_mode_check
      CHECK (razorpay_mode IS NULL OR razorpay_mode IN ('test', 'live'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'webhook_events_status_check') THEN
    ALTER TABLE public.webhook_events ADD CONSTRAINT webhook_events_status_check
      CHECK (status IN ('received', 'processing', 'processed', 'ignored', 'failed'));
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_webhook_events_order
  ON public.webhook_events (related_order_id, created_at DESC);

-- Admins (not staff, not students) may inspect webhook delivery diagnostics
DROP POLICY IF EXISTS "webhook_events_select_admin" ON public.webhook_events;
CREATE POLICY "webhook_events_select_admin"
  ON public.webhook_events FOR SELECT
  USING (is_admin());

-- 1G. Payment Refunds Ledger
CREATE TABLE IF NOT EXISTS public.payment_refunds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID NOT NULL REFERENCES public.payments(id) ON DELETE RESTRICT,
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  razorpay_refund_id TEXT UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  currency TEXT NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  refund_type TEXT NOT NULL CHECK (refund_type IN ('full', 'partial')),
  reason TEXT NOT NULL CHECK (char_length(trim(reason)) >= 3),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processed', 'failed')),
  razorpay_mode TEXT NOT NULL DEFAULT 'test' CHECK (razorpay_mode IN ('test', 'live')),
  initiated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  failure_reason TEXT,
  processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_payment_refunds_updated_at ON public.payment_refunds;
CREATE TRIGGER trg_payment_refunds_updated_at
  BEFORE UPDATE ON public.payment_refunds
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE INDEX IF NOT EXISTS idx_payment_refunds_payment_id
  ON public.payment_refunds (payment_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_refunds_order_id
  ON public.payment_refunds (order_id, created_at DESC);

ALTER TABLE public.payment_refunds ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "payment_refunds_select_own_or_admin" ON public.payment_refunds;
CREATE POLICY "payment_refunds_select_own_or_admin"
  ON public.payment_refunds FOR SELECT
  USING (
    is_admin()
    OR EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = payment_refunds.order_id
        AND o.user_id = auth.uid()
    )
  );

-- Direct client inserts/updates/deletes on financial ledger tables are denied (Edge Functions use service_role)
DROP POLICY IF EXISTS "orders_admin_manage" ON public.orders;
CREATE POLICY "orders_select_admin"
  ON public.orders FOR SELECT
  USING (user_id = auth.uid() OR is_admin());

DROP POLICY IF EXISTS "payments_admin_manage" ON public.payments;
CREATE POLICY "payments_select_admin_only"
  ON public.payments FOR SELECT
  USING (
    is_admin()
    OR EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = payments.order_id
        AND o.user_id = auth.uid()
    )
  );

-- Tighten lesson_progress mutations so revoked/unpaid users retain read history if applicable
-- but can NEVER insert, update, or delete progress without can_view_lesson(lesson_id)
DROP POLICY IF EXISTS "lesson_progress_own" ON public.lesson_progress;
DROP POLICY IF EXISTS "lesson_progress_select_own_or_staff" ON public.lesson_progress;
DROP POLICY IF EXISTS "lesson_progress_write_authorized" ON public.lesson_progress;

CREATE POLICY "lesson_progress_select_own_or_staff"
  ON public.lesson_progress FOR SELECT
  USING (user_id = auth.uid() OR is_staff_or_admin());

CREATE POLICY "lesson_progress_insert_authorized"
  ON public.lesson_progress FOR INSERT
  WITH CHECK (
    is_staff_or_admin()
    OR (user_id = auth.uid() AND public.can_view_lesson(lesson_id))
  );

CREATE POLICY "lesson_progress_update_authorized"
  ON public.lesson_progress FOR UPDATE
  USING (
    is_staff_or_admin()
    OR (user_id = auth.uid() AND public.can_view_lesson(lesson_id))
  )
  WITH CHECK (
    is_staff_or_admin()
    OR (user_id = auth.uid() AND public.can_view_lesson(lesson_id))
  );

CREATE POLICY "lesson_progress_delete_authorized"
  ON public.lesson_progress FOR DELETE
  USING (
    is_staff_or_admin()
    OR (user_id = auth.uid() AND public.can_view_lesson(lesson_id))
  );

-- ============================================================================
-- 2. Strict Course Authorization (Remove Free-Preview Bypass on Course Lessons)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.can_view_lesson(p_lesson_id UUID)
RETURNS BOOLEAN
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_uid UUID;
  v_program_id UUID;
  v_is_published BOOLEAN;
  v_lesson_release_mode release_mode;
  v_lesson_release_at TIMESTAMPTZ;
  v_lesson_release_offset INT;
  v_section_release_mode release_mode;
  v_section_release_at TIMESTAMPTZ;
  v_section_release_offset INT;
  v_enrolled_at TIMESTAMPTZ;
  v_enrollment_status enrollment_status;
  v_access_until TIMESTAMPTZ;
BEGIN
  IF is_staff_or_admin() THEN
    RETURN true;
  END IF;

  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;

  IF EXISTS (SELECT 1 FROM public.profiles WHERE id = v_uid AND is_blocked = true) THEN
    RETURN false;
  END IF;

  SELECT
    COALESCE(l.program_id, cs.program_id),
    l.is_published,
    COALESCE(l.release_mode, 'immediate'::release_mode),
    l.release_at,
    COALESCE(l.release_offset_days, 0),
    COALESCE(cs.release_mode, 'immediate'::release_mode),
    cs.release_at,
    COALESCE(cs.release_offset_days, 0)
  INTO
    v_program_id,
    v_is_published,
    v_lesson_release_mode,
    v_lesson_release_at,
    v_lesson_release_offset,
    v_section_release_mode,
    v_section_release_at,
    v_section_release_offset
  FROM public.lessons l
  JOIN public.course_sections cs ON l.section_id = cs.id
  JOIN public.programs p ON p.id = COALESCE(l.program_id, cs.program_id)
  WHERE l.id = p_lesson_id
    AND p.deleted_at IS NULL
    AND p.status IN ('published', 'live', 'completed');

  IF NOT FOUND OR NOT v_is_published THEN
    RETURN false;
  END IF;

  -- Every student course lesson (even legacy is_free_preview=true) requires an active unexpired enrollment.
  -- Public marketing trailers belong solely on programs.promo_video_url.
  SELECT status, enrolled_at, access_until
  INTO v_enrollment_status, v_enrolled_at, v_access_until
  FROM public.enrollments
  WHERE user_id = v_uid
    AND program_id = v_program_id;

  IF NOT FOUND OR v_enrollment_status != 'active' THEN
    RETURN false;
  END IF;

  IF v_access_until IS NOT NULL AND NOW() >= v_access_until THEN
    RETURN false;
  END IF;

  IF v_section_release_mode = 'fixed_date' AND v_section_release_at IS NOT NULL AND NOW() < v_section_release_at THEN
    RETURN false;
  END IF;

  IF v_section_release_mode = 'days_after_enrolment' AND v_section_release_offset > 0
     AND NOW() < (v_enrolled_at + (v_section_release_offset || ' days')::INTERVAL) THEN
    RETURN false;
  END IF;

  IF v_lesson_release_mode = 'fixed_date' AND v_lesson_release_at IS NOT NULL AND NOW() < v_lesson_release_at THEN
    RETURN false;
  END IF;

  IF v_lesson_release_mode = 'days_after_enrolment' AND v_lesson_release_offset > 0
     AND NOW() < (v_enrolled_at + (v_lesson_release_offset || ' days')::INTERVAL) THEN
    RETURN false;
  END IF;

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_lesson_playback_access(p_lesson_id UUID)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_is_blocked BOOLEAN := false;
  v_lesson RECORD;
  v_enrollment RECORD;
  v_section_unlock TIMESTAMPTZ;
  v_lesson_unlock TIMESTAMPTZ;
  v_unlocks_at TIMESTAMPTZ;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'not_authenticated', 'unlocks_at', NULL, 'video_id', NULL);
  END IF;

  SELECT COALESCE(is_blocked, false) INTO v_is_blocked
  FROM public.profiles
  WHERE id = v_user_id;

  IF v_is_blocked IS TRUE THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'blocked', 'unlocks_at', NULL, 'video_id', NULL);
  END IF;

  SELECT
    l.id,
    l.title,
    COALESCE(l.program_id, cs.program_id) AS program_id,
    l.is_free_preview,
    l.is_published,
    COALESCE(l.release_mode, 'immediate'::release_mode) AS lesson_release_mode,
    l.release_at AS lesson_release_at,
    COALESCE(l.release_offset_days, 0) AS lesson_release_offset,
    COALESCE(cs.release_mode, 'immediate'::release_mode) AS section_release_mode,
    cs.release_at AS section_release_at,
    COALESCE(cs.release_offset_days, 0) AS section_release_offset,
    p.status::text AS program_status,
    p.deleted_at AS program_deleted_at,
    lm.video_id,
    v.status::text AS video_status
  INTO v_lesson
  FROM public.lessons l
  JOIN public.course_sections cs ON cs.id = l.section_id
  JOIN public.programs p ON p.id = COALESCE(l.program_id, cs.program_id)
  LEFT JOIN public.lesson_media lm ON lm.lesson_id = l.id
  LEFT JOIN public.videos v ON v.id = lm.video_id
  WHERE l.id = p_lesson_id;

  IF v_lesson.id IS NULL OR v_lesson.program_deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'not_published', 'unlocks_at', NULL, 'video_id', NULL);
  END IF;

  IF is_staff_or_admin() THEN
    IF v_lesson.video_id IS NULL OR COALESCE(v_lesson.video_status, '') != 'ready' THEN
      RETURN jsonb_build_object('allowed', false, 'reason', 'video_not_ready', 'unlocks_at', NULL, 'video_id', v_lesson.video_id);
    END IF;
    RETURN jsonb_build_object('allowed', true, 'reason', NULL, 'unlocks_at', NULL, 'video_id', v_lesson.video_id, 'is_free_preview', false);
  END IF;

  IF NOT v_lesson.is_published OR v_lesson.program_status NOT IN ('published', 'live') THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'not_published', 'unlocks_at', NULL, 'video_id', NULL);
  END IF;

  -- Active unexpired enrollment mandatory for all protected course lessons
  SELECT status::text AS status, enrolled_at, access_until
  INTO v_enrollment
  FROM public.enrollments
  WHERE user_id = v_user_id
    AND program_id = v_lesson.program_id
  ORDER BY enrolled_at DESC
  LIMIT 1;

  IF v_enrollment.status IS NULL OR v_enrollment.status IN ('revoked', 'refunded') THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'not_enrolled', 'unlocks_at', NULL, 'video_id', NULL);
  END IF;

  IF v_enrollment.access_until IS NOT NULL AND v_enrollment.access_until <= NOW() THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'access_expired', 'unlocks_at', NULL, 'video_id', NULL);
  END IF;

  IF v_enrollment.status != 'active' THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'not_enrolled', 'unlocks_at', NULL, 'video_id', NULL);
  END IF;

  IF v_lesson.section_release_mode = 'fixed_date' THEN
    v_section_unlock := v_lesson.section_release_at;
  ELSIF v_lesson.section_release_mode = 'days_after_enrolment' AND v_lesson.section_release_offset > 0 THEN
    v_section_unlock := v_enrollment.enrolled_at + (v_lesson.section_release_offset || ' days')::INTERVAL;
  END IF;

  IF v_lesson.lesson_release_mode = 'fixed_date' THEN
    v_lesson_unlock := v_lesson.lesson_release_at;
  ELSIF v_lesson.lesson_release_mode = 'days_after_enrolment' AND v_lesson.lesson_release_offset > 0 THEN
    v_lesson_unlock := v_enrollment.enrolled_at + (v_lesson.lesson_release_offset || ' days')::INTERVAL;
  END IF;

  v_unlocks_at := CASE
    WHEN v_section_unlock IS NOT NULL AND v_lesson_unlock IS NOT NULL THEN GREATEST(v_section_unlock, v_lesson_unlock)
    ELSE COALESCE(v_section_unlock, v_lesson_unlock)
  END;

  IF v_unlocks_at IS NOT NULL AND v_unlocks_at > NOW() THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'not_released', 'unlocks_at', v_unlocks_at, 'video_id', NULL);
  END IF;

  IF v_lesson.video_id IS NULL OR COALESCE(v_lesson.video_status, '') != 'ready' THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'video_not_ready', 'unlocks_at', NULL, 'video_id', v_lesson.video_id);
  END IF;

  RETURN jsonb_build_object(
    'allowed', true,
    'reason', NULL,
    'unlocks_at', NULL,
    'video_id', v_lesson.video_id,
    'is_free_preview', false
  );
END;
$$;
GRANT EXECUTE ON FUNCTION public.get_lesson_playback_access(UUID) TO authenticated, service_role;

-- ============================================================================
-- 3. Active Entitlement Dashboard RPCs
-- ============================================================================

DROP FUNCTION IF EXISTS public.get_my_programs();
CREATE FUNCTION public.get_my_programs()
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_uid UUID;
  v_programs JSONB;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;

  PERFORM assert_user_not_blocked(v_uid);

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'enrollment_id', e.id,
        'enrolled_at', e.enrolled_at,
        'status', e.status,
        'source', e.source,
        'access_until', e.access_until,
        'is_expired', false,
        'total_sessions', CASE
          WHEN p.type = 'challenge' THEN (
            SELECT COUNT(*) FROM public.program_sessions ps WHERE ps.program_id = p.id
          )
          ELSE NULL
        END,
        'completed_sessions', CASE
          WHEN p.type = 'challenge' THEN (
            SELECT COUNT(*) FROM public.program_sessions ps
            WHERE ps.program_id = p.id
              AND (
                EXISTS (SELECT 1 FROM public.session_attendance sa WHERE sa.session_id = ps.id AND sa.user_id = v_uid)
                OR EXISTS (SELECT 1 FROM public.task_completions tc WHERE tc.session_id = ps.id AND tc.user_id = v_uid AND tc.completed = true)
              )
          )
          ELSE NULL
        END,
        'has_today_session', CASE
          WHEN p.type = 'challenge' THEN EXISTS (
            SELECT 1 FROM public.program_sessions ps
            WHERE ps.program_id = p.id
              AND (ps.scheduled_at AT TIME ZONE 'Asia/Kolkata')::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date
          )
          ELSE false
        END,
        'is_live_now', CASE
          WHEN p.type = 'challenge' THEN EXISTS (
            SELECT 1 FROM public.program_sessions ps
            WHERE ps.program_id = p.id AND ps.status = 'live'
          )
          ELSE false
        END,
        'next_session', CASE
          WHEN p.type = 'challenge' THEN (
            SELECT jsonb_build_object(
              'id', ps.id,
              'day_number', ps.day_number,
              'title', ps.title,
              'scheduled_at', ps.scheduled_at,
              'live_platform', ps.live_platform,
              'status', ps.status
            )
            FROM public.program_sessions ps
            WHERE ps.program_id = p.id
              AND (ps.status = 'live' OR ps.scheduled_at >= (NOW() - INTERVAL '6 hours'))
            ORDER BY
              CASE WHEN ps.status = 'live' THEN 0 ELSE 1 END ASC,
              ps.scheduled_at ASC
            LIMIT 1
          )
          ELSE NULL
        END,
        'program', jsonb_build_object(
          'id', p.id,
          'type', p.type,
          'category', p.category,
          'title', p.title,
          'slug', p.slug,
          'short_description', p.short_description,
          'thumbnail_url', p.thumbnail_url,
          'poster_image_url', p.poster_image_url,
          'cover_image_url', p.cover_image_url,
          'status', p.status,
          'starts_at', p.starts_at,
          'ends_at', p.ends_at
        ),
        'course_progress', CASE WHEN p.type = 'course' THEN (
          SELECT jsonb_build_object(
            'total_lessons', COUNT(*),
            'completed_lessons', COUNT(*) FILTER (WHERE lp.completed IS TRUE),
            'progress_percent', CASE
              WHEN COUNT(*) = 0 THEN 0
              ELSE ROUND((COUNT(*) FILTER (WHERE lp.completed IS TRUE)::numeric / COUNT(*)::numeric) * 100)::int
            END,
            'continue_lesson', (
              SELECT jsonb_build_object(
                'id', l2.id,
                'title', l2.title,
                'position_seconds', COALESCE(lp2.position_seconds, lp2.last_position_seconds, 0),
                'duration_seconds', COALESCE(NULLIF(l2.duration_seconds, 0), v2.duration_seconds, 0)
              )
              FROM public.lessons l2
              JOIN public.course_sections cs2 ON cs2.id = l2.section_id
              LEFT JOIN public.lesson_media lm2 ON lm2.lesson_id = l2.id
              LEFT JOIN public.videos v2 ON v2.id = lm2.video_id
              LEFT JOIN public.lesson_progress lp2 ON lp2.lesson_id = l2.id AND lp2.user_id = v_uid
              WHERE cs2.program_id = p.id
                AND l2.is_published = true
                AND public.can_view_lesson(l2.id)
              ORDER BY
                CASE WHEN COALESCE(lp2.completed, false) = false THEN 0 ELSE 1 END ASC,
                CASE WHEN lp2.updated_at IS NOT NULL THEN 0 ELSE 1 END ASC,
                lp2.updated_at DESC NULLS LAST,
                cs2.sort_order ASC,
                l2.sort_order ASC
              LIMIT 1
            )
          )
          FROM public.lessons l
          JOIN public.course_sections cs ON cs.id = l.section_id
          LEFT JOIN public.lesson_progress lp ON lp.lesson_id = l.id AND lp.user_id = v_uid
          WHERE cs.program_id = p.id
            AND l.is_published = true
        ) ELSE NULL END
      )
      ORDER BY e.enrolled_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_programs
  FROM public.enrollments e
  JOIN public.programs p ON p.id = e.program_id
  WHERE e.user_id = v_uid
    AND e.status = 'active'
    AND (e.access_until IS NULL OR e.access_until > NOW())
    AND p.deleted_at IS NULL;

  RETURN v_programs;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_programs() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_programs() TO authenticated, service_role;

-- Update get_program_enrolled so refunded/revoked/expired enrollments NEVER return is_enrolled = true
DROP FUNCTION IF EXISTS public.get_program_enrolled(TEXT);
CREATE FUNCTION public.get_program_enrolled(p_slug TEXT)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_uid UUID;
  v_is_staff BOOLEAN := is_staff_or_admin();
  v_program public.programs%ROWTYPE;
  v_enrollment public.enrollments%ROWTYPE;
  v_has_enrollment BOOLEAN := false;
  v_is_active_unexpired BOOLEAN := false;
  v_sessions JSONB := '[]'::jsonb;
  v_today_session JSONB := NULL;
  v_stats JSONB;
  v_total_sessions BIGINT := 0;
  v_completed_tasks BIGINT := 0;
  v_attended_sessions BIGINT := 0;
  v_progress_pct INTEGER := 0;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL AND NOT v_is_staff THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF v_uid IS NOT NULL THEN
    PERFORM assert_user_not_blocked(v_uid);
  END IF;

  SELECT * INTO v_program
  FROM public.programs
  WHERE slug = NULLIF(TRIM(COALESCE(p_slug, '')), '')
    AND deleted_at IS NULL;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF NOT v_is_staff AND v_program.status NOT IN ('published', 'live', 'completed', 'archived') THEN
    RETURN NULL;
  END IF;

  IF v_uid IS NOT NULL THEN
    SELECT * INTO v_enrollment
    FROM public.enrollments
    WHERE user_id = v_uid
      AND program_id = v_program.id;

    v_has_enrollment := FOUND;
    v_is_active_unexpired := FOUND
      AND v_enrollment.status = 'active'
      AND (v_enrollment.access_until IS NULL OR v_enrollment.access_until > NOW());
  END IF;

  IF NOT v_is_active_unexpired AND NOT v_is_staff THEN
    RETURN jsonb_build_object(
      'program', jsonb_build_object(
        'id', v_program.id,
        'title', v_program.title,
        'slug', v_program.slug,
        'type', v_program.type,
        'category', v_program.category,
        'status', v_program.status,
        'short_description', v_program.short_description,
        'price_paise', v_program.price_paise
      ),
      'is_enrolled', false,
      'enrollment', CASE
        WHEN v_has_enrollment THEN jsonb_build_object(
          'id', v_enrollment.id,
          'status', v_enrollment.status,
          'enrolled_at', v_enrollment.enrolled_at,
          'access_until', v_enrollment.access_until,
          'source', v_enrollment.source
        )
        ELSE NULL
      END,
      'sessions', '[]'::jsonb,
      'today_session', NULL,
      'stats', jsonb_build_object(
        'total_sessions', 0,
        'completed_tasks', 0,
        'attended_sessions', 0,
        'progress_pct', 0
      )
    );
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', s.id,
        'day_number', s.day_number,
        'title', s.title,
        'description', s.description,
        'scheduled_at', s.scheduled_at,
        'live_platform', s.live_platform,
        'status', s.status,
        'task_title', s.task_title,
        'task_body', s.task_body,
        'resources', COALESCE(s.resources, '[]'::jsonb),
        'attended', EXISTS (
          SELECT 1 FROM public.session_attendance sa
          WHERE sa.session_id = s.id AND sa.user_id = v_uid
        ),
        'task_completed', EXISTS (
          SELECT 1 FROM public.task_completions tc
          WHERE tc.session_id = s.id AND tc.user_id = v_uid AND tc.completed = true
        ),
        'is_attended', EXISTS (
          SELECT 1 FROM public.session_attendance sa
          WHERE sa.session_id = s.id AND sa.user_id = v_uid
        ),
        'is_task_completed', EXISTS (
          SELECT 1 FROM public.task_completions tc
          WHERE tc.session_id = s.id AND tc.user_id = v_uid AND tc.completed = true
        ),
        'has_live_link', EXISTS (
          SELECT 1 FROM public.session_links sl
          WHERE sl.session_id = s.id
            AND sl.live_url IS NOT NULL
            AND BTRIM(sl.live_url) <> ''
            AND sl.link_published_at IS NOT NULL
        ),
        'has_recording', EXISTS (
          SELECT 1 FROM public.session_links sl
          WHERE sl.session_id = s.id
            AND sl.recording_visible = true
            AND sl.recording_url IS NOT NULL
            AND BTRIM(sl.recording_url) <> ''
        )
      )
      ORDER BY s.day_number ASC
    ),
    '[]'::jsonb
  )
  INTO v_sessions
  FROM public.program_sessions s
  WHERE s.program_id = v_program.id;

  SELECT
    COUNT(*),
    COUNT(*) FILTER (
      WHERE EXISTS (
        SELECT 1 FROM public.task_completions tc
        WHERE tc.session_id = s.id AND tc.user_id = v_uid AND tc.completed = true
      )
    ),
    COUNT(*) FILTER (
      WHERE EXISTS (
        SELECT 1 FROM public.session_attendance sa
        WHERE sa.session_id = s.id AND sa.user_id = v_uid
      )
    )
  INTO v_total_sessions, v_completed_tasks, v_attended_sessions
  FROM public.program_sessions s
  WHERE s.program_id = v_program.id;

  IF v_total_sessions > 0 THEN
    v_progress_pct := LEAST(100, ROUND((GREATEST(v_attended_sessions, v_completed_tasks)::numeric / v_total_sessions::numeric) * 100)::int);
  END IF;

  SELECT elem INTO v_today_session
  FROM jsonb_array_elements(v_sessions) AS elem
  ORDER BY
    CASE
      WHEN elem->>'status' = 'live' THEN 0
      WHEN ((elem->>'scheduled_at')::timestamptz AT TIME ZONE 'Asia/Kolkata')::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date THEN 1
      WHEN (elem->>'scheduled_at')::timestamptz >= NOW() THEN 2
      ELSE 3
    END ASC,
    (elem->>'day_number')::int ASC
  LIMIT 1;

  v_stats := jsonb_build_object(
    'total_sessions', v_total_sessions,
    'completed_tasks', v_completed_tasks,
    'attended_sessions', v_attended_sessions,
    'progress_pct', v_progress_pct
  );

  RETURN jsonb_build_object(
    'program', jsonb_build_object(
      'id', v_program.id,
      'title', v_program.title,
      'slug', v_program.slug,
      'type', v_program.type,
      'category', v_program.category,
      'status', v_program.status,
      'short_description', v_program.short_description,
      'description', v_program.description,
      'price_paise', v_program.price_paise,
      'compare_at_price_paise', v_program.compare_at_price_paise,
      'thumbnail_url', v_program.thumbnail_url,
      'poster_image_url', v_program.poster_image_url,
      'cover_image_url', v_program.cover_image_url,
      'starts_at', v_program.starts_at,
      'ends_at', v_program.ends_at,
      'enrollment_deadline', v_program.enrollment_deadline
    ),
    'is_enrolled', true,
    'enrollment', CASE
      WHEN v_has_enrollment THEN jsonb_build_object(
        'id', v_enrollment.id,
        'status', v_enrollment.status,
        'enrolled_at', v_enrollment.enrolled_at,
        'access_until', v_enrollment.access_until,
        'source', v_enrollment.source
      )
      ELSE NULL
    END,
    'sessions', v_sessions,
    'today_session', v_today_session,
    'stats', v_stats
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_program_enrolled(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_program_enrolled(TEXT) TO authenticated, service_role;

-- ============================================================================
-- 4. Validate Coupon (Supports Programs & Bundles, Min Order, Max Cap, GST Preview)
-- ============================================================================

DROP FUNCTION IF EXISTS public.validate_coupon(TEXT, UUID, UUID);
DROP FUNCTION IF EXISTS public.validate_coupon(TEXT, UUID, UUID, UUID);
CREATE FUNCTION public.validate_coupon(
  p_code TEXT,
  p_program_id UUID DEFAULT NULL,
  p_user_id UUID DEFAULT auth.uid(),
  p_bundle_id UUID DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_clean_code TEXT;
  v_effective_uid UUID;
  v_coupon public.coupons%ROWTYPE;
  v_program public.programs%ROWTYPE;
  v_bundle public.bundles%ROWTYPE;
  v_settings public.site_settings%ROWTYPE;
  v_user_redemptions BIGINT := 0;
  v_original_price_paise INTEGER := 0;
  v_discount_paise INTEGER := 0;
  v_taxable_paise INTEGER := 0;
  v_gst_paise INTEGER := 0;
  v_gst_rate NUMERIC(5,2) := 0;
  v_gst_enabled BOOLEAN := false;
  v_payable_paise INTEGER := 0;
BEGIN
  IF auth.uid() IS NULL AND (auth.jwt() ->> 'role') IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Authentication required to validate coupon' USING ERRCODE = '42501';
  END IF;

  v_effective_uid := CASE
    WHEN is_staff_or_admin() OR (auth.jwt() ->> 'role') = 'service_role' THEN COALESCE(p_user_id, auth.uid())
    ELSE auth.uid()
  END;

  v_clean_code := UPPER(TRIM(COALESCE(p_code, '')));
  IF v_clean_code = '' THEN
    RETURN jsonb_build_object('valid', false, 'error_code', 'EMPTY_CODE', 'message', 'Please enter a coupon code');
  END IF;

  IF (p_program_id IS NULL AND p_bundle_id IS NULL) OR (p_program_id IS NOT NULL AND p_bundle_id IS NOT NULL) THEN
    RETURN jsonb_build_object('valid', false, 'error_code', 'INVALID_ITEM', 'message', 'Select a single course or bundle to apply a coupon');
  END IF;

  IF p_program_id IS NOT NULL THEN
    SELECT * INTO v_program FROM public.programs WHERE id = p_program_id AND deleted_at IS NULL;
    IF NOT FOUND OR (NOT is_staff_or_admin() AND (auth.jwt() ->> 'role') IS DISTINCT FROM 'service_role' AND v_program.status NOT IN ('published', 'live')) THEN
      RETURN jsonb_build_object('valid', false, 'error_code', 'PROGRAM_NOT_FOUND', 'message', 'Program not found or unavailable');
    END IF;
    v_original_price_paise := GREATEST(0, COALESCE(v_program.price_paise, 0));
  ELSE
    SELECT * INTO v_bundle FROM public.bundles WHERE id = p_bundle_id;
    IF NOT FOUND OR (
      NOT is_staff_or_admin()
      AND (auth.jwt() ->> 'role') IS DISTINCT FROM 'service_role'
      AND (NOT v_bundle.is_published OR COALESCE(v_bundle.status, 'published') = 'draft')
    ) THEN
      RETURN jsonb_build_object('valid', false, 'error_code', 'BUNDLE_NOT_FOUND', 'message', 'Bundle not found or unavailable');
    END IF;
    v_original_price_paise := GREATEST(0, COALESCE(v_bundle.price_paise, 0));
  END IF;

  SELECT * INTO v_coupon FROM public.coupons WHERE code = v_clean_code;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('valid', false, 'error_code', 'INVALID_CODE', 'message', 'Coupon code is invalid or does not exist');
  END IF;

  IF NOT v_coupon.is_active THEN
    RETURN jsonb_build_object('valid', false, 'error_code', 'INACTIVE', 'message', 'This coupon is no longer active');
  END IF;

  IF v_coupon.valid_from > NOW() THEN
    RETURN jsonb_build_object('valid', false, 'error_code', 'NOT_YET_VALID', 'message', 'This coupon is not valid yet');
  END IF;

  IF v_coupon.valid_until IS NOT NULL AND v_coupon.valid_until < NOW() THEN
    RETURN jsonb_build_object('valid', false, 'error_code', 'EXPIRED', 'message', 'This coupon has expired');
  END IF;

  IF v_coupon.max_uses IS NOT NULL AND v_coupon.used_count >= v_coupon.max_uses THEN
    RETURN jsonb_build_object('valid', false, 'error_code', 'MAX_USES_REACHED', 'message', 'This coupon has reached its maximum redemptions limit');
  END IF;

  IF p_program_id IS NOT NULL THEN
    IF v_coupon.applicable_program_ids IS NOT NULL AND array_length(v_coupon.applicable_program_ids, 1) > 0 THEN
      IF NOT (p_program_id = ANY(v_coupon.applicable_program_ids)) THEN
        RETURN jsonb_build_object('valid', false, 'error_code', 'PROGRAM_NOT_ELIGIBLE', 'message', 'This coupon cannot be applied to this program');
      END IF;
    ELSIF v_coupon.applicable_bundle_ids IS NOT NULL AND array_length(v_coupon.applicable_bundle_ids, 1) > 0 THEN
      RETURN jsonb_build_object('valid', false, 'error_code', 'PROGRAM_NOT_ELIGIBLE', 'message', 'This coupon applies only to selected bundles');
    END IF;
  ELSE
    IF v_coupon.applicable_bundle_ids IS NOT NULL AND array_length(v_coupon.applicable_bundle_ids, 1) > 0 THEN
      IF NOT (p_bundle_id = ANY(v_coupon.applicable_bundle_ids)) THEN
        RETURN jsonb_build_object('valid', false, 'error_code', 'BUNDLE_NOT_ELIGIBLE', 'message', 'This coupon cannot be applied to this bundle');
      END IF;
    ELSIF v_coupon.applicable_program_ids IS NOT NULL AND array_length(v_coupon.applicable_program_ids, 1) > 0 THEN
      RETURN jsonb_build_object('valid', false, 'error_code', 'BUNDLE_NOT_ELIGIBLE', 'message', 'This coupon applies only to specific individual programs');
    END IF;
  END IF;

  IF v_original_price_paise < COALESCE(v_coupon.min_order_paise, 0) THEN
    RETURN jsonb_build_object(
      'valid', false,
      'error_code', 'MIN_ORDER_NOT_MET',
      'message', 'Minimum order amount of ₹' || ROUND((v_coupon.min_order_paise / 100.0)::numeric, 0)::text || ' is required for this coupon'
    );
  END IF;

  IF v_effective_uid IS NOT NULL THEN
    SELECT COUNT(*) INTO v_user_redemptions
    FROM public.coupon_redemptions
    WHERE coupon_id = v_coupon.id AND user_id = v_effective_uid;

    IF v_user_redemptions >= v_coupon.per_user_limit THEN
      RETURN jsonb_build_object('valid', false, 'error_code', 'USER_LIMIT_REACHED', 'message', 'You have already redeemed this coupon the maximum number of times');
    END IF;
  END IF;

  IF v_coupon.discount_type = 'percent' THEN
    v_discount_paise := ROUND((v_original_price_paise * v_coupon.value) / 100.0)::integer;
    IF v_coupon.max_discount_paise IS NOT NULL THEN
      v_discount_paise := LEAST(v_discount_paise, v_coupon.max_discount_paise);
    END IF;
  ELSE
    v_discount_paise := LEAST(v_original_price_paise, v_coupon.value);
    IF v_coupon.max_discount_paise IS NOT NULL THEN
      v_discount_paise := LEAST(v_discount_paise, v_coupon.max_discount_paise);
    END IF;
  END IF;

  v_discount_paise := GREATEST(0, LEAST(v_discount_paise, v_original_price_paise));
  v_taxable_paise := GREATEST(0, v_original_price_paise - v_discount_paise);

  SELECT * INTO v_settings FROM public.site_settings WHERE id = true;
  v_gst_enabled := COALESCE(v_settings.gst_enabled, false);
  v_gst_rate := CASE WHEN v_gst_enabled THEN COALESCE(v_settings.gst_rate_percent, 0) ELSE 0 END;
  v_gst_paise := CASE
    WHEN v_gst_enabled AND v_taxable_paise > 0 AND v_gst_rate > 0 THEN ROUND((v_taxable_paise * v_gst_rate) / 100.0)::integer
    ELSE 0
  END;
  v_payable_paise := v_taxable_paise + v_gst_paise;

  RETURN jsonb_build_object(
    'valid', true,
    'coupon_id', v_coupon.id,
    'code', v_coupon.code,
    'discount_type', v_coupon.discount_type,
    'value', v_coupon.value,
    'discount_value', v_coupon.value,
    'original_price_paise', v_original_price_paise,
    'discount_paise', v_discount_paise,
    'final_price_paise', v_taxable_paise,
    'gst_enabled', v_gst_enabled,
    'gst_rate_percent', v_gst_rate,
    'gst_paise', v_gst_paise,
    'payable_paise', v_payable_paise,
    'message', 'Coupon applied successfully!'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.validate_coupon(TEXT, UUID, UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.validate_coupon(TEXT, UUID, UUID, UUID) TO authenticated, service_role;

-- ============================================================================
-- 5. Hardened Atomic Fulfillment (`grant_enrollment`)
-- ============================================================================

DROP FUNCTION IF EXISTS public.grant_enrollment(UUID, TEXT, TEXT, INTEGER, TEXT, JSONB);
CREATE FUNCTION public.grant_enrollment(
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

  IF p_amount_paise IS NOT NULL AND p_amount_paise <> v_order.amount_paise THEN
    RAISE EXCEPTION 'AMOUNT_MISMATCH: Expected % paise, received % paise for order %',
      v_order.amount_paise, p_amount_paise, p_order_id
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
        'razorpay_mode', v_order.razorpay_mode,
        'verified_via', v_verified_via
      )
    );
  END IF;

  RETURN COALESCE(v_first_enrollment, v_enrollment);
END;
$$;

REVOKE ALL ON FUNCTION public.grant_enrollment(UUID, TEXT, TEXT, INTEGER, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.grant_enrollment(UUID, TEXT, TEXT, INTEGER, TEXT, JSONB) TO authenticated, service_role;

-- ============================================================================
-- 6. Service-Role Payment Lifecycle Helpers (Failure, Refund, Dispute)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.record_payment_failure(
  p_order_id UUID,
  p_razorpay_payment_id TEXT DEFAULT NULL,
  p_error_code TEXT DEFAULT NULL,
  p_error_description TEXT DEFAULT NULL,
  p_raw_payload JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_clean_reason TEXT;
BEGIN
  IF auth.role() IS NOT NULL AND (auth.jwt() ->> 'role') IS DISTINCT FROM 'service_role' AND NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'order_not_found');
  END IF;

  -- Never downgrade a paid/fulfilled or refunded order due to an out-of-order failed attempt webhook
  IF v_order.status IN ('paid', 'refunded') OR v_order.fulfillment_status = 'fulfilled' THEN
    RETURN jsonb_build_object('ok', true, 'ignored', true, 'reason', 'already_paid_not_downgraded');
  END IF;

  v_clean_reason := COALESCE(
    NULLIF(trim(p_error_description), ''),
    NULLIF(trim(p_error_code), ''),
    'Payment attempt failed at gateway'
  );

  IF p_razorpay_payment_id IS NOT NULL THEN
    INSERT INTO public.payments (
      order_id,
      razorpay_payment_id,
      method,
      amount_paise,
      currency,
      status,
      razorpay_mode,
      verified_via,
      error_code,
      error_description,
      raw_payload
    )
    VALUES (
      v_order.id,
      p_razorpay_payment_id,
      NULLIF(trim(p_raw_payload->>'method'), ''),
      v_order.amount_paise,
      COALESCE(v_order.currency, 'INR'),
      'failed',
      v_order.razorpay_mode,
      'webhook',
      NULLIF(trim(p_error_code), ''),
      NULLIF(trim(p_error_description), ''),
      COALESCE(p_raw_payload, '{}'::jsonb)
    )
    ON CONFLICT (razorpay_payment_id) DO NOTHING;
  END IF;

  UPDATE public.orders
  SET
    status = 'failed',
    fulfillment_status = 'failed',
    failure_reason = v_clean_reason,
    updated_at = NOW()
  WHERE id = v_order.id
    AND status = 'created';

  RETURN jsonb_build_object('ok', true, 'ignored', false, 'order_id', v_order.id);
END;
$$;

REVOKE ALL ON FUNCTION public.record_payment_failure(UUID, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_payment_failure(UUID, TEXT, TEXT, TEXT, JSONB) TO service_role;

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

  -- Upsert refund record by razorpay_refund_id (webhook path) or idempotency_key (admin initiation)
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

  v_is_full := (v_order.amount_paise > 0 AND v_total_refunded >= v_order.amount_paise);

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

      -- Revoke enrollments granted specifically by this refunded order
      UPDATE public.enrollments e
      SET
        status = 'refunded',
        updated_at = NOW()
      WHERE e.user_id = v_order.user_id
        AND e.order_id = v_order.id
        AND e.status = 'active';

      GET DIAGNOSTICS v_revoked_count = ROW_COUNT;

      -- Immediately terminate active playback sessions on revoked courses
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
      -- Partial refund: keep historical paid status and mark fulfillment as refund_review for explicit admin review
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
        WHEN v_order.refunded_amount_paise >= v_order.amount_paise AND v_order.amount_paise > 0 THEN 'full'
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

REVOKE ALL ON FUNCTION public.apply_razorpay_refund(UUID, UUID, TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT, UUID, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_razorpay_refund(UUID, UUID, TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT, UUID, JSONB, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.record_razorpay_dispute(
  p_order_id UUID,
  p_payment_id UUID,
  p_dispute_status TEXT,
  p_event_name TEXT,
  p_raw_payload JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_status TEXT;
BEGIN
  IF auth.role() IS NOT NULL AND (auth.jwt() ->> 'role') IS DISTINCT FROM 'service_role' AND NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'order_not_found');
  END IF;

  v_status := CASE
    WHEN p_dispute_status IN ('created', 'under_review', 'won', 'lost', 'closed') THEN p_dispute_status
    ELSE 'under_review'
  END;

  UPDATE public.orders
  SET
    dispute_status = v_status,
    fulfillment_status = CASE
      WHEN v_status IN ('created', 'under_review', 'lost') THEN 'refund_review'
      WHEN v_status = 'won' AND status = 'paid' THEN 'fulfilled'
      ELSE fulfillment_status
    END,
    updated_at = NOW()
  WHERE id = v_order.id;

  PERFORM write_audit(
    actor => v_order.user_id,
    action => COALESCE(NULLIF(trim(p_event_name), ''), 'dispute.' || v_status),
    entity => 'orders',
    entity_id => v_order.id::text,
    entity_name => COALESCE(v_order.item_snapshot->>'title', 'Order Dispute'),
    diff => jsonb_build_object(
      'payment_id', p_payment_id,
      'dispute_status', v_status
    )
  );

  RETURN jsonb_build_object('ok', true, 'order_id', v_order.id, 'dispute_status', v_status);
END;
$$;

REVOKE ALL ON FUNCTION public.record_razorpay_dispute(UUID, UUID, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_razorpay_dispute(UUID, UUID, TEXT, TEXT, JSONB) TO service_role;

-- ============================================================================
-- 7. Admin Orders, Revenue & Student Payment Telemetry RPCs
-- ============================================================================

DROP FUNCTION IF EXISTS public.admin_list_orders(JSONB, TEXT, INT, INT);
CREATE FUNCTION public.admin_list_orders(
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
GRANT EXECUTE ON FUNCTION public.admin_list_orders(JSONB, TEXT, INT, INT) TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.admin_revenue_stats(TEXT);
CREATE FUNCTION public.admin_revenue_stats(p_range TEXT DEFAULT '30d')
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_since TIMESTAMPTZ := NULL;
  v_total_gross BIGINT := 0;
  v_total_refunded BIGINT := 0;
  v_today_gross BIGINT := 0;
  v_seven_gross BIGINT := 0;
  v_thirty_gross BIGINT := 0;
  v_range_gross BIGINT := 0;
  v_range_refunded BIGINT := 0;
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
    COUNT(*) FILTER (WHERE o.status IN ('paid', 'refunded'))
  INTO v_total_gross, v_total_refunded, v_total_orders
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
    COUNT(*) FILTER (WHERE o.status = 'paid'),
    COUNT(*) FILTER (WHERE o.status = 'created'),
    COUNT(*) FILTER (WHERE o.status = 'failed'),
    COUNT(*) FILTER (WHERE o.status = 'refunded' OR o.refunded_amount_paise > 0)
  INTO v_range_gross, v_range_refunded, v_captured_count, v_pending_count, v_failed_count, v_refunded_count
  FROM public.orders o
  WHERE (v_since IS NULL OR o.created_at >= v_since);

  SELECT
    COALESCE(SUM(COALESCE(pay.razorpay_fee_paise, 0) + COALESCE(pay.razorpay_tax_paise, 0)), 0)
  INTO v_range_fees
  FROM public.payments pay
  JOIN public.orders o ON o.id = pay.order_id
  WHERE pay.status IN ('captured', 'refunded', 'partially_refunded')
    AND (v_since IS NULL OR o.created_at >= v_since);

  RETURN jsonb_build_object(
    'range', COALESCE(p_range, '30d'),
    'total_revenue_paise', GREATEST(0, v_total_gross - v_total_refunded),
    'gross_revenue_paise', v_total_gross,
    'refunded_revenue_paise', v_total_refunded,
    'net_revenue_paise', GREATEST(0, v_total_gross - v_total_refunded),
    'today_revenue_paise', v_today_gross,
    'seven_days_revenue_paise', v_seven_gross,
    'thirty_days_revenue_paise', v_thirty_gross,
    'range_gross_paise', v_range_gross,
    'range_refunded_paise', v_range_refunded,
    'range_net_paise', GREATEST(0, v_range_gross - v_range_refunded),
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
GRANT EXECUTE ON FUNCTION public.admin_revenue_stats(TEXT) TO authenticated, service_role;

-- Update admin_list_students to include real total_paid_paise
CREATE OR REPLACE FUNCTION public.admin_list_students(
  p_search TEXT DEFAULT NULL,
  p_filter_program_id UUID DEFAULT NULL,
  p_filter_joined_from TIMESTAMPTZ DEFAULT NULL,
  p_filter_joined_to TIMESTAMPTZ DEFAULT NULL,
  p_filter_is_blocked BOOLEAN DEFAULT NULL,
  p_filter_goal_pillar TEXT DEFAULT NULL,
  p_filter_no_enrollment BOOLEAN DEFAULT NULL,
  p_sort_by TEXT DEFAULT 'created_at',
  p_sort_order TEXT DEFAULT 'desc',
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
  v_total_count BIGINT;
  v_students JSONB;
BEGIN
  IF NOT is_staff_or_admin() THEN
    RAISE EXCEPTION 'ACCESS_DENIED: Admin or staff role required' USING ERRCODE = '42501';
  END IF;

  v_limit := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 100);
  v_offset := GREATEST(COALESCE(p_offset, 0), 0);

  SELECT COUNT(DISTINCT p.id)
  INTO v_total_count
  FROM public.profiles p
  LEFT JOIN public.enrollments e ON e.user_id = p.id
  WHERE (
    p_search IS NULL OR p_search = '' OR
    p.full_name ILIKE '%' || p_search || '%' OR
    p.email::text ILIKE '%' || p_search || '%' OR
    p.phone ILIKE '%' || p_search || '%'
  )
  AND (p_filter_program_id IS NULL OR e.program_id = p_filter_program_id)
  AND (p_filter_joined_from IS NULL OR p.created_at >= p_filter_joined_from)
  AND (p_filter_joined_to IS NULL OR p.created_at <= p_filter_joined_to)
  AND (p_filter_is_blocked IS NULL OR p.is_blocked = p_filter_is_blocked)
  AND (
    p_filter_goal_pillar IS NULL OR p_filter_goal_pillar = '' OR
    p_filter_goal_pillar = ANY(p.goal_pillars) OR
    p.goal_tag ILIKE '%' || p_filter_goal_pillar || '%'
  )
  AND (
    p_filter_no_enrollment IS NULL OR
    (p_filter_no_enrollment IS TRUE AND NOT EXISTS (
      SELECT 1 FROM public.enrollments enr WHERE enr.user_id = p.id AND enr.status = 'active'
    )) OR
    (p_filter_no_enrollment IS FALSE AND EXISTS (
      SELECT 1 FROM public.enrollments enr WHERE enr.user_id = p.id AND enr.status = 'active'
    ))
  );

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', student_row.id,
        'full_name', student_row.full_name,
        'email', student_row.email,
        'phone', student_row.phone,
        'avatar_url', student_row.avatar_url,
        'role', student_row.role,
        'goal_tag', student_row.goal_tag,
        'goal_pillars', student_row.goal_pillars,
        'is_blocked', student_row.is_blocked,
        'blocked_reason', student_row.blocked_reason,
        'blocked_at', student_row.blocked_at,
        'last_seen_at', student_row.last_seen_at,
        'created_at', student_row.created_at,
        'enrolment_count', student_row.enrolment_count,
        'total_paid_paise', student_row.total_paid_paise,
        'enrolled_programs', student_row.enrolled_programs
      )
    ),
    '[]'::jsonb
  )
  INTO v_students
  FROM (
    SELECT
      p.id,
      p.full_name,
      p.email::text AS email,
      p.phone,
      p.avatar_url,
      p.role,
      p.goal_tag,
      p.goal_pillars,
      p.is_blocked,
      p.blocked_reason,
      p.blocked_at,
      p.last_seen_at,
      p.created_at,
      COUNT(DISTINCT e.id) FILTER (WHERE e.status = 'active') AS enrolment_count,
      CASE
        WHEN is_admin() THEN COALESCE((
          SELECT SUM(GREATEST(0, o.amount_paise - o.refunded_amount_paise))
          FROM public.orders o
          WHERE o.user_id = p.id AND o.status IN ('paid', 'refunded')
        ), 0)
        ELSE 0
      END AS total_paid_paise,
      COALESCE(
        jsonb_agg(
          DISTINCT jsonb_build_object(
            'id', prog.id,
            'title', prog.title,
            'slug', prog.slug,
            'status', e.status,
            'enrolled_at', e.enrolled_at,
            'access_until', e.access_until
          )
        ) FILTER (WHERE prog.id IS NOT NULL),
        '[]'::jsonb
      ) AS enrolled_programs
    FROM public.profiles p
    LEFT JOIN public.enrollments e ON e.user_id = p.id
    LEFT JOIN public.programs prog ON prog.id = e.program_id
    WHERE (
      p_search IS NULL OR p_search = '' OR
      p.full_name ILIKE '%' || p_search || '%' OR
      p.email::text ILIKE '%' || p_search || '%' OR
      p.phone ILIKE '%' || p_search || '%'
    )
    AND (p_filter_program_id IS NULL OR e.program_id = p_filter_program_id)
    AND (p_filter_joined_from IS NULL OR p.created_at >= p_filter_joined_from)
    AND (p_filter_joined_to IS NULL OR p.created_at <= p_filter_joined_to)
    AND (p_filter_is_blocked IS NULL OR p.is_blocked = p_filter_is_blocked)
    AND (
      p_filter_goal_pillar IS NULL OR p_filter_goal_pillar = '' OR
      p_filter_goal_pillar = ANY(p.goal_pillars) OR
      p.goal_tag ILIKE '%' || p_filter_goal_pillar || '%'
    )
    AND (
      p_filter_no_enrollment IS NULL OR
      (p_filter_no_enrollment IS TRUE AND NOT EXISTS (
        SELECT 1 FROM public.enrollments enr WHERE enr.user_id = p.id AND enr.status = 'active'
      )) OR
      (p_filter_no_enrollment IS FALSE AND EXISTS (
        SELECT 1 FROM public.enrollments enr WHERE enr.user_id = p.id AND enr.status = 'active'
      ))
    )
    GROUP BY p.id
    ORDER BY
      CASE WHEN p_sort_by = 'created_at' AND p_sort_order = 'desc' THEN p.created_at END DESC,
      CASE WHEN p_sort_by = 'created_at' AND p_sort_order = 'asc' THEN p.created_at END ASC,
      CASE WHEN p_sort_by = 'full_name' AND p_sort_order = 'asc' THEN p.full_name END ASC,
      CASE WHEN p_sort_by = 'full_name' AND p_sort_order = 'desc' THEN p.full_name END DESC,
      p.created_at DESC
    LIMIT v_limit
    OFFSET v_offset
  ) student_row;

  RETURN jsonb_build_object(
    'total_count', v_total_count,
    'students', v_students,
    'limit', v_limit,
    'offset', v_offset
  );
END;
$$;
GRANT EXECUTE ON FUNCTION public.admin_list_students(TEXT, UUID, TIMESTAMPTZ, TIMESTAMPTZ, BOOLEAN, TEXT, BOOLEAN, TEXT, TEXT, INT, INT) TO authenticated, service_role;

-- Update admin_update_site_settings and get_public_site_settings for payments_enabled & razorpay_mode
DROP FUNCTION IF EXISTS public.admin_update_site_settings(JSONB);
CREATE FUNCTION public.admin_update_site_settings(
  p_settings JSONB
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_result public.site_settings%ROWTYPE;
  v_mode TEXT;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: only super administrators can update platform settings'
      USING ERRCODE = '42501';
  END IF;

  v_mode := NULLIF(trim(p_settings->>'razorpay_mode'), '');
  IF v_mode IS NOT NULL AND v_mode NOT IN ('test', 'live') THEN
    RAISE EXCEPTION 'Invalid razorpay_mode: must be test or live' USING ERRCODE = '22023';
  END IF;

  UPDATE public.site_settings
  SET
    brand_name = COALESCE(NULLIF(TRIM(p_settings->>'brand_name'), ''), brand_name),
    logo_url = CASE WHEN p_settings ? 'logo_url' THEN NULLIF(TRIM(p_settings->>'logo_url'), '') ELSE logo_url END,
    favicon_url = CASE WHEN p_settings ? 'favicon_url' THEN NULLIF(TRIM(p_settings->>'favicon_url'), '') ELSE favicon_url END,
    support_email = COALESCE(NULLIF(TRIM(p_settings->>'support_email'), ''), support_email),
    support_whatsapp = CASE WHEN p_settings ? 'support_whatsapp' THEN NULLIF(TRIM(p_settings->>'support_whatsapp'), '') ELSE support_whatsapp END,
    social_links = CASE WHEN p_settings ? 'social_links' AND jsonb_typeof(p_settings->'social_links') = 'object' THEN p_settings->'social_links' ELSE social_links END,
    channel_subscriber_count = CASE WHEN p_settings ? 'channel_subscriber_count' THEN GREATEST(0, (p_settings->>'channel_subscriber_count')::int) ELSE channel_subscriber_count END,
    gst_enabled = CASE WHEN p_settings ? 'gst_enabled' THEN (p_settings->>'gst_enabled')::boolean ELSE gst_enabled END,
    gst_number = CASE WHEN p_settings ? 'gst_number' THEN NULLIF(TRIM(p_settings->>'gst_number'), '') ELSE gst_number END,
    gst_rate_percent = CASE WHEN p_settings ? 'gst_rate_percent' THEN (p_settings->>'gst_rate_percent')::numeric ELSE gst_rate_percent END,
    invoice_details = CASE WHEN p_settings ? 'invoice_details' AND jsonb_typeof(p_settings->'invoice_details') = 'object' THEN p_settings->'invoice_details' ELSE invoice_details END,
    currency_display = COALESCE(NULLIF(TRIM(p_settings->>'currency_display'), ''), currency_display),
    terms_html = CASE WHEN p_settings ? 'terms_html' THEN COALESCE(p_settings->>'terms_html', '') ELSE terms_html END,
    privacy_html = CASE WHEN p_settings ? 'privacy_html' THEN COALESCE(p_settings->>'privacy_html', '') ELSE privacy_html END,
    refund_policy_html = CASE WHEN p_settings ? 'refund_policy_html' THEN COALESCE(p_settings->>'refund_policy_html', '') ELSE refund_policy_html END,
    medical_disclaimer_html = CASE WHEN p_settings ? 'medical_disclaimer_html' THEN COALESCE(p_settings->>'medical_disclaimer_html', '') ELSE medical_disclaimer_html END,
    support_helplines = CASE WHEN p_settings ? 'support_helplines' AND jsonb_typeof(p_settings->'support_helplines') = 'array' THEN p_settings->'support_helplines' ELSE support_helplines END,
    allowed_live_link_hosts = CASE
      WHEN p_settings ? 'allowed_live_link_hosts' AND jsonb_typeof(p_settings->'allowed_live_link_hosts') = 'array'
      THEN ARRAY(SELECT jsonb_array_elements_text(p_settings->'allowed_live_link_hosts'))
      ELSE allowed_live_link_hosts
    END,
    legal_text = CASE WHEN p_settings ? 'legal_text' THEN p_settings->>'legal_text' ELSE legal_text END,
    live_link_join_window_before_minutes = CASE WHEN p_settings ? 'live_link_join_window_before_minutes' THEN (p_settings->>'live_link_join_window_before_minutes')::int ELSE live_link_join_window_before_minutes END,
    live_link_join_window_after_minutes = CASE WHEN p_settings ? 'live_link_join_window_after_minutes' THEN (p_settings->>'live_link_join_window_after_minutes')::int ELSE live_link_join_window_after_minutes END,
    default_daily_session_time = COALESCE(NULLIF(TRIM(p_settings->>'default_daily_session_time'), ''), default_daily_session_time),
    maintenance_mode = CASE WHEN p_settings ? 'maintenance_mode' THEN (p_settings->>'maintenance_mode')::boolean ELSE maintenance_mode END,
    idle_timeout_minutes = CASE WHEN p_settings ? 'idle_timeout_minutes' THEN (p_settings->>'idle_timeout_minutes')::int ELSE idle_timeout_minutes END,
    watermark_enabled = CASE WHEN p_settings ? 'watermark_enabled' THEN (p_settings->>'watermark_enabled')::boolean ELSE watermark_enabled END,
    watermark_opacity = CASE WHEN p_settings ? 'watermark_opacity' THEN LEAST(1.0, GREATEST(0.05, (p_settings->>'watermark_opacity')::numeric)) ELSE watermark_opacity END,
    watermark_interval_seconds = CASE WHEN p_settings ? 'watermark_interval_seconds' THEN LEAST(60, GREATEST(2, (p_settings->>'watermark_interval_seconds')::int)) ELSE watermark_interval_seconds END,
    max_devices = CASE WHEN p_settings ? 'max_devices' THEN LEAST(10, GREATEST(1, (p_settings->>'max_devices')::int)) ELSE max_devices END,
    max_concurrent_streams = CASE WHEN p_settings ? 'max_concurrent_streams' THEN LEAST(5, GREATEST(1, (p_settings->>'max_concurrent_streams')::int)) ELSE max_concurrent_streams END,
    payments_enabled = CASE WHEN p_settings ? 'payments_enabled' THEN (p_settings->>'payments_enabled')::boolean ELSE payments_enabled END,
    razorpay_mode = COALESCE(v_mode, razorpay_mode),
    updated_at = NOW()
  WHERE id = true
  RETURNING * INTO v_result;

  PERFORM write_audit(
    actor => v_caller_id,
    action => 'settings.update',
    entity => 'site_settings',
    entity_id => 'true',
    entity_name => 'Platform Site Settings',
    diff => jsonb_build_object(
      'updated_fields', p_settings,
      'updated_by', v_caller_id
    )
  );

  RETURN to_jsonb(v_result);
END;
$$;
GRANT EXECUTE ON FUNCTION public.admin_update_site_settings(JSONB) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_public_site_settings()
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_settings public.site_settings%ROWTYPE;
BEGIN
  SELECT * INTO v_settings FROM public.site_settings WHERE id = true;
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'brand_name', 'ABrainoConscious',
      'maintenance_mode', false,
      'payments_enabled', false,
      'razorpay_mode', 'test',
      'gst_enabled', false,
      'gst_rate_percent', 0
    );
  END IF;

  RETURN jsonb_build_object(
    'brand_name', v_settings.brand_name,
    'logo_url', v_settings.logo_url,
    'favicon_url', v_settings.favicon_url,
    'support_email', v_settings.support_email,
    'support_whatsapp', v_settings.support_whatsapp,
    'social_links', v_settings.social_links,
    'channel_subscriber_count', v_settings.channel_subscriber_count,
    'currency_display', v_settings.currency_display,
    'gst_enabled', v_settings.gst_enabled,
    'gst_rate_percent', v_settings.gst_rate_percent,
    'gst_number', v_settings.gst_number,
    'invoice_details', v_settings.invoice_details,
    'terms_html', v_settings.terms_html,
    'privacy_html', v_settings.privacy_html,
    'refund_policy_html', v_settings.refund_policy_html,
    'medical_disclaimer_html', v_settings.medical_disclaimer_html,
    'legal_last_updated', v_settings.legal_last_updated,
    'support_helplines', v_settings.support_helplines,
    'allowed_live_link_hosts', v_settings.allowed_live_link_hosts,
    'maintenance_mode', v_settings.maintenance_mode,
    'payments_enabled', v_settings.payments_enabled,
    'razorpay_mode', v_settings.razorpay_mode,
    'default_daily_session_time', v_settings.default_daily_session_time
  );
END;
$$;
GRANT EXECUTE ON FUNCTION public.get_public_site_settings() TO anon, authenticated, service_role;
