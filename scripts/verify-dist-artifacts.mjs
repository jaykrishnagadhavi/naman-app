#!/usr/bin/env node
/**
 * scripts/verify-dist-artifacts.mjs
 *
 * Verifies built dist/ artifacts, SEO files (sitemap.xml, robots.txt), static 404.html,
 * Apache .htaccess security & HSTS headers (without includeSubDomains), secret leaks,
 * and optional Hostinger ZIP archives using scripts/lib/release-security.mjs.
 *
 * Usage:
 *   node scripts/verify-dist-artifacts.mjs [--verify-zips]
 *   node scripts/verify-dist-artifacts.mjs --target student --dist-dir artifact-stage/dist
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  APPS,
  RELEASE_DIR,
  scanBuiltDist,
  verifyZipArchive,
} from './lib/release-security.mjs';

function parseCliArgs(argv) {
  const opts = {
    target: null,
    distDir: null,
    verifyZips: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--verify-zips') {
      opts.verifyZips = true;
    } else if (arg === '--target' && argv[i + 1]) {
      opts.target = argv[++i];
    } else if (arg === '--dist-dir' && argv[i + 1]) {
      opts.distDir = path.resolve(argv[++i]);
    }
  }
  return opts;
}

function resolveSelectedApps(target) {
  if (!target) return APPS;
  const normalized = target === 'student' ? 'web' : target;
  const match = APPS.find((app) => app.id === normalized);
  if (!match) {
    throw new Error(`Unsupported verification target "${target}" (expected landing, student/web, or admin)`);
  }
  return [match];
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const selectedApps = resolveSelectedApps(opts.target);

  if (opts.distDir && selectedApps.length !== 1) {
    throw new Error('--dist-dir requires --target to identify which app policy to enforce');
  }

  console.log('🔍 Verifying production SEO assets, static 404 pages, .htaccess security, HSTS & secret hygiene...');

  const manifestPath = path.join(RELEASE_DIR, 'release-manifest.json');
  let manifestArtifacts = [];
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (Array.isArray(manifest?.artifacts)) {
      manifestArtifacts = manifest.artifacts;
    }
  }

  for (const app of selectedApps) {
    const manifestArtifact = manifestArtifacts.find((item) => item?.app === app.id);
    const artifactKeySha =
      manifestArtifact?.razorpayKeyIdSha256 ?? manifestArtifact?.envSummary?.razorpayKeyIdSha256 ?? '';
    if (app.id !== 'web' && artifactKeySha) {
      throw new Error(`[${app.id}] Manifest artifact must not specify a Razorpay Key ID`);
    }
    const builtFiles = scanBuiltDist(app, opts.distDir ?? undefined, {
      expectedRazorpayKeyIdSha256: app.id === 'web' && typeof artifactKeySha === 'string' ? artifactKeySha : '',
    });
    console.log(`  ✅ [${app.id}] dist checks passed (${builtFiles.length} files: SEO, 404.html, .htaccess, HSTS, zero secret leaks)`);

    if (opts.verifyZips) {
      const zipPath = path.join(RELEASE_DIR, app.zipName);
      const zipEntries = verifyZipArchive(app, zipPath);
      console.log(`  ✅ [${app.id}] ZIP archive verified (${app.zipName}, ${zipEntries.length} entries)`);
    }
  }

  if (opts.verifyZips && !opts.target) {
    for (const metaFile of ['checksums.sha256', 'release-manifest.json']) {
      const full = path.join(RELEASE_DIR, metaFile);
      if (!fs.existsSync(full)) {
        throw new Error(`Missing Hostinger release metadata file: ${full}`);
      }
    }
    console.log('  ✅ Release metadata verified (checksums.sha256 + release-manifest.json)');
  }

  console.log('✅ All production artifact & credential security checks passed.');
}

try {
  main();
} catch (err) {
  console.error(`❌ Production artifact verification failed:\n${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
