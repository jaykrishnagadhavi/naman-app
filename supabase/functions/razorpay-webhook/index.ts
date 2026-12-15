import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import { handleRazorpayWebhook, loadRazorpayRuntimeConfig } from "../_shared/razorpay.ts";

serve(async (req: Request) => {
  const jsonHeaders = {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  };

  if (req.method !== "POST") {
    return new Response(
      JSON.stringify({ ok: false, error: "METHOD_NOT_ALLOWED" }),
      { status: 405, headers: jsonHeaders },
    );
  }

  // Webhooks remain optional when scheduled reconciliation is active; verify mode when called
  const runtime = loadRazorpayRuntimeConfig(undefined, { requirePaymentsEnabled: false });
  if (!runtime.ok) {
    return new Response(
      JSON.stringify({ ok: false, error: runtime.code, message: runtime.message }),
      { status: 503, headers: jsonHeaders },
    );
  }
  const { config } = runtime;

  if (!config.webhookSecret) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "WEBHOOK_SECRET_NOT_CONFIGURED",
        message: "Webhooks are optional and not configured; automatic server-side reconciliation is active.",
      }),
      { status: 503, headers: jsonHeaders },
    );
  }

  const adminClient = createClient(config.supabaseUrl, config.supabaseServiceRoleKey);

  // Enforce strict test/live mode consistency with database settings
  const { data: settings } = await adminClient
    .from("site_settings")
    .select("razorpay_mode")
    .eq("id", true)
    .maybeSingle();

  if (!settings || settings.razorpay_mode !== config.mode) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "PAYMENT_MODE_MISMATCH",
        message: "Webhook rejected due to Razorpay mode mismatch.",
      }),
      { status: 503, headers: jsonHeaders },
    );
  }

  const rawBody = await req.text();
  const signatureHeader = req.headers.get("X-Razorpay-Signature");
  const eventIdHeader = req.headers.get("X-Razorpay-Event-Id");

  const result = await handleRazorpayWebhook({
    adminClient,
    rawBody,
    signatureHeader,
    eventIdHeader,
    webhookSecret: config.webhookSecret,
    keyId: config.keyId,
    keySecret: config.keySecret,
    configuredMode: config.mode,
  });

  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: jsonHeaders,
  });
});
