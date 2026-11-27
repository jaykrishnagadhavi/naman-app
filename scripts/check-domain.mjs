#!/usr/bin/env node
/**
 * scripts/check-domain.mjs
 * Fails if the misspelling of "abrainoconscious" (the word "conscious" without its "s")
 * appears anywhere in the repository outside node_modules and lockfiles.
 *
 * Usage: node scripts/check-domain.mjs
 * Or via pnpm: pnpm check:domain
 */

import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, basename } from 'path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'); // Windows compat

// Construct the misspelling from parts so this file doesn't trigger itself
// "abraino" + "con" + "cious" (the wrong spelling — missing the "s" after "con")
const MISSPELLING = 'abraino' + 'con' + 'cious';

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  '.next',
  'build',
  '.pnpm-store',
  '.turbo',
  'coverage',
]);

const SKIP_FILES = new Set([
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  // This guard script itself is excluded — it contains the misspelling as a constructed constant
  'check-domain.mjs',
  '.temp-remote-schema.sql',
]);

const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.ico', '.svg', '.webp', '.avif',
  '.woff', '.woff2', '.ttf', '.eot', '.otf',
  '.mp4', '.webm', '.mp3', '.ogg', '.wav',
  '.zip', '.tar', '.gz', '.br', '.zst',
  '.pdf', '.wasm',
]);

let hits = [];

function scan(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;

    const fullPath = join(dir, entry.name);

    if (entry.isDirectory()) {
      scan(fullPath);
      continue;
    }

    if (SKIP_FILES.has(entry.name)) continue;

    const ext = entry.name.includes('.') ? '.' + entry.name.split('.').pop().toLowerCase() : '';
    if (BINARY_EXTENSIONS.has(ext)) continue;

    let content;
    try {
      content = readFileSync(fullPath, 'utf8');
    } catch {
      continue; // skip unreadable files
    }

    if (!content.includes(MISSPELLING)) continue;

    // Record all matching lines
    const lines = content.split('\n');
    const relPath = relative(ROOT, fullPath).replace(/\\/g, '/');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].includes(MISSPELLING)) {
        hits.push({ file: relPath, line: i + 1, text: lines[i].trim().slice(0, 120) });
      }
    }
  }
}

scan(ROOT);

if (hits.length === 0) {
  console.log('✅ check:domain — no misspellings found. Domain spelling is correct everywhere.');
  process.exit(0);
} else {
  console.error(`❌ check:domain — found ${hits.length} occurrence(s) of the domain misspelling:\n`);
  for (const h of hits) {
    console.error(`  ${h.file}:${h.line}`);
    console.error(`    ${h.text}`);
  }
  console.error(`\nFix: replace each occurrence with "abrainoconscious" (with the "s" in "conscious").`);
  process.exit(1);
}
