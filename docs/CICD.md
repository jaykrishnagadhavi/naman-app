# ABrainoConscious — GitHub Actions CI/CD & Hostinger Deployment Guide

> **Repository:** `https://github.com/jaykrishnagadhavi/naman-app` (private monorepo, `main` branch)  
> **Hosting:** Hostinger Business Web Hosting (`u119631504` on `91.108.107.156`, SSH port `65002`)  
> **Backend:** Supabase Cloud (`qwzmonsevvpbxvclnlhw`, Mumbai region — migrations & Edge Functions remain manually gated)  
> **Rollout Posture:** Initial Hostinger deployments run strictly via manual `workflow_dispatch` with `dry_run: true` by default before enabling push-to-`main` auto-deploy.

---

## 1. Architecture Overview

```mermaid
flowchart LR
  Push["Push / PR to main"] --> CI["Workflow: CI (.github/workflows/ci.yml)"]
  Dispatch["Manual Dispatch on main (target + dry_run)"] --> DeployWF["Workflow: Deploy to Hostinger (.github/workflows/deploy-hostinger.yml)"]

  subgraph CI["Continuous Integration"]
    Q["static-and-unit-checks (lint, typecheck, Vitest, Deno fn, auth E2E)"]
    DB["supabase-and-video-integration (1 local Supabase -> pgTAP, verify-security, Caddy/TUS Compose -> video:test)"]
    PB["production-build (pnpm release:hostinger --skip-tests -> release ZIP artifacts)"]
    Q & DB --> PB
  end

  subgraph DeployWF["Verified Hostinger Deployment"]
    B["build-and-verify (checks + shared local Supabase/Caddy video tests -> scoped VITE_* release build)"]
    D["deploy (SSH preflight -> dry-run OR off-webroot backup + 2-phase atomic deploy -> smoke:prod -> rollback on error)"]
    B --> D
  end
```

### Target Applications & Verified Paths

| Target Name | Workspace Package | Built Output Dir | ZIP Archive | Live URL (Current Rollout) | Verified Hostinger Destination |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `landing` | `@abrainoconscious/landing` | `apps/landing/dist` | `release/hostinger/landing.zip` | `https://winged-blue-lion-59.hostingersite.com` | `~/domains/winged-blue-lion-59.hostingersite.com/public_html/` |
| `student` | `@abrainoconscious/web` | `apps/web/dist` | `release/hostinger/student.zip` | `https://app.abrainoconscious.com` | `~/domains/app.abrainoconscious.com/public_html/` |
| `admin` | `@abrainoconscious/admin` | `apps/admin/dist` | `release/hostinger/admin.zip` | `https://admin.abrainoconscious.com` | `~/domains/admin.abrainoconscious.com/public_html/` |

