# Architectural & Design Decisions (Step 1)
## ABrainoConscious Platform

---

## 1. Monorepo Scaffold & Tech Stack Architecture

- **Package Manager:** `pnpm` workspace v12 with `pnpm-workspace.yaml` isolating apps and shared packages.
- **Applications:**
  - `apps/landing` (Port 5175): Public marketing and conversion surface (`abrainoconscious.com`).
  - `apps/web` (Port 5173): Student portal with library, watch player, and community (`app.abrainoconscious.com`).
  - `apps/admin` (Port 5174): Creator control room for Naman (`admin.abrainoconscious.com`).
- **Packages:**
  - `packages/ui`: Shared React component library built with Tailwind CSS and Radix UI primitives.
  - `packages/shared`: Shared TypeScript types, Zod schemas, typed env loaders, and formatting utilities.
- **Services & Database:**
  - `services/video`: Placeholder README and ops specifications for the VPS Docker Compose stack (tusd, Fastify, FFmpeg, BullMQ, Redis, Caddy).
  - `supabase/`: Configured for upcoming database migrations and Edge Functions in Step 2.
- **Port Allocation:** Root script `pnpm dev` concurrently launches all three applications on their assigned ports (5173, 5174, 5175).

---

## 2. Image Pipeline Architecture (`pnpm images`)

- **Sharp Idempotent Engine:** Reads raw photographs from `assets/photos/` without modifying originals.
- **No Upscaling Rule:** Original source images (`logo.jpg` and `naman-header.jpg`) are 1280 × 720 px. Renditions are generated at 480px and 960px. Renditions at 1600px and 2400px are excluded to prevent artificial pixel interpolation and blurring.
- **Dual Next-Gen Formats:** Each rendition is encoded into both `AVIF` (effort 4, quality 75) and `WebP` (quality 80), keeping outputs under ~65 KB.
- **Instant Blur-Up Placeholders:** Each photo generates an embedded base64 WebP micro-thumbnail (~20px wide) directly into `generated-images.ts` and `index.json`, providing zero layout shift (CLS).
- **Public Mirroring:** Script automatically synchronizes generated images into each app's `public/img` directory for instantaneous static loading in development and production builds.

---

## 3. Visual System & The Hybrid Design Blend

Following `docs/design-research/`, the UI combines the strengths of Peterson Academy and Art of Conversation:
1. **Peterson Academy Influence:**
   - Cinematic base palette: Near-black teal (`#040C0E`), surface layers (`#081619`, `#0E2024`, `#152B30`).
   - Content presentation: Horizontal scrolling content rails with snap-scroll and arrows, 1-10 ranked Trending poster cards (`2:3` aspect ratio), generous vertical whitespace.
2. **Art of Conversation Influence:**
   - Emotional storytelling: Alternating warm cream paper bands (`#F7F4EB` background, `#EFECE1` cards) for the 6-panel everyday struggle stories and the 5 "Let's talk about YOU" empathy questions.
   - Conversion mechanics: 4 numbered how-it-works steps, numbered module cards (`01`, `02`, `03`), and persistent mobile `StickyCtaBar` appearing when users scroll past the hero.
3. **Naman Brand Chromatic Anchor:**
   - Primary Accent: Sampled saffron-amber (`#F5871F` / `#E87A00`) directly from Naman's circular logo badge, used for all primary CTAs, active badges, and focus rings.

---

## 4. Brand Copy & Audience Assumptions

- **Audience:** Indian students (university, competitive exams) and early-career professionals feeling mental fatigue, procrastination, and self-doubt, supplemented by global diaspora seekers.
- **Voice Guidelines:** The warm, honest mentor-friend. Grounded, conversational, calm, and jargon-free. Strictly no fake urgency, ticking red timer gimmicks, or guilt-tripping shame narratives.
- **Headline Choice:**
  - Selected Option 1: *"Master your mind, emotions, studies and habits — with a friend in your corner."*
  - Rationale: Transparently sets expectations across all four pillars while positioning Naman as a supportive, accessible mentor rather than an untouchable guru.
- **Claims Guardrails & Crisis Protocol:**
  - Strictly educational self-development platform; explicitly not clinical psychotherapy or psychiatric care.
  - No guaranteed exam marks, rank outcomes, or salary promises.
  - Emergency helplines (Tele-MANAS `14416`, KIRAN `1800-599-0019`) integrated into landing footer, web app `/support`, and emotional course headers. (Flagged for Naman to verify before launch).

---

## 5. Self-Hosted Video & Anti-Piracy Sizing Assumptions

- **Content Sizing:** 12 hours of launch content across 360p, 480p, and 720p HLS renditions requires ~25 GB of encrypted segment storage, plus ~50 GB for incoming raw video buffers.
- **Bandwidth Consumption:** 100 students completing a 12-hour 720p course consume ~1.3 TB monthly transfer.
- **Target Infrastructure:** Ubuntu 24.04 VPS with 4 vCPUs, 8 GB RAM, 200 GB+ NVMe SSD, and 4 TB+ monthly transfer (India/Singapore datacenter).
- **Security Boundaries:** Encrypted AES-128 HLS with tokenized key distribution, 1 active stream limit per account, segment download rate limiting (3-4x real time), and dynamic forensic watermarking with watermark session tracing.

---

## 6. Database Architecture & Protected Links Pattern (Step 2)

- **Protected Links by Design:**
  - `program_sessions` and `lessons` contain public metadata (title, description, timing, schedule, sort order).
  - Secret join URLs (`live_url`, `recording_url`) are stored exclusively in `session_links` (`session_id` FK).
  - Secret lesson media (`video_id`, `content_url`, `attachments`, `subtitles`) are stored exclusively in `lesson_media` (`lesson_id` FK).
  - Non-enrolled users and public visitors can query `program_sessions` and `lessons` without risk of leaking live Zoom/Meet/YouTube links or proprietary video IDs.
  - Access to `session_links` and `lesson_media` is strictly guarded by Row Level Security (RLS) calling `has_active_enrollment(program_id)` or `can_view_lesson(lesson_id)`.
