# ABrainoConscious Security Incident Response Runbook

**Platform Components:**
- Static Frontends (Hostinger Shared Hosting): `abrainoconscious.com`, `app.abrainoconscious.com`, `admin.abrainoconscious.com`
- Backend / Auth / Database / Edge Functions: Supabase Cloud (`qwzmonsevvpbxvclnlhw`)
- Identity Provider: Google OAuth (`accounts.google.com`)
- CI/CD: GitHub Actions + SSH Deployment (`91.108.107.156:65002`)

---

## 1. Severity Classification

| Severity | Definition | Initial Triage SLA | Escalation Target |
| --- | --- | --- | --- |
| **SEV-1 (Critical)** | Exposed `service_role` key, DB password, SSH deploy key, unauthorized `admin`/`staff` role elevation, active data exfiltration, or mass phishing/defacement. | **<= 15 min** | Founder + Technical Lead + Supabase Support |
| **SEV-2 (High)** | Compromised student/admin account, Edge Function abuse, abusive live-link disruption, or accidental publication of sensitive draft data. | **<= 1 hour** | Founder + Technical Lead |
| **SEV-3 (Medium/Low)** | Brute-force probing on disabled auth endpoints, 404 scanner noise, spam waitlist submissions, or dependency advisory without active exploit. | **<= 24 hours** | Technical Lead |

---

## 2. Immediate Containment Playbooks

### 2.1 Suspected Credential / Key Exposure (`service_role`, Video Secrets, SSH Deploy Key)
1. **Rotate immediately in target control panel** before auditing logs:
   - **Supabase `service_role` / JWT / DB password**: Supabase Dashboard (`qwzmonsevvpbxvclnlhw`) -> Project Settings -> API / Database -> Rotate key / reset password.
   - **Edge Function secrets (`VIDEO_TOKEN_SECRET`, `VIDEO_MASTER_KEY`, `SERVICE_ROLE_TOKEN`)**: Update via Supabase Secrets CLI / Dashboard (`supabase secrets set ...`) and redeploy Edge Functions (`pnpm fn:deploy`).
   - **Hostinger SSH / GitHub Actions Secrets (`HOSTINGER_SSH_KEY`)**: Generate a fresh Ed25519 keypair, replace `~/.ssh/authorized_keys` on Hostinger `u119631504`, update GitHub Repository Secrets, revoke old key immediately.
   - **Google OAuth Client Secret**: Rotate inside Google Cloud Console and update Supabase Auth Provider configuration.
2. Check GitHub Actions run history & Hostinger file timestamps (`stat` / SFTP modified times) to verify static files match release manifest hashes (`release/hostinger/manifest.json` SHA-256).

### 2.2 Compromised Admin / Staff Account or Unauthorized Privilege Escalation
1. Log into Supabase Dashboard SQL Editor or another clean `admin` account and:
   - Demote compromised user role to `'student'` in `profiles` AND set `is_blocked = true`.
   - Call `force_signout` / Supabase Auth Admin revoke sessions so active refresh/JWT tokens fail on next validation.
   - Verify `audit_log` (`AdminAuditLogPage`) for any modified `programs`, `session_links`, `site_settings`, or `profiles` roles during the compromise window.
2. Enforce mandatory TOTP MFA re-enrollment (`aal2`) across all `admin` accounts.

### 2.3 Disruptive User / Abusive Enrollment or Link Leak
1. Use Admin **Students** (`admin_set_blocked`) to block the user immediately — forward migration `20261207000001` automatically terminates active `video_sessions` alongside blocking `can_view_lesson()` and live-link RPC access.
2. Rotate affected `session_links` URL in **Live Sessions** if a Zoom/Meet link was leaked externally and notify enrolled students via Announcements.

---

## 3. Evidence Preservation & Audit Trail
- Export relevant rows from `audit_log`, Supabase Auth logs, Edge Function logs, Hostinger Apache access logs (`~/.logs` or hPanel), and `git log` snapshots **before** deleting malicious artifacts.
- Never paste raw tokens, PII, or full IP dumps into public issues or chat logs (use secret SHA-256 prefixes when correlating keys).

---

## 4. Notification & Recovery (DPDP Act 2023 Alignment)
1. **Regulatory & User Notice**: If a confirmed personal data breach affects Indian users under the Digital Personal Data Protection (DPDP) Act 2023, coordinate with legal counsel to notify the Data Protection Board of India and affected learners in clear plain language outlining scope, mitigation steps, and Grievance Officer contact details.
2. **Clean Rebuild & Redeploy**:
   - Trigger `pnpm release:hostinger` from a verified clean Git commit on `main`.
   - Deploy clean archives to Hostinger and re-run `pnpm smoke:prod`.
3. **Post-Incident Review**: Document timeline, root cause, missing control, and regression test added within 72 hours.
