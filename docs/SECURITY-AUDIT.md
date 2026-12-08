# ABrainoConscious Pre-Launch Security Audit

**Audit Scope:** Full-stack pre-launch cybersecurity audit across Supabase PostgreSQL/RLS/RPCs, Deno Edge Functions, video microservice (`services/video`), shared client helpers, Apache `.htaccess` configurations, Vite builds, CI/CD, and production dependencies.  
**Remote Supabase Project:** `qwzmonsevvpbxvclnlhw` (left untouched during local remediation; pending forward migration `20261207000001_prelaunch_security_hardening.sql`).  
**Last Verified:** 7 December 2026

---

## 1. Critical & High Remediations Implemented

### 1.1 Edge Functions & Video Token Cryptography (`supabase/functions/`, `services/video/`)
- **Strict Origin Allowlist & Preflight Enforcement (`buildCorsHeaders`, `isOriginAllowed`)**: Replaced wildcard `Access-Control-Allow-Origin: *` and loose `.endsWith` origin checks in `supabase/functions/admin-preview-token/index.ts`, `create-video-upload/index.ts`, and `delete-video/index.ts` with explicit origin allowlist validation returning HTTP `403` for disallowed origins.
- **Removal of Hardcoded Fallback Secrets**: Removed fallback secret literals (such as `"fallback-secret"` in `report-flag/index.ts`, and fallback secrets/tokens across `admin-preview-token`, `create-video-upload`, `delete-video`, and `services/video/src/config.ts`). Handlers and production startup fail closed (`500` or boot termination in `NODE_ENV=production`) when `VIDEO_TOKEN_SECRET`, `VIDEO_MASTER_KEY`, or `SERVICE_ROLE_TOKEN` are missing.
- **Upload/Playback Token Domain Separation (`_shared/video-tokens.ts`, `services/video/src/crypto.ts`)**: Enforced finite positive `expires_at` (`token_malformed` if `0` or absent) and blocked role/scope confusion inside `verifyUploadToken`. Added UTF-8 safe `utf8ToBase64()` helper.
- **Trusted Client IP Extraction (`extractClientIp`)**: Prioritized CDN/proxy-verified `cf-connecting-ip` > `x-real-ip` > `x-forwarded-for` in `video-tokens.ts` and `manage-team/index.ts` to mitigate `X-Forwarded-For` spoofing on audit/rate-limit records.
- **JSON Parse & Error Scrubbing**: Wrapped `req.json()` in `try/catch` (`400`) where unguarded and stripped raw internal exception messages (`err.message`) from `500`/`502`/`503` JSON responses across Edge Functions and `services/video/src/server.ts`.
- **Upload / Delete Authorization Hardening**:
  - `create-video-upload`: verifies `status === 'uploading'` (`409` on duplicate/completed uploads).
  - `delete-video`: restricted execution to `admin` role and fails closed (`502`) when backend video deletion returns an error.
  - `end-playback`: added `[functions.end-playback]\nverify_jwt = false` in `supabase/config.toml` so browser `navigator.sendBeacon` teardown requests reach the handler, which validates `access_token` explicitly via `supabaseAdmin.auth.getUser`.
  - `services/video`: added UUID validation + path traversal confinement (`ops.ts`, `server.ts`), enforced `video.status === 'uploading'` and `uploadSize <= payload.allowed_size` in `evaluatePreCreate`, required valid upload tokens + confined incoming paths in `handlePostFinish`, and enforced `timingSafeEqual` + `!profile.is_blocked` in `requireOpsAuth`.

### 1.2 PostgreSQL, RLS & RPC Hardening (`supabase/migrations/20261207000001_prelaunch_security_hardening.sql`)
- **Caller Authorization on `assert_user_not_blocked(UUID)`**: Restricted direct execution to `service_role`, self (`auth.uid()`), or verified `admin`/`staff`; revoked `PUBLIC` and `anon`.
- **`can_view_lesson(UUID)` Order-of-Checks & Publication Guard**: Enforced `is_blocked` verification **before** granting `is_free_preview` access, and joined `programs` requiring `deleted_at IS NULL AND status IN ('published', 'live', 'completed')`.
- **Table RLS Tightening**:
  - `lessons` (`lessons_select_authorized`), `session_links` (`session_links_select_staff`), `coupons` (`coupons_select_staff`), `piracy_flags` (`piracy_flags_select_admin`), `lesson_progress` (`can_view_lesson`), `session_attendance` (published program + active enrollment + join window), and `quiz_questions` / `quiz_attempts` (staff-only writes; student read-only own attempts).
  - Removed insecure direct client `session_links` / `session_attendance` fallback reads from `packages/shared/src/enrolled.ts` (`requestSessionLiveLink`, `requestSessionRecording`). Updated `supabase/tests/database.test.sql` accordingly.