- **Publishing Integrity Constraints:**
  - Enforced via database CHECK constraint:
    `CHECK (status != 'published' OR (price_paise IS NOT NULL AND thumbnail_url IS NOT NULL AND poster_image_url IS NOT NULL))`
  - Guarantees zero runtime visual bugs or missing card assets on the public landing page or web app library rails.
- **Single-Row `site_settings` Table:**
  - Primary key is boolean `id BOOLEAN PRIMARY KEY DEFAULT true CHECK (id = true)`, guaranteeing exactly one platform configuration row.
- **Atomic Idempotent Enrollment (`grant_enrollment`):**
  - Stored procedure executes in a single serializable transaction: verifies order, records payment, creates unique enrollment (`user_id, program_id`), records coupon redemption, creates congratulatory student notification, and returns enrollment row. Safe against concurrent webhook delivery and repeated client redirects.
- **Role & Security Definer Functions:**
  - `is_admin()`, `is_staff_or_admin()`, `has_active_enrollment()`, `can_view_lesson()` set strict `search_path = public` to prevent search path hijacking.
  - Profile privilege elevation (`profiles.role`, `is_blocked`) and direct enrollment modifications are locked by triggers that disallow client updates. Only service role or verified admins can modify roles or enrollments.

---

## 7. Multi-Admin Seeding & Remote Safety (ADMIN_EMAILS)

- **Multiple Admins via Comma-Separated `ADMIN_EMAILS`:**
  - Transitioned the administrative seed script from a single `ADMIN_EMAIL` to a parsed, trimmed, lowercased, and de-duplicated list in `ADMIN_EMAILS`.
  - Maintained backward compatibility by falling back to `ADMIN_EMAIL` if `ADMIN_EMAILS` is missing or undefined.
- **Passwordless Admin Bootstrap:**
  - Seeded admin accounts are created with email confirmed and without initial passwords. Admins authenticate via secure Google OAuth or Supabase Magic Link, preventing static credential leaks.
  - Idempotent execution: if the auth user or admin profile already exists, no destructive updates are performed.
- **Remote Project Safety Guardrails:**
  - The seed script verifies that `SUPABASE_URL` matches the CLI linked project ref (`supabase/.temp/project-ref` or `supabase/.temp/linked-project.json`).
  - Refuses execution if a mismatch is detected to prevent accidental mutations against incorrect environments.
  - Requires explicit confirmation via `--yes` when executing against remote databases.
- **Zero Key Leakage:**
  - The script suppresses verbose intermediate logs and prints only a clean summary of emails and outcomes (`created`, `promoted`, `already admin`). Secret keys and passwords are never emitted.

---

## 8. Authentication & Multi-App Identity (Step 3)

- **Browser Supabase Client with PKCE Flow:**
  - Standardized on PKCE flow with persisted sessions and URL session detection across all web environments.
  - Subdomain isolation: `apps/web` uses `storageKey: 'sb-web-auth'`, while `apps/admin` uses `storageKey: 'sb-admin-auth'`. Prevents session bleeding or token contamination across subdomains.
- **Dynamic Cross-App URL Helpers:**
  - `getAppUrl()`, `getAdminUrl()`, and `getLandingUrl()` dynamically read `VITE_ROOT_DOMAIN`.
  - In development: returns `localhost:5173`, `5174`, and `5175`.
  - In production: returns `https://app.${ROOT_DOMAIN}`, `https://admin.${ROOT_DOMAIN}`, and `https://${ROOT_DOMAIN}`.
  - Eliminates hardcoded URLs everywhere, including landing page CTA buttons.
- **Strict Open-Redirect & Program Intent Preservation:**
  - Implemented `sanitizeRedirectPath` and `sanitizeProgramSlug` with hostile-input unit tests (blocking `//evil.com`, `/\evil.com`, `javascript:`, data URIs, and UNC paths).
  - Preserves intent across the entire journey: visitor clicks "Join" -> `?program=<slug>` is retained through signup, email confirmation, Google OAuth, and onboarding -> lands directly on `/programs/<slug>`.
- **Pre-Created Admin OAuth Preservation:**
  - Updated triggers `handle_new_user()` and `handle_user_updated()`: when an administrator pre-created via `seed:admin` signs in with Google for the first time, their existing `profiles.role = 'admin'` is strictly preserved and never downgraded to `student`. Verified via pgTAP test suite.
- **Admin Security Defenses:**
  - Immediate role verification in `RequireRole` and `AdminLoginPage`: non-admin / non-staff users are immediately presented with an unmistakable "Access Denied" screen, automatically signed out, and prohibited from rendering admin views.
  - 30-minute idle session timeout with a 28-minute advance warning modal (`useAdminIdleTimeout`).
  - Client-side login throttling after 5 consecutive failed attempts (60-second cooldown timer).
  - Optional TOTP authenticator MFA (AAL2) via Supabase MFA APIs.
- **Onboarding & Deletion Request Data Architecture:**
  - Added `onboarding_completed_at`, `terms_accepted_at`, `goal_pillars TEXT[]`, and `referral_source` to `profiles`.
  - Created `account_deletion_requests` table with strict RLS (students insert and read own requests; admins read and update).

## Step 4: Admin Shell & Programs Manager Architecture (2026-11-04)

- **Client-Side HTML5 Canvas Image Pipeline & Metadata Stripping:**
  - **Zero EXIF / Privacy Protection:** All uploaded program images are drawn onto an off-screen HTML5 2D canvas and re-encoded directly to WebP. This client-side canvas re-encoding inherently strips camera metadata, EXIF, and GPS location coordinates without requiring server-side binaries or external services.
  - **Responsive Multi-Density Renditions:** Generates 3 responsive widths (480w, 960w, 1600w for 16:9 thumbnail/cover; 320w, 640w, 1000w for 2:3 streaming poster) stored under clean paths in `program-images` bucket (`programs/{id}/{role}-{width}.webp`).
  - **Magic Bytes File Inspection:** Validates real binary headers (`FF D8 FF` for JPEG, `89 50 4E 47` for PNG, `RIFF ... WEBP` for WebP) before canvas processing, rejecting renamed .exe files and malicious SVGs.
  - **Atomic Replacement Protocol:** When an asset is replaced, new files are uploaded first and verified before the database row is updated. Only after the row update succeeds are old storage paths deleted, preventing broken image URLs if network fails.
