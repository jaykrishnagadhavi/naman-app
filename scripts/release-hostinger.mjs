#!/usr/bin/env node
/**
 * scripts/release-hostinger.mjs
 *
 * Step 14 Hostinger production build, security hygiene verification, and root-level ZIP packager.
 *
 * Usage:
 *   pnpm release:hostinger
 *   node scripts/release-hostinger.mjs --skip-tests
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import {
  ROOT_DIR,
  RELEASE_DIR,
  EXPECTED_REF,
  EXPECTED_ROOT_DOMAIN,
  RETIRED_REFS,
  FORBIDDEN_DOMAIN_TYPO,
  APPS,
  walkFiles,
  hashRazorpayKeyId,
  scanBuiltDist,
  verifyZipArchive,
} from './lib/release-security.mjs';

const args = new Set(process.argv.slice(2));
const skipChecks = args.has('--skip-tests') || args.has('--skip-checks');

function runPnpm(pnpmArgs, extraEnv = {}) {
  const spawnEnv = { ...process.env, ...extraEnv };
  if (process.platform === 'win32') {
    execFileSync('cmd.exe', ['/d', '/s', '/c', 'pnpm', ...pnpmArgs], {
      cwd: ROOT_DIR,
      stdio: 'inherit',
      env: spawnEnv,
    });
  } else {
    execFileSync('pnpm', pnpmArgs, {
      cwd: ROOT_DIR,
      stdio: 'inherit',
      env: spawnEnv,
    });
  }
}

function parseDotEnvFile(filePath) {
  const map = {};
  if (!fs.existsSync(filePath)) return map;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    map[key] = val;
  }
  return map;
}

function loadAppProductionEnv(appDir) {
  const baseEnv = parseDotEnvFile(path.join(appDir, '.env'));
  const localEnv = parseDotEnvFile(path.join(appDir, '.env.local'));
  const prodEnv = parseDotEnvFile(path.join(appDir, '.env.production'));
  const prodLocalEnv = parseDotEnvFile(path.join(appDir, '.env.production.local'));
  const processVite = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('VITE_') && typeof v === 'string') {
      processVite[k] = v;
    }
  }
  return { ...baseEnv, ...localEnv, ...prodEnv, ...prodLocalEnv, ...processVite };
}

function validateProdEnvMap(appId, envMap) {
  const errors = [];
  const str = (k) => (typeof envMap[k] === 'string' ? envMap[k].trim() : '');

  for (const [k, v] of Object.entries(envMap)) {
    if (!k.startsWith('VITE_') || !v) continue;
    const lower = v.toLowerCase();
    if (lower.includes('localhost') || lower.includes('127.0.0.1') || lower.includes('0.0.0.0')) {
      errors.push(`${k} contains loopback host`);
    }
    if (lower.includes('placeholder') || lower.includes('example.com') || lower.includes('mock_key')) {
      errors.push(`${k} contains a placeholder value`);
    }
    if (v.startsWith('sb_secret_') || /service_role/i.test(v)) {
      errors.push(`${k} looks like a secret/service_role key`);
    }
    if (lower.includes(FORBIDDEN_DOMAIN_TYPO)) {
      errors.push(`${k} contains domain typo`);
    }
    for (const ref of RETIRED_REFS) {
      if (lower.includes(ref)) {
        errors.push(`${k} references retired project ${ref}`);
      }
    }
  }

  const supaUrl = str('VITE_SUPABASE_URL');
  try {
    const u = new URL(supaUrl);
    if (u.protocol !== 'https:' || u.hostname !== `${EXPECTED_REF}.supabase.co`) {
      errors.push(`VITE_SUPABASE_URL host mismatch (expected https://${EXPECTED_REF}.supabase.co)`);
    }
  } catch {
    errors.push('VITE_SUPABASE_URL is missing or invalid');
  }

  const anonKey = str('VITE_SUPABASE_ANON_KEY');
  if (!anonKey || anonKey.length < 24) {
    errors.push('VITE_SUPABASE_ANON_KEY is missing or too short');
  } else if (!anonKey.startsWith('sb_publishable_') && !anonKey.startsWith('eyJ')) {
    errors.push('VITE_SUPABASE_ANON_KEY must be an anon/publishable key');
  }

  if (str('VITE_ROOT_DOMAIN') !== EXPECTED_ROOT_DOMAIN) {
    errors.push(`VITE_ROOT_DOMAIN must equal "${EXPECTED_ROOT_DOMAIN}"`);
  }

  const parseSwitch = (name) => {
    const raw = str(name).toLowerCase();
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    errors.push(`${name} must be explicitly set to "true" or "false" (got ${JSON.stringify(str(name))})`);
    return null;
  };
  const emailAuthEnabled = parseSwitch('VITE_EMAIL_AUTH_ENABLED');
  const paymentsEnabled = parseSwitch('VITE_PAYMENTS_ENABLED');
  const videoCoursesEnabled = parseSwitch('VITE_VIDEO_COURSES_ENABLED');
  const rzpKey = str('VITE_RAZORPAY_KEY_ID');
  if (rzpKey.startsWith('rzp_test_')) {
    errors.push('VITE_RAZORPAY_KEY_ID must never contain an rzp_test_* key in production builds');
  }
  if (paymentsEnabled === false && rzpKey.startsWith('rzp_live_')) {
    errors.push('VITE_RAZORPAY_KEY_ID must be empty when VITE_PAYMENTS_ENABLED=false');
  }
  if (paymentsEnabled === true && appId === 'web' && (!rzpKey || !rzpKey.startsWith('rzp_live_'))) {
    errors.push('VITE_RAZORPAY_KEY_ID must be a valid rzp_live_* key when VITE_PAYMENTS_ENABLED=true');
  }
  for (const forbiddenSecret of ['RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET', 'RECONCILE_CRON_SECRET', 'SUPABASE_SERVICE_ROLE_KEY']) {
    if (process.env[forbiddenSecret] || envMap[forbiddenSecret]) {
      errors.push(`${forbiddenSecret} must never be loaded into client build environments`);
    }
  }
  if (videoCoursesEnabled === true) {
    errors.push('VITE_VIDEO_COURSES_ENABLED must be false while video infrastructure is deferred');
  }

  if (errors.length > 0) {
    throw new Error(`[release:hostinger] Production env failed for ${appId}:\n  - ${errors.join('\n  - ')}`);
  }

  const razorpayKeyIdSha256 =
    paymentsEnabled === true && appId === 'web' && rzpKey ? hashRazorpayKeyId(rzpKey) : null;

  return {
    supabaseHost: `${EXPECTED_REF}.supabase.co`,
    anonKeyFingerprint: crypto.createHash('sha256').update(anonKey).digest('hex').slice(0, 8),
    razorpayKeyIdSha256,
    rootDomain: EXPECTED_ROOT_DOMAIN,
    emailAuthEnabled,
    paymentsEnabled,
    videoCoursesEnabled,
  };
}

// CRC32 table for pure-Node POSIX ZIP creation
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getUTCFullYear());
  const dosTime =
    ((date.getUTCHours() & 0x1f) << 11) |
    ((date.getUTCMinutes() & 0x3f) << 5) |
    ((date.getUTCSeconds() >> 1) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getUTCMonth() + 1) & 0x0f) << 5) |
    (date.getUTCDate() & 0x1f);
  return { dosTime, dosDate };
}

function createDeterministicZip(sourceDir, outZipPath) {
  const files = walkFiles(sourceDir);
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const fixedDate = new Date();
  const { dosTime, dosDate } = dosDateTime(fixedDate);

  for (const file of files) {
    const raw = fs.readFileSync(file.abs);
    const compressed = zlib.deflateRawSync(raw, { level: 9 });
    const useStore = compressed.length >= raw.length;
    const payload = useStore ? raw : compressed;
    const method = useStore ? 0 : 8;
    const crc = crc32(raw);
    const nameBuf = Buffer.from(file.rel, 'utf8');

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed 2.0
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x031e, 4); // Unix + ZIP 3.0
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38); // regular POSIX file 0644
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralBuffer = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  const fullZip = Buffer.concat([...localParts, centralBuffer, eocd]);
  fs.writeFileSync(outZipPath, fullZip);
  return files.map((f) => f.rel);
}

function main() {
  console.log('🚀 Step 14 Hostinger Production Packager\n');

  const appConfigs = {};
  for (const app of APPS) {
    const envMap = loadAppProductionEnv(app.dir);
    appConfigs[app.id] = validateProdEnvMap(app.id, envMap);
    const cfg = appConfigs[app.id];
    console.log(
      `  ✓ Env verified [${app.id}]: host=${cfg.supabaseHost}, keyFp=${cfg.anonKeyFingerprint}, switches={email:${cfg.emailAuthEnabled},payments:${cfg.paymentsEnabled},video:${cfg.videoCoursesEnabled}}`
    );
  }

  if (!skipChecks) {
    console.log('\n🔍 Running pre-release verification gates...');
    runPnpm(['check:domain']);
    runPnpm(['db:drift']);
    runPnpm(['typecheck']);
    runPnpm(['test']);
    runPnpm(['lint']);
  } else {
    console.log('\n⚠️  Skipping test/lint pre-checks (--skip-tests flag active).');
  }

  fs.mkdirSync(RELEASE_DIR, { recursive: true });
  for (const entry of fs.readdirSync(RELEASE_DIR)) {
    fs.rmSync(path.join(RELEASE_DIR, entry), { recursive: true, force: true });
  }

  let gitSha = 'unknown';
  let fullGitSha = 'unknown';
  try {
    gitSha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: ROOT_DIR,
      encoding: 'utf8',
    }).trim();
    fullGitSha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: ROOT_DIR,
      encoding: 'utf8',
    }).trim();
  } catch {
    if (process.env.GITHUB_SHA) {
      fullGitSha = process.env.GITHUB_SHA.trim();
      gitSha = fullGitSha.slice(0, 7);
    }
  }

  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  const checksumLines = [];
  const artifacts = [];

  for (const app of APPS) {
    console.log(`\n📦 Building production bundle for ${app.pkg} -> ${app.targetUrl}...`);
    const distDir = path.join(app.dir, 'dist');
    fs.rmSync(distDir, { recursive: true, force: true });

    const appBuildEnv = app.id === 'web' ? {} : { VITE_RAZORPAY_KEY_ID: '' };
    runPnpm(['--filter', app.pkg, 'exec', 'tsc', '--noEmit'], appBuildEnv);
    runPnpm(['--filter', app.pkg, 'exec', 'vite', 'build', '--mode', 'production'], appBuildEnv);

    const indexHtmlPath = path.join(distDir, 'index.html');
    const indexHtml = fs.existsSync(indexHtmlPath) ? fs.readFileSync(indexHtmlPath, 'utf8') : '';
    const entryScriptMatch = indexHtml.match(/src="\/(assets\/[^"]+\.js)"/);
    const entryStyleMatch = indexHtml.match(/href="\/(assets\/[^"]+\.css)"/);
    const robotsPath = path.join(distDir, 'robots.txt');
    const sitemapPath = path.join(distDir, 'sitemap.xml');
    const robotsSha256 = fs.existsSync(robotsPath)
      ? crypto.createHash('sha256').update(fs.readFileSync(robotsPath)).digest('hex')
      : null;
    const sitemapSha256 = fs.existsSync(sitemapPath)
      ? crypto.createHash('sha256').update(fs.readFileSync(sitemapPath)).digest('hex')
      : null;
    const appConfig = appConfigs[app.id];
    const featureFlags = {
      emailAuthEnabled: appConfig.emailAuthEnabled,
      paymentsEnabled: appConfig.paymentsEnabled,
      videoCoursesEnabled: appConfig.videoCoursesEnabled,
    };
    const versionMetadata = {
      app: app.id,
      package: app.pkg,
      commit: gitSha,
      fullCommit: fullGitSha,
      builtAt: new Date().toISOString(),
      entryScript: entryScriptMatch ? entryScriptMatch[1] : null,
      entryStyle: entryStyleMatch ? entryStyleMatch[1] : null,
      robotsSha256,
      sitemapSha256,
      featureFlags,
    };
    fs.writeFileSync(path.join(distDir, 'version.json'), JSON.stringify(versionMetadata, null, 2) + '\n', 'utf8');

    const builtFiles = scanBuiltDist(app, undefined, {
      expectedRazorpayKeyIdSha256: appConfig.razorpayKeyIdSha256 || '',
    });
    const primaryZipPath = path.join(RELEASE_DIR, app.zipName);
    const versionedZipName = `${app.versionedPrefix}-${gitSha}.zip`;
    const versionedZipPath = path.join(RELEASE_DIR, versionedZipName);

    createDeterministicZip(distDir, primaryZipPath);
    fs.copyFileSync(primaryZipPath, versionedZipPath);

    verifyZipArchive(app, primaryZipPath);

    const zipBytes = fs.statSync(primaryZipPath).size;
    const sha256 = crypto.createHash('sha256').update(fs.readFileSync(primaryZipPath)).digest('hex');
    checksumLines.push(`${sha256}  ${app.zipName}`);
    checksumLines.push(`${sha256}  ${versionedZipName}`);

    artifacts.push({
      app: app.id,
      package: app.pkg,
      targetUrl: app.targetUrl,
      archive: app.zipName,
      versionedArchive: versionedZipName,
      sizeBytes: zipBytes,
      sizeMB: Number((zipBytes / (1024 * 1024)).toFixed(3)),
      fileCount: builtFiles.length,
      sha256,
      robotsSha256,
      sitemapSha256,
      razorpayKeyIdSha256: appConfig.razorpayKeyIdSha256,
      commit: gitSha,
      fullCommit: fullGitSha,
      entryScript: versionMetadata.entryScript,
      entryStyle: versionMetadata.entryStyle,
      rootEntriesVerified: app.requiredFiles,
      featureFlags,
      envSummary: appConfigs[app.id],
    });

    console.log(
      `  ✅ ${app.zipName}: ${builtFiles.length} files, ${(zipBytes / 1024).toFixed(1)} KiB, sha256=${sha256.slice(0, 12)}...`
    );
  }

  fs.writeFileSync(path.join(RELEASE_DIR, 'checksums.sha256'), checksumLines.join('\n') + '\n', 'utf8');

  const manifest = {
    generatedAt: new Date().toISOString(),
    version: rootPkg.version || '0.1.0',
    gitCommitShort: gitSha,
    host: 'Hostinger Shared/Business Web Hosting (Static Apache / LiteSpeed)',
    backend: `Supabase Cloud (${EXPECTED_REF})`,
    launchScope: {
      rootDomain: EXPECTED_ROOT_DOMAIN,
      emailAuthEnabled: Boolean(appConfigs.web?.emailAuthEnabled),
      paymentsEnabled: Boolean(appConfigs.web?.paymentsEnabled),
      videoCoursesEnabled: Boolean(appConfigs.web?.videoCoursesEnabled),
      sourceMapsGenerated: false,
    },
    artifacts,
  };

  fs.writeFileSync(
    path.join(RELEASE_DIR, 'release-manifest.json'),
    JSON.stringify(manifest, null, 2) + '\n',
    'utf8'
  );

  console.log(`\n🎉 Release archives & manifest ready at: ${path.relative(ROOT_DIR, RELEASE_DIR)}`);
}

main();
