# ABrainoConscious — Hostinger Deployment & Launch Guide

> **Launch Target:** 6 December 2026 (First Free Challenge Launch)  
> **Hosting Architecture:** Three static Vite/React SPAs hosted on **Hostinger Web Hosting** (`abrainoconscious.com`, `app.abrainoconscious.com`, `admin.abrainoconscious.com`) + **Supabase Cloud** (`qwzmonsevvpbxvclnlhw`, Mumbai region)  
> **Deferred Modules (`false` at launch):** Email/password signup (`VITE_EMAIL_AUTH_ENABLED=false`), Paid Razorpay Checkout (`VITE_PAYMENTS_ENABLED=false`), Self-hosted VOD video service (`VITE_VIDEO_COURSES_ENABLED=false`)

---

## 1. Architecture Overview

| Application | Workspace Package | Target Production URL | Search Indexing | Feature Posture at Launch |
| :--- | :--- | :--- | :--- | :--- |
| Public Website & Legal/Support | `@abrainoconscious/landing` | `https://abrainoconscious.com` (`www` -> 301 apex) | Indexed (`/preview`, `/design-system` blocked) | Live public CMS sections, pillars, free challenge CTA, paid waitlist capture, legal & helpline pages |
| Student Portal | `@abrainoconscious/web` | `https://app.abrainoconscious.com` | Blocked (`Disallow: /`, `X-Robots-Tag: noindex, nofollow`) | Google OAuth, Onboarding, Challenge Explorer, Free Enrolment (`enroll_free`), My Programs, Live Zoom/Meet Links, Daily Tasks, Inbox (`/orders` and `/courses/.../watch` paused cleanly) |
| Management Studio | `@abrainoconscious/admin` | `https://admin.abrainoconscious.com` | Blocked (`Disallow: /`, `X-Robots-Tag: noindex, nofollow`) | Google OAuth + break-glass toggle + TOTP MFA, Overview dashboard, Programs, Live Sessions, Announcements, Students & Revocation, Attendance, Reviews, Landing Editor, Team, Audit Log (`/courses`, `/bundles`, `/payments`, `/coupons`, video tabs paused cleanly) |

---

## 2. Mandatory Pre-Launch Security Actions (Run Before Opening Public DNS)

### 2.1 Rotate Previously Exposed Credentials
Any secret key, database password, or video secret shared in earlier development logs or local untracked files **must be rotated before launch**:
1. **Supabase Cloud (`qwzmonsevvpbxvclnlhw`) -> Project Settings -> API**: Rotate the `service_role` secret key (and replace it locally inside untracked `.env.local` / `supabase/functions/.env` if running admin tools). Never put `service_role` inside any `VITE_*` variable.
2. **Supabase Cloud -> Project Settings -> Database**: Reset the database password.
3. **Edge Functions / Video Secrets (if reused later)**: Rotate `VIDEO_TOKEN_SECRET`, `VIDEO_MASTER_KEY`, and `SERVICE_ROLE_TOKEN` in Supabase Edge Function Secrets before ever turning `VITE_VIDEO_COURSES_ENABLED=true`.
4. **Retire Old Dev Projects**: Verify legacy dev projects (`pvmbqcyodkqaplivbxiq`, `tuvwzmlmykbsnvmlkydo`) stay deleted or disabled.
5. **Confirm `.env.example` & Bundles Are Clean**: Tracked `.env.example` files hold placeholders only; production JS builds generated via `pnpm release:hostinger` emit **zero** source maps (`.map`), `.env` files, `localhost:8090`, or secret keys.

---

## 3. Supabase Cloud Database & Edge Functions Preparation

> Never edit already-applied migrations (`20261031000001` through `20261128000001`). Only push forward migrations after checking remote state.

### 3.1 Verify Remote Migration History Before Pushing
```powershell
supabase link --project-ref qwzmonsevvpbxvclnlhw
supabase migration list --linked
```
Confirm `20261031000001` through `20261128000001` show on both Local and Remote, and only `20261204000001_step14_security_and_free_challenge_hardening.sql` is pending locally.

