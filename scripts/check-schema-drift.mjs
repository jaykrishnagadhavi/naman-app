#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const migrationsDir = path.join(rootDir, 'supabase', 'migrations');

console.log('🔍 Checking database schema drift and column nullability...\n');

const migrations = fs
  .readdirSync(migrationsDir)
  .filter((f) => f.endsWith('.sql'))
  .sort();

let allSql = '';
for (const file of migrations) {
  allSql += `\n-- ${file}\n` + fs.readFileSync(path.join(migrationsDir, file), 'utf8');
}

const checks = [
  {
    name: 'programs.thumbnail_srcset allows NULL (NOT NULL dropped)',
    pass: /ALTER\s+TABLE\s+(public\.)?programs\s+ALTER\s+COLUMN\s+thumbnail_srcset\s+DROP\s+NOT\s+NULL/i.test(allSql),
  },
  {
    name: 'programs.poster_srcset allows NULL (NOT NULL dropped)',
    pass: /ALTER\s+TABLE\s+(public\.)?programs\s+ALTER\s+COLUMN\s+poster_srcset\s+DROP\s+NOT\s+NULL/i.test(allSql),
  },
  {
    name: 'programs.cover_srcset allows NULL (NOT NULL dropped)',
    pass: /ALTER\s+TABLE\s+(public\.)?programs\s+ALTER\s+COLUMN\s+cover_srcset\s+DROP\s+NOT\s+NULL/i.test(allSql),
  },
  {
    name: 'programs.thumbnail_url is nullable for draft creation',
    pass: !/thumbnail_url\s+TEXT\s+NOT\s+NULL/i.test(allSql),
  },
  {
    name: 'programs.poster_image_url is nullable for draft creation',
    pass: !/poster_image_url\s+TEXT\s+NOT\s+NULL/i.test(allSql),
  },
  {
    name: 'programs check_published_program constraint enforces media when published',
    pass: /CONSTRAINT\s+check_published_program\s+CHECK\s*\(\s*status\s*!=\s*'published'\s*OR\s*\([^)]*thumbnail_url\s+IS\s+NOT\s+NULL[^)]*poster_image_url\s+IS\s+NOT\s+NULL/is.test(allSql),
  },
  {
    name: 'course_sections.thumbnail_url is nullable',
    pass: !/CREATE\s+TABLE\s+course_sections\s*\([^)]*thumbnail_url\s+TEXT\s+NOT\s+NULL/i.test(allSql),
  },
  {
    name: 'bundles.thumbnail_url, poster_image_url, cover_image_url are nullable',
    pass: !/CREATE\s+TABLE\s+bundles\s*\([^)]*thumbnail_url\s+TEXT\s+NOT\s+NULL/i.test(allSql) &&
          !/ADD\s+COLUMN\s+(IF\s+NOT\s+EXISTS\s+)?poster_image_url\s+TEXT\s+NOT\s+NULL/i.test(allSql),
  },
  {
    name: 'lessons table dropped lesson-level thumbnail columns',
    pass: /ALTER\s+TABLE\s+public\.lessons\s+DROP\s+COLUMN\s+IF\s+EXISTS\s+thumbnail_url/i.test(allSql) &&
          /ALTER\s+TABLE\s+public\.lessons\s+DROP\s+COLUMN\s+IF\s+EXISTS\s+thumbnail_srcset/i.test(allSql),
  },
  {
    name: 'videos table dropped candidate thumbnail frames',
    pass: /ALTER\s+TABLE\s+public\.videos\s+DROP\s+COLUMN\s+IF\s+EXISTS\s+thumbnail_candidates/i.test(allSql),
  },
  {
    name: 'videos table added to supabase_realtime publication with full replica identity',
    pass: /ALTER\s+PUBLICATION\s+supabase_realtime\s+ADD\s+TABLE\s+(public\.)?videos/i.test(allSql) &&
          /ALTER\s+TABLE\s+(public\.)?videos\s+REPLICA\s+IDENTITY\s+FULL/i.test(allSql),
  },
  {
    name: 'AdminCoursesPage select query is aligned with remote schema (no error_message, no lessons.video_id, no lessons.slug)',
    pass: (() => {
      const coursesPagePath = path.join(rootDir, 'apps', 'admin', 'src', 'pages', 'AdminCoursesPage.tsx');
      if (!fs.existsSync(coursesPagePath)) return false;
      const content = fs.readFileSync(coursesPagePath, 'utf8');
      const hasNoErrorMessage = !content.includes('error_message');
      const hasError = content.includes('error\n') || content.includes('error\r\n');
      const hasNoLessonVideoId = !/lessons\s*\([^)]*video_id/s.test(content);
      const hasNoLessonSlug = !/lessons\s*\([^)]*slug/s.test(content);
      const ordersByCreatedAt = content.includes(".order('created_at', { ascending: false })");
      return hasNoErrorMessage && hasError && hasNoLessonVideoId && hasNoLessonSlug && ordersByCreatedAt;
    })(),
  },
  {
    name: 'audit_log.entity_name column added with index in forward migration',
    pass: /ADD\s+COLUMN\s+(IF\s+NOT\s+EXISTS\s+)?entity_name\s+TEXT/i.test(allSql) &&
          /CREATE\s+INDEX\s+(IF\s+NOT\s+EXISTS\s+)?idx_audit_log_entity_name/i.test(allSql),
  },
  {
    name: 'write_audit unified function defined in migrations',
    pass: /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+write_audit/i.test(allSql),
  },
  {
    name: 'admin_restore_enrollment function defined in migrations',
    pass: /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+admin_restore_enrollment/i.test(allSql),
  },
  {
    name: 'admin_revoke_enrollment and admin_enroll route audit writes through write_audit',
    pass: /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+admin_revoke_enrollment\b[\s\S]*?PERFORM\s+write_audit/i.test(allSql) &&
          /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+admin_enroll\b[\s\S]*?PERFORM\s+write_audit/i.test(allSql),
  },
  {
    name: 'profiles.email column added as CITEXT with index idx_profiles_email',
    pass: /ALTER\s+TABLE\s+(public\.)?profiles\s+ADD\s+COLUMN\s+(IF\s+NOT\s+EXISTS\s+)?email\s+CITEXT/i.test(allSql) &&
          /CREATE\s+INDEX\s+(IF\s+NOT\s+EXISTS\s+)?idx_profiles_email/i.test(allSql),
  },
  {
    name: 'profiles.email backfilled from auth.users and synced on update via trigger',
    pass: /UPDATE\s+(public\.)?profiles\s+p\s+SET\s+email\s+=\s+LOWER\(u\.email\)/i.test(allSql) &&
          /CREATE\s+TRIGGER\s+trg_sync_user_email/i.test(allSql),
  },
  {
    name: 'delete_program_safely RPC defined in migrations with write_audit',
    pass: /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+delete_program_safely\b[\s\S]*?PERFORM\s+write_audit/i.test(allSql),
  },
  {
    name: 'handle_deletion_request routes through write_audit using admin_note',
    pass: /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+handle_deletion_request\b[\s\S]*?PERFORM\s+write_audit/i.test(allSql),
  },
  {
    name: 'admin_revoke_enrollment and admin_restore_enrollment in latest migration do NOT write to non-existent enrollments.revoked_at',
    pass: (() => {
      const mig2Path = path.join(migrationsDir, '20261123000002_profiles_email_sync_and_schema_fixes.sql');
      if (!fs.existsSync(mig2Path)) return false;
      const content = fs.readFileSync(mig2Path, 'utf8');
      return !/revoked_at\s*=/i.test(content);
    })(),
  },
  {
    name: 'admin_save_lesson in latest migration handles p_lesson JSONB with real column body',
    pass: (() => {
      const mig2Path = path.join(migrationsDir, '20261123000002_profiles_email_sync_and_schema_fixes.sql');
      if (!fs.existsSync(mig2Path)) return false;
      const content = fs.readFileSync(mig2Path, 'utf8');
      return content.includes('CREATE OR REPLACE FUNCTION admin_save_lesson(p_lesson JSONB)') &&
             content.includes('body,') &&
             !content.includes('content_markdown = p_content_markdown');
    })(),
  },
  {
    name: 'admin_update_site_settings in latest migration does not update contact_address or session_recording_expiry_days',
    pass: (() => {
      const mig2Path = path.join(migrationsDir, '20261123000002_profiles_email_sync_and_schema_fixes.sql');
      if (!fs.existsSync(mig2Path)) return false;
      const content = fs.readFileSync(mig2Path, 'utf8');
      return !/contact_address\s*=/i.test(content) && !/session_recording_expiry_days\s*=/i.test(content);
    })(),
  },
  {
    name: 'Step 11 user_devices table and indexes created in forward migration',
    pass: /CREATE\s+TABLE\s+(IF\s+NOT\s+EXISTS\s+)?public\.user_devices/i.test(allSql) &&
          /CREATE\s+INDEX\s+(IF\s+NOT\s+EXISTS\s+)?idx_user_devices_user/i.test(allSql),
  },
  {
    name: 'Step 11 video_sessions extended with lesson_id, token_session_id, ended_at, end_reason, position_seconds',
    pass: /video_sessions\s+ADD\s+COLUMN\s+(IF\s+NOT\s+EXISTS\s+)?token_session_id/i.test(allSql) &&
          /video_sessions\s+ADD\s+COLUMN\s+(IF\s+NOT\s+EXISTS\s+)?position_seconds/i.test(allSql),
  },
  {
    name: 'Step 11 site_settings extended with watermark, device limit, and concurrent stream settings',
    pass: /site_settings\s+ADD\s+COLUMN\s+(IF\s+NOT\s+EXISTS\s+)?watermark_enabled/i.test(allSql) &&
          /site_settings\s+ADD\s+COLUMN\s+(IF\s+NOT\s+EXISTS\s+)?max_devices/i.test(allSql) &&
          /site_settings\s+ADD\s+COLUMN\s+(IF\s+NOT\s+EXISTS\s+)?max_concurrent_streams/i.test(allSql),
  },
  {
    name: 'Step 11 lean player & device RPCs defined (register_device, access, heartbeat, end_stream, force_signout)',
    pass: /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+register_device/i.test(allSql) &&
          /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+get_lesson_playback_access/i.test(allSql) &&
          /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+record_video_heartbeat/i.test(allSql) &&
          /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+admin_end_stream/i.test(allSql) &&
          /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+admin_force_signout/i.test(allSql),
  },
  {
    name: 'Step 13 site_content draft/published & testimonials sample/published columns added cleanly',
    pass: /site_content[\s\S]*?ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+draft/i.test(allSql) &&
          /site_content[\s\S]*?ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+published/i.test(allSql) &&
          /testimonials[\s\S]*?ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+is_sample/i.test(allSql) &&
          /testimonials[\s\S]*?ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+is_published/i.test(allSql),
  },
  {
    name: 'Step 13 Landing CMS RPCs defined (get_landing_content, save_draft, publish, revert, preview)',
    pass: /CREATE\s+FUNCTION\s+public\.get_landing_content/i.test(allSql) &&
          /CREATE\s+FUNCTION\s+public\.admin_save_landing_draft/i.test(allSql) &&
          /CREATE\s+FUNCTION\s+public\.admin_publish_landing/i.test(allSql) &&
          /CREATE\s+FUNCTION\s+public\.admin_revert_landing/i.test(allSql) &&
          /CREATE\s+FUNCTION\s+public\.get_landing_preview_content/i.test(allSql),
  },
  {
    name: 'No TypeScript file inserts directly into audit_log (all writes use log_admin_audit RPC)',
    pass: (() => {
      const roots = ['apps', 'packages', 'services', path.join('supabase', 'functions')];
      const offenders = [];
      const walk = (dir) => {
        if (!fs.existsSync(dir)) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.turbo') continue;
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(full);
          } else if (/\.(ts|tsx|mts)$/.test(entry.name) && entry.name !== 'database.types.ts') {
            const content = fs.readFileSync(full, 'utf8');
            if (/\.from\(\s*['"`]audit_log['"`]\s*\)\s*\.insert\s*\(/s.test(content)) {
              offenders.push(path.relative(rootDir, full));
            }
          }
        }
      };
      for (const r of roots) walk(path.join(rootDir, r));
      if (offenders.length > 0) {
        console.error('  Direct audit_log.insert offenders:', offenders.join(', '));
      }
      return offenders.length === 0;
    })(),
  },
];

let failed = 0;
for (const check of checks) {
  if (check.pass) {
    console.log(`  ✅ ${check.name}`);
  } else {
    console.error(`  ❌ FAIL: ${check.name}`);
    failed++;
  }
}

console.log('');
if (failed > 0) {
  console.error(`❌ ${failed} schema check(s) failed.`);
  process.exit(1);
} else {
  console.log('✅ All schema drift and nullability checks passed.');
}
