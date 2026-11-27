# Student Video Player & Playback Protection Architecture (Step 11 — Lean)

## Plain-Language Overview
When a student clicks Play on a course lesson, the browser never talks directly to static video files or raw encryption keys. Instead, an Edge Function verifies who the student is, whether their enrolment is active and unlocked, and whether their browser fits within the account's device limit. Only then does the player receive a short-lived playback ticket and start streaming encrypted HLS segments with a moving watermark overlay.

---

## 1. Playback Authorization & Token Rotation
1. **Start Playback (`get-playback`)**:
   - Student web app sends `lesson_id` plus a non-invasive browser device identifier (`localStorage` UUID + platform/screen-class hash) and friendly label (`Chrome on Windows`).
   - Edge Function verifies the student's Supabase JWT, rate-limits by hashed IP and user ID, checks access via `get_lesson_playback_access` (enrolment active & not expired, not blocked, free preview for any logged-in student, section + lesson drip unlock schedules, ready video), and registers the device via `register_device` (default max 2 active devices; 3rd device shows a clear prompt pointing to **Profile > Devices**).
   - If active sessions exceed `max_concurrent_streams` (default 1), older active sessions are marked `ended_by_new_stream`.
   - Creates a `video_sessions` row storing only `ip_hash` (never plaintext IP) and returns a **5-minute** signed playback token, `manifest_url`, `resume_position`, watermark config, and signed WebVTT subtitles.

2. **Heartbeat Loop (`video-heartbeat`)**:
   - Every 60 seconds during playback (plus visibility wake-up / reconnect), the player calls `video-heartbeat`.
   - `record_video_heartbeat` verifies session validity, access state, and 10-minute inactivity timeout (`ended_by_new_stream`, `revoked_access`, `blocked`, or `timeout`), saves `lesson_progress` (also saved every 10s while playing and marked completed at 90%), and rotates a fresh 5-minute playback token.
   - If stopped by a new stream on another device, playback pauses immediately with: *"You started this course on another device. Press Play here to continue."*

3. **Clean Exit (`end-playback`)**:
   - On navigation unmount, 10-minute pause timeout, or tab close (`pagehide` / `beforeunload` via `navigator.sendBeacon`), the session closes cleanly and saves the final timestamp.

---

## 2. DOM-Protected Moving Watermark
- Renders the student's **name**, **masked email**, and a short session code inside the fullscreen-capable player container.
- Moves periodically to random coordinates clamped above the bottom control bar (`top: 12%–66%`) so controls remain unobstructed and fullscreen playback remains watermarked.
- Both a `MutationObserver` and a 3-second periodic integrity check verify that the watermark element exists in the container, matches its expected text, has non-zero opacity/size, and is not covered by another opaque element. If tampered with, playback pauses (*"Playback paused. Please keep the watermark visible."*) and reports `watermark_tampering` via `report-flag`.

---

## 3. Video API Delivery & Anti-Scraping
- **Strict Role Separation**: `/student/*` routes require `role === 'student'` tokens (`video_id` bound); `/preview/*` routes reject student tokens, and `/student/*` rejects admin preview tokens.
- **Origin & Referer Allow-List + Rate Limits**: Disallowed origins/referers receive `403`. Both per-token and per-hashed-IP rate limits protect all endpoints.
- **Playlist Rewriting & Cache Control**: Master and rendition playlists rewrite keys to `/student/key/:videoId`, segments to `/student/segment/:videoId/:segment`, and subtitles to `/student/subtitles/:videoId/:filename`. Segments allow `Cache-Control: private`; playlists and keys return `Cache-Control: no-store`. Keys are decrypted in memory only after token verification and short-cached.
- **Redis Anti-Scraping State**: Tracks per-session segment rate and timeline advance. Pulling sustained segments faster than 4x real time or repeatedly >60 seconds ahead of declared playback position returns HTTP `429`, marks the session flagged, and records a counters-only `scraping` row in `piracy_flags`.
- Direct paths to `/originals` or `/hls` return `404`.

---

## 4. Device Management & Admin Controls
- **Student Profile > Devices**: Lists registered browsers with "This device" badge and lets students remove a device (with confirmation, max 2 removals per 7 days).
- **Admin Settings > Playback Protection**: Configures watermark toggle/opacity/interval, max devices, and max concurrent streams; shows read-only recent flags and **Active Streams Now** (last 3 minutes) with **End stream** (`admin_end_stream`) and **Force sign-out** (`admin_force_signout`).
- **Admin Students Drawer**: Shows registered devices for a student (`admin_list_user_devices`) with admin device removal (`admin_remove_device`) and force sign-out.

## Step 11 verification on 27 November 2026

The owner confirmed the original preview issue resolved. Five generated sources cover audio, silence, portrait 1080p, landscape 1080p and two minutes of footage. All five passed ffprobe and Chromium regression checks, then passed the real admin Re-process action through Caddy. Start times ranged from 385 to 1496 ms. Each played through and sought successfully with zero console errors. Multi-rendition clips changed quality. Sanitized request evidence is in docs/qa-step11/admin-preview-requests.json.

The encoder preserves aspect ratio without upscaling, resets timestamps, supplies AAC audio, and creates independent four-second HLS segments with H.264 Main level 4, yuv420p and 30 fps. Legacy six-second media remains supported. Preview Retry requests a new stream in place and a ten-second watchdog exposes sanitized diagnostics in development.

Student tickets last five minutes and renew on the heartbeat. Native HLS uses authenticated path routes with renewal. iPhone Safari still needs a physical-device check.

Migration 20261127000001 serializes stream starts per account and device removal quota checks. It was rehearsed on a fresh local database. Both playback pgTAP suites passed. Seven older database suites still fail or stop early, including obsolete program columns, a missing test helper and an enrolled live-link assertion. Remote migration history remains blocked by HTTP 403. This validation does not establish launch readiness.