- **Publish Checklist & Guardrails:**
  - Client-side pre-flight checklist (`evaluatePublishChecklist`) checks title, unique slug, growth pillar category, 160-char short description, full description, valid price (or free), challenge schedule dates (ends_at > starts_at), thumbnail, poster, at least 3 learning outcomes, and at least 1 FAQ item.
  - Database constraint `check_published_program` acts as the ultimate gatekeeper, preventing any draft or invalid program from transitioning to `published`.
- **Admin Shell & Grouped Navigation:**
  - Clean grouped navigation with Core (Overview, Programs), Management (Sessions, Courses, Announcements, Students, Payments, Coupons), Site (Landing Editor, Community, Reviews), and System (Team & Roles, Settings, Anti-Piracy, Audit Log).
  - Role-based visibility: staff see reduced navigation (Team, Settings, and Audit Log are hidden from staff).
  - Mobile drawer support for 390px viewports.
  - Environment badges (`LOCAL`, `STAGING`, `PRODUCTION`) and `TEST MODE` banner prevent environment confusion.
- **Role Permissions & Audit Trail:**
  - Staff can view programs and edit drafts, but cannot delete programs, change prices on published programs, or publish without admin review.
  - PostgreSQL trigger `audit_programs` automatically captures all program operations (CREATE, UPDATE, DELETE) into the append-only `audit_log` table with full old/new diffs.
  - Dedicated read-only Audit Log dashboard for Super Admins.

---

## Step 5: Admin Live Sessions, Protected Links & Announcements Architecture (2026-11-05)

- **Protected Links Isolation & Zero-Leakage Guarantee:**
  - Non-secret metadata lives in `program_sessions` (title, description, IST schedule, status, platform, task title, task body, resources).
  - High-value secret join URLs (`live_url`, `recording_url`) live strictly in `session_links` (`session_id` FK).
  - Public visitors and non-enrolled students can browse curriculum schedules without ever selecting or leaking meeting links or video streams.
  - Row Level Security (RLS) on `session_links` allows student read access **only when all three conditions are satisfied**:
    1. Caller has an active enrollment (`has_active_enrollment(program_id)`).
    2. The live link has been formally published (`link_published_at IS NOT NULL`).
    3. Or the session has completed and the recording is marked visible (`recording_visible = true AND recording_url IS NOT NULL`).
- **Transactional RPC Synchronization (`upsert_session_with_links`):**
  - Session details and protected meeting links are updated inside a single PostgreSQL transaction function. If saving either `program_sessions` or `session_links` fails, the entire transaction rolls back, guaranteeing zero out-of-sync states.
- **Idempotent Fan-Out & Anti-Spam Deduplication (`publish_session_link`):**
  - When a live link is published with notification fan-out enabled, in-app notification rows are generated for all active enrollees.
  - Unique idempotency key `notification_dedupe_key` (`session_link:{sessionId}:{urlHash}:{userId}`) prevents spamming students if the publisher is clicked multiple times or network reconnects.
  - Modifying a previously published link prompts the creator: either update silently in-place without spamming, or force re-notify.
- **Scheduled Announcements Fan-Out via `pg_cron` (`fan_out_scheduled_announcements`):**
  - Announcements become visible to their audience based on `publish_at` and `expires_at` RLS windows automatically.
  - For in-app push notifications, a background SQL job runs every minute via `pg_cron` (with a safe exception fallback for cloud environments requiring dashboard extension enablement).
  - A manual "Run Fan-Out Now" RPC is provided for immediate testing.
- **2-Hour Missing Link Early Warning System:**
  - Optimized database index on `program_sessions (scheduled_at, status) WHERE status = 'scheduled'`.
  - When any upcoming challenge session begins in less than 2 hours and lacks a published live link, an unmistakable warning banner appears across all admin pages with a one-click jump to the link publisher.
- **Rate Limiting & Safety Guardrails:**
  - Database safety trigger blocks empty announcement bodies and caps bodies at 50,000 characters.
  - Creator rate limiting enforced: maximum 20 announcements per hour per creator account.

### Step 5 Bug Fixes & Resiliency Updates (2026-11-05)

- **Audit Log Column Alignment (`actor_id` vs `actor`):**
  - Resolved PostgreSQL runtime error 42703 (`column "actor" of relation "audit_log" does not exist`) across all Step 5 RPCs (`upsert_session_with_links`, `publish_session_link`, `fan_out_scheduled_announcements`, `generate_challenge_schedule`, `shift_challenge_schedule`) and the announcement safety trigger `check_announcement_safety_and_rate_limit()`.
  - Column name aligned to `actor_id UUID REFERENCES profiles(id) ON DELETE SET NULL` as defined in the core schema (`20261031000005_content_and_audit.sql`).
- **PostgREST RPC Function Parity & Overload Resolution:**
  - Added `save_session_with_links` and unified its 16-parameter signature (`p_program_id`, `p_day_number`, `p_title`, `p_scheduled_at`, `p_session_id`, `p_description`, `p_live_platform`, `p_status`, `p_task_title`, `p_task_body`, `p_resources`, `p_live_url`, `p_recording_url`, `p_recording_visible`, `p_is_link_published`, `p_notify_enrollees`).
  - Dropped obsolete 15-parameter overload of `upsert_session_with_links` to prevent PostgREST `PGRST203` ambiguous candidate function rejections.
- **Tiptap Link Extension Conflict Resolution:**
  - In `RichTextEditor.tsx`, configured `StarterKit.configure({ link: false })` to resolve `[tiptap warn]: Duplicate extension names found: ['link']`, ensuring only the customized `Link.configure({ openOnClick: false, HTMLAttributes: { rel: 'noopener noreferrer' } })` is active.
- **Transparent Technical Error Disclosure (`ErrorDetailsAlert`):**
  - Replaced generic and obfuscated error handling (`err instanceof Error ? err.message : '...'` which rendered `[object Object]` for PostgREST errors) with `extractAppError()` and `<ErrorDetailsAlert />`.
  - Directly displays PostgreSQL error codes (`42703`, `23505`, `P0001`), messages, details, and hints behind an expandable "Show details" accordion across sessions, schedule generation, shift, duplicate, and announcement forms.
