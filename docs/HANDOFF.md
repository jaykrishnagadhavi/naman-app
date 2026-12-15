# ABrainoConscious Platform: Handoff Brief

Save this as docs/HANDOFF.md in the repo, next to docs/SPEC.md. It lets a new coding agent (Codex, or a fresh Claude chat) continue exactly where we stopped. It contains no secrets.

## 0. Paste this first message into the new agent

> Read docs/HANDOFF.md and docs/SPEC.md fully, then inspect the repository (git log, folder tree, migrations list, package scripts, docs/ folder, the schema-drift and QA reports if present). Do not change anything yet. Report back in plain language: (1) what is built and working, (2) what is half-done or unverified, (3) what is broken, (4) which migrations exist and whether the remote Supabase project matches them, (5) what you recommend we do next. Then wait for my instruction. Follow every rule in section 8 of HANDOFF.md from now on. Never print or commit secrets.

If the agent supports an AGENTS.md file in the repo root, copy sections 8 and 9 of this brief into it so the rules load automatically.

## 1. The project in one paragraph

A three-surface platform for ABrainoConscious, a YouTube channel and self-growth education brand run by Naman. It helps people grow emotionally, mentally, academically and personally (these four pillars are the program categories). The builder is Jaykrishna (a self-taught JavaScript developer, agency Flowstate Digital, based in Jamnagar), building it for Naman as a client. The platform has a public landing page, a student app and an admin panel where Naman controls everything: challenges and courses, the daily live link, announcements, students, coupons and the course builder with self-hosted protected video.

- abrainoconscious.com: public landing page (the correct spelling has an 's' in 'conscious'; an old misspelling without it appeared in places and must never come back)
- app.abrainoconscious.com: student app
- admin.abrainoconscious.com: admin panel
- video.abrainoconscious.com: self-hosted video server (planned for a VPS)

The domain is configuration only: VITE_ROOT_DOMAIN in the apps and ROOT_DOMAIN in functions and the video service. It is the bare domain, no https://, no www.

## 2. How to work with the user