### 3.2 Rehearse Locally & Push Forward Migration (`20261204000001`)
```powershell
pnpm db:reset
pnpm db:test
pnpm db:drift
pnpm fn:test
```
Once all local checks pass cleanly, inspect planned changes and push to remote Supabase Cloud:
```powershell
pnpm exec supabase db push --dry-run
pnpm db:push
supabase migration list --linked
```

### 3.3 Deploy Hardened Edge Functions & Set Secrets
```powershell
pnpm fn:deploy
```
Verify Edge Function runtime environment variables in **Supabase Dashboard -> Edge Functions -> Secrets**:
- `ROOT_DOMAIN=abrainoconscious.com`
- Wait: verify `manage-team` CORS allows `https://admin.abrainoconscious.com` and `https://abrainoconscious.com` automatically once `ROOT_DOMAIN` is set.

### 3.4 Database Backup Before Launch
In **Supabase Dashboard -> Database -> Backups**, verify automated daily backups / Point-in-Time Recovery (Pro plan recommended for production launch) or run a pre-launch schema/data snapshot via `pg_dump` before public announcement.

---

## 4. Google Cloud Console (Production OAuth Setup)

Before non-team students can sign in with Google, Google OAuth must be promoted out of **Testing** mode:
1. Open **Google Cloud Console -> APIs & Services -> OAuth consent screen**:
   - Application Name: **ABrainoConscious**
   - Support Email & Developer Contact Email: official brand email
   - Authorized Domain: **`abrainoconscious.com`**
   - Application Home Page: `https://abrainoconscious.com`
   - Privacy Policy Link: `https://abrainoconscious.com/privacy` *(must return HTTP 200 live before submitting/publishing!)*
   - Terms of Service Link: `https://abrainoconscious.com/terms`
   - Switch Publishing Status from **Testing** to **In Production** (note external Google verification can take 1–5 days if sensitive scopes are requested; keeping only non-sensitive `email`, `profile`, `openid` scopes keeps verification lightweight).
