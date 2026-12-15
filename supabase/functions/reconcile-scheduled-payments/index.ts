import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import { z } from "https://esm.sh/zod@3.22.4";
import {
  loadRazorpayRuntimeConfig,
  runPaymentReconciliationBatch,
  verifyScheduledCronSecret,
} from "../_shared/razorpay.ts";

const ScheduledPayloadSchema = z
  .object({
    trigger_source: z.enum(["scheduled", "webhook_fallback"]).default("scheduled"),
    limit: z.number().int().min(1).max(25).default(15),
    ignore_backoff: z.boolean().default(false),
  })
  .strict();

serve(async (req: Request) => {
  const jsonHeaders = {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  };

  if (req.method !== "POST") {
    return new Response(
      JSON.stringify({ ok: false, error: "METHOD_NOT_ALLOWED", message: "Method not allowed." }),
      { status: 405, headers: jsonHeaders },
    );
  }

  // Reconcile continues operating even if the new-purchase kill switch is disabled
  const runtime = loadRazorpayRuntimeConfig(undefined, { requirePaymentsEnabled: false });
  if (!runtime.ok) {
    return new Response(
      JSON.stringify({ ok: false, error: runtime.code, message: runtime.message }),
      { status: 503, headers: jsonHeaders },
    );
  }
  const { config } = runtime;

  const cronAuth = await verifyScheduledCronSecret(
    req.headers.get("X-Reconcile-Cron-Secret"),
    config.cronSecret,
  );
  if (!cronAuth.ok) {
    return new Response(
      JSON.stringify({ ok: false, error: cronAuth.code, message: cronAuth.message }),
      { status: cronAuth.status, headers: jsonHeaders },
    );
  }

  let bodyJson: unknown = {};
  try {
    const raw = await req.text();
    if (raw.trim()) bodyJson = JSON.parse(raw);
  } catch {
    return new Response(
      JSON.stringify({ ok: false, error: "INVALID_JSON", message: "Invalid JSON payload." }),
      { status: 400, headers: jsonHeaders },
    );
  }

  const parsed = ScheduledPayloadSchema.safeParse(bodyJson);
  if (!parsed.success) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message || "Invalid scheduler payload.",
      }),
      { status: 400, headers: jsonHeaders },
    );
  }

  const adminClient = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  try {
    const summary = await runPaymentReconciliationBatch({
      adminClient,
      config,
      triggerSource: parsed.data.trigger_source,
      limit: parsed.data.limit,
      ignoreBackoff: parsed.data.ignore_backoff,
    });

    const httpStatus =
      summary.reason === "PAYMENT_MODE_MISMATCH"
        ? 503
        : 200;

    return new Response(JSON.stringify(summary), {
      status: httpStatus,
      headers: jsonHeaders,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Scheduled reconciliation failed.";
    return new Response(
      JSON.stringify({ ok: false, error: "RECONCILIATION_FAILED", message }),
      { status: 500, headers: jsonHeaders },
    );
  }
});
