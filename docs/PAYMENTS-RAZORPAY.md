# ABrainoConscious — Razorpay Standard Checkout, Scheduled Reconciliation & Course Authorization Guide

## 1. Architecture Overview (Webhook-Optional, Server-Reconciled)

Online paid checkout uses **Razorpay Standard Checkout** combined with server-authoritative order calculation, constant-time HMAC-SHA256 verification, **automatic 2-minute server-side reconciliation (`pg_cron` -> `pg_net` -> `reconcile-scheduled-payments`)**, and strict database course entitlements.

**Webhooks are optional.** Normal payment fulfillment, delayed UPI/bank capture recovery, Razorpay Dashboard-initiated refund synchronization, and Dispute API polling do **not** require configuring `RAZORPAY_WEBHOOK_SECRET` or external webhooks in Razorpay. If `RAZORPAY_WEBHOOK_SECRET` is configured later, `razorpay-webhook` verifies `X-Razorpay-Signature` and feeds the exact same fulfillment, refund, and dispute helpers idempotently; if omitted, `razorpay-webhook` fails closed (`503`) while scheduled reconciliation handles asynchronous convergence cleanly.

```
Student Browser (apps/web)
  ├─ Applies coupon -> RPC validate_coupon() [server calculates discount & GST in INR paise]
  ├─ Clicks Pay -> Edge Function create-order (requires PAYMENTS_ENABLED=true AND site_settings.payments_enabled=true)
  │    ├─ Validates JWT, confirmed email, unblocked profile, rate limit
  │    ├─ Creates internal orders row + immutable item_snapshot first
  │    ├─ If payable_paise == 0 (100% coupon): fulfills via grant_enrollment() without Razorpay order
  │    └─ Otherwise creates Razorpay Order (POST /v1/orders) & returns public key_id + order details
  ├─ Lazy-loads https://checkout.razorpay.com/v1/checkout.js only when launching paid checkout
  ├─ Callback -> Edge Function verify-payment (stays active even if new purchases are paused)
  │    ├─ Verifies order.user_id == caller, mode match, HMAC-SHA256(order_id|payment_id)
  │    ├─ Fetches authoritative payment + order state (GET /v1/payments/{id}, GET /v1/orders/{id})
  │    ├─ Confirms captured=true (or status='captured'), INR, exact Merchant or CFB amount, amount_refunded=0
  │    └─ Fulfills atomically via grant_enrollment() -> enrollments + notifications + audit_log
  ├─ Browser closed / pending capture / temporary outage ->
  │    ├─ Student Checkout locks duplicate Pay CTA ("Payment Processing — Please Do Not Pay Again")
  │    ├─ Student "Check Payment Status" -> reconcile-orders (single-order mode)
  │    └─ Background Cron (every 2 min) -> pg_cron ('reconcile-razorpay-payments') -> Vault + pg_net -> reconcile-scheduled-payments
  │         ├─ Authenticates X-Reconcile-Cron-Secret in constant time against Vault + Deno secret
  │         ├─ Claims bounded batches via FOR UPDATE SKIP LOCKED (orders + refund sync) in configured razorpay_mode
  │         ├─ Recovers missed captures, records failed/expired attempts with exponential backoff
  │         ├─ Syncs in-app & Dashboard-initiated refunds -> apply_razorpay_refund() (revokes order-owned entitlements)
  │         └─ Polls GET /v1/disputes (marks unsupported gracefully if account lacks Disputes API) -> logs run telemetry
  └─ Optional Webhook (disabled/unconfigured by default) -> razorpay-webhook
       └─ Fails closed (503) unless RAZORPAY_WEBHOOK_SECRET is configured and verified via X-Razorpay-Signature
```

## 2. Independent Payment Controls, CFB Verification & Test/Live Isolation

Payments cannot be activated by changing a frontend flag alone. Three independent gates must agree before **new checkouts** (`create-order`) can start:

