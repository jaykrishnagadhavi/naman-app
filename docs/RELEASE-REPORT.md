# Step 14 — Production Readiness & Hostinger Release Report

**Generated:** 2026-12-04T19:28:00Z  
**Platform:** ABrainoConscious (`abrainoconscious.com`, `app.abrainoconscious.com`, `admin.abrainoconscious.com`)  
**Backend:** Supabase Cloud project `qwzmonsevvpbxvclnlhw`  
**Target Public Launch:** First Free Challenge — 6 December 2026  

---

## 1. Executive Decision: **CONDITIONAL GO**

The platform software, database schema, security controls, production static bundles, Hostinger Apache `.htaccess` configuration, and release archives (`landing.zip`, `student.zip`, `admin.zip`) **pass local production verification with zero P0 software blockers**.

Launch becomes **FULL GO** only after completing the remaining **P0 operational/manual actions** in Section 3 (secret rotation, remote forward migration push, Edge Function deployment, Google OAuth Production switch, Supabase redirect setup, Hostinger ZIP upload/SSL/DNS, admin TOTP 2FA enrollment, and legal/challenge publishing) and verifying live Hostinger edge behavior with `pnpm smoke:prod`.

---

## 2. Launch Scope & Feature Switch Posture

All non-ready subsystems remain preserved in source code and disabled at build time without exposing mock or localhost endpoints:

| Switch / Flag | Production Value | Runtime Behavior Verified |
| :--- | :---: | :--- |
| `VITE_EMAIL_AUTH_ENABLED` | `false` | Student login/signup uses **Google OAuth only**; `/forgot-password`, `/reset-password`, `/verify-email` redirect cleanly; Admin shows Google primary with break-glass toggle. (`apps/web/.env.test` & `apps/admin/.env.test` keep `true` for headless E2E.) |
| `VITE_PAYMENTS_ENABLED` | `false` | Paid checkout/Razorpay/coupons/orders paused; Student `/orders` shows paused screen; dropdown hides `Orders & Receipts`; Admin sidebar hides `Payments`/`Coupons`; paid cohort pages keep priority **"Notify Me"** waitlist capture active. |
| `VITE_VIDEO_COURSES_ENABLED` | `false` | Recorded video courses/uploads/devices/protection paused (`VITE_VIDEO_DOMAIN=` blank); Student `/courses/:slug/watch/:id` shows paused notice; Home hides `Continue Watching`; Profile hides device manager; Admin hides `Courses`, `Bundles`, `Registered Video Devices`, `Video Server & Storage`, and `Playback Protection`. |

---

## 3. Blocker Breakdown & Priority Action Matrix

### P0 — Blocking Before Opening Public Traffic (Owner / Ops Manual Actions)
1. **Rotate Previously Exposed Credentials:** Generate fresh keys/passwords for remote `SUPABASE_SERVICE_ROLE_KEY`, remote Postgres password, `VIDEO_TOKEN_SECRET`, `VIDEO_MASTER_KEY`, and `SERVICE_ROLE_TOKEN`, and confirm retired dev projects (`pvmbqcyodkqaplivbxiq`, `tuvwzmlmykbsnvmlkydo`) are deleted/disabled. *(Tracked `.env.example` files and `e2e/student-step8-qa.spec.ts` were cleaned to placeholders/env lookups.)*
2. **Apply Pending Forward Migration Remotely:** Run `supabase migration list --linked`, `pnpm exec supabase db push --dry-run`, and `pnpm db:push` to apply `20261204000001_step14_security_and_free_challenge_hardening.sql` (migrations `20261031000001`–`20261128000001` are already applied remotely).
3. **Deploy Hardened Edge Functions & Secrets:** Run `pnpm fn:deploy` and verify `ROOT_DOMAIN=abrainoconscious.com` in Supabase Edge Function Secrets (`manage-team` CORS now rejects suffix-spoofed hosts and `*` wildcards).
4. **Verify Supabase Automated Backups / PITR:** Confirm automated daily backups / PITR in Supabase Cloud before announcing launch.
5. **Configure Hostinger DNS, SSL & Document Roots:** Point `abrainoconscious.com`, `www`, `app`, and `admin` DNS to Hostinger and enable AutoSSL/HTTPS across all four hostnames.
6. **Upload & Extract Hostinger ZIPs at Document Root:** Extract `release/hostinger/landing.zip` -> `abrainoconscious.com`, `student.zip` -> `app.abrainoconscious.com`, and `admin.zip` -> `admin.abrainoconscious.com` (verify `.htaccess` with Show Hidden Files ON and delete uploaded `.zip` files).
7. **Google OAuth Production & Supabase URL Config:** Publish Privacy Policy & Terms over HTTPS, switch Google Cloud OAuth Consent Screen from **Testing** to **In Production**, configure JS origins (`https://abrainoconscious.com`, `https://app.abrainoconscious.com`, `https://admin.abrainoconscious.com`) and redirect URI (`https://qwzmonsevvpbxvclnlhw.supabase.co/auth/v1/callback`), set Supabase Site URL (`https://app.abrainoconscious.com`) and wildcard redirect URLs.
8. **Admin MFA, Legal Finalization & First Free Challenge Publish:** Enable TOTP 2FA on admin accounts; have Naman & legal counsel replace `[DRAFT...]` text on `/privacy`, `/terms`, `/refund-policy` and verify Crisis Helplines (`/support`: Tele-MANAS `14416 / 1800-891-4416`, KIRAN `1800-599-0019`, Vandrevala); publish the first free (`price_paise = 0`) challenge with live session links and daily tasks.