- **IST Schedule Math & Calender Boundary Correctness:**
  - Scheduling engine operates natively in Indian Standard Time (`Asia/Kolkata`, UTC+5:30).
  - Schedule generation across month transitions (e.g. Oct 31 -> Nov 1) and leap years (Feb 28/29 -> Mar 1) uses UTC-normalized day offsets to prevent timezone drifts.

---

## Step 6: Student App Shell, Home, Library, Public Preview & Checkout Summary Architecture (2026-11-06)

- **Zero-Downtime Public Data Layer & RPC Fallback Strategy:**
  - Designed public data layer in `packages/shared/src/catalog.ts` (`fetchCatalog`, `fetchTrendingPrograms`, `fetchProgramPublicDetail`, `fetchPublicStats`).
  - Calls high-performance PostgreSQL RPCs (`get_catalog`, `get_trending_programs`, `get_program_public`).
  - To respect user deployment boundaries ("Do not run db:push; I will."), calls seamlessly fall back to direct Supabase PostgREST table queries (`programs`, `program_sessions`, `course_sections`, `lessons`, `reviews`) if Postgres reports `PGRST202` (function not yet migrated).
  - Both paths strictly select public non-sensitive columns, guaranteeing that `session_links` (`live_url`, `recording_url`) and `lesson_media` (`video_id`, `content_url`) are NEVER queried or leaked.
- **Client-Side Auth Singletons & Rendering Lifecycle:**
  - Supabase client is maintained as a strict module-level singleton in `packages/shared/src/supabase.ts` with dedicated storage key `sb-web-auth`.
  - Auth resolution is non-blocking: data components never invoke blocking awaits inside `onAuthStateChange`. Session state is fully resolved by `AuthProvider` before child queries fire.
- **Transparent Technical Error Disclosure (`ErrorDetailsAlert`):**
  - All catalog and program queries use `<ErrorDetailsAlert />` to surface PostgreSQL/PostgREST codes and messages transparently behind a development toggle, paired with calm user-facing inline retry buttons.
- **Accessible & Responsive Student Shell (`StudentLayout`):**
  - Integrated skip-to-content accessibility link targeting `#main-content`.
  - Top navigation includes brand logo, desktop links (Explore, My Programs, Community), quick search, support link, empty-state notification bell dropdown, and user menu dropdown with avatar initials.
  - Fixed mobile bottom navigation with Home, Explore, My Programs, Inbox, and Profile/Login.
- **Privacy-Friendly Lazy Video Trailer Loading:**
  - YouTube/Vimeo promo trailers load zero third-party tracking cookies or scripts upon page load.
  - Video iframes load via `youtube-nocookie.com` only after an explicit click on the poster preview.
- **Two-Way URL Filter Synchronization:**
  - Library (`/explore`) synchronizes all filter states (`category`, `search`, `type`, `price`, `sort`, `view`) bidirectionally with browser search params.
  - URLs can be shared, bookmarked, or refreshed without losing active filter criteria.
- **Step 7 Payment Isolation:**
  - `/checkout/:slug` enforces authentication (`RequireAuth`), displays transparent order breakdowns with Indian Rupee formatting (`formatPaise`), GST disclosures, a coupon placeholder, and an anti-piracy terms checkbox.
  - Payment execution is intentionally disabled with clear developer notice that Razorpay Checkout.js will be activated in Step 7.

---

## Step 8: Enrolled Student Experience & Admin Students Directory (2026-11-07)

- **Protected Live Links On-Demand & Temporal Join Window:**
  - Strict zero-leakage guarantee: `live_url` and `recording_url` live exclusively in the `session_links` table (protected by RLS requiring staff/admin role).
  - Enrolled students NEVER receive meeting URLs on initial page load, nor are meeting URLs rendered in HTML/DOM.
  - Links are resolved on demand via SECURITY DEFINER RPC `get_session_link(p_session_id)` when the student explicitly clicks "Join Live".
  - Temporal Join Window: Link is accessible only from 60 minutes prior to `scheduled_at` until 6 hours after `scheduled_at` (or immediately if `status = 'live'`). Outside this window, a calm branded modal informs the student of the exact IST opening time (`opens_at`) with a countdown.
  - Meeting links always open programmatically in a new browser tab with strict `window.open(url, '_blank', 'noopener,noreferrer')` isolation.
  - Clicking "Join Live" automatically and idempotently logs student attendance in `session_attendance` (`joined_at = NOW()`).
- **4-Step Daily Growth Checklist & Roadmap Journey:**
  - Active cohort challenge page (`/programs/:slug`) switches to Enrolled Journey Mode:
    1. *Watch*: Daily video lesson & contemplation.
    2. *Do Today's Task*: Interactive daily exercise toggle (`complete_task` RPC / `task_completions` table).
    3. *Attend Live Call*: Next session card with IST time, countdown, platform badge, and Join Live button.
    4. *Community Circle*: One-click transition to peer discussions.
  - Interactive full cohort roadmap displaying session numbers, titles, scheduled IST times, attendance checkmarks, task checkmarks, and recording launch buttons.
  - Certificate of Completion Milestone widget tracking $\ge$ 80% attendance + task completion.
  - Revoked access state: If an enrollment is revoked, students see a calm, dignified "Your Cohort Access Has Ended" notice.
- **My Programs Sanctuary (`/my-programs`):**
  - Welcome celebration card appears upon redirect with `?welcome=<slug>`.
  - Grouped cohort sections: Live Now (pulsing badge), Today's Sessions (IST timing), In Progress (progress rings), Upcoming, and Completed.
- **Home Page Hero Dynamic Replacement (`/`):**
  - Replaces generic marketing hero for enrolled students with Live Now session or Next Session countdown, and renders "Your Active Programs" rail above discovery rows.
- **Real-Time Inbox & Push Notifications (`/inbox`):**
  - Real-time Supabase WebSocket channel (`student-inbox-feed`) listening to PostgreSQL CDC changes on `announcements` and `notifications`.
  - Background resilience: tab visibility change triggers refetch, paired with a 60-second fallback polling interval.
  - Category filters: All, Unread, Announcements, Live Links.
  - Top header bell icon and mobile navigation bar reflect synchronized unread counts.
