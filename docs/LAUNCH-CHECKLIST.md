# ABrainoConscious — 6 December 2026 Production Launch Checklist

Use this printable pre-flight & go-live checklist before opening `https://abrainoconscious.com` and the first free challenge to the public.

---

## Phase A — Security, Credentials & Database (Owner + Technical Admin)

- [ ] **Rotate previously exposed keys**:
  - [ ] Rotate remote Supabase (`qwzmonsevvpbxvclnlhw`) `service_role` secret key
  - [ ] Reset remote Supabase database password
  - [ ] Rotate Edge Function secrets (`VIDEO_TOKEN_SECRET`, `VIDEO_MASTER_KEY`, `SERVICE_ROLE_TOKEN`)
  - [ ] Verify retired Supabase projects (`pvmbqcyodkqaplivbxiq`, `tuvwzmlmykbsnvmlkydo`) are deleted/disabled
- [ ] **Database migration & backup**:
  - [ ] Verify automated daily database backups / PITR enabled in Supabase Dashboard (`qwzmonsevvpbxvclnlhw`)
  - [ ] Run `pnpm db:reset; pnpm db:test; pnpm fn:test; pnpm db:drift` locally with zero failures
  - [ ] Run `supabase migration list --linked` and `pnpm exec supabase db push --dry-run`
  - [ ] Apply `20261204000001_step14_security_and_free_challenge_hardening.sql` remotely via `pnpm db:push`
  - [ ] Deploy Edge Functions via `pnpm fn:deploy` and verify `ROOT_DOMAIN=abrainoconscious.com` in Edge Function secrets
- [ ] **Archive & repository hygiene**:
  - [ ] Confirm `release/` is gitignored and `git status` shows zero `.env` or secret files staged
  - [ ] Confirm `.env.example` files hold placeholders only

---

## Phase B — Google OAuth, Supabase Auth & DNS / SSL

- [ ] **Google Cloud Console**:
  - [ ] Legal Privacy Policy (`/privacy`) & Terms (`/terms`) URLs live over HTTPS on `https://abrainoconscious.com`
  - [ ] OAuth Consent Screen switched from **Testing** to **In Production** (so any learner's personal Gmail works)
  - [ ] Authorized JavaScript Origins set: `https://abrainoconscious.com`, `https://app.abrainoconscious.com`, `https://admin.abrainoconscious.com`
  - [ ] Authorized Redirect URI set: `https://qwzmonsevvpbxvclnlhw.supabase.co/auth/v1/callback`
- [ ] **Supabase Authentication (`qwzmonsevvpbxvclnlhw`)**:
  - [ ] Site URL: `https://app.abrainoconscious.com`
  - [ ] Redirect URLs include `https://app.abrainoconscious.com/**`, `https://admin.abrainoconscious.com/**`, `https://abrainoconscious.com/**`
  - [ ] Google provider enabled with live Client ID & Secret
- [ ] **Hostinger DNS & SSL**:
  - [ ] Apex `A`, `www` CNAME/A, `app` A/CNAME, `admin` A/CNAME point to Hostinger server IP
  - [ ] AutoSSL / Let's Encrypt HTTPS active for `abrainoconscious.com`, `www.abrainoconscious.com`, `app.abrainoconscious.com`, `admin.abrainoconscious.com`
  - [ ] Redirect `https://www.abrainoconscious.com` -> `https://abrainoconscious.com` verified (`301`)

---

## Phase C — Hostinger Static Deployment (`release/hostinger/`)

- [ ] Run `pnpm release:hostinger` with production `apps/*/.env` switches:
  - `VITE_EMAIL_AUTH_ENABLED=false`
  - `VITE_PAYMENTS_ENABLED=false`
  - `VITE_VIDEO_COURSES_ENABLED=false`
  - `VITE_VIDEO_DOMAIN=` (blank)
- [ ] Extract `release/hostinger/landing.zip` at `abrainoconscious.com` document root (`public_html/`) — verify `.htaccess` (dotfiles visible!), `index.html`, `robots.txt`, `sitemap.xml` are at root, delete uploaded `.zip`
- [ ] Extract `release/hostinger/student.zip` at `app.abrainoconscious.com` root — verify `.htaccess`, `index.html`, `robots.txt`, delete `.zip`
- [ ] Extract `release/hostinger/admin.zip` at `admin.abrainoconscious.com` root — verify `.htaccess`, `index.html`, `robots.txt`, delete `.zip`

---

## Phase D — Content, Legal Compliance & Admin MFA (Naman Review)

- [ ] Sign into `https://admin.abrainoconscious.com/login` with Google and enable **TOTP 2-Factor Authentication (2FA)** on every `admin` account
- [ ] Open **Landing Editor -> Legal & Helplines** (Super Admin):
  - [ ] Review & replace `[DRAFT, to be reviewed by Naman and a lawyer]` / placeholder business legal entity, registered address, grievance officer, and support email in Privacy Policy, Terms of Service, and Refund Policy
  - [ ] Verify every helpline number in Crisis Support (`/support`): **Tele-MANAS (`14416` / `1800-891-4416`)**, **KIRAN (`1800-599-0019`)**, **Vandrevala Foundation**
  - [ ] Remove draft/sample notices and click **Publish Changes**
- [ ] Create/review the **First Free Launch Challenge**:
  - [ ] Title, 4-Pillar category, description, 16:9 thumbnail + 2:3 poster uploaded
  - [ ] Price set to `₹0` (`price_paise = 0`)
  - [ ] Seat cap (`max_seats`), Start/End dates, and Registration Deadline verified in IST
  - [ ] Published (`published` or `live`)
  - [ ] Day 1–N Live Session dates, tasks, and real Zoom/Meet links added in **Live Sessions**

---

## Phase E — Live Hostinger Go-Live Smoke Verification

- [ ] Run `pnpm smoke:prod -- --landing https://abrainoconscious.com --app https://app.abrainoconscious.com --admin https://admin.abrainoconscious.com`
- [ ] Verify direct HTTP probes on live Hostinger:
  - [ ] `https://www.abrainoconscious.com/privacy` -> 301 -> `https://abrainoconscious.com/privacy` -> 200
  - [ ] `https://app.abrainoconscious.com/.env` & `/.htaccess` -> 403/404 (NEVER 200)
  - [ ] `https://app.abrainoconscious.com/assets/nonexistent.js` -> 404 (NEVER 200 HTML)
  - [ ] `https://app.abrainoconscious.com` & `https://admin.abrainoconscious.com` return `X-Robots-Tag: noindex, nofollow`
- [ ] Run end-to-end human walkthrough from a **clean non-team personal Gmail** on mobile + desktop:
  - [ ] Visit `https://abrainoconscious.com` -> click Free Challenge CTA -> redirected to `https://app.abrainoconscious.com/signup?program=...`
  - [ ] Sign in with Google -> complete Onboarding -> land on Challenge Page -> click Confirm Free Enrollment
  - [ ] Confirm free challenge appears under **My Programs**, daily task toggles & persists, **Join Live** opens session link cleanly, welcome notification appears in **Inbox**
  - [ ] Verify `/orders` and `/courses/.../watch/...` show clean paused notices
  - [ ] Confirm student waitlist submission on a paid upcoming program records cleanly under Admin **Overview -> Payment Interest Demand**
- [ ] Keep Hostinger & Supabase dashboards open during the first 24 hours after announcement to monitor seats, live link joins, and error reports.