### P1 — Blocking Immediately Post-Upload (Live Hostinger Verification)
1. **Run `pnpm smoke:prod` against Hostinger URLs** (`--landing https://abrainoconscious.com --app https://app.abrainoconscious.com --admin https://admin.abrainoconscious.com`) to verify Hostinger LiteSpeed/Apache proxy handling of `.htaccess` (`www` -> apex 301 redirect, `/preview` `X-Robots-Tag`, missing-asset `404`, `.env`/`.htaccess` `403/404`, CSP, and zero console errors).
2. **Real Non-Team Personal Gmail Walkthrough:** Sign in end-to-end with an external Gmail account (Google OAuth -> Onboarding -> Free Enrolment -> My Programs -> Live Link -> Inbox -> Revoke check).

### P2 — Intentionally Deferred Post-Launch Modules
- **Custom SMTP (`VITE_EMAIL_AUTH_ENABLED=true`):** Resend domain DNS verification + Supabase custom SMTP before enabling email signup/magic links.
- **Paid Checkout (`VITE_PAYMENTS_ENABLED=true`):** Razorpay KYC + live secrets + order/webhook deployment.
- **Self-Hosted Encrypted Video (`VITE_VIDEO_COURSES_ENABLED=true`):** Dedicated Linux VPS with Docker, Caddy, Redis, and FFmpeg (`services/video` Windows host lacks FFmpeg; `integration.test.ts` Test 7 failed as expected on Windows host).

### P3 — Non-Blocking Future Optimizations
- **Student Web Bundle Splitting:** `apps/web` currently ships a single `2,025.69 KiB` (`596.05 KiB` gzipped) JS bundle (`index-St7y_boI.js`), yielding **61** Mobile Performance (`13.4 s` simulated 4G LCP) and **88** Desktop Performance in Lighthouse. Splitting heavy chunks (`CourseWatchPage`, `hls.js`, editor libraries) via dynamic `import()` / `manualChunks` after launch will lift mobile score cleanly without risking pre-launch regressions.
- **Legacy Step 4/5 E2E Spec Selectors:** Older specs `e2e/explore.spec.ts` (Tests 1–2 expecting pre-Step-4 text `"Explore Programs"`), `e2e/admin-programs.spec.ts` (Tests 1–2 expecting `"Platform Overview"` / invalid comma selector), and `e2e/admin-sessions-announcements.spec.ts` (Test 1 expecting `"Platform Overview"`) have stale Step 4/5 assertions; they do not indicate broken functionality (`dialogs-qa`, `auth`, `step13-landing`, and `step14-production-readiness` cover current UI paths).

---

## 4. Security & Concurrency Hardening Delivered

