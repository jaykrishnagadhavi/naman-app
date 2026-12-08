# ABrainoConscious — Transactional Email & Password Authentication Guide

> **Production Project:** Supabase Cloud (`qwzmonsevvpbxvclnlhw`)  
> **Transactional Provider:** Resend Custom SMTP (`smtp.resend.com:465`)  
> **Sender Address:** `noreply@mail.abrainoconscious.com` (verified subdomain `mail.abrainoconscious.com`)  
> **Feature Flag:** `VITE_EMAIL_AUTH_ENABLED` (`true` once ready to expose student/admin email login in production)

---

## 1. Production Email Configuration (Already Active on Supabase Cloud)

The production Supabase project (`qwzmonsevvpbxvclnlhw`) already has:
1. **Verified Resend Domain & DNS:** `mail.abrainoconscious.com` (SPF/DKIM verified; do not alter DNS records casually).
2. **Custom SMTP Configured:** `smtp.resend.com` on port `465` sending as `noreply@mail.abrainoconscious.com`.
3. **Six Branded Auth Templates Uploaded:** Corresponding HTML templates are archived cleanly in [docs/email-templates/](file:///d:/codebase/naman-app/docs/email-templates/SUBJECTS.md):
   - Confirm signup ([confirm-signup.html](file:///d:/codebase/naman-app/docs/email-templates/confirm-signup.html))
   - Reset password ([reset-password.html](file:///d:/codebase/naman-app/docs/email-templates/reset-password.html))
   - Invite user ([invite-user.html](file:///d:/codebase/naman-app/docs/email-templates/invite-user.html))
   - Magic link ([magic-link.html](file:///d:/codebase/naman-app/docs/email-templates/magic-link.html))
   - Change email ([change-email.html](file:///d:/codebase/naman-app/docs/email-templates/change-email.html))
   - Reauthentication / Password & MFA actions ([SUBJECTS.md](file:///d:/codebase/naman-app/docs/email-templates/SUBJECTS.md))

> **Do Not Repeat:** Resend domain verification, DNS updates, and Cloud SMTP setup are already live. Only synchronize the redirect URL allowlist and password policy checklist in Section 3 below when rolling out email auth.

---

## 2. Redirect URLs & Token Handling Architecture

All auth links work across both `/auth/callback` and `/reset-password` (as well as fallback landings on Site URL `/`):

| Portal | Callback & Redirect Allowlist Entries |
| :--- | :--- |
| **Student App** (`app.abrainoconscious.com`) | `https://app.abrainoconscious.com/**`<br>`https://app.abrainoconscious.com/auth/callback`<br>`https://app.abrainoconscious.com/reset-password` |
| **Admin Studio** (`admin.abrainoconscious.com`) | `https://admin.abrainoconscious.com/**`<br>`https://admin.abrainoconscious.com/auth/callback`<br>`https://admin.abrainoconscious.com/reset-password` |
| **Local Development & QA** | `http://localhost:5173/auth/callback`, `http://localhost:5173/reset-password`, `http://127.0.0.1:5173/auth/callback`, `http://127.0.0.1:5173/reset-password` (plus equivalent `5174` admin and `5175` landing URLs in [supabase/config.toml](file:///d:/codebase/naman-app/supabase/config.toml)) |

### Why Password Recovery Works Even If `VITE_EMAIL_AUTH_ENABLED=false`
- If an administrator clicks **"Send password recovery"** from the Supabase Dashboard while email login is still toggled off, or triggers a password reset link, [ResetPasswordPage.tsx](file:///d:/codebase/naman-app/apps/web/src/pages/auth/ResetPasswordPage.tsx) and [AdminResetPasswordPage.tsx](file:///d:/codebase/naman-app/apps/admin/src/pages/auth/AdminResetPasswordPage.tsx) **do not redirect away**.
- Both [apps/web/src/App.tsx](file:///d:/codebase/naman-app/apps/web/src/App.tsx) and [apps/admin/src/App.tsx](file:///d:/codebase/naman-app/apps/admin/src/App.tsx) intercept root `/` landings that carry `#access_token=...&type=recovery`, `?token_hash=...&type=recovery`, or `?code=...`, along with `PASSWORD_RECOVERY` events tracked in [AuthProvider.tsx](file:///d:/codebase/naman-app/packages/ui/src/auth/AuthProvider.tsx), and route directly to `/reset-password` instead of dropping the user onto `/` or `/programs`.

---

## 3. Password Policy & Bot Protection Configuration

### Password Policy (Matches App Validation + Local `supabase/config.toml`)
- **Minimum length:** `12` characters (`PASSWORD_MIN_LENGTH = 12` in [schemas.ts](file:///d:/codebase/naman-app/packages/shared/src/schemas.ts))
- **Required character classes:** uppercase (`A-Z`), lowercase (`a-z`), numeric (`0-9`), special character (`!@#$...`)
- **Email confirmation:** Required (`enable_confirmations = true`) — unverified students cannot log in until confirming their email address
- **Ensure Remote Parity:** Confirm in Supabase Cloud Dashboard -> **Authentication -> Providers -> Email** that Minimum Password Length is `12` and Password Requirements include lower/upper letters, digits, and symbols.

### Optional Cloudflare Turnstile CAPTCHA
- Configure `VITE_TURNSTILE_SITE_KEY` in GitHub Repository Variables (and enable Turnstile Secret Key in Supabase Cloud Dashboard -> **Authentication -> Attack Protection**) to automatically display the Cloudflare Turnstile widget (`TurnstileCaptcha`) on student and admin email forms without code changes.

---

## 4. Production Enablement & Deployment Steps

To enable email/password authentication live on `app.abrainoconscious.com` and `admin.abrainoconscious.com`:
1. Confirm the remote forward migration is applied cleanly (operator-run when ready):
   ```bash
   pnpm db:push
   ```
2. Deploy updated Edge Functions including `manage-team` (operator-run when ready):
   ```bash
   supabase functions deploy manage-team
   ```
3. In GitHub Repository **Settings -> Secrets and variables -> Actions -> Variables**, update:
   - `VITE_EMAIL_AUTH_ENABLED` = `true`
   - Optional: `VITE_TURNSTILE_SITE_KEY` = your Cloudflare Turnstile site key
   - Keep `VITE_PAYMENTS_ENABLED` = `false` and `VITE_VIDEO_COURSES_ENABLED` = `false`.
4. Trigger **Actions -> Deploy to Hostinger** for `student` and `admin` (run `dry_run: true` first, then `dry_run: false`).

---

## 5. Local Testing With Mailpit

When running local Supabase (`supabase start`):
- **SMTP Capture UI:** Open `http://127.0.0.1:54324` (Mailpit) to inspect every signup confirmation, team invite, verification email, and password reset email without sending external mail.
- **API Inspection:** Automated tests query `http://127.0.0.1:54324/api/v1/messages` to extract live confirmation/recovery links cleanly.
