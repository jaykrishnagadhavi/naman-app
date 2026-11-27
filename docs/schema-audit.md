# Comprehensive Database Schema & SQL Function Audit

**Date:** 2026-11-24  
**Status:** Verified & Complete  
**Scope:** Remote Postgres Database (`qwzmonsevvpbxvclnlhw`), Local Migrations (`supabase/migrations/*.sql`), Functions, Triggers, Views, and RLS Policies.

---

## 1. Executive Summary

A systematic investigation was conducted to identify and eliminate all PostgreSQL runtime errors (`42703 undefined_column`) across all database functions, views, triggers, and client RPC endpoints.

The following column mismatches were detected and resolved:
1. **`profiles.email`**: Functions referenced `profiles.email` (in `admin_revoke_enrollment`, `admin_restore_enrollment`, `admin_enroll`, `admin_set_blocked`, `admin_list_students`, `admin_get_student`, and `audit_trigger_func`), but email was stored only in `auth.users`.
2. **`audit_log.entity_name`**: Audit functions referenced `entity_name`, which was not present on `public.audit_log`.
3. **`enrollments.revoked_at`**: `admin_revoke_enrollment` and `admin_restore_enrollment` attempted to set `revoked_at = NOW()`, but the `enrollments` table only contains `status` (`'active'`, `'revoked'`, `'refunded'`) and `updated_at`.
4. **`lessons.content_markdown` & `lessons.notes`**: `admin_save_lesson` attempted to write to `content_markdown` and `notes`. The actual column on `public.lessons` is `body`, and `program_id` is a required non-null foreign key. Additionally, the client passes `{ p_lesson: JSONB }`.
5. **`site_settings.contact_address` & `site_settings.session_recording_expiry_days`**: `admin_update_site_settings` attempted to assign to these non-existent columns.
6. **`account_deletion_requests.notes` & `account_deletion_requests.processed_at`**: `handle_deletion_request` and `admin_get_student` attempted to read/write `notes` and `processed_at`. The real table columns are `admin_note`, `processed_by`, and `updated_at`.
7. **`videos.error_message`**: Real column is `videos.error`.
8. **`lessons.slug` & `lessons.thumbnail_url`**: Lessons do not have slug or thumbnail columns.

---

## 2. Table & Column Truth Matrix

Dumped directly from the production database schema:

| Table | Primary Key | Key Columns | Verification Notes |
| :--- | :--- | :--- | :--- |
| **`public.profiles`** | `id UUID` | `id, full_name, phone, avatar_url, role, goal_tag, is_blocked, last_seen_at, created_at, updated_at, onboarding_completed_at, terms_accepted_at, goal_pillars, referral_source, blocked_reason, blocked_at, email` | **Added `email CITEXT` (synced from `auth.users` via trigger)** |
| **`public.audit_log`** | `id UUID` | `id, actor_id, actor_role, action, entity, entity_id, entity_name, diff, ip_address, created_at` | Added `entity_name TEXT`; unified via `write_audit(...)` |
| **`public.programs`** | `id UUID` | `id, type, category, title, slug, short_description, description, cover_image_url, cover_image_alt, cover_srcset, poster_image_url, poster_image_alt, poster_srcset, thumbnail_url, thumbnail_alt, thumbnail_srcset, promo_video_url, price_paise, compare_at_price_paise, status, starts_at, ends_at, enrollment_deadline, max_seats, is_featured, is_trending_pinned, sort_order, tags, what_you_will_learn, faq, deleted_at, created_at, updated_at` | All image columns nullable for drafts; verified on publish |
| **`public.course_sections`** | `id UUID` | `id, program_id, title, description, sort_order, thumbnail_url, release_mode, release_at, release_offset_days, created_at, updated_at` | Section container |
| **`public.lessons`** | `id UUID` | `id, section_id, program_id, title, description, sort_order, duration_seconds, is_free_preview, is_published, release_mode, release_at, release_offset_days, subtitles, attachments, body, external_url, created_at, updated_at` | **Column is `body` (NO `content_markdown`, NO `notes`, NO `slug`, NO `thumbnail_url`)** |
| **`public.lesson_media`** | `id UUID` | `id, lesson_id, video_id, content_url, attachments, subtitles, created_at, updated_at` | Holds media links and `video_id` FK |
| **`public.videos`** | `id UUID` | `id, lesson_id, original_filename, size_bytes, duration_seconds, status, progress, renditions, error, width, height, created_by, created_at, updated_at` | Column is **`error`** (NOT `error_message`); **NO `thumbnail_candidates`** |
| **`public.bundles`** | `id UUID` | `id, title, slug, description, price_paise, compare_at_price_paise, thumbnail_url, poster_image_url, cover_image_url, is_published, status, created_at, updated_at` | Bundle metadata |
| **`public.bundle_items`** | `id UUID` | `id, bundle_id, program_id, created_at` | Bundle association |
| **`public.enrollments`** | `id UUID` | `id, user_id, program_id, status, payment_id, order_id, enrolled_at, access_until, source, created_at, updated_at` | **NO `revoked_at` column**; status indicates revocation |
| **`public.program_sessions`** | `id UUID` | `id, program_id, day_number, title, description, scheduled_at, live_platform, status, task_title, task_body, resources, created_at, updated_at` | Public session schedule metadata |
| **`public.session_links`** | `id UUID` | `id, session_id, live_url, recording_url, link_published_at, link_published_by, recording_visible, created_at, updated_at` | Protected session URLs |
| **`public.site_settings`** | `id BOOLEAN` | 29 configuration columns (`id = true` singleton) | **NO `contact_address`, NO `session_recording_expiry_days`** |
| **`public.account_deletion_requests`**| `id UUID` | `id, user_id, reason, status, admin_note, processed_by, created_at, updated_at` | **Column is `admin_note` (NOT `notes`); NO `processed_at`** |