### 4.1 Database Hardening (`supabase/migrations/20261204000001_step14_security_and_free_challenge_hardening.sql`)
- **`has_active_enrollment` & `protect_profile_fields`:** Blocked users (`profiles.is_blocked = true`) lose active enrollment access immediately; non-admins cannot tamper with `blocked_*` columns; trigger falls back safely on empty JWT email claims.
- **`enroll_free` Atomic & Integrity Rewrite:** Sets `app.trusted_enrollment` transaction-local config, acquires `FOR UPDATE` row lock on `programs` to prevent seat oversell under concurrency, requires `status IN ('published', 'live')`, `price_paise = 0`, valid enrollment deadline, non-blocked profile, blocks re-enrolling `revoked`/`refunded` records, supports idempotent re-calls, deduplicates welcome notifications, and keeps explicit `anon` execute grant so existing caller checks receive proper `Authentication required` error.
- **Orders / Grants / Certificates / Reviews / Announcements / Tasks:** Dropped `orders_insert_own`; restricted `grant_enrollment` to `service_role`/admin; dropped legacy `announcements_select_published` draft leak & enabled `pg_cron` execution in `fan_out_scheduled_announcements`; set `reviews` default `'pending'` + `protect_review_moderation` trigger + aligned `admin_moderate_review`; restricted `certificates` reads to owner/staff while exposing minimal `verify_certificate(p_certificate_number)`; gated `complete_task` & `task_completions` RLS behind active enrollment; guarded `storage.objects` UUID folder cast in `attachments_authorized_read` against malformed paths (`22P02`); gated `get_program_enrolled` to active enrolled users and enriched `get_my_programs` SQL challenge progress metrics.

### 4.2 Edge Function & Frontend Hardening
- **`supabase/functions/_shared/team-cors.ts` & `manage-team/index.ts`:** Replaced suffix-spoofable `.endsWith` + `*` wildcard CORS fallback with strict host allow-list + normalized `ROOT_DOMAIN || VITE_ROOT_DOMAIN`, added `listAllAuthUsers` pagination, checked `profiles` mutation errors, added bounded rate-limit pruning, and sanitized 500 error responses.
- **Strict Build & Runtime Client Guards (`packages/shared`, `apps/*/vite.config.ts`):** Built `assertProductionClientEnv` directly into all 3 Vite configs (`--mode production`), stripped non-prod fallback endpoints (`placeholder.supabase.co`, `127.0.0.1:54321`, `localhost:8090`) via compile-time dead-code elimination, disabled source maps (`sourcemap: false`), removed permissive inline CSP `<meta>` from `apps/admin/index.html`, wrapped HTML/href renders in `sanitizeRichText`/`sanitizeHref`, and fixed onboarding wait (`RouteGuards.tsx`, `LoginPage.tsx`) + toast timeout cancellation (`AdminLandingEditorPage.tsx`).

---

## 5. Verification Matrix (Executed After Final Code Edits)

