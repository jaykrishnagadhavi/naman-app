# ABrainoConscious — GitHub CI/CD & Hostinger Deployment Architecture

> **Status:** Preparation complete; ready for private GitHub repository upload and subsequent workflow automation.  
> **Hosting:** Hostinger Business Web Hosting (three static Apache / LiteSpeed document roots).  
> **Backend:** Supabase Cloud (`qwzmonsevvpbxvclnlhw`, Mumbai region) — database migrations and Edge Functions remain explicitly gated / manually applied.

---

## 1. Deployment Architecture Overview

All three frontend single-page applications live inside one pnpm monorepo (`abrainoconscious-monorepo`) and will deploy automatically when validated changes land on the `main` branch of a single **private** GitHub repository.

```mermaid
flowchart LR
  Dev["Developer Push / PR to main"] --> CI["GitHub Actions (ubuntu-latest)"]
  subgraph CI["CI Validation & Packaging"]
    Checks["Lint + Schema Drift + Typecheck + Vitest"]
    DB["Local Supabase + pgTAP + Deno Fn Tests"]
    Video["FFmpeg + Video Service Tests"]
    Build["pnpm release:hostinger (3 Prod Vite Builds + Dist Scans + ZIPs)"]
    Checks --> DB --> Video --> Build
  end
  Build -->|"main push + production env approval/secrets"| Deploy["Deploy Job (FTPS / SSH rsync)"]
  Deploy --> Landing["abrainoconscious.com (apps/landing/dist)"]
  Deploy --> Web["app.abrainoconscious.com (apps/web/dist)"]
  Deploy --> Admin["admin.abrainoconscious.com (apps/admin/dist)"]
  Landing & Web & Admin --> Smoke["Post-Deploy Smoke Check (pnpm smoke:prod)"]
```

### Design Principles
1. **Frontend vs Backend Separation:** Frontend pushes on `main` deploy static assets (`apps/*/dist`) to Hostinger only. Supabase migrations (`pnpm db:push`) and Edge Function deploys (`pnpm fn:deploy`) are **never** auto-executed blindly during static web deployments; schema updates continue to follow `supabase migration list --linked`, `pnpm db:reset`, `pnpm db:test`, `pnpm db:drift`, and explicit `pnpm exec supabase db push --dry-run`.
2. **Zero Committed Production Credentials:** `.env` and `.env.*` files are excluded by `.gitignore`. Only placeholder `.env.example` templates and local-emulator `.env.test` files are tracked in Git. GitHub Actions injects build-time `VITE_*` variables from Repository Variables/Secrets via `process.env`.
3. **Fail-Closed Build Validation:** Every app's `vite.config.ts` runs `assertProductionClientEnv` (`packages/shared/src/env.ts`) and `scripts/release-hostinger.mjs` runs `validateProdEnvMap` + `scanBuiltDist` so accidental secret keys, `localhost` URLs, source maps, domain typos, or missing `.htaccess` files abort the pipeline before any upload occurs.

---

## 2. Applications, Exact Build Commands & Output Directories

| Application | Workspace Package | Target Production URL | Build Command | Output Directory | Hostinger ZIP Archive |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Public Website & Legal/Support | `@abrainoconscious/landing` | `https://abrainoconscious.com` | `pnpm --filter @abrainoconscious/landing build` *(or `--mode production`)* | `apps/landing/dist` | `release/hostinger/landing.zip` |
| Student Portal | `@abrainoconscious/web` | `https://app.abrainoconscious.com` | `pnpm --filter @abrainoconscious/web build` *(or `--mode production`)* | `apps/web/dist` | `release/hostinger/student.zip` |
| Admin Studio | `@abrainoconscious/admin` | `https://admin.abrainoconscious.com` | `pnpm --filter @abrainoconscious/admin build` *(or `--mode production`)* | `apps/admin/dist` | `release/hostinger/admin.zip` |

- **Monorepo Build Command:** `pnpm build` executes `pnpm --recursive run build` (`tsc && vite build` across the workspace apps; Vite defaults `vite build` to `mode = 'production'`).
- **Unified Verified Release Packager:** `pnpm release:hostinger` (`node scripts/release-hostinger.mjs`) runs `check:domain`, `db:drift`, `typecheck`, `test`, `lint`, cleanly builds all three apps (`tsc --noEmit` + `vite build --mode production`), scans every `dist/` directory, generates deterministic ZIPs plus `checksums.sha256` and `release-manifest.json` under `release/hostinger/`, and asserts that `.htaccess` and `robots.txt` sit at the archive root.

---

## 3. Hostinger `.htaccess` & Static Asset Inclusion

Each application ships its tailored Apache/LiteSpeed rules in `public/.htaccess`, which Vite automatically copies into `dist/`:

- [apps/landing/public/.htaccess](file:///d:/codebase/naman-app/apps/landing/public/.htaccess) -> `apps/landing/dist/.htaccess` (`www` -> apex 301 canonical redirect, SPA history fallback, `/preview` & `/design-system` `X-Robots-Tag: noindex, nofollow`, missing asset 404, strict CSP, `no-cache, no-store` on `index.html`/`robots.txt`/`sitemap.xml`)
- [apps/web/public/.htaccess](file:///d:/codebase/naman-app/apps/web/public/.htaccess) -> `apps/web/dist/.htaccess` (`X-Robots-Tag: noindex, nofollow`, SPA fallback, COOP `same-origin-allow-popups`, `connect-src` allowing `https://*.supabase.co wss://*.supabase.co`)
- [apps/admin/public/.htaccess](file:///d:/codebase/naman-app/apps/admin/public/.htaccess) -> `apps/admin/dist/.htaccess` (`X-Robots-Tag: noindex, nofollow`, SPA fallback, COOP `same-origin-allow-popups`, strict CSP for Admin Studio)

### Critical CI/CD Upload Rules for Hostinger
1. **Sync Dotfiles Explicitly:** Automated FTP/FTPS or SSH-rsync deployment steps **must include `.htaccess`** (many naive glob/FTP tools skip dotfiles by default).
2. **Preserve Hostinger System Folders:** Exclude `.well-known/` from deletion/cleanup during sync so Hostinger AutoSSL certificates continue renewing cleanly.
3. **Document Roots vs Nested Folders:** Prefer three separate Hostinger document roots. If Hostinger places `app` and `admin` subdirectories inside `abrainoconscious.com/public_html/`, uncomment `# RewriteRule ^(app|admin)(/|$) - [L]` in `apps/landing/public/.htaccess` and exclude `app/` and `admin/` from landing sync deletions.
4. **Atomic / Clean File Sync:** Sync each `apps/<app>/dist/` directly into its target `public_html` root (`index.html`, `.htaccess`, `robots.txt`, `assets/`, `img/`), **never** inside a nested `dist/` directory. Preserve generated `release/hostinger/*.zip` archives as GitHub Actions build artifacts for fast rollback.

---

## 4. Required Production Environment Variables & Secrets

### 4.1 Frontend Build Variables (`VITE_*` — Baked Into Browser Bundles)

> **Security Rule:** `VITE_*` variables are embedded into public client JavaScript bundles. **Never** place `SUPABASE_SERVICE_ROLE_KEY`, database passwords, OAuth client secrets, Razorpay secrets, or video master/token secrets in any `VITE_*` variable.

| Variable | Launch Production Value | Storage Recommendation | Purpose |
| :--- | :--- | :--- | :--- |
| `VITE_SUPABASE_URL` | `https://qwzmonsevvpbxvclnlhw.supabase.co` | GitHub Repo Variable | Supabase Cloud project URL |
| `VITE_SUPABASE_ANON_KEY` | Supabase `sb_publishable_*` public key | GitHub Repo Variable or Secret | Browser client public publishable key (enforced by RLS) |
| `VITE_ROOT_DOMAIN` | `abrainoconscious.com` | GitHub Repo Variable | Canonical bare root domain (no scheme or `www`) |
| `VITE_EMAIL_AUTH_ENABLED` | `false` | GitHub Repo Variable | Keeps email signup paused until custom SMTP (Resend) is active |
| `VITE_PAYMENTS_ENABLED` | `false` | GitHub Repo Variable | Keeps Razorpay checkout paused until KYC/keys are ready |
| `VITE_VIDEO_COURSES_ENABLED` | `false` | GitHub Repo Variable | Keeps self-hosted VOD paused until video VPS is provisioned |
| `VITE_RAZORPAY_KEY_ID` | `""` *(empty at launch)* | GitHub Repo Variable | Public Razorpay Key ID (required only when `VITE_PAYMENTS_ENABLED=true`) |
| `VITE_VIDEO_DOMAIN` | `""` *(empty at launch)* | GitHub Repo Variable | `video.abrainoconscious.com` when self-hosted video is enabled |

Both `apps/*/vite.config.ts` (`{ ...loadEnv(mode, appDir, ''), ...process.env }`) and `scripts/release-hostinger.mjs` (`loadAppProductionEnv`) read `process.env.VITE_*`, so clean CI runners build without any `.env` file on disk.

### 4.2 Deployment Secrets (GitHub Actions `production` Environment Only — Never Exposed to Vite)

Depending on whether Hostinger Business Web Hosting uses **SSH (`rsync`)** or **FTPS** in the deploy job:
- **SSH / `rsync` (Preferred if Hostinger SSH on port `65002` is enabled):**
  - `HOSTINGER_SSH_HOST`, `HOSTINGER_SSH_PORT`, `HOSTINGER_SSH_USER`, `HOSTINGER_SSH_PRIVATE_KEY`
  - `HOSTINGER_PATH_LANDING`, `HOSTINGER_PATH_WEB`, `HOSTINGER_PATH_ADMIN`
- **FTPS (`SamKirkland/FTP-Deploy-Action` or `lftp`):**
  - `HOSTINGER_FTP_SERVER`
  - Dedicated credentials or paths per site root (`HOSTINGER_FTP_USER_*`, `HOSTINGER_FTP_PASSWORD_*`, target `server-dir`)

### 4.3 Out-of-Band Backend Secrets (Do NOT Put in Frontend CI Build Steps)
- **Root `.env.local` (admin seeding only):** `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `ADMIN_EMAILS`
- **Supabase Edge Functions (`supabase/functions/.env` locally / Supabase Dashboard Secrets remotely):** `VIDEO_TOKEN_SECRET`, `VIDEO_DOMAIN`, `ROOT_DOMAIN`, `SERVICE_ROLE_TOKEN`, plus runtime `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
- **Self-Hosted Video VPS (`services/video/.env`, deferred):** `VIDEO_TOKEN_SECRET`, `VIDEO_MASTER_KEY`, `SERVICE_ROLE_TOKEN`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `ALLOWED_ORIGINS`

---

## 5. Git Exclusion Policy & Existing CI Workflow Audit

### 5.1 Repository Exclusion Rules (`.gitignore`)
`.gitignore` excludes:
- All credential/env files (`.env`, `.env.*`, `*.env.bak`) while explicitly preserving placeholder templates (`!.env.example`) and local-emulator test configs (`!.env.test`).
- Private keys, certificates, and credential files (`*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.crt`, `*.der`, `*service-account*.json`, `*credentials*.json`).
- Build artifacts and release archives (`dist`, `build`, `.vite`, `.turbo`, `release/`, `*.zip`, `*.tar.gz`, `*.tgz`).
- Dependencies, local DB/storage state, logs, and test outputs (`node_modules`, `.pnpm-store`, `.supabase/`, `supabase/.temp`, `supabase/.branches`, `*.db`, `*.sqlite*`, `services/video/data/`, `services/video/uploads/`, `coverage/`, `test-results/`, `playwright-report/`, `blob-report/`, `playwright/.cache/`, `.temp-chrome`, `*.log`).

### 5.2 Linux Runner Compatibility & Existing `.github/workflows/ci.yml` Findings
Inspecting [ci.yml](file:///d:/codebase/naman-app/.github/workflows/ci.yml) and [release-hostinger.mjs](file:///d:/codebase/naman-app/scripts/release-hostinger.mjs):
1. **`pnpm release:hostinger` is Linux-ready:** Uses pure Node `zlib` POSIX ZIP generation (no OS `zip` binary or PowerShell calls), branches `pnpm` execution on `process.platform === 'win32'`, uses `fileURLToPath` for repo root resolution, verifies `.htaccess` at the root of each ZIP, and merges `process.env.VITE_*` cleanly.
2. **Missing CI Fix #1 — `Run Build` (`pnpm build`) needs `VITE_*` env vars:** In a clean runner without `.env` files, `vite build` invokes `assertProductionClientEnv` in production mode and will fail unless `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_ROOT_DOMAIN`, `VITE_EMAIL_AUTH_ENABLED`, `VITE_PAYMENTS_ENABLED`, and `VITE_VIDEO_COURSES_ENABLED` are configured in GitHub and passed to the build/release steps.
3. **Missing CI Fix #2 — `pnpm video:test` requires `ffmpeg` on `ubuntu-latest`:** `services/video/src/__tests__/integration.test.ts` Test 7 invokes `ffmpeg` via `spawnSync`. Install `ffmpeg` via `apt-get` in CI before running `pnpm video:test`.
4. **Future Workflow Split (`ci.yml` + `deploy.yml` or multi-job workflow):**
   - **PR & Push `validate` job:** Checkout -> pnpm 12 -> Node 22 -> `pnpm install --frozen-lockfile` -> `pnpm lint` (includes `check:domain` & `db:drift`) -> `pnpm typecheck` -> `pnpm test` -> Supabase CLI `supabase start` & `pnpm db:test` -> `apt-get install -y ffmpeg` & `pnpm video:test` -> Deno & `pnpm fn:test` -> Playwright E2E regression tests (`e2e/auth-lifecycle.spec.ts`, `e2e/auth.spec.ts`, `e2e/step13-landing.spec.ts`) -> `pnpm release:hostinger -- --skip-tests` (with `VITE_*` env vars) -> upload `release/hostinger/` as workflow artifacts.
   - **`deploy` job (`if: github.ref == 'refs/heads/main' && github.event_name == 'push'`, `environment: production`):** Download artifacts (or deploy built `apps/*/dist/` + root `.htaccess`) -> sync to Hostinger document roots -> run `pnpm smoke:prod`.

---

## 6. Rollback & Pre-Push Verification Checklist

- **Instant Rollback:** Download the previous successful workflow's `landing.zip` / `student.zip` / `admin.zip` artifact and re-deploy/extract over the affected Hostinger `public_html` root. Because `index.html` sends `Cache-Control: no-cache, no-store, must-revalidate`, users immediately fetch the reverted hashed bundle.
- **Before Pushing to Private GitHub Repo:**
  1. Confirm GitHub repository visibility is **Private** before `git push`.
  2. Configure all `VITE_*` Repository Variables/Secrets before enabling the `Run Build` / `release:hostinger` CI steps on `main`.
  3. Complete any remaining credential rotations documented in [HOSTINGER-DEPLOYMENT.md](file:///d:/codebase/naman-app/docs/HOSTINGER-DEPLOYMENT.md).