2. Open **APIs & Services -> Credentials -> OAuth 2.0 Client IDs**:
   - **Authorized JavaScript origins**:
     - `https://abrainoconscious.com`
     - `https://app.abrainoconscious.com`
     - `https://admin.abrainoconscious.com`
   - **Authorized redirect URIs**:
     - `https://qwzmonsevvpbxvclnlhw.supabase.co/auth/v1/callback`
     *(Do not add hostinger app URLs directly unless Supabase Custom Auth Domain is configured — Supabase handles the `/auth/v1/callback` hop and then redirects to your app's `/auth/callback`.)*

---

## 5. Supabase Authentication URL & Provider Settings

In **Supabase Dashboard (`qwzmonsevvpbxvclnlhw`) -> Authentication -> URL Configuration**:
- **Site URL**: `https://app.abrainoconscious.com`
- **Additional Redirect URLs**:
  - `https://app.abrainoconscious.com/**`
  - `https://admin.abrainoconscious.com/**`
  - `https://abrainoconscious.com/**`

In **Authentication -> Providers -> Google**:
- Toggle **Enabled** ON and paste your production **Client ID** and **Client Secret**.

*(Wait to keep **Email provider signup / confirmation emails** disabled or student `VITE_EMAIL_AUTH_ENABLED=false` until Resend custom SMTP is connected and tested, because Supabase's default built-in mailer only sends to project team members and is severely rate-limited.)*

---

## 6. Hostinger Domains, Subdomains & DNS Configuration

### 6.1 Create Sites / Subdomains in Hostinger hPanel
Create separate document roots in Hostinger for cleanly isolated `.htaccess` rules:
1. Main domain **`abrainoconscious.com`** -> `domains/abrainoconscious.com/public_html`
2. Subdomain **`app.abrainoconscious.com`** -> dedicated directory (or inside `domains/abrainoconscious.com/public_html/app` if Hostinger forces nested folders — see note below!)
3. Subdomain **`admin.abrainoconscious.com`** -> dedicated directory

> **Nested Folder Warning:** If Hostinger creates subdomains inside `public_html/app` and `public_html/admin`, uncomment `# RewriteRule ^(app|admin)(/|$) - [L]` inside `apps/landing/public/.htaccess` before building so root rewrite rules never intercept subdomain folders.

### 6.2 DNS Records (Hostinger DNS Zone Editor or Registrar DNS)
In DNS settings for `abrainoconscious.com`, confirm:
- `A` record `@` -> Hostinger web server IPv4 shown in your Hosting Plan Details
- `CNAME` record `www` -> `abrainoconscious.com` (or `A` record `@` + `www` pointing to the same IP so `.htaccess` redirects `https://www.abrainoconscious.com/*` -> `https://abrainoconscious.com/*` cleanly)
- `A` (or `CNAME`) record `app` -> Hostinger web server IPv4 / `abrainoconscious.com`
- `A` (or `CNAME`) record `admin` -> Hostinger web server IPv4 / `abrainoconscious.com`

Enable **Force HTTPS / Free SSL (AutoSSL / Let's Encrypt)** in Hostinger SSL settings for **all four names**: `abrainoconscious.com`, `www.abrainoconscious.com`, `app.abrainoconscious.com`, and `admin.abrainoconscious.com`.

---

## 7. Build & Package Hostinger Release Archives Locally

Verify your local untracked `apps/landing/.env`, `apps/web/.env`, and `apps/admin/.env` contain the remote `qwzmonsevvpbxvclnlhw` URL, public publishable key (`sb_publishable_*`), `VITE_ROOT_DOMAIN=abrainoconscious.com`, empty `VITE_VIDEO_DOMAIN=`, and all three launch flags set to `false`:
- `VITE_EMAIL_AUTH_ENABLED=false`
- `VITE_PAYMENTS_ENABLED=false`
- `VITE_VIDEO_COURSES_ENABLED=false`

Then run:
```powershell
pnpm release:hostinger
```

This script:
1. Validates environment variables and switch states for all 3 apps (aborts immediately on `localhost`, `127.0.0.1`, placeholders, typos, retired refs, or leaked server secrets).
2. Runs `check:domain`, `db:drift`, `typecheck`, `test`, and `lint`.
3. Builds `landing`, `web`, and `admin` in strict `--mode production` with `sourcemap: false`.
4. Scans all built JS/HTML/CSS assets for forbidden local endpoints or secrets.
5. Writes clean root-level ZIP archives to `release/hostinger/` (`release/` is gitignored and never committed):
   - `release/hostinger/landing.zip` (plus versioned `abrainoconscious-landing-<sha>.zip`) -> upload to **`abrainoconscious.com`**
   - `release/hostinger/student.zip` (plus versioned `abrainoconscious-student-<sha>.zip`) -> upload to **`app.abrainoconscious.com`**
   - `release/hostinger/admin.zip` (plus versioned `abrainoconscious-admin-<sha>.zip`) -> upload to **`admin.abrainoconscious.com`**
   - `release/hostinger/checksums.sha256` & `release/hostinger/release-manifest.json`

> **CI/CD Automation Guide:** See [docs/CICD.md](file:///d:/codebase/naman-app/docs/CICD.md) for the GitHub Actions CI & Hostinger SSH/rsync deployment workflow (`CI` and `Deploy to Hostinger`), dry-run checklist, off-webroot backups, and rollback automation. For initial manual fallback uploads, the steps below remain valid:

---

## 8. Uploading ZIPs cleanly to Hostinger (Manual Fallback)

For **each** of the three sites (`landing`, `student`, `admin`):
1. Open Hostinger **File Manager** for that site's document root (`public_html/`).
2. Turn **ON** **"Show Hidden Files (dotfiles)"** inside File Manager settings so `.htaccess` is visible.
3. Back up or remove any default Hostinger `default.php` / `index.html` placeholder file inside that folder.
4. Upload the matching `.zip` (`landing.zip`, `student.zip`, or `admin.zip`).
5. **Extract directly into that root folder** (`public_html/`), **NOT** into a nested `dist/` or `landing/` folder!
   - Confirm right inside `public_html/` you immediately see:
     - `.htaccess`
     - `index.html`
     - `robots.txt`
     - `site.webmanifest`
     - `assets/` folder & `img/` folder
6. Delete the uploaded `.zip` file from `public_html/` once extraction finishes so visitors cannot download the archive.

---

## 9. Post-Upload Content, Admin MFA & Live Smoke Verification

### 9.1 Admin First Login & MFA Setup
1. Ensure Naman's production email is promoted in Supabase `profiles` (`role = 'admin'`) — never expose a public admin signup route.
2. Open `https://admin.abrainoconscious.com/login` and sign in via **Continue with Google**.
3. Open **Settings -> Security & Auth** and enroll **TOTP 2FA** (Authenticator App) on every `admin` account.
4. Open **Landing Editor -> Legal & Helplines** and review/update draft Privacy Policy, Terms of Service, Refund Policy, and Crisis Support numbers (`Tele-MANAS 14416 / 1800-891-4416`, `KIRAN 1800-599-0019`, `Vandrevala`), then click **Publish Changes**.
5. Create/verify the **First Free Launch Challenge** (`price_paise = 0`, `status = 'published'`, `max_seats` capped appropriately, start/end/deadline dates set in IST, Zoom/Google Meet session links added in **Live Sessions**).

### 9.2 Automated Live Production Smoke Check
Once DNS + SSL + uploads are complete, run the non-destructive smoke verifier against your real live URLs:
```powershell
pnpm smoke:prod -- --landing https://abrainoconscious.com --app https://app.abrainoconscious.com --admin https://admin.abrainoconscious.com
```
*(Because Hostinger uses LiteSpeed / shared Apache edge proxies alongside `.htaccess`, verify in real life right after uploading: `https://www.abrainoconscious.com` redirects cleanly with 301 -> `https://abrainoconscious.com`, visiting `/privacy` directly returns 200, visiting `/assets/nonexistent.js` returns 404, visiting `/.env` and `/.htaccess` returns 403/404, and non-team personal Gmail login completes Google OAuth -> Onboarding -> Free Enrolment -> Live Session Join.)*

---

## 10. Rollback & Future Module Enablement

- **Instant Frontend Rollback:** Keep the previous `abrainoconscious-*-<sha>.zip` from `release/hostinger/` and extract it over `public_html/` to revert cleanly in under 2 minutes (`index.html` uses `no-cache, no-store` so browsers immediately load the reverted hashed bundle).
- **Emergency Maintenance Switch:** Toggle **Maintenance Mode** inside Admin **Settings -> Site & Maintenance** to show students a calm notice while fixing issues.
- **Re-Enabling Deferred Features Later:**
  1. **Email Auth (`VITE_EMAIL_AUTH_ENABLED=true`)**: Configure Resend custom SMTP in Supabase Authentication -> SMTP Settings, test real delivery to external Gmail/Outlook inboxes, set `VITE_EMAIL_AUTH_ENABLED=true`, rebuild via `pnpm release:hostinger` (updating env guard option), and re-upload `landing.zip`, `student.zip`, `admin.zip`.
  2. **Razorpay Paid Checkout (`VITE_PAYMENTS_ENABLED=true`)**: Complete KYC, add live keys to Supabase secrets & `VITE_RAZORPAY_KEY_ID`, deploy order/webhook Edge Functions, set `VITE_PAYMENTS_ENABLED=true`, rebuild and re-upload.
  3. **Self-Hosted Video Courses (`VITE_VIDEO_COURSES_ENABLED=true`)**: Deploy `services/video` on a Linux VPS (`video.abrainoconscious.com` via Caddy + Redis + FFmpeg), run `services/video` integration tests against FFmpeg, set `VITE_VIDEO_DOMAIN=video.abrainoconscious.com` + `VITE_VIDEO_COURSES_ENABLED=true`, rebuild and re-upload.