- The user is capable but not a deep backend expert, and works on Windows with Docker Desktop and pnpm. Give exact, click-by-click instructions for anything manual, one step at a time when asked, and wait for the word 'done' when they ask for that.
- Explain causes in plain language. Keep replies tight.
- The user is under heavy deadline pressure (wants to launch within about 2 days of the last message) and wants to cut scope, not quality of the core. Be honest about risk. Do not promise what cannot be delivered.
- Never ask the user to paste secrets into chat. If they paste one by accident, tell them it is exposed and must be rotated.
- The user previously pasted real secrets into chat (a Supabase secret key, the video token secret, the video master key, and the old project's keys). All of them must be rotated before launch or before any real student data exists. Remind them at launch.

## 3. Accounts and ownership

| Service | Owner | Notes |
| --- | --- | --- |
| Supabase project qwzmonsevvpbxvclnlhw (Mumbai) | Naman's account | The old project pvmbqcyodkqaplivbxiq is retired and must be deleted |
| Google Cloud project (OAuth) | Naman's account | Consent screen is in Testing mode with test users; must switch to Production before launch |
| Razorpay | Naman | ON HOLD: no keys yet (KYC pending). Test mode first |
| Resend (email SMTP) | Not set up | Needed before branded or reliable email; deferred |
| Hostinger | Naman | Unknown whether it is a VPS or shared hosting. The video server needs a VPS. Ask the user |

Two admin accounts exist, seeded with pnpm seed:admin from ADMIN_EMAILS in .env.local (Naman's Google account and the builder's). Both sign in with Google; they have no password.

## 4. Stack and repository layout

- React + Vite + TypeScript, Tailwind, React Router, TanStack Query, React Hook Form + Zod, Radix primitives, Tiptap for rich text, dnd-kit
- Supabase: Postgres with RLS, Auth (Google OAuth, email), Storage, Realtime, Edge Functions (Deno), pg_cron
- Razorpay planned (Orders API, Checkout.js, webhook); Resend planned
- Self-hosted video: /services/video Docker Compose stack (Caddy, tusd for resumable uploads, Node/Fastify video-api, Redis + BullMQ worker with FFmpeg). AES-128 encrypted adaptive HLS, unique key per video, keys encrypted with a master key in the database
- pnpm monorepo: apps/landing (5175), apps/web (5173), apps/admin (5174), packages/ui, packages/shared, services/video (Caddy on 8090), supabase/ (migrations, functions, seed, tests)
- Useful scripts: pnpm dev, pnpm db:start|stop|reset|test|types|push|drift, pnpm fn:serve|deploy|test, pnpm video:up|down|logs|test|recreate, pnpm seed:admin, pnpm images, pnpm check:domain

## 5. Environment files (names only, never values)

- apps/web/.env, apps/admin/.env, apps/landing/.env: VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY (the sb_publishable_ key, public by design), VITE_ROOT_DOMAIN, VITE_RAZORPAY_KEY_ID (empty for now), VITE_VIDEO_DOMAIN (localhost:8090 in development)
- Root .env.local (never committed): SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (the sb_secret_ key), ADMIN_EMAILS (comma separated)
- services/video/.env: PORT, DATA_DIR, REDIS_URL, VIDEO_TOKEN_SECRET, VIDEO_MASTER_KEY, SERVICE_ROLE_TOKEN, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, ALLOWED_ORIGINS, MAX_UPLOAD_BYTES, TRANSCODE_CONCURRENCY, DISK_ALERT_PERCENT
- supabase/functions/.env (local functions): SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, VIDEO_TOKEN_SECRET, VIDEO_DOMAIN, ROOT_DOMAIN, SERVICE_ROLE_TOKEN
- Supabase dashboard (Edge Functions, Secrets) must hold the same VIDEO_TOKEN_SECRET, SERVICE_ROLE_TOKEN, VIDEO_DOMAIN, ROOT_DOMAIN. The deployed functions read only the dashboard, never local .env files
- VIDEO_TOKEN_SECRET must be byte-identical in services/video/.env, supabase/functions/.env and the dashboard. A mismatch gives 'Invalid token signature'. VIDEO_MASTER_KEY lives only in services/video/.env; never rotate it once real videos exist
- Docker reads .env only when a container is created: use pnpm video:down then pnpm video:up (or video:recreate) after any change
- Google OAuth redirect URI: https://qwzmonsevvpbxvclnlhw.supabase.co/auth/v1/callback. Supabase Site URL is still http://localhost:5173 and must change at launch

## 6. Product decisions already made

- Design: a blend of petersonacademy.com (dark, cinematic, streaming-library feel) and artofconversation.in (story-led, friendly, conversion-focused landing). Dark by default, near-black teal base, warm amber accent, serif headlines with a clean sans for UI, cream 'paper' bands on the landing page. Take structure and feel only; never copy their text, art or code. Real photos live in assets/photos and go through pnpm images
- Brand voice: warm, honest mentor-friend; simple; no hype, no fake urgency. No medical or therapy claims, no guaranteed results. Programs are educational, not a substitute for professional care. A 'Need support right now?' page lists helplines (default India: Tele-MANAS 14416, marked verify before launch)
- Video: fully self-hosted, no third-party video host or DRM. Honest limit (state it in the README): no system stops someone filming a screen; this stops casual downloads and sharing and makes leaks traceable by watermark. A paid DRM host was discussed and declined for now, and remains a fallback if self-hosting proves too slow or fragile
- Course images: only the course has thumbnail, poster and hero. Lessons have no thumbnails (the lesson thumbnail and auto-extracted frames feature was removed)
- REMOVED from scope entirely: quizzes, badges, streaks. No UI, no admin screens, no copy. Unused tables may remain in the database
- Optional and not started: community feed, completion certificates, branded emails (needs Resend), PWA
- Payments are on hold. Students currently get access through free programs or the admin 'Enrol in program' tool (manual enrolment, which Naman can use after taking UPI payments). The Pay button on checkout is disabled with a friendly note, and a 'Notify me when payments open' button records interest
- Sessions live links are stored only in session_links and lesson media only in lesson_media, readable only by enrolled users (RLS), never on public tables
- Time zone shown to users is IST

## 7. Build status (as of the last message)

Steps and their state. 'Verified' means the user confirmed it works in the browser.

| Step | What | State |
| --- | --- | --- |
| 1 | Scaffold, design study, design system, brand copy, photo pipeline | Done |
| 2 | Database schema, RLS, seed, pgTAP | Done locally (all 10 pgTAP suites / 185 assertions pass on fresh `db:reset`); 3 pending migrations (`20261125000001`, `20261127000001`, `20261127000002`) await user `db:push` |
| 3 | Auth for both apps (Google, email), role guards | Verified after several bug fixes (PKCE double exchange, single client, callback timeout) |
| 4 | Admin shell and programs manager with image upload | Verified |
| 5 | Admin live sessions (Generate Days, session editor, link publishing) and announcements | Verified after bug fixes (empty uuid, column mismatches, first-load error) |
| 6 | Student home, library, program pages, checkout summary | Built; real read-only `/orders` page wired to `orders`/`payments`; `/community` and `/badges` routes hidden; verified in browser |
| 7 | Razorpay payments & strict course authorization | Implemented (forward migration `20261214000001`, 5 Edge Functions `create-order` / `verify-payment` / `razorpay-webhook` / `create-refund` / `reconcile-orders`, Test-Mode ready checkout/orders UI, Admin Payments + refunds + CSV export, and free-preview bypass removed). Remains paused in prod until `VITE_PAYMENTS_ENABLED=true` & secrets are enabled; see [PAYMENTS-RAZORPAY.md](file:///d:/codebase/naman-app/docs/PAYMENTS-RAZORPAY.md) |
| 8 | My Programs, today's session card, inbox, notifications, free join, admin enrol and revoke | Built; `payment_interest` RLS/RPC fixed, `get_session_link`/`get_session_recording` guards & `42703` fixed; verified via pgTAP & Playwright Chromium |
| 9 | Admin students, coupons, orders, reviews, team, settings, audit log | Built; all direct TS/Edge `audit_log` writes routed via `log_admin_audit` RPC (enforced by `db:drift`); verified in Admin Chromium QA |
| 10 | Course builder and self-hosted video server | Original stall confirmed resolved by owner. Five generated clips reprocessed and played through in admin Chrome, with seeking and quality checks. Course builder restricted to DB-valid lesson types (`video`, `text`, `pdf`, `link`). |
| 11 | Lean student player and core protections (token, heartbeat, watermark, 2-device limit, anti-scraping) | Implemented. All 10 pgTAP suites (185 assertions), 43 Deno tests, and 61 video tests pass locally. Pending user `db:push` and `fn:deploy`. |
| 12 | Community, certificates, emails, PWA | Not started. `/community` routes/nav hidden; badges, streaks, and quizzes removed outside landing page (unused DB tables preserved) |
| 13 | Landing page and landing editor | Implemented (`apps/landing`, 15 sections, Legal/Crisis Support pages, `/landing-editor` CMS with draft/preview/publish/revert, Google-only student auth switch `VITE_EMAIL_AUTH_ENABLED=false`, favicons & SEO). QA screenshots & Lighthouse report in [docs/qa-step13/](docs/qa-step13/qa-report.json). Pending user `pnpm db:push` for `20261128000001_landing_cms_and_content_security.sql`. |
| 14 | Testing and security review | Not started |
| 15 | Deployment (Hostinger VPS, DNS, Google production, live keys, secrets rotation) | Not started |

Stabilise pass completed (`2026-11-27`): see [test-triage.md](file:///d:/codebase/naman-app/docs/test-triage.md) for pgTAP root causes (`20261127000002`), unified `log_admin_audit` wrapper, `fn:test` expansion across all Deno tests, CI pgTAP integration, dead-file cleanup, and real `/orders` implementation.

## 8. Standing rules for every change (these exist because of real bugs)

1.  Schema drift is the number one bug source. Past failures: videos.error_message, lessons.slug, audit_log.entity_name, profiles.email (emails live in auth.users; profiles.email is now synced by a trigger), and programs.thumbnail_srcset NOT NULL on draft rows. Every supabase.from() and supabase.rpc() call must use the generated Database types. Check real columns on the remote (information_schema) before using one. Run pnpm db:drift and the pgTAP harness that calls every function against a freshly migrated database before declaring anything done
2.  Migrations: never edit an applied migration; add a new forward one. CREATE OR REPLACE FUNCTION cannot rename parameters or change the return type: use DROP FUNCTION IF EXISTS with the old signature first. Check supabase migration list before editing. Rehearse on a fresh local database (pnpm db:reset) before the user runs pnpm db:push
3.  All audit entries go through one write_audit(...) function. Never insert into audit_log directly
4.  Never send an empty string for a uuid, timestamp, date or enum. Send null or omit. Validate with Zod on the client, in Edge Functions and in video-api
5.  One Supabase client singleton per app, with its own storage key (sb-web-auth, sb-admin-auth). Never create clients in components or effects. Never await Supabase calls inside onAuthStateChange. Do not render data components before the session and role are resolved. OAuth code exchange must run exactly once (React Strict Mode double-mounts effects); never delete the PKCE code verifier
6.  Show real errors. Every query, mutation, upload and function call shows the real code and message behind a details toggle in development. Never fail silently, never leave a button that does nothing, never show an empty list that hides a failed query. Errors inside a page show an inline retry state, not the full-page error screen
7.  Dialogs use the shared layout: fixed header, scrolling body, sticky footer, max height 90dvh, so action buttons are never off screen
8.  Never trust the browser. Prices, coupons, seats, payment status, enrolment and playback access are decided server-side. Students can never write enrolments, orders, payments, roles or links
9.  Secrets: never print, log, commit or paste tokens, keys or full IPs. Example files hold placeholders only. Use secret fingerprints (first 8 hex of SHA-256) when comparing
10.  Do not claim anything is fixed unless it passed in a real browser (use the browser agent against the real app, with two contexts for admin and student where relevant) and tests pass. Report each flow as pass or fail, and list manual commands the user must run
11.  Video stack: tokens are verified locally in memory (no network call per request); keys are cached in memory with a short TTL and served no-store; segments use private caching; hls.js starts at a low or mid rendition; the tusd Location must carry the correct origin and port; Upload-Token is one consistent header on every tus request; transcoding must normalise timestamps and frame rate and always include an audio track

## 9. Lessons from bugs already fixed (do not reintroduce)

- PKCE 'code verifier not found': caused by double exchange and aggressive session cleanup
- tusd returned http://localhost/files/... without the port behind Caddy: needs behind-proxy handling and correct Host and Forwarded headers
- The Edge Function secret and the video service secret must match exactly, including variable names
- Docker on Windows is slow with bind mounts: use a named volume for /data
- Local Docker build needs a .dockerignore (host node_modules broke the Linux build) and noEmit must be false for the video service
- Deleting a program with enrolments fails (foreign key): use a safe delete function with a dependency preview and refuse deletion when paid records exist (archive instead)
- Google OAuth shows 'supabase.co' on the consent screen unless a custom auth domain is paid for; Supabase's built-in email sender only reaches team members and is rate limited, so real email signup needs custom SMTP (Resend) before launch

## 10. Pending manual tasks for the user (Step 14 Pre-Launch)

- Run `pnpm db:push` (after `pnpm exec supabase db push --dry-run`) to apply `20261204000001_step14_security_and_free_challenge_hardening.sql` to remote Supabase (`qwzmonsevvpbxvclnlhw`). All 30 prior migrations (`20261031000001` through `20261128000001`) are already applied remotely (`supabase migration list --linked`).
- Run `pnpm fn:deploy` to deploy hardened Edge Functions (`manage-team` CORS fix + secret sync) and confirm `ROOT_DOMAIN=abrainoconscious.com` is set in Supabase Edge Function Secrets.
- Rotate every secret that was exposed in earlier chat logs (remote `SUPABASE_SERVICE_ROLE_KEY`, DB password, `VIDEO_TOKEN_SECRET`, `VIDEO_MASTER_KEY`, `SERVICE_ROLE_TOKEN`) and delete retired dev projects (`pvmbqcyodkqaplivbxiq`, `tuvwzmlmykbsnvmlkydo`).
- Verify Supabase Dashboard automated backups / PITR (Pro plan recommended) before opening public registration.
- Upload and extract Hostinger ZIP archives generated by `pnpm release:hostinger` into the document roots of `abrainoconscious.com` (`landing.zip`), `app.abrainoconscious.com` (`student.zip`), and `admin.abrainoconscious.com` (`admin.zip`), ensuring hidden `.htaccess` files sit at root (`0644`), and delete `.zip` files after extraction.
- Configure Hostinger DNS (`@` `A`, `www` CNAME -> `abrainoconscious.com`, `app` & `admin` `A`/`CNAME`), enable AutoSSL HTTPS on all four names, verify Google OAuth in Production (`https://qwzmonsevvpbxvclnlhw.supabase.co/auth/v1/callback`, authorized origins for all 3 domains, Privacy & Terms pages live), set Supabase Auth Site URL to `https://app.abrainoconscious.com` and add all 3 domain redirect wildcards.
- Enable 2FA (TOTP) on all admin accounts, publish verified Legal pages (`/privacy`, `/terms`, `/refund-policy`) and Crisis Support numbers (`/support`: `Tele-MANAS 14416 / 1800-891-4416`, `KIRAN 1800-599-0019`, `Vandrevala`), create & publish the first free launch challenge with live links, and run `pnpm smoke:prod`.
- Deferred post-launch modules (currently paused via `VITE_EMAIL_AUTH_ENABLED=false`, `VITE_PAYMENTS_ENABLED=false`, `VITE_VIDEO_COURSES_ENABLED=false`): custom SMTP via Resend, Razorpay live checkout, and self-hosted Linux VPS video server (`services/video`).

## 11. Deployment & Launch References

- [docs/CICD.md](file:///d:/codebase/naman-app/docs/CICD.md) — GitHub Actions CI/CD architecture, Hostinger SSH deploy/backup/rollback workflow, required GitHub Variables & Secrets, and dry-run instructions.
- [docs/PAYMENTS-RAZORPAY.md](file:///d:/codebase/naman-app/docs/PAYMENTS-RAZORPAY.md) — Razorpay Standard Checkout architecture, independent kill-switches, CSP origins, refund/dispute rules, and Test-to-Live checklist.
- [docs/HOSTINGER-DEPLOYMENT.md](file:///d:/codebase/naman-app/docs/HOSTINGER-DEPLOYMENT.md) — Complete Hostinger static upload, DNS, SSL, Google OAuth, Supabase Auth, and rollback runbook.
- [docs/LAUNCH-CHECKLIST.md](file:///d:/codebase/naman-app/docs/LAUNCH-CHECKLIST.md) — Pre-flight and go-live checklist for 6 December 2026.
- [docs/RELEASE-REPORT.md](file:///d:/codebase/naman-app/docs/RELEASE-REPORT.md) — Step 14 security, performance, test results, credentials/hygiene findings, and GO/NO-GO blockers.
- [docs/ADMIN-GUIDE.md](file:///d:/codebase/naman-app/docs/ADMIN-GUIDE.md) — Naman Studio daily operations guide including Step 14 launch feature switches.

Be honest with the user and with Naman about what is verified and what is not, and keep the launch scope focused on the free live challenge until deferred services are provisioned.