| Check / Suite | Command | Scope & Exact Result | Verdict |
| :--- | :--- | :--- | :---: |
| **Fresh DB Migration & Seed** | `pnpm db:reset` | 31 migrations applied (`20261031000001`–`20261204000001`) + seed data | **PASS** |
| **pgTAP Database Suite** | `pnpm db:test` | **12 files, 228 / 228 tests passed** (includes 19-test Step 14 suite) | **PASS** |
| **Edge Functions (Deno)** | `pnpm fn:test` | **44 / 44 passed** (`38` video-tokens + `6` manage-team including CORS security) | **PASS** |
| **Schema Drift & Audit** | `pnpm db:drift` | All column, nullability, RPC, and `log_admin_audit` checks passed | **PASS** |
| **Security & RLS Attack Probe** | `node scripts/verify-security.cjs --local` | **8 / 8 passed** (anon & non-enrolled isolation) | **PASS** |
| **Seat-Cap Concurrency & Attack Matrix** | `node scripts/step14-verify-db-security-and-concurrency.mjs` | **11 / 11 passed** (8 concurrent `enroll_free` vs `max_seats = 2`: strictly `2` enrolled, `6` rejected `'Cohort is full. No seats remaining'`, DB count `= 2`) | **PASS** |
| **Full Typecheck, Unit Tests, Lint & Build** | `pnpm release:hostinger` | `check:domain` PASS; `db:drift` PASS; 6/6 workspace `tsc --noEmit` PASS; Vitest **16 files, 182 / 182 tests PASS**; `eslint` PASS; 3 Vite `--mode production` builds + hygiene scans PASS | **PASS** |
| **Hostinger Apache 2.4 Container Smoke** | `verify-apache-docker.mjs` (`smoke:prod`) | **87 / 87 passed** across `landing`, `web`, `admin` (`httpd:2.4-alpine` w/ `AllowOverride All`, rewrite, headers, expires + Chromium console/CSP check) | **PASS** |
| **ZIP Archive Extraction (`Linux` + `.NET`)** | `alpine:3.20 unzip -tq` + `ZipFile` | Root `.htaccess`, `index.html`, `robots.txt`, `sitemap.xml` verified in all 3 archives (`0` CRC errors) | **PASS** |
| **Core Browser E2E Suites** | `pnpm exec playwright test e2e/step14-production-readiness.spec.ts e2e/step13-landing.spec.ts e2e/auth.spec.ts e2e/dialogs-qa.spec.ts` | **24 / 24 passed** (`step14`: 3/3, `step13`: 7/7, `auth`: 6/6, `dialogs-qa`: 8/8) | **PASS** |
| **Legacy Step 4/5 E2E Subset** | `playwright test e2e/admin-programs.spec.ts e2e/admin-sessions-announcements.spec.ts e2e/explore.spec.ts` | Partial pass with expected stale Step 4/5 selectors (`explore`: 1/3, `admin-programs`: 4/6, `admin-sessions-announcements`: 5/6) | **WARN (Stale Tests)** |
| **Video Stack Tests** | `pnpm video:test` | **60 / 61 passed** (`integration.test.ts:241` failed cleanly due to missing Windows host FFmpeg; Caddy `:8090` tests skipped cleanly) | **DEFERRED** |
| **Lighthouse (Landing — Apache)** | `run-lighthouse.mjs` | **Mobile:** Perf **91**, A11y **100**, BP **100**, SEO **100** (`LCP 2.7 s`, `CLS 0`) • **Desktop:** Perf **99**, A11y **100**, BP **100**, SEO **100** (`LCP 0.7 s`, `CLS 0.016`) | **PASS** |
| **Lighthouse (Student Web — Apache)** | `run-lighthouse.mjs` | **Mobile:** Perf **61**, A11y **93**, BP **100**, SEO **66** (`noindex` intentional; `LCP 13.4 s` single chunk) • **Desktop:** Perf **88**, A11y **93**, BP **100**, SEO **66** (`LCP 2.4 s`, `CLS 0.007`) | **PASS (Perf P3 note)** |

---

## 6. Generated Hostinger Artifacts (`release/hostinger/`)

All release artifacts are excluded from Git (`.gitignore` `release/`) and verified via SHA-256 (`release/hostinger/checksums.sha256` & `release/hostinger/release-manifest.json`):

| Archive | Target Domain | File Count | Size | SHA-256 |
| :--- | :--- | :---: | :---: | :--- |
| `landing.zip` *(also `abrainoconscious-landing-5349492.zip`)* | `https://abrainoconscious.com` | 33 | `1,051,008` B (`1.002 MB`) | `c97a88ea4ae484772ad87d082a6c183f27428b182400e877c360f90047bcafb3` |
| `student.zip` *(also `abrainoconscious-student-5349492.zip`)* | `https://app.abrainoconscious.com` | 22 | `1,327,616` B (`1.266 MB`) | `4b39ed4fea6a039f88993844ae23ab90ebbb03fbaf81a6cab7015e8aa70e9879` |
| `admin.zip` *(also `abrainoconscious-admin-5349492.zip`)* | `https://admin.abrainoconscious.com` | 22 | `1,472,677` B (`1.404 MB`) | `d08db5631ff91627acb3fad211c93ee5746f84c8b874c8403837f68ccee192f3` |

*(Apache container smoke verification confirms rule correctness on standard Apache 2.4; live Hostinger shared/LiteSpeed proxy behavior must be verified post-upload using `pnpm smoke:prod`.)*
