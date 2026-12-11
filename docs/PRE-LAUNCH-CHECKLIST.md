# ABrainoConscious Pre-Launch Master Checklist

Use this sign-off checklist (complementing [LAUNCH-CHECKLIST.md](file:///d:/codebase/naman-app/docs/LAUNCH-CHECKLIST.md)) to complete remaining remote Supabase updates, legal/DPDP compliance edits, DNS cutover from `winged-blue-lion-59.hostingersite.com` to `https://abrainoconscious.com`, and live smoke verification before opening the first free challenge.

---

## 1. Remote Supabase Deployment (Manual Operator Execution)

Local verification has rehearsed cleanly against local Supabase (`242` pgTAP assertions, `8/8` `verify-security.cjs`, `11/11` `step14-verify-db-security-and-concurrency.mjs`, `45` Edge Function Deno tests). The remote project (`qwzmonsevvpbxvclnlhw`) was **not** modified during audit remediation.

- [ ] Inspect pending remote diff cleanly before applying:
  ```bash
  supabase migration list --linked
  pnpm exec supabase db push --dry-run
  ```
- [ ] Apply forward security hardening migration `supabase/migrations/20261207000001_prelaunch_security_hardening.sql`:
  ```bash
  pnpm db:push
  ```
- [ ] Verify automated daily database backups / PITR and database statement logging in Supabase Cloud Dashboard (`qwzmonsevvpbxvclnlhw`).
- [ ] Deploy hardened Edge Functions (`admin-preview-token`, `create-video-upload`, `delete-video`, `end-playback`, `get-playback`, `manage-team`, `report-flag`, `video-heartbeat`):
  ```bash
  pnpm fn:deploy
  ```
- [ ] Confirm required Edge Function secrets are set cleanly on remote (`ROOT_DOMAIN=abrainoconscious.com`, `VIDEO_TOKEN_SECRET`, `VIDEO_MASTER_KEY`, `SERVICE_ROLE_TOKEN`, never using default/example values).

---

## 2. India DPDP Act 2023, Legal & Helpline Compliance (Founder Sign-Off)

- [ ] Open `https://admin.abrainoconscious.com/settings` and **Landing Editor -> Legal & Helplines** as `admin`:
  - [ ] **Clear `[DRAFT]` Notices**: Replace all `[DRAFT, to be reviewed by Naman and a lawyer]` / placeholder strings across Privacy Policy (`/privacy`), Terms of Service (`/terms`), and Refund Policy (`/refund-policy`).
  - [ ] **Entity & Contact Details**: Publish legal entity name (sole proprietorship / LLP / company), real business/postal correspondence address (replacing empty Bengaluru placeholders), and working `support@abrainoconscious.com` inbox.
  - [ ] **Grievance Officer (DPDP Act 2023 Sec. 13 & IT Rules)**: Name the designated Grievance Officer, direct grievance email, and acknowledgment SLA (response timelines for access, correction, erasure, and consent withdrawal requests).
  - [ ] **Notice & Consent Clarity (DPDP Act 2023 Sec. 5–6)**: Verify Privacy Policy clearly enumerates every category of personal data collected (Google profile/email, optional WhatsApp/phone stored in `profiles` & payment waitlist, attendance/learning activity), purpose limitation (strictly cohort delivery & safety notifications), retention windows, and self-service account deletion workflow (`/profile`).
  - [ ] **Children / Age-Gating Disclosure (DPDP Act 2023 Sec. 9)**: Confirm Terms & Privacy Policy state minimum eligible age / parental consent requirement for learners under 18 before enrollment.
  - [ ] **Educational Disclaimer**: Verify public disclaimer clearly states all programs are strictly educational self-growth (never medical care, clinical diagnosis, or psychotherapy).
- [ ] **Verify Every Crisis Helpline (`/support`)**:
  - [ ] Dial-test or verify current published numbers & hours for **Tele-MANAS (`14416` / `1800-891-4416`)** and any listed helplines.
  - [ ] Remove any unverified helpline rows (`verified: false`) before publishing.
  - [ ] Click **Publish Changes** in Landing Editor and confirm live `/privacy`, `/terms`, `/refund-policy`, and `/support` reflect final reviewed copy.

---

## 3. Secrets, Auth & Access Control Checks

- [ ] Confirm any historical credentials from early setup are rotated (`service_role`, DB password, video secrets) and `git status` shows zero `.env` or secret files.
- [ ] Confirm Hostinger production build flags remain locked for Phase 1 Free Challenge launch:
  - `VITE_EMAIL_AUTH_ENABLED=false`
  - `VITE_PAYMENTS_ENABLED=false`
  - `VITE_VIDEO_COURSES_ENABLED=false`
  - `VITE_VIDEO_DOMAIN=` (blank)
- [ ] Confirm **Google OAuth** Consent Screen is **In Production**, **Authorized JavaScript Origins** include all three HTTPS origins (`abrainoconscious.com`, `app.abrainoconscious.com`, `admin.abrainoconscious.com`), and **Authorized Redirect URI** points exclusively to `https://qwzmonsevvpbxvclnlhw.supabase.co/auth/v1/callback`.
- [ ] Confirm every `admin` account has enrolled **TOTP 2FA** inside `admin.abrainoconscious.com`.
- [ ] Confirm test/dummy accounts are cleaned or restricted and live Free Launch Challenge is configured with real seat cap, dates (IST), and Day 1–N Join Links.

---

## 4. DNS Cutover & Hostinger Deployment Verification

Keep `winged-blue-lion-59.hostingersite.com` staging undisturbed until ready to cut over apex DNS:

- [ ] Point DNS `A` / `CNAME` records to Hostinger (`abrainoconscious.com`, `www`, `app`, `admin`) and enable AutoSSL HTTPS certificates on all four hostnames.
- [ ] Trigger manual **Deploy to Hostinger** GitHub Actions workflow (`deploy-hostinger.yml` remains manual-dispatch until DNS & initial deploy are verified) OR upload `release/hostinger/{landing,student,admin}.zip` carefully into each domain's `public_html` root.
- [ ] Switch `landing` deployment `hostingMode` in `.github/workflows/deploy-hostinger.yml` (`select` step) from `'temporary-hostinger'` to `'production'` and `ALLOWED_DOMAIN` in `scripts/ci/hostinger-deploy.sh` to `abrainoconscious.com`.
- [ ] **Mandatory post-cutover strict SEO verification:**
  - [ ] `pnpm smoke:prod -- --hosting-mode production --landing https://abrainoconscious.com --app https://app.abrainoconscious.com --admin https://admin.abrainoconscious.com --manifest release/hostinger/release-manifest.json` -> `0 warnings, 0 failed`.
  - [ ] Verify `https://abrainoconscious.com/robots.txt` returns HTTP `200`, `text/plain`, `Sitemap: https://abrainoconscious.com/sitemap.xml`, `Disallow: /preview`, `Disallow: /design-system`, and NO `User-agent: Googlebot` `Disallow: /` CDN override.
  - [ ] Verify `https://abrainoconscious.com/sitemap.xml` returns HTTP `200` XML containing canonical `https://abrainoconscious.com/` routes.
  - [ ] Verify `https://www.abrainoconscious.com/` -> `301` -> `https://abrainoconscious.com/`.
  - [ ] Verify `https://abrainoconscious.com/nonexistent-check` returns HTTP `404` with branded `404.html`.
  - [ ] Verify `https://abrainoconscious.com/.env`, `/.htaccess`, `/package.json` return HTTP `403` or `404`.
  - [ ] Verify Google Search Console TXT verification and submit `https://abrainoconscious.com/sitemap.xml`.
- [ ] Schedule post-launch follow-up to bump `zod` from v3 (`<4.6.6` advisory `GHSA-mrhx-c7xc-m3w5`) to `>=4.6.6` across workspaces once major v4 migration tests are complete.