- **Payments On-Hold & Priority Interest Waitlist:**
  - In compliance with project boundaries (Razorpay on hold), paid checkouts render the primary CTA as disabled: `PAYMENTS OPEN VERY SOON` with note `Admissions Opening Very Soon`.
  - Priority interest registration captures email and optional phone (`payment_interest` table with localStorage fallback).
  - Free programs (`price_paise = 0`) enroll atomically via `enrollInFreeProgram` (`enroll_free` RPC) and route to `/my-programs?welcome=<slug>`.
- **Admin Students Directory & Access Controls (`/students`):**
  - Directory table supporting student search across name, email, phone, and UUID.
  - Manual enrollment modal allowing staff to enroll any student profile in any program with custom expiry dates and instant welcome notifications (`admin_enroll` RPC).
  - Access revocation dialog with optional administrative reason (`admin_revoke_enrollment` RPC).

---

## Step 10: Course Builder, Self-Hosted Video Infrastructure & HLS DRM Delivery (2026-11-16)

- **Zero-Dependency Self-Hosted Video Transcoder & DRM Stack (`services/video`):**
  - Rejected expensive SaaS DRM/hosting providers (Vimeo OTT, Cloudflare Stream, Mux, AWS Elemental MediaConvert) in favor of a containerized stack using Fastify, BullMQ, Redis, FFmpeg, and Tusd.
  - Generates multi-bitrate HLS ladders (360p, 540p, 720p, 1080p) dynamically constrained by source resolution to prevent artificial upscaling.
  - Video chunks are cut at 4-second intervals with aligned keyframes (`-g 96 -keyint_min 96 -sc_threshold 0`), and audio is normalized to AAC stereo at 128 kbps.

- **AES-128 Segment Encryption with Ephemeral In-Memory Key Delivery:**
  - Each transcoded video is encrypted using a unique cryptographically random 16-byte key (`crypto.randomBytes(16)`).
  - The raw encryption key is immediately encrypted with the server's `VIDEO_MASTER_KEY` (32 bytes) using **AES-256-GCM** (with unique 12-byte IV and 16-byte authentication tag) and stored in PostgreSQL (`video_keys`).
  - Raw keys are purged from disk and memory immediately after transcoding.
  - Key delivery endpoint (`/api/preview/key/:videoId`) requires a signed admin preview token (role: admin/staff, 15-minute expiry).
  - Keys are decrypted exclusively in-memory and streamed with strict anti-caching headers (`Cache-Control: no-store, no-cache, must-revalidate`, `Pragma: no-cache`).

- **Strict Database RLS Isolation of `video_keys`:**
  - Implemented `video_keys_deny_all` RLS policy on the `video_keys` table.
  - Anonymous callers, authenticated students, and even direct admin PostgREST queries are explicitly denied read and write access to `video_keys`.
  - Only the backend video service communicating with the Supabase `SUPABASE_SERVICE_ROLE_KEY` can access encrypted key blobs.

- **PostgreSQL RLS-Enforced Cascading Drip Content Architecture (`can_view_lesson`):**
  - Drip rules are enforced at the database level inside `can_view_lesson(p_lesson_id UUID)`:
    1. *Immediate Release:* Unlocks immediately upon valid enrollment.
    2. *Fixed Date Release:* Evaluated against IST timestamp `release_at`. Locked if `NOW() < release_at`.
    3. *Days After Enrolment:* Evaluated against individual student's enrolment timestamp (`enrollments.enrolled_at + release_offset_days`).
  - Cascading Rule: If a parent module/section is locked by a drip rule, all child lessons inherit the lock regardless of lesson-level settings.
  - Mirroring utility `evaluateLessonDripAccess` in `packages/shared` provides real-time client UI previews without bypass capabilities.

- **Multi-Course Bundles & Idempotent Enrolment (`admin_enroll`):**
  - Created `bundles` and `bundle_items` tables with RLS and dedicated management RPCs (`admin_list_bundles`, `admin_save_bundle`).
  - Extended `admin_enroll` to accept `p_bundle_id`. When enrolling a student in a bundle, the database automatically queries all included programs and idempotently generates or extends active enrollment records for each course.

- **Resumable Chunked Ingestion (`tus.io`) with Automatic Filename Cleanup:**
  - Ingestion utilizes the open `tus.io` protocol with 5 MB chunks, enabling pause, resume, and cellular network resilience for large video files.
  - Fastify handles `pre-create` (token validation, storage quota check, file signature validation) and `post-finish` hooks (magic-byte validation, atomic move to `/data/originals`, DB insertion).
  - Bulk uploader cleans complex raw filenames (e.g. `01 - Introduction_to_Pranayama_v2.mp4` -> `Introduction to Pranayama`) and automatically scaffolds draft lesson entries.

- **Pre-Flight Course Launch Checklist:**
  - Implemented 6-point pre-publish validation gate verifying title/description, pricing, cover imagery, section existence, published lessons, and video readiness before permitting course publication.


- **SECURITY DEFINER Administrative Procedures with Explicit `search_path` Isolation:**
  - Implemented 14 administrative database RPCs: `admin_list_students`, `admin_get_student`, `admin_set_blocked`, `admin_list_orders`, `admin_revenue_stats`, `admin_attendance_report`, `admin_dashboard_stats`, `handle_deletion_request`, `validate_coupon`, `admin_list_reviews`, `admin_moderate_review`, `admin_delete_review`, `admin_update_site_settings`, `get_public_site_settings`.
  - Every procedure explicitly defines `SET search_path = public` to prevent malicious search path hijacking.
  - Role verification guards (`is_admin()` or `is_staff_or_admin()`) are enforced at the very beginning of each function block, rejecting unprivileged callers with `403 Forbidden` or `insufficient_privilege`.

- **Student Account Suspension & Session Termination (`assert_user_not_blocked`):**
  - Created reusable security assertion helper `assert_user_not_blocked(p_user_id)` and hooked it directly into all student-facing RPCs (`get_session_link`, `complete_task`, `submit_review`).
  - When an administrator blocks a student profile (`profiles.is_blocked = true` with mandatory reason), all student session requests immediately reject with `403 Forbidden: User account has been suspended`.
  - Student web application detects suspension state and switches to a calm, dignified "Account Paused" holding screen providing support referral links.