> **Important Safeguards:**
> - **Landing uses the temporary Hostinger domain** (`winged-blue-lion-59.hostingersite.com`). Do **not** deploy to `abrainoconscious.com` until the root domain is connected and verified on Hostinger.
> - **Unrelated WordPress site:** `~/domains/lightpink-capybara-371501.hostingersite.com` lives on the same hosting account and is **explicitly blocked** in [scripts/ci/hostinger-deploy.sh](file:///d:/codebase/naman-app/scripts/ci/hostinger-deploy.sh).

---

## 2. Workflows, Names & Triggers

1. **`CI`** ([.github/workflows/ci.yml](file:///d:/codebase/naman-app/.github/workflows/ci.yml))
   - **Triggers:** `push` (`main`), `pull_request` (`main`), `workflow_dispatch`.
   - **Permissions:** `contents: read` (minimal least-privilege token).
   - **Jobs:**
     - `static-and-unit-checks`: Fast stateless runner (no Docker boot): `bash -n` on [hostinger-deploy.sh](file:///d:/codebase/naman-app/scripts/ci/hostinger-deploy.sh) and [local-infra.sh](file:///d:/codebase/naman-app/scripts/ci/local-infra.sh), `pnpm lint` (`eslint .`, `check:domain`, `check:schema-drift`), `pnpm db:drift`, `pnpm typecheck`, `pnpm test` (`vitest run`), Deno + `pnpm fn:test`, Playwright Chromium auth lifecycle & audit regression (`e2e/auth-lifecycle.spec.ts`, `e2e/audit-regression.spec.ts`), and payment/course-authorization E2E (`e2e/payments-and-authorization.spec.ts` with `VITE_PAYMENTS_ENABLED=true` against isolated mocked Razorpay & Supabase).
     - `supabase-and-video-integration`: Single shared Docker/Supabase runner avoiding duplicate `supabase start` cost. Installs `supabase/setup-cli`, runs `bash scripts/ci/local-infra.sh start-supabase` (Docker/CLI check, `supabase start`, loopback-only `supabase status -o json` + `/auth/v1/health` + `/rest/v1/videos` readiness), executes `pnpm db:test` (pgTAP) and `node scripts/verify-security.cjs --local`, installs `ffmpeg`, starts the Compose stack (`caddy`, `tusd`, `video-api`, `worker`, `redis`) wired strictly to local Supabase via [docker-compose.ci.yml](file:///d:/codebase/naman-app/services/video/docker-compose.ci.yml) (`http://host.docker.internal:54321` + masked local demo `SERVICE_ROLE_KEY`), runs all `pnpm video:test` suites with `REQUIRE_CADDY_INTEGRATION=true`, captures safe non-secret diagnostics (`diagnose`) on failure, and always cleans up (`stop`) via `if: always()`.
     - `production-build`: Runs after both `static-and-unit-checks` and `supabase-and-video-integration` pass. Validates required `vars.VITE_*` config, runs `pnpm release:hostinger -- --skip-tests` (respecting workspace build order via `vite build --mode production`), and uploads `release/hostinger/` ZIP archives + manifest/checksums for 7 days. **Zero SSH secrets exist in `ci.yml`, and production `VITE_*` variables never leak into test jobs.**

2. **`Deploy to Hostinger`** ([.github/workflows/deploy-hostinger.yml](file:///d:/codebase/naman-app/.github/workflows/deploy-hostinger.yml))
   - **Triggers:** `workflow_dispatch` only (`main` branch strictly enforced):
     - `target` (`landing` | `student` | `admin`, default: `landing`)
     - `dry_run` (`boolean`, default: `true`)
   - **Concurrency:** `group: hostinger-deploy-lock`, `cancel-in-progress: false` (prevents simultaneous deploys from mutating the same Hostinger account and never aborts an active cutover mid-rename).
   - **Permissions:** `contents: read`.
   - **Jobs:**
     - `build-and-verify` *(no SSH secrets)*: Enforces `refs/heads/main`, validates required `vars.VITE_*` in a scoped validation step, runs stateless checks (`bash -n`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, Deno `pnpm fn:test`, Playwright `e2e/auth-lifecycle.spec.ts` with local `.env.test` config), then initializes one shared local Supabase + Caddy/TUS Compose stack via [local-infra.sh](file:///d:/codebase/naman-app/scripts/ci/local-infra.sh), runs `pnpm db:test`, `node scripts/verify-security.cjs --local`, and `pnpm video:test`, captures `diagnose` on failure, always tears down local infra (`if: always()`), and only injects `vars.VITE_*` on the subsequent `pnpm release:hostinger -- --skip-tests` build step. Isolates **only** the selected target's verified `dist/` (incl. `.htaccess` and `version.json`) plus its ZIP, checksum, and manifest, and uploads with `include-hidden-files: true` (`retention-days: 14`).
     - `deploy` *(SSH secrets injected strictly here)*: Downloads the verified artifact and drives [scripts/ci/hostinger-deploy.sh](file:///d:/codebase/naman-app/scripts/ci/hostinger-deploy.sh).

All third-party GitHub Actions in both workflows are pinned to verified commit SHAs, and runtime toolchains are pinned to tested versions (avoiding unauthenticated `releases/latest` GitHub API rate limits and floating Docker `:latest` pulls):

- **Supabase CLI:** `2.122.0` (`supabase/setup-cli` `version: '2.122.0'`, matching local dev and `pnpm-lock.yaml`; bypasses `api.github.com/repos/supabase/cli/releases/latest` and downloads the direct `v2.122.0` release archive onto `$GITHUB_PATH`)
- **pnpm:** `12.16.1` (matching `services/video/Dockerfile` and local dev, cached via `actions/setup-node` `cache: 'pnpm'`)
- **Node.js:** `22` (GitHub Actions runner pre-cached Node 22 LTS)
- **Deno:** `2.9.8` (with `cache: true` keyed on `supabase/functions/deno.lock`)
- **Playwright Chromium:** `@playwright/test` `^1.64.1` (locked in `pnpm-lock.yaml`, browser cache `~/.cache/ms-playwright` cached via `actions/cache@v4.3.0`)
- **Docker Compose images ([docker-compose.yml](file:///d:/codebase/naman-app/services/video/docker-compose.yml)):** `caddy:2.11-alpine`, `tusproject/tusd:v2.10.1`, `redis:7.4.12-alpine`

---

## 3. Required GitHub Variables & Secrets

### 3.1 Repository Variables (`Settings -> Secrets and variables -> Actions -> Variables`)
Injected only into build jobs (`VITE_*` variables are public client configuration embedded by Vite):

| Variable Name | Required Value at Launch | Notes |
| :--- | :--- | :--- |
| `VITE_SUPABASE_URL` | `https://qwzmonsevvpbxvclnlhw.supabase.co` | Verified Supabase Cloud API endpoint |
| `VITE_SUPABASE_ANON_KEY` | Public `sb_publishable_*` key | Public client publishable key (enforced by Postgres RLS; **never** put `service_role` here) |
| `VITE_ROOT_DOMAIN` | `abrainoconscious.com` | Bare root domain (`https://` and `www` omitted) |
| `VITE_EMAIL_AUTH_ENABLED` | `false` (flip to `true` after DB/Edge deploy) | Feature flag exposing student email signup/login and admin password/magic-link forms; set to `true` once [EMAIL-SETUP.md](file:///d:/codebase/naman-app/docs/EMAIL-SETUP.md) cutover is approved |
| `VITE_PAYMENTS_ENABLED` | `false` (enable only after live go-live) | Keeps paid Razorpay checkout paused until live keys + webhook are verified |
| `VITE_VIDEO_COURSES_ENABLED` | `false` | Keeps self-hosted video courses paused |
| `VITE_RAZORPAY_KEY_ID` | Blank (`""`) while paused; `rzp_live_*` when `VITE_PAYMENTS_ENABLED=true` | Passed via `${{ vars.VITE_RAZORPAY_KEY_ID \|\| '' }}`; `rzp_test_*` and secrets are rejected by build & dist scanners |
| `VITE_TURNSTILE_SITE_KEY` | *(Optional)* | Optional Cloudflare Turnstile public site key passed automatically to CI/Deploy builds if set |

Configured explicitly in workflow `env:` while paused:
- `VITE_VIDEO_DOMAIN=""`
- `VITE_TURNSTILE_SITE_KEY=${{ vars.VITE_TURNSTILE_SITE_KEY }}` (blank if unconfigured)

Do **not** commit `.env`, `.env.local`, or `.env.production` files. Only `.env.example` placeholder templates and `.env.test` local-emulator configs remain tracked; TypeScript incremental build caches (`*.tsbuildinfo`) are also excluded from Git tracking via `.gitignore`.

### 3.2 Repository Secrets (`Settings -> Secrets and variables -> Actions -> Secrets`)
Injected **strictly** into the Hostinger `deploy` job (never exposed to build/test jobs or `VITE_*`):

| Secret Name | Purpose |
| :--- | :--- |
| `HOSTINGER_SSH_HOST` | Hostinger SSH host (`91.108.107.156`) |
| `HOSTINGER_SSH_PORT` | Hostinger SSH port (`65002`) |
| `HOSTINGER_SSH_USER` | Hostinger SSH username (`u119631504`) |
| `HOSTINGER_SSH_PRIVATE_KEY` | Dedicated GitHub Actions SSH private key (OpenSSH format; public key added to Hostinger `~/.ssh/authorized_keys`) |
| `HOSTINGER_SSH_KNOWN_HOSTS` | Verified SSH host public key lines from `ssh-keyscan -p 65002 91.108.107.156` reviewed offline before storing in GitHub Secrets |

---

## 4. SSH Security, Remote Preflight, Deployment & Rollback

### 4.1 Hardened SSH Handling
Inside `scripts/ci/hostinger-deploy.sh`, SSH credentials are written only to a private runner temp directory (`mktemp -d`, `0700`), with private key permissions `0600` (`umask 077`), `known_hosts` `0644`, `BatchMode=yes`, `IdentitiesOnly=yes`, and **`StrictHostKeyChecking=yes`**. Temporary SSH files are deleted automatically on exit/signal via `trap cleanup_ssh EXIT INT TERM`. No `ssh-keyscan` ever runs in CI.

### 4.2 10-Point Read-Only Remote Preflight
Before any dry-run report or file mutation:
1. Confirms SSH authentication succeeds.
2. Confirms remote `id -un` equals `HOSTINGER_SSH_USER`.
3. Resolves canonical remote `$HOME` (`pwd -P`).
4. Confirms target `~/domains/<allowed-domain>/public_html` exists (never auto-creates missing roots).
5. Resolves canonical target path (`cd ... && pwd -P`) and asserts exact equality with `$HOME_REAL/domains/<allowed-domain>/public_html`.
6. Validates target against the explicit 3-target allowlist (`landing`, `student`, `admin`).
7. Rejects empty paths, home/domains parent folders, and `lightpink-capybara-371501.hostingersite.com`.
8. Confirms remote target is writable and has `>= 50 MB` free disk space (`df -Pm`).
9. Confirms `tar`, `cp`, `mv`, `rm`, `mkdir`, `find`, `mktemp`, `ls`, `awk`, `sha256sum`/`shasum`, and checks `rsync` availability.
10. Reads existing `version.json` commit (if present) and preserves `.well-known`.

### 4.3 Two-Phase Atomic Deployment (`dry_run: false`)
1. **Off-webroot Backup:** Snapshots `TARGET_REAL` (including `.htaccess`) to `~/deploy-backups/<target>/<UTC_TIMESTAMP>_<PREV_COMMIT>/snapshot/` with `backup-meta.json`, verifying snapshot integrity before touching `public_html`.
2. **Staging Transfer:** Uploads verified `dist/` to `~/deploy-staging/<target>_<run_id>_<pid>/` using `rsync` (if installed on Hostinger) or gzip-compressed `tar` over SSH fallback, then verifies staging SHA-256 hashes of `index.html`, `.htaccess`, and `version.json`.
3. **Phase 1 — Assets First:** Copies `assets/` and `img/` into `public_html` without deleting existing hashed assets immediately (preserving active user sessions). Aged unused hashed files in `assets/` older than 7 days are pruned after cutover.
4. **Phase 2 — Atomic Entry File Cutover:** Copies entry files (`site.webmanifest`, `robots.txt`, `sitemap.xml`, `.htaccess`, `version.json`, and **`index.html` last**) to temporary hidden files inside `public_html` and atomically swaps each via `mv -f`, preserving `.well-known/` and server-managed files. Verifies live SHA-256 hashes match the artifact.
5. **Post-Deploy Smoke Test (`scripts/smoke-test-prod.mjs`) & Origin SEO SHA-256 Check:** Before running Playwright HTTP/browser smoke checks, `verify-seo` verifies over SSH that the deployed `public_html/robots.txt` (all apps) and `public_html/sitemap.xml` (`landing`) SHA-256 checksums match the verified build artifact bit-for-bit. `smoke:prod` then checks HTTPS 200, no-cache `index.html` & `version.json` commit/flag metadata, JS/CSS loading & MIME types, `.htaccess` security headers & sensitive-file blocking, SPA deep-links, zero localhost/console/CSP errors, landing public/legal routes, Student/Admin strict `Disallow: /` + `X-Robots-Tag: noindex, nofollow`, and Google OAuth PKCE `redirect_to` construction without automating real Google login. While `landing` deploys to `https://winged-blue-lion-59.hostingersite.com` (`--hosting-mode temporary-hostinger`), Hostinger's `hcdn` edge proxy injects a staging `robots.txt` (`User-agent: Googlebot / Disallow: /`); because remote origin `public_html/robots.txt` SHA-256 is verified against the build artifact, that exact `hcdn` response is surfaced strictly on `winged-blue-lion-59.hostingersite.com` as a non-fatal staging SEO warning (`::warning::`) instead of triggering rollback. Any HTTP error, HTML response, missing origin checksum, unknown override, or `student`/`admin`/production override remains fatal and triggers automatic rollback.
6. **Automatic Controlled Rollback & Retention:** If file cutover or `smoke:prod` fails after backup creation, the workflow automatically executes `scripts/ci/hostinger-deploy.sh rollback --target ... --backup-dir ...` to restore `snapshot/` assets and atomically rename entry files back. After verified live deployment and `smoke:prod` pass, `prune-backups` executes via POSIX `sh` (without `/dev/fd` process substitution or `mapfile`), validates canonical backup paths, skips symlinks safely, protects the current rollback `--backup-dir`, and retains the newest **5** backups per target (never touching `domains/` or backups of other applications). If backup pruning fails after both deployment and smoke verification pass, the workflow emits a `::warning::` annotation and records a backup maintenance warning in the deployment summary rather than failing or rolling back the healthy live deployment.

---

## 5. Manual Dry-Run & Deployment Instructions

### 5.1 Run a Dry Run (`landing` Recommended First)
1. Open GitHub -> **Actions** -> **Deploy to Hostinger** -> **Run workflow**.
2. Keep:
   - `Use workflow from`: `Branch: main`
   - `target`: `landing` (or `student` / `admin`)
   - `dry_run`: `true` (checked)
3. Click **Run workflow**.
4. **Expected Results:**
   - `build-and-verify` passes all lint/typecheck/unit/video/Deno/Playwright auth checks, builds all 3 apps via `pnpm release:hostinger -- --skip-tests`, and uploads `hostinger-<target>-<run_number>`.
   - `deploy` connects via SSH, passes all 10 preflight assertions against `~/domains/winged-blue-lion-59.hostingersite.com/public_html`, reports `REMOTE_HAS_RSYNC`, current vs incoming commit SHA, and intended file transfers in the GitHub Job Summary **without modifying any file on Hostinger**.

### 5.2 Run a Live Deployment (`dry_run: false`)
1. Confirm the `dry_run: true` execution succeeded and its Job Summary shows the exact expected `Remote Target` and `Available Disk Space`.
2. Re-open **Actions -> Deploy to Hostinger -> Run workflow** on `main`, choose `target` (`landing`, `student`, or `admin`), uncheck `dry_run` (`false`), and click **Run workflow**.
3. **Expected Results:**
   - Off-webroot backup created and verified under `~/deploy-backups/<target>/...`.
   - Assets synced first, entry files replaced atomically, SHA-256 hashes verified, `smoke:prod` passes for that target, and up to 5 backups retained.
   - *(Note on `student` and `admin`: Automated smoke tests verify `/login`, `/auth/callback`, and Google PKCE OAuth URL generation; perform a quick real-browser Google login check after deploying `student` or `admin`.)*

---

## 6. Manual Rollback & Troubleshooting

### 6.1 Manual Rollback Options
- **Via GitHub Actions (redeploy prior verified build):** Re-run **Deploy to Hostinger** from an earlier good commit / tag, or upload & extract an earlier run's `release/*.zip` artifact cleanly via Hostinger File Manager (`Show Hidden Files ON`).
- **Via SSH directly on Hostinger (`u119631504@91.108.107.156 -p 65002`):**
  1. List available backups for the affected target: `ls -1dt ~/deploy-backups/<target>/*/`
  2. Inspect `cat <backup_dir>/backup-meta.json` to confirm `previousCommit`.
  3. Restore assets (`cp -a <backup_dir>/snapshot/assets/. ~/domains/<domain>/public_html/assets/`) and atomically replace entry files (`for f in robots.txt sitemap.xml site.webmanifest .htaccess version.json index.html; do [ -f "<backup_dir>/snapshot/$f" ] && cp -a "<backup_dir>/snapshot/$f" ~/domains/<domain>/public_html/.tmp.$f && mv -f ~/domains/<domain>/public_html/.tmp.$f ~/domains/<domain>/public_html/$f; done`).
- **Database note:** Hostinger rollback never modifies or reverts Supabase Postgres migrations (`20261204000001` etc.).

### 6.2 Common Troubleshooting
- **`Missing required GitHub Repository Variable: VITE_*`:** Add the missing `VITE_*` variables in GitHub **Settings -> Secrets and variables -> Actions -> Variables**.
- **`Host key verification failed`:** Refresh `HOSTINGER_SSH_KNOWN_HOSTS` from trusted offline `ssh-keyscan -p 65002 91.108.107.156` output and verify the fingerprint before saving to GitHub Secrets.
- **`Target document root does not exist`:** Log into Hostinger hPanel and ensure the domain/subdomain directory exists under `~/domains/<domain>/public_html`; CI intentionally refuses to create missing document roots.
- **`smoke:prod` fails on `/assets/*.js` or `version.json`:** Check Hostinger hPanel CDN/cache purge settings and verify `.htaccess` exists at `public_html/.htaccess` (with `no-cache, no-store` active on `index.html` and `version.json`).

---

## 7. Changing the Landing Destination After Connecting `abrainoconscious.com`

Once DNS points `abrainoconscious.com` to Hostinger, SSL is active, and `~/domains/abrainoconscious.com/public_html/` exists (with `~/domains/abrainoconscious.com/public_html/` replacing the temporary `winged-blue-lion-59.hostingersite.com` folder):
1. Update the `landing` entry in **three** places cleanly:
   - [scripts/ci/hostinger-deploy.sh](file:///d:/codebase/naman-app/scripts/ci/hostinger-deploy.sh): `ALLOWED_DOMAIN="abrainoconscious.com"` and `SITE_URL="https://abrainoconscious.com"`.
   - [.github/workflows/deploy-hostinger.yml](file:///d:/codebase/naman-app/.github/workflows/deploy-hostinger.yml): `siteUrl: 'https://abrainoconscious.com'` and `hostingMode: 'production'` in the `select` step (switching landing from `temporary-hostinger` to strict `production` mode so zero CDN `robots.txt` overrides are ever tolerated on `abrainoconscious.com`).
   - Ensure `abrainoconscious.com` uses its own document root (or uncomment `# RewriteRule ^(app|admin)(/|$) - [L]` in `apps/landing/public/.htaccess` if `app`/`admin` sit nested underneath).
2. Run a `dry_run: true` deployment for `landing` first to verify `~/domains/abrainoconscious.com/public_html/` passes all 10 preflight checks, then deploy with `dry_run: false`.
3. **Mandatory Strict Post-Cutover SEO Verification (`abrainoconscious.com`):** Confirm ALL of the following pass with **`0` warnings and `0` failures** immediately after cutover:
   - Live workflow summary shows `SEO Verification: Strict check passed` (no temporary-domain `Staging SEO Notice` warning).
   - `curl -sSI https://abrainoconscious.com/robots.txt` and body return HTTP `200`, `text/plain`, `Allow: /`, `Disallow: /preview`, `Disallow: /design-system`, exact `Sitemap: https://abrainoconscious.com/sitemap.xml`, and NO `User-agent: Googlebot / Disallow: /` edge override.
   - `https://abrainoconscious.com/sitemap.xml` returns HTTP `200` XML containing `<urlset` and canonical `https://abrainoconscious.com/` URLs.
   - `https://www.abrainoconscious.com/` redirects via HTTP `301` to `https://abrainoconscious.com/` (`--test-apache-redirects`).
   - `/preview` returns `X-Robots-Tag: noindex`, while `app.abrainoconscious.com` and `admin.abrainoconscious.com` remain strictly `Disallow: /` and `X-Robots-Tag: noindex, nofollow`.

---

## 8. Enabling Future Automatic Push-to-`main` Deployment

When manual deployments for `landing`, `student`, and `admin` are proven healthy, update [.github/workflows/deploy-hostinger.yml](file:///d:/codebase/naman-app/.github/workflows/deploy-hostinger.yml) as follows (keeping `workflow_dispatch` so single-target manual redeploys and rollbacks remain available anytime):

### Option A — Deploy All Three Apps on Every `main` Push (Safest Baseline)
Replace `on: workflow_dispatch:` with both `push` (`branches: [main]`) and `workflow_dispatch`, then drive a sequential matrix (`max-parallel: 1`, `target: ${{ github.event_name == 'workflow_dispatch' && fromJSON(format('["{0}"]', inputs.target)) || fromJSON('["landing","student","admin"]') }}`) under `concurrency: hostinger-deploy-lock`. Failed builds (`needs: [build-and-verify]`) never trigger `deploy`.

### Option B — Path-Aware Auto-Deploy (Only Changed Apps + Shared Dependents)
Add a lightweight `changes` job (`dorny/paths-filter` pinned by commit SHA) mapping shared vs app paths:
- Shared rebuild trigger (`packages/ui/**`, `packages/shared/**`, `package.json`, `pnpm-lock.yaml`, `scripts/release-hostinger.mjs`, `scripts/smoke-test-prod.mjs`, `scripts/ci/**`) -> marks **all three** (`landing`, `student`, `admin`) dirty!
- `apps/landing/**` -> marks `landing` dirty.
- `apps/web/**` -> marks `student` dirty.
- `apps/admin/**` -> marks `admin` dirty.
Deploy runs sequentially (`max-parallel: 1`) over only the computed dirty target list when `push` hits `main`, while `workflow_dispatch` continues deploying any single explicitly selected `target` (`dry_run: true` or `false`).