---

## 3. Audited SQL Functions & References

| Function | Previous Issue / Bad Reference | Root Cause | Fix Applied |
| :--- | :--- | :--- | :--- |
| **`admin_revoke_enrollment`** | 1. `profiles.email` queried<br>2. `revoked_at = NOW()` | 1. `email` was missing on `profiles`<br>2. `enrollments` table has no `revoked_at` | Added `email CITEXT` to `profiles`. Removed `revoked_at` from `enrollments` update. Centralized audit via `write_audit`. |
| **`admin_restore_enrollment`** | 1. `profiles.email` queried<br>2. `revoked_at = NULL` | Same as above | `profiles.email` added; removed `revoked_at` from update. Centralized audit via `write_audit`. |
| **`admin_save_lesson`** | 1. Inserted/updated `content_markdown` and `notes`<br>2. Omitted `program_id`<br>3. Overload mismatch with frontend `{ p_lesson }` | 1. Table column is `body`<br>2. `program_id` required NOT NULL FK<br>3. Admin builder passes JSONB payload | Updated `admin_save_lesson(p_lesson JSONB)` with real columns (`body`), resolves `program_id` from section, syncs `lesson_media`, and writes audit. Added compatible overload for individual args. |
| **`admin_update_site_settings`**| Attempted to update `contact_address` and `session_recording_expiry_days` | Columns never created in schema | Removed references to both columns; updates valid 29 site settings columns. |
| **`handle_deletion_request`** / **`handle_account_deletion_request`** | Attempted to update `notes` and `processed_at` | Table columns are `admin_note` and `processed_by` | Corrected column names to `admin_note`, `processed_by`, `updated_at`. |
| **`admin_get_student`** | Query for deletion request selected `r.notes` and `r.processed_at` | Table columns are `admin_note` and `updated_at` | Corrected SELECT fields to `admin_note`, `created_at`, `updated_at`. |
| **`admin_enroll`** | Referenced `profiles.email` | Missing column on `profiles` | `profiles.email` now present and indexed. |
| **`admin_set_blocked`** | Referenced `profiles.email` | Missing column on `profiles` | `profiles.email` now present and indexed. |
| **`admin_list_students`** | Fragile `LEFT JOIN auth.users u` for email filtering | Email not on profiles | Directly filters `profiles.email ILIKE ...` with B-tree index. |
| **`delete_program_safely`** | Missing RPC referenced in specs | Soft-delete was manual | Implemented `delete_program_safely(p_program_id UUID)` with `write_audit`. |
| **`handle_new_user`** | Did not populate `profiles.email` | Omitted from insert | Updated to insert `LOWER(NEW.email)::citext`. |
| **`sync_user_email_to_profile`** | Missing email update sync trigger | No auth sync | Created trigger on `auth.users` AFTER UPDATE OF email. |

---

## 4. Architectural Decisions

1. **Email Storage & Synchronization**:
   - `email` is added to `public.profiles` as `CITEXT` (case-insensitive) with an index `idx_profiles_email`.
   - Backfilled from `auth.users` for all existing users.
   - Synchronized on signup via `handle_new_user()` and on email update via `sync_user_email_to_profile()`.
   - Protected against unauthorized user modification in `protect_profile_fields()`.
   - Guarded by RLS: readable only by the profile owner (`auth.uid() = id`) and staff/administrators (`is_staff_or_admin()`).

2. **Unified Audit Writes**:
   - All audit logging across RPCs, triggers, edge functions, and client code routes to `write_audit(actor, action, entity, entity_id, entity_name, diff)`.
   - Centralizing the insert prevents column mismatches in audit log writes.

3. **Schema Stability & Forward Compatibility**:
   - Backward-compatible overloads ensure that both legacy positional calls and modern JSONB calls resolve without errors.
   - All migrations are forward-only (`20261123000001` and `20261123000002`).

4. **Drift & Integrity Verification**:
   - `scripts/check-schema-drift.mjs` verifies all column nullabilities, removed deprecated columns, function routing, and RLS constraints.
   - Runs automatically on `pnpm lint`, `pnpm db:drift`, and CI.