- **Deno Edge Function Team Administration (`manage-team`):**
  - Created standalone microservice with JWT authentication (`supabase/functions/manage-team/index.ts`).
  - Enforces three critical security invariants:
    1. *Last Administrator Lock:* Rejects any demotion or deletion that would leave the platform with 0 active administrators.
    2. *Self-Demotion Lock:* Prevents active administrators from demoting or removing their own active credentials.
    3. *Automatic Audit Logging:* Logs every team modification (`add_member`, `change_role`, `remove_member`) directly into `audit_logs` with before/after state diffs.
  - Revoking team privileges drops the user back to standard student role without destroying their profile data.

- **Promotional Engine & Real-Time Coupon Simulator:**
  - Database-level validation triggers enforce uppercase coupon codes and uniqueness.
  - Client and RPC discount calculations (`calculateCouponDiscount`, `validate_coupon`) strictly support both percentage (1% to 100%) and flat amount discounts (in paise), verifying program applicability, minimum spend thresholds, and expiry timestamps in Indian Standard Time (IST).
  - Implemented an interactive "Test This Coupon Simulator" modal in Naman Studio, allowing administrators to preview exact checkout calculations before circulating codes on public channels.

- **Formula Injection Defense in Tabular CSV Exports:**
  - Implemented `escapeCsvCell()` in shared utilities.
  - Prefixes any cell starting with formula trigger tokens (`=`, `+`, `-`, `@`, `\t`) with an apostrophe (`'`), preventing remote code execution (RCE) and data exfiltration vulnerabilities when CSV exports are opened in spreadsheet applications.

- **Strict Boundary: Payments On-Hold Architecture:**
  - Complied strictly with project constraints deferring Razorpay payment processing.
  - Financial overview cards display real ₹0 values with transparent "Payments coming soon" badges.
  - Action buttons (Refund, Invoicing, Gateway Reconciliation) are permanently disabled with explicit contextual explanations.
  - Activated "Student Payment Interest" demand panels across Overview and Payments pages, capturing pre-launch customer demand per cohort.

- **Platform Settings & Public Legal Document Synchronization:**
  - Singleton `site_settings` table stores brand assets, invoicing configuration, legal documents (Terms of Service, Privacy Policy, Refund Policy), medical disclaimers, and whitelisted live-link hosts (`zoom.us`, `meet.google.com`, `youtube.com`, `youtu.be`).
  - Student application dynamically serves `/terms`, `/privacy`, `/refund-policy`, and `/support` using live data fetched via `get_public_site_settings()`, falling back to compliant static legal text if the database is unpopulated.
  - Platform Maintenance Mode toggle gracefully halts student application access with a calm branded notice while preserving uninterrupted administrative control room access.

---

## Step 10 Architecture Amendment: Course-Level Imagery & Lesson Thumbnail Removal (2026-11-19)

- **DECISION: Removal of Lesson-Level Thumbnails & Auto-Extracted Candidate Frames:**
  - Individual lessons do **not** have thumbnails. Only the course itself possesses visual assets.
  - **Rationale**: Individual lesson thumbnails created redundant visual clutter, complicated lesson authoring, and added unnecessary transcode latency due to extracting and encoding multiple candidate frames at various timestamps via FFmpeg.
  - **Transcode Worker Optimization**: Removed candidate thumbnail extraction from `services/video` (`transcoder.ts`, `worker.ts`, `ops.ts`, `server.ts`). Transcode jobs now focus purely on multi-bitrate HLS encoding with AES-128 encryption, running faster and with fewer failure modes.
  - **Database Forward Migration (`20261119000001_remove_lesson_thumbnails.sql`)**: Safely drops `lessons.thumbnail_url`, `lessons.thumbnail_srcset`, `videos.thumbnail_candidates`, and `videos.thumbnail_path`. Rewrote `admin_get_course_content` and `admin_save_lesson` RPCs without lesson thumbnail parameters. Section and bundle thumbnails remain untouched per specifications.
  - **Player Poster Fallback**: When video players render in admin preview or the student app, the video player poster automatically falls back to the course thumbnail (`programs.thumbnail_url`).
  - **Clean Student UI**: Lessons in the student curriculum are presented with a clean video icon, lesson title, formatted duration, and free preview badge without distracting placeholder images.

- **Course Visuals in Course Builder & Creator Flow:**
  - Added "Course Images" button and header preview chips (16:9 Thumbnail, 2:3 Streaming Poster, "Needs Visuals" indicator) directly in the Course Builder header alongside the Publish Checklist.
  - Modal (`AdminCourseImagesModal.tsx`) provides upload and management for:
    1. **Catalog Thumbnail (16:9, required to publish)**: Library cards, player poster fallback, search results.
    2. **Streaming Poster (2:3, required to publish)**: Vertical poster for browse carousels and trending shelves.
    3. **Hero Banner (wide, optional)**: Atmospheric page header.
  - Incorporates the Step 4 safe image pipeline: magic bytes verification, client-side canvas re-encoding (EXIF stripped), multi-resolution WebP generation, storage in `program-images` bucket, and live multi-surface preview switcher (*Catalog Card*, *Trending Poster*, *Course Hero*).
  - Also embedded thumbnail and poster uploads in the "Create Video Course" dialog (`AdminCoursesPage.tsx`) using a scrolling modal body layout and sticky footer.
  - Publish checklist strictly enforces presence of both Course Thumbnail (16:9) and Streaming Poster (2:3), blocking publication with explicit guidance if either is missing.

---

## Step 11 (Lean Version): Protected Student Video Player, Device Limits & Settings Controls (2026-11-25)

- **Student Video Player (`apps/web/src/pages/CourseWatchPage.tsx`):**
  - HLS.js adaptive streaming (low/mid start + manual/auto quality, 0.5x–2x speeds, ±10s skip, buffered seek bar, WebVTT subtitles with `c` shortcut, keyboard shortcuts, local speed/volume persistence, cancelable autoplay-next countdown, mobile curriculum drawer, notes & signed attachment downloads after enrolment check).
  - Guest free-preview visitors receive a calm signup/sign-in prompt preserving return URL.
  - 10-minute signed HMAC tokens rotated every 60s via `video-heartbeat`, 10s periodic `lesson_progress` persistence with 90% completion detection, 10-minute pause timeout, tab-sleep & offline reconnect handling, and `navigator.sendBeacon` cleanup via `end-playback`.