1. **Frontend Build Flag (`VITE_PAYMENTS_ENABLED`)**:
   - Remains `false` in GitHub Repository Variables while live payments are paused (`VITE_RAZORPAY_KEY_ID=""`).
   - Production builds validate that `VITE_PAYMENTS_ENABLED=true` uses an `rzp_live_*` Key ID strictly on `apps/web` (stripped from `apps/admin` and `apps/landing`), never `rzp_test_*`, never empty/placeholder.
   - Server secrets (`RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `RECONCILE_CRON_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`) are rejected if present in client build environments (`packages/shared/src/env.ts`) and scanned in built dist bundles (`scripts/lib/release-security.mjs`).
2. **Backend Edge Function Secrets (`PAYMENTS_ENABLED` + `RAZORPAY_MODE`)**:
   - `create-order` requires `PAYMENTS_ENABLED === "true"`.
   - `verify-payment`, `reconcile-orders`, `reconcile-scheduled-payments`, `create-refund`, and `razorpay-webhook` explicitly pass `{ requirePaymentsEnabled: false }` so in-flight payments, browser-closed recoveries, refunds, and dispute checks keep working even if purchases are emergency-paused.
   - `RAZORPAY_MODE` (`test` or `live`) must match the `rzp_test_*` / `rzp_live_*` Key ID prefix AND `site_settings.razorpay_mode` AND `orders.razorpay_mode`.
3. **Database Switch (`site_settings.payments_enabled` + `site_settings.razorpay_mode`)**:
   - `payments_enabled` defaults to `false` in production (`seed.sql` enables `true` only for isolated local development).
   - Administrators can pause or unpause new checkouts inside **Admin Studio -> Payments** without stopping background reconciliation.
   - Changing `site_settings.razorpay_mode` from `test` to `live` must match `RAZORPAY_MODE=live` in Edge Function secrets before enabling live traffic; both scheduled and manual batch reconciliation abort cleanly (`PAYMENT_MODE_MISMATCH`) if they disagree, and SQL claim queries only select rows matching `p_razorpay_mode`.

### Customer Fee Bearer (CFB) Amount Validation

- `orders.amount_paise` stores the immutable merchant order total calculated server-side (`subtotal - discount + gst`).
- For Standard Merchant Fee Bearer payments, captured `payment.amount` must equal `orders.amount_paise` (`currency = 'INR'`, `captured !== false`).
- For Razorpay Customer Fee Bearer (convenience fee passed to the buyer), `validateCapturedGatewayPayment()` and PostgreSQL `grant_enrollment()` accept `payment.amount === orders.amount_paise + payment.fee` **only when all of the following hold with zero tolerance**:
  - Authoritative `GET /v1/orders/{razorpay_order_id}` confirms `status === 'paid'`, `currency === 'INR'`, `amount === orders.amount_paise`, `amount_paid === orders.amount_paise`, and `amount_due === 0`.
  - `payment.fee > 0` and exact equality `payment.amount === orders.amount_paise + payment.fee` holds.
  - Paid orders (`orders.amount_paise > 0`) always require a non-null positive `p_amount_paise` in `grant_enrollment()`.
- `payments.amount_paise` records the actual captured gateway amount (`payment.amount`) so full refunds compute the exact refundable total (`payment.amount_paise - refunded_amount_paise`). Razorpay `payment.fee` already includes GST (`payment.tax`), so reporting and CSV exports never add `fee + tax`.

## 3. Strict Course & Free Challenge Authorization Rules

- **No Free-Preview Bypass**: Legacy `is_free_preview` flags do not grant un-enrolled access in `can_view_lesson()`, `get_lesson_playback_access()`, `ProgramPage`, or `CourseWatchPage`.
- **Public Promo Trailers**: Public marketing previews use `programs.promo_video_url` (YouTube), strictly separated from protected lesson media/streams.
- **Dashboard & Course Views**: `get_my_programs()` and `MyProgramsPage` return only `status = 'active'` and non-expired (`access_until IS NULL OR access_until > NOW()`) entitlements. Auth sign-out and account switching invoke `queryClient.clear()`.
- **Independent Entitlement Preservation**: If a student already owns Course A (`status = 'active'`, unexpired) via an earlier order and later buys a bundle containing Course A + Course B, `grant_enrollment()` activates Course B under the bundle order while preserving Course A's original `order_id`, `payment_id`, and `source` so a later refund on the bundle cannot revoke independent ownership of Course A.
- **Drip, Blocks & Video Sessions**: Suspended accounts (`is_blocked`), revoked enrollments, expired `access_until`, and full refunds immediately terminate active `video_sessions` and deny `can_view_lesson()`, `lesson_media`, attachments, `lesson_progress`, and playback access. Self-hosted/Mux recorded video streaming stays paused behind `VITE_VIDEO_COURSES_ENABLED=false` for the initial free challenge launch.

## 4. Refunds & Dispute Business Rules

- **Admin-Only Execution (`create-refund`)**: Staff accounts are blocked (`403`) from financial tables, `admin_list_orders`, `admin_revenue_stats`, `admin_reconciliation_overview`, batch `reconcile-orders`, and `create-refund`.
- **Confirmed Full Refund (In-App or Dashboard-Initiated)**:
  - Transitions order to `status = 'refunded'`, `refund_status = 'full'`, `fulfillment_status = 'revoked'`.
  - Automatically revokes enrollments owned by that `order_id` (`status = 'refunded'`) while leaving independent active enrollments from other orders untouched, and ends active `video_sessions`.
  - Scheduled reconciliation polls `GET /v1/payments/{id}/refunds` periodically for captured/partially refunded payments so even manual refunds issued directly inside the Razorpay Dashboard sync and revoke access automatically.
- **Partial Refunds**:
  - Cumulative refunds less than `payment.amount_paise` keep `orders.status = 'paid'`, set `refund_status = 'partial'`, and transition `fulfillment_status = 'refund_review'` without auto-revoking course access.
- **Disputes API Polling & Account-Level Limitations**:
  - Scheduled and manual reconciliation poll `GET /v1/disputes?count=25`, match only disputes belonging to payments in `public.payments` with matching `razorpay_mode` (ignoring unrelated merchant charges on shared Razorpay accounts), upsert deduplicated rows into `public.payment_disputes`, and surface unresolved disputes in **Admin Studio -> Payments -> Automated Reconciliation Health**.
  - Razorpay accounts that do not have the Disputes REST API enabled return HTTP `400`/`401`/`403`/`404`. Reconciliation explicitly handles this as `disputes_api_status = 'unsupported'`, surfaces an actionable warning banner in Admin Payments reminding admins to monitor chargebacks in Razorpay Dashboard, and never blocks order recovery or refund synchronization.

## 5. Content Security Policy (Student App Only)

Only `apps/web/public/.htaccess` includes Razorpay Checkout origins:

- `script-src`: `https://checkout.razorpay.com`
- `frame-src`: `https://api.razorpay.com https://checkout.razorpay.com`
- `connect-src`: `https://api.razorpay.com https://lumberjack.razorpay.com`
- `img-src`: `https://cdn.razorpay.com`

`apps/admin` and `apps/landing` reject Razorpay CSP origins and any `rzp_live_*` token inside compiled bundles.

## 6. Local Test Mode Testing Instructions

Use your private env file outside the repository (`$env:USERPROFILE\razorpay-test.env`, never copied into git). Add a random 32+ character local dev `RECONCILE_CRON_SECRET` to that file when running the scheduled endpoint locally (`RAZORPAY_WEBHOOK_SECRET` can be left blank or omitted):

```powershell
# 1. Start local Supabase and apply forward migrations without destroying test data
pnpm db:start
supabase migration up --local

# 2. Serve Edge Functions locally with your external Test Mode env file
supabase functions serve --env-file "$env:USERPROFILE\razorpay-test.env"

# 3. Start student/admin apps in test mode with payments UI enabled
$env:VITE_PAYMENTS_ENABLED = "true"
$env:VITE_RAZORPAY_KEY_ID = "<your-rzp-test-key-id>"
pnpm dev

# 4. Run live local payment auth, integer amount, and scheduled reconciliation suites
node scripts/verify-payment-auth.mjs
node scripts/verify-payment-amounts.mjs
node scripts/verify-scheduled-reconciliation.mjs
```

> **Note for Live Mode transition:** Keep `$env:USERPROFILE\razorpay-test.env` strictly in Test Mode (`RAZORPAY_MODE=test`, `rzp_test_*`). Never put Live Mode credentials in local `.env` files.

## 7. Production Deployment, Vault & Scheduler Activation (Live Mode Checklist)

Execute these steps in order **only** when ready to transition production (`qwzmonsevvpbxvclnlhw`) to Razorpay Live Mode:

### Step A — Review & Push Forward Database Migrations

```powershell
# Inspect local vs remote migration status first
supabase migration list

# Apply pending payment & scheduled reconciliation migrations to remote production
pnpm db:push
```

After `pnpm db:push`, verify in SQL Editor that `pg_cron`, `pg_net`, and `supabase_vault` are active and `site_settings` reflects your desired initial state (`razorpay_mode = 'live'`, `payments_enabled = false` until smoke checks pass):

```sql
-- Verify extensions & cron job registration
SELECT extname, extversion FROM pg_extension WHERE extname IN ('pg_cron', 'pg_net', 'supabase_vault');
SELECT jobid, jobname, schedule, active FROM cron.job WHERE jobname = 'reconcile-razorpay-payments';

-- Set platform gateway mode to live (keep payments_enabled = false until Steps B–E complete)
UPDATE public.site_settings
SET razorpay_mode = 'live', payments_enabled = false, updated_at = NOW()
WHERE id = true;
```

### Step B — Generate & Set Production Edge Function Secrets

Generate a dedicated 64-hex / 32+ byte scheduler secret in memory (do not reuse `RAZORPAY_KEY_SECRET`, service-role keys, or webhook secrets):

```powershell
# Generate a cryptographically secure random 32-byte (64-hex) scheduler secret
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$bytes = New-Object byte[] 32
$rng.GetBytes($bytes)
$cronSecret = ($bytes | ForEach-Object { $_.ToString('x2') }) -join ''
$rng.Dispose()

# Set production Supabase Edge Function secrets (do NOT commit or echo secrets)
supabase secrets set `
  PAYMENTS_ENABLED=false `
  RAZORPAY_MODE=live `
  RAZORPAY_KEY_ID="rzp_live_YOUR_LIVE_KEY_ID" `
  RAZORPAY_KEY_SECRET="YOUR_LIVE_KEY_SECRET" `
  RECONCILE_CRON_SECRET="$cronSecret" `
  ROOT_DOMAIN=abrainoconscious.com
```

> **Webhooks remain optional:** Do **not** configure `RAZORPAY_WEBHOOK_SECRET` unless you later decide to enable webhooks manually in Razorpay Dashboard.

### Step C — Deploy All Six Payment Edge Functions

Remember `create-order`, `verify-payment`, `reconcile-orders`, and `create-refund` verify user JWTs in-code via `authenticatePaymentCaller` / `getUser(jwt)`, while `reconcile-scheduled-payments` verifies `X-Reconcile-Cron-Secret` and `razorpay-webhook` stays fail-closed without webhook secret (configured with `verify_jwt = false` in `supabase/config.toml`):

```powershell
supabase functions deploy create-order verify-payment reconcile-orders reconcile-scheduled-payments create-refund razorpay-webhook
```

### Step D — Store Scheduler Secrets in Supabase Vault (SQL Editor)

Inside the production Supabase Dashboard **SQL Editor** (run once, or update cleanly via `vault.update_secret` if rotating):

```sql
-- Store the exact same secret set in Edge Function secret RECONCILE_CRON_SECRET
SELECT vault.create_secret('<PASTE_EXACT_RECONCILE_CRON_SECRET>', 'reconcile_cron_secret');

-- Store the exact production Edge Function endpoint URL (never localhost)
SELECT vault.create_secret(
  'https://qwzmonsevvpbxvclnlhw.supabase.co/functions/v1/reconcile-scheduled-payments',
  'reconcile_edge_function_url'
);
```

Verify readiness cleanly without exposing secrets:

```sql
-- Must return secret rows present and cron active = true
SELECT name, updated_at FROM vault.secrets WHERE name IN ('reconcile_cron_secret', 'reconcile_edge_function_url');
SELECT public.invoke_scheduled_payment_reconciliation();
```

Wait ~5 seconds, then confirm the HTTP dispatch succeeded (`status_code = 200`):

```sql
SELECT id, status_code, error_msg, created
FROM net._http_response
ORDER BY created DESC
LIMIT 5;

SELECT id, trigger_source, razorpay_mode, status, orders_checked, orders_fulfilled, refunds_checked, disputes_api_status, api_errors_count, started_at, completed_at
FROM public.payment_reconciliation_runs
ORDER BY started_at DESC
LIMIT 10;
```

Also open **Admin Studio -> Payments** and confirm the **Automated Reconciliation Health** card displays `pg_cron */2 * * * *`, `Vault Secrets Ready`, `Webhooks Optional`, and click **Run Full Reconciliation** once to verify `Last Execution` & `Last Successful Run` report `completed`. If `Disputes API` shows `unsupported`, monitor disputes in the Razorpay Live Dashboard; all orders and refunds will still reconcile normally.

### Step E — Enable Live Payments Across Production & Frontend

1. Flip Edge Function runtime switch to active:
   ```powershell
   supabase secrets set PAYMENTS_ENABLED=true
   ```
2. Update GitHub Repository Variables in `https://github.com/jaykrishnagadhavi/naman-app`:
   - `VITE_PAYMENTS_ENABLED` = `true`
   - `VITE_RAZORPAY_KEY_ID` = `rzp_live_YOUR_LIVE_KEY_ID`
3. Trigger `Deploy to Hostinger` (`deploy-hostinger.yml`) for `student` and `admin` (dry run first, then live deploy). Note `apps/landing` does not require `VITE_RAZORPAY_KEY_ID`.
4. Inside **Admin Studio -> Payments**, toggle **Backend Payments Enabled (`site_settings.payments_enabled = true`)**.
5. Perform one small ₹100 Live purchase with an internal/owner card or UPI, confirm `verify-payment` -> `grant_enrollment` -> **My Programs**, verify **Automated Reconciliation Health** stays clean, then issue a confirmed refund inside **Admin Studio -> Payments** and verify automatic access revocation.

## 8. Production Monitoring Queries & Alerts

Run these read-only checks regularly or investigate via **Admin Studio -> Payments**:

```sql
-- 1. Recent cron HTTP transport status (pg_net)
SELECT id, status_code, timed_out, error_msg, created
FROM net._http_response
ORDER BY created DESC
LIMIT 15;

-- 2. Scheduled reconciliation run history & gateway error summaries
SELECT started_at, trigger_source, status, orders_checked, orders_fulfilled,
       orders_mismatch, refunds_checked, refunds_revoked,
       disputes_api_status, api_errors_count, error_summary
FROM public.payment_reconciliation_runs
ORDER BY started_at DESC
LIMIT 20;

-- 3. Unresolved orders needing manual review (amount mismatch, stale pending, retries exhausted)
SELECT id, user_id, razorpay_order_id, amount_paise, status,
       fulfillment_status, reconciliation_status, reconciliation_attempts,
       last_reconciliation_error, next_reconciliation_at, created_at
FROM public.orders
WHERE reconciliation_status IN ('mismatch', 'failed')
   OR (status = 'created' AND created_at < NOW() - INTERVAL '15 minutes')
ORDER BY created_at DESC;

-- 4. Unresolved disputes synced from Razorpay
SELECT razorpay_dispute_id, order_id, razorpay_payment_id, amount_paise,
       status, phase, reason_code, respond_by, updated_at
FROM public.payment_disputes
WHERE status IN ('created', 'under_review')
ORDER BY respond_by ASC NULLS LAST;
```

## 9. Emergency Pause & Scheduler Rollback Procedures

- **Instant Emergency Pause (Preserves Ongoing Recovery & Refunds)**:
  Toggle **Backend Payments** off in **Admin Studio -> Payments** (sets `site_settings.payments_enabled = false`) and/or run:
  ```powershell
  supabase secrets set PAYMENTS_ENABLED=false
  ```
  - New checkout order creation (`create-order`) stops immediately.
  - Any buyer already mid-checkout on Razorpay still finishes verification via `verify-payment`, `reconcile-orders`, and the 2-minute `reconcile-scheduled-payments` job, and admin refunds continue working normally.

- **Pause Only the 2-Minute Cron Dispatcher**:
  ```sql
  SELECT cron.alter_job(
    job_id := (SELECT jobid FROM cron.job WHERE jobname = 'reconcile-razorpay-payments'),
    active := false
  );
  ```
  Admins can still click **Run Full Reconciliation** in **Admin Studio -> Payments** (`reconcile-orders`) manually while debugging. Re-enable with `active := true`.

- **Rotate Compromised `RECONCILE_CRON_SECRET`**:
  1. Generate a new 32+ byte secret and update Supabase Edge Function secret `RECONCILE_CRON_SECRET`.
  2. Update Vault in SQL Editor (`SELECT vault.update_secret((SELECT id FROM vault.secrets WHERE name = 'reconcile_cron_secret'), '<NEW_SECRET>');`).
  3. Trigger `SELECT public.invoke_scheduled_payment_reconciliation();` and verify `200 OK` in `net._http_response`.

- **Full Rollback of Frontend Payment UI**:
  Set GitHub Repository Variables `VITE_PAYMENTS_ENABLED=false` and `VITE_RAZORPAY_KEY_ID=""`, then redeploy `student` and `admin` via `deploy-hostinger.yml`.
