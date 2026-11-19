# Schema Drift Report — Step 10 (Course Builder + Video)

Generated: 2026-11-18

## Root Cause

`supabase db push` reported "Remote database is up to date" because the migration
`20261115000001_course_builder_and_video.sql` was already listed in the remote
`supabase_migrations.schema_migrations` table. However, the **remote project
pre-dated** several `ADD COLUMN IF NOT EXISTS` statements that were later added
to that migration file locally — meaning the migration was marked as applied but
the new `ALTER TABLE` lines were never actually executed against the remote DB.

This is a **migration content drift** (not a migration version drift): the
applied-at timestamp matches, but the SQL content ran on the remote was an older
version of the same migration.

---

## Columns Missing on Remote (PostgREST 42703 Errors)

| Table | Column | Type | Used By |
|-------|--------|------|---------|
| `videos` | `error` | `text NULL` | `get_course_curriculum` RPC, realtime subscription handler, `VideoData` interface |
| `videos` | `progress` | `integer NOT NULL DEFAULT 0` | admin progress bar, worker updates |
| `videos` | `renditions` | `jsonb NOT NULL DEFAULT '[]'` | lesson video player quality selector |
| `videos` | `thumbnail_path` | `text NULL` | custom thumbnail display |
| `videos` | `thumbnail_candidates` | `jsonb NOT NULL DEFAULT '[]'` | auto-extracted frame picker |
| `videos` | `width` | `integer NULL` | video metadata display |
| `videos` | `height` | `integer NULL` | video metadata display |
| `videos` | `created_by` | `uuid NULL → profiles.id` | audit trail |
| `video_keys` | `key_encrypted` | `text NULL` | AES-256-GCM key storage |
| `video_keys` | `iv` | `text NULL` | AES-256-GCM IV storage |
| `course_sections` | `release_mode` | `release_mode enum` | drip scheduling |
| `course_sections` | `release_at` | `timestamptz NULL` | fixed-date drip |
| `course_sections` | `release_offset_days` | `integer NOT NULL DEFAULT 0` | offset-day drip |
| `lessons` | `program_id` | `uuid → programs.id` | lesson queries without section join |
| `lessons` | `type` | `lesson_type enum` | lesson type routing |
| `lessons` | `subtitles` | `jsonb NOT NULL DEFAULT '[]'` | subtitle tracks |
| `lessons` | `attachments` | `jsonb NOT NULL DEFAULT '[]'` | downloadable attachments |
| `lessons` | `body` | `text NULL` | text/markdown lessons |
| `lessons` | `external_url` | `text NULL` | link-type lessons |
| `bundles` | `poster_image_url` | `text NULL` | bundle card image |
| `bundles` | `cover_image_url` | `text NULL` | bundle hero image |
| `bundles` | `status` | `text NOT NULL DEFAULT 'published'` | bundle visibility |

---

## Code Bugs Found During Drift Analysis

### 1. Column name mismatch: `error` vs `error_message`

The DB column is `error`. The admin app used `error_message` in three places:

| File | Line | Bug | Fix |
|------|------|-----|-----|
| `apps/admin/src/pages/AdminCourseBuilderPage.tsx` | 74 | `VideoData.error_message` interface field | Renamed to `error` |
| `apps/admin/src/pages/AdminCourseBuilderPage.tsx` | 502 | PostgREST select included `error_message` | Changed to `error` |
| `apps/admin/src/pages/AdminCourseBuilderPage.tsx` | 609, 632, 1717–1719 | Referenced `error_message` in realtime handler and JSX | Changed to `error` |

### 2. `create-video-upload` returned HTTP 400 on every call

`validateUploadRequest` in `_shared/video-tokens.ts` requires a `mime` field, but
`createVideoUploadToken` in `apps/admin/src/lib/video-api.ts` never sent it.

**Fix:** `createVideoUploadToken` now accepts and sends `mime`. Callers derive MIME
from the file extension for formats that browsers misreport (`.mov` → `video/quicktime`,
`.mkv` → `video/x-matroska`).

### 3. Upload fallback circumvented auth

Both `AdminBulkVideoUploadModal.tsx` and `AdminCourseBuilderPage.tsx` caught token
errors and silently continued with no token (`videoId = crypto.randomUUID()`). The
tusd server rejects tokenless uploads (403 Forbidden) so uploads always failed
after the bad token silently continued.

**Fix:** Fallback removed. Token failure now surfaces immediately as an `error`
state on the queue item or as an alert, with the real error message.

### 4. `lesson_id: ""` sent as empty string

The single-upload path in `AdminCourseBuilderPage.tsx` sent `lesson_id: lessonForm.id`
even when the lesson had not yet been saved and had an empty string ID. The validator
rejects non-UUID strings for `lesson_id`.

**Fix:** `lesson_id` is only included in the request body when it passes UUID regex
validation; otherwise it is omitted.

---

## Fix Applied

**Forward migration:** `supabase/migrations/20261118000001_fix_schema_drift.sql`

Every statement uses `ADD COLUMN IF NOT EXISTS`, so the migration is safe to apply
against remotes where some columns already exist and against fresh databases.

**Commands to run:**

```bash
# 1. Apply the drift-fix migration to the remote project
pnpm db:push

# 2. Regenerate TypeScript types from the now-corrected remote schema
supabase gen types typescript --linked > packages/shared/src/database.types.ts

# 3. Deploy fixed Edge Function (create-video-upload now passes mime validation)
pnpm fn:deploy

# 4. Restart video stack so it picks up any env changes
pnpm video:down
pnpm video:up
```

---

## Columns Remote Has That Code Ignores (no action needed)

None found — all remote columns are accounted for in the generated types.

---

## Enum Differences

None — `video_status`, `lesson_type`, `release_mode`, and `enrollment_status` match
between local migrations and generated types.