- **DOM-Protected Moving Watermark:**
  - Displays student name, masked email, and short session code inside the player container (active in fullscreen, clamped away from bottom control bar).
  - Guarded by both `MutationObserver` and periodic bounding-box/computed-style/occlusion checks, pausing playback and reporting `watermark_tampering` on tampering.
- **Self-Hosted Video API & Redis Anti-Scraping:**
  - `/student/*` endpoints (`master.m3u8`, rendition playlists, segments, subtitles, keys) enforce Origin/Referer allow-lists, per-IP/per-token limits, strict student role isolation, `Cache-Control: private` on segments, `no-store` on keys/playlists, and in-memory decrypted key caching.
  - Redis session state flags & throttles (HTTP 429) >4x sustained scraping or requests >60s ahead of declared position, logging counters-only `piracy_flags` rows.
- **Minimal Admin Controls (No Separate Piracy Dashboard / Watermark Trace / Video Analytics):**
  - Consolidated playback protection controls (`watermark_enabled`, `watermark_opacity`, `watermark_interval_seconds`, `max_devices`, `max_concurrent_streams`), read-only recent flags list, and live **Active Streams Now** (`admin_end_stream`, `admin_force_signout`) directly inside **Settings > Playback Protection**.
  - Added per-student **Devices** management (`admin_list_user_devices`, `admin_remove_device`, `admin_force_signout`) inside the **Students** detail drawer.
  - Applied Step 11 schema/RLS/RPC cleanup & alignment via forward migration `20261125000001_step11_lean_player_fixes.sql` without modifying already-applied migrations.











## Step 11 verification on 27 November 2026

The owner confirmed the original preview issue resolved. Five generated sources cover audio, silence, portrait 1080p, landscape 1080p and two minutes of footage. All five passed ffprobe and Chromium regression checks, then passed the real admin Re-process action through Caddy. Start times ranged from 385 to 1496 ms. Each played through and sought successfully with zero console errors. Multi-rendition clips changed quality. Sanitized request evidence is in docs/qa-step11/admin-preview-requests.json.

The encoder preserves aspect ratio without upscaling, resets timestamps, supplies AAC audio, and creates independent four-second HLS segments with H.264 Main level 4, yuv420p and 30 fps. Legacy six-second media remains supported. Preview Retry requests a new stream in place and a ten-second watchdog exposes sanitized diagnostics in development.

Student tickets last five minutes and renew on the heartbeat. Native HLS uses authenticated path routes with renewal. iPhone Safari still needs a physical-device check.

Migration 20261127000001 serializes stream starts per account and device removal quota checks. It was rehearsed on a fresh local database. Both playback pgTAP suites passed. Seven older database suites still fail or stop early, including obsolete program columns, a missing test helper and an enrolled live-link assertion. Remote migration history remains blocked by HTTP 403. This validation does not establish launch readiness.

## Step 13 Architecture & Decisions (30 November 2026)

### 1. Temporary Google-Only Student Auth Switch (`VITE_EMAIL_AUTH_ENABLED`)
- **Decision**: Default `VITE_EMAIL_AUTH_ENABLED` to `false` in `apps/web` and `apps/admin` (`apps/web/.env.test` sets `true` so existing Playwright email auth flows continue running locally without mocking Google OAuth).
- **Rationale**: Supabase's built-in mailer is strictly rate-limited and only delivers to project team members until custom SMTP (Resend) is configured. When `false`, student `/login` and `/signup` display **Continue with Google** exclusively (preserving `?program=` query attribution), and `/forgot-password`, `/reset-password`, and `/verify-email` redirect cleanly to `/login?notice=email_disabled`. Admin login continues to surface Google OAuth first with an emergency password fallback toggle. Flipping `VITE_EMAIL_AUTH_ENABLED=true` post-Resend restores student email signup/reset without code changes.

### 2. Landing Bundle Splitting & Lightweight PostgREST Client
- **Decision**: Split marketing-only UI components into lightweight `@abrainoconscious/ui` subpath exports (`landing`, `landing-hero`, `landing-dialog`, `landing-legal`) with a Zod-free runtime helper (`landing-runtime.ts`) and replaced `@supabase/supabase-js` on `apps/landing` with a dedicated `PostgrestClient<Database>` wrapper (`createLandingRestClient`).
- **Rationale**: Anonymous public landing routes only read public/published RPCs and submit waitlist interest — they do not need GoTrue auth, Realtime, Storage, Tiptap, FloatingUI, or Zod validation at startup. Combined with non-blocking Google Fonts (`display=optional`), image dimension/priority hints, and `content-visibility: auto` on below-the-fold sections, Mobile Lighthouse scores on `apps/landing` reached **94 Performance, 100 Accessibility, 100 Best Practices, 100 SEO**.

### 3. Draft / Private Preview / Publish CMS & Public RLS Hardening
- **Decision**: Added draft vs published separation on `site_content`, expiring SHA-256-hashed `landing_preview_tokens` (`get_landing_preview_content`), `testimonials.is_sample` / `is_published` filtering, and restricted direct anonymous reads of `site_settings` in `20261128000001_landing_cms_and_content_security.sql`.
- **Rationale**: Cross-origin previews between `admin` and `landing` cannot share localStorage or Admin session cookies, so short-lived hashed tokens enable safe inspection on `/preview?token=...` (marked `noindex, nofollow` and excluded from `sitemap.xml`) before publishing to live visitors. Public `site_settings` access goes through `get_public_site_settings()` so internal operational settings remain protected, and all Admin CMS mutations log diffs through `log_admin_audit`.

### 4. Legal Drafts, Crisis Helplines & Role Separation
- **Decision**: Seeded `/privacy`, `/terms`, `/refund-policy`, and `/support` (`Tele-MANAS 14416 / 1800-891-4416`, `KIRAN 1800-599-0019`, `Vandrevala`) with explicit pre-launch verification notices, and restricted Legal & Helplines edits to `Super Admin` (`admin`) while letting `Staff` prepare landing copy drafts and testimonials/FAQs.
- **Rationale**: Allows editorial delegation without letting non-admin staff alter compliance disclosures or emergency helpline numbers unreviewed before launch.