- **Anti-Tamper Triggers**:
  - Updated `protect_review_moderation()` to reset `status = 'pending'` and `is_published = false` whenever a student edits `rating`, `title`, or `body` (preventing post-approval review vandalism).
  - Added `protect_account_deletion_requests()` trigger so non-staff users cannot tamper with approval status or `admin_note`.
- **Inbox, Notification & Enrollment RPC Hardening**:
  - Hardened `get_inbox()`, `get_unread_counts()`, `mark_announcement_read()`, `mark_notification_read()`, and `mark_all_read()` with `is_draft = false`, active `access_until`, `assert_user_not_blocked()`, `SET search_path = public, pg_temp`, and `REVOKE ALL FROM PUBLIC, anon`.
  - Aligned `check_announcement_safety_and_rate_limit()` with `'CREATE'`.
  - Hardened `get_catalog()` & `get_program_public()` to hide archived/deleted programs from unauthorized callers and include `release_mode` / `release_offset_days`.
  - Hardened `enroll_free()` (`ends_at` expiration enforcement), `register_payment_interest()` (published program check + phone overwrite protection), `record_video_heartbeat()` & `end_video_session()` (clamped position `[0, video.duration_seconds]`), `admin_revoke_enrollment()` & `admin_set_blocked()` (immediate active `video_sessions` termination), and dropped the legacy 16-argument `upsert_session_with_links()`.

### 1.3 Client Sanitization, HTTP Headers & Build Pipeline
- **XSS / Link Hygiene (`packages/ui/src/lib/sanitizeRichText.ts`)**: Allowed strictly validated `tel:` / `mailto:` links inside `sanitizeHref()` while continuing to reject `javascript:` / `data:` schemes; hardened SSR regex stripping to neutralize `<object>`, `<embed>`, `<svg>`, `<form>`, and `<style>` tags alongside `<script>`.
- **Apache Security Headers (`apps/*/public/.htaccess`)**:
  - Updated `Strict-Transport-Security` to `"max-age=31536000"` over HTTPS (`X-Forwarded-Proto: https`) **without** `includeSubDomains` or `preload`, protecting unmanaged subdomains or temporary preview hosts while preserving Hostinger HTTPS.
  - Set `X-XSS-Protection "0"` per modern OWASP guidance (preventing XSS-auditor side-channel quirks in legacy browsers).
  - Expanded `<FilesMatch>` deny rules to block `.ht*`, `.env*`, `.git*`, `.zip`, `.tar.gz`, `.tgz`, `.sh`, `.db`, `.sqlite`, `package.json`, etc.
  - Added `ErrorDocument 404 /404.html` and replaced catch-all rewrite on `apps/landing` with an explicit public route whitelist returning true HTTP `404` on unknown paths.
- **CI Dependency Gate (`.github/workflows/ci.yml`)**: Added `pnpm audit --prod --audit-level=critical` plus asset & HSTS verification checks.

---

## 2. Accepted / Deferred Risks & Production Dependencies

| Package / Item | Severity | Details | Disposition |
| --- | --- | --- | --- |
| `zod` (`<4.6.6`, advisory `GHSA-mrhx-c7xc-m3w5`) | High (`pnpm audit --prod --audit-level=low`) | Memory exhaustion risk on unconstrained oversized collections (`>=4.6.6` requires Zod v4 major bump). `pnpm audit --prod --audit-level=critical` reports 0 critical vulnerabilities. | **Deferred / Mitigated**: Existing schemas enforce string/array `.max(...)` bounds; schedule major Zod v4 migration post-challenge launch. |

---

## 3. Verification Summary

| Check | Outcome | Notes |
| --- | --- | --- |
| `pnpm db:reset; pnpm db:test; pnpm db:drift` | **Passed** | pgTAP: `Files=13, Tests=242` (including 14 new hardening tests); `check:schema-drift` passed (`29` assertions). |
| `node scripts/verify-security.cjs --local` & `step14-verify-db-security-and-concurrency.mjs` | **Passed** | `8/8` and `11/11` checks green against local Supabase. |
| `pnpm fn:test` | **Passed** | Deno Edge Function suite: `45 passed \| 0 failed` (`video-tokens.test.ts` 39, `manage-team.test.ts` 6). |
| `services/video` Vitest (`video-service`, `cross-tokens`, `student-playback`) & `tsc --noEmit` | **Passed** | `3 test files (43 tests)` + TypeScript check exit `0`. (`caddy-tusd` / full integration require Docker video stack.) |
| `httpd:2.4-alpine` `.htaccess` HTTP probes + `smoke-test-prod.mjs` | **Passed** | `24/24` direct `.htaccess`/404/HSTS/sensitive-file checks + `160/160` smoke assertions across Landing, Web, Admin. |
| `supabase migration list --linked` | **Verified Read-Only** | Remote (`qwzmonsevvpbxvclnlhw`) unchanged; `20261207000001` ready to push explicitly before launch. |
