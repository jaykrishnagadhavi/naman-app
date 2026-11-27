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