---

## Step 14: Hostinger Static Hosting & Free Challenge Launch Readiness (4 December 2026)

### 1. Hostinger Static Hosting vs Vercel
- **Decision**: Replaced Vercel as the active production target with three static Vite/React SPAs built with `--mode production` and packaged cleanly for Hostinger (`abrainoconscious.com`, `app.abrainoconscious.com`, `admin.abrainoconscious.com`) via `scripts/release-hostinger.mjs`, retaining `vercel.json` purely for portability.
- **Rationale**: Launches directly on Naman's existing Hostinger hosting plan using standard `.htaccess` rules (HTTP->HTTPS + `www`->root canonical 301 redirect, strict CSP without `unsafe-eval`/`localhost`, `X-Robots-Tag: noindex, nofollow` on app/admin and `/preview`, dotfile/env/source-map denial, missing-asset 404s before SPA fallback, and immutable asset / no-cache HTML headers).

### 2. Feature Switches for Safe Partial Launch (`VITE_PAYMENTS_ENABLED`, `VITE_VIDEO_COURSES_ENABLED`, `VITE_EMAIL_AUTH_ENABLED`)
- **Decision**: Preserved all existing Razorpay, Order, Coupon, and Self-Hosted Video/Player implementations while gating them cleanly behind `VITE_PAYMENTS_ENABLED=false`, `VITE_VIDEO_COURSES_ENABLED=false`, and `VITE_EMAIL_AUTH_ENABLED=false` (verified by strict `assertProductionClientEnv` inside every app's `vite.config.ts`).
- **Rationale**: Lets the platform launch its first free live challenge reliably by 6 December 2026 using Google OAuth, `enroll_free`, live session links, and daily tasks without exposing half-configured billing, rate-limited built-in emails, or unprovisioned video server endpoints (`services/video` Windows host lacks FFmpeg; Linux VPS deferred post-launch).

### 3. Security & Concurrency Hardening (`20261204000001_step14_security_and_free_challenge_hardening.sql`)
- **Decision**: Added forward migration closing privilege-escalation and data-exposure gaps discovered during Step 14 security audit: blocking suspended users (`is_blocked = false` in `has_active_enrollment` + `protect_profile_fields` `blocked_*` guards + non-empty JWT email fallback), atomic seat locking (`SELECT ... FOR UPDATE`) and re-enrolment/price/status/deadline guards in `enroll_free`, removing `orders_insert_own`, gating `grant_enrollment` to `service_role`/admin, dropping legacy draft-leaking `announcements_select_published`, blocking student review self-approval via `protect_review_moderation`, gating `get_program_enrolled` to active enrolled callers, restricting public `certificates` table reads in favour of minimal `verify_certificate(p_certificate_number)`, requiring active enrollment in `complete_task`/`task_completions`, hardening `manage-team` CORS against suffix spoofing/wildcard fallback, and sanitizing every HTML/href render path via `sanitizeRichText`/`sanitizeHref`.
- **Rationale**: Guarantees server-enforced integrity under concurrent launch traffic (verified with 8 parallel `enroll_free` calls on `max_seats = 2`) without altering any already-applied remote migrations.


---

## Email Authentication, Password Recovery & Team Lifecycle Upgrade (7 December 2026)

### 1. Password Complexity, Verification & Recovery Link Routing
- **Decision**: Standardized `StrongPasswordSchema` at 12+ characters with uppercase, lowercase, digit, and special character requirements across client schemas, GoTrue (`supabase/config.toml`), and Edge Functions (`manage-team`). Fixed the production password-recovery landing defect by tracking `PASSWORD_RECOVERY` events in `AuthProvider`, parsing `token_hash` + `type` (`recovery` / `invite` / `email_change`) inside `processOAuthCallback()`, intercepting root `/` tokens in `AppContent`, and exempting `/reset-password` from the `VITE_EMAIL_AUTH_ENABLED=false` redirect gate so Supabase Dashboard recovery emails always work.
- **Rationale**: Prevents recovery links from dropping authenticated sessions onto `/programs` or `/login`, protects passwordless Google accounts when adding a backup password in Student Profile (`ProfilePage`), and prepares production cutover alongside existing Resend custom SMTP (`mail.abrainoconscious.com` / `noreply@mail.abrainoconscious.com`, documented in `docs/EMAIL-SETUP.md`).

### 2. Enterprise Team Provisioning & Forced First-Login Password Enforcement (`20261208000001_email_auth_and_team_upgrade.sql`)
- **Decision**: Added `must_change_password`, `temp_password_issued_at`, `password_changed_at`, and `invited_at` on `public.profiles`, guarded directly via `protect_profile_fields()` and cleared automatically by `trg_sync_user_password_change` on `auth.users(encrypted_password)` updates. Updated `is_admin()`, `is_staff_or_admin()`, `publish_session_link()`, `save_session_with_links()`, and `manage-team` to enforce `must_change_password = false` and surface explicit `ACCOUNT_SUSPENDED` / `PASSWORD_CHANGE_REQUIRED` errors. Upgraded `AdminTeamPage` and `manage-team` to support Invite Email (`inviteUserByEmail`) or Temporary Password (`email_confirm: false` + server email verification), safe existing-user promotion without password overwrite, block/unblock across email + Google OAuth (`ban_duration` + `admin_force_signout`), one-time credential copy, and self/last-active-admin protections.
- **Rationale**: Guarantees temporary-password onboarding and blocked-account revocation are enforced by Postgres RLS and GoTrue rather than UI routing alone.

### 3. Enrolled Student Daily Checklist Removal
- **Decision**: Removed the fixed static 3-step `Your Daily Growth Checklist` card from `apps/web/src/pages/ProgramPage.tsx` and updated `docs/STUDENT-LIVE.md` while keeping admin-authored daily tasks (`complete_task`), live links, attendance tracking, recordings, resources, and certificate progress calculations intact.
- **Rationale**: Eliminates redundant static chrome without disrupting program progress metrics or historical student records.
