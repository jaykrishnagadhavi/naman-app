/**
 * scripts/lib/release-security.mjs
 *
 * Shared, deterministic security, SEO, routing, and archive integrity scanner
 * reused across scripts/release-hostinger.mjs, scripts/verify-dist-artifacts.mjs,
 * GitHub Actions workflows, and Vitest regression tests.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const RELEASE_DIR = path.join(ROOT_DIR, 'release', 'hostinger');
export const EXPECTED_REF = 'qwzmonsevvpbxvclnlhw';
export const EXPECTED_ROOT_DOMAIN = 'abrainoconscious.com';
export const RETIRED_REFS = ['pvmbqcyodkqaplivbxiq', 'tuvwzmlmykbsnvmlkydo'];
export const FORBIDDEN_DOMAIN_TYPO = 'abraino' + 'con' + 'cious';
const RAZORPAY_LIVE_KEY_GLOBAL_RE = /\brzp_live_[A-Za-z0-9]{10,}\b/g;
const RAZORPAY_LIVE_KEY_EXACT_RE = /^rzp_live_[A-Za-z0-9]{10,}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

export function hashRazorpayKeyId(keyId) {
  const clean = typeof keyId === 'string' ? keyId.trim() : '';
  if (!RAZORPAY_LIVE_KEY_EXACT_RE.test(clean)) {
    throw new Error('Invalid Razorpay Live Key ID: expected rzp_live_* public key format');
  }
  return crypto.createHash('sha256').update(clean).digest('hex');
}

export const APPS = [
  {
    id: 'landing',
    pkg: '@abrainoconscious/landing',
    dir: path.join(ROOT_DIR, 'apps', 'landing'),
    zipName: 'landing.zip',
    versionedPrefix: 'abrainoconscious-landing',
    targetUrl: `https://${EXPECTED_ROOT_DOMAIN}`,
    requiredFiles: [
      '.htaccess',
      'index.html',
      '404.html',
      'version.json',
      'robots.txt',
      'sitemap.xml',
      'site.webmanifest',
      'favicon.ico',
    ],
    mustHaveRobotsDisallowAll: false,
  },
  {
    id: 'web',
    pkg: '@abrainoconscious/web',
    dir: path.join(ROOT_DIR, 'apps', 'web'),
    zipName: 'student.zip',
    versionedPrefix: 'abrainoconscious-student',
    targetUrl: `https://app.${EXPECTED_ROOT_DOMAIN}`,
    requiredFiles: ['.htaccess', 'index.html', '404.html', 'version.json', 'robots.txt', 'site.webmanifest', 'favicon.ico'],
    mustHaveRobotsDisallowAll: true,
  },
  {
    id: 'admin',
    pkg: '@abrainoconscious/admin',
    dir: path.join(ROOT_DIR, 'apps', 'admin'),
    zipName: 'admin.zip',
    versionedPrefix: 'abrainoconscious-admin',
    targetUrl: `https://admin.${EXPECTED_ROOT_DOMAIN}`,
    requiredFiles: ['.htaccess', 'index.html', '404.html', 'version.json', 'robots.txt', 'site.webmanifest', 'favicon.ico'],
    mustHaveRobotsDisallowAll: true,
  },
];

export function walkFiles(dir, relBase = '') {
  const out = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...walkFiles(abs, rel));
    } else if (entry.isFile()) {
      out.push({ abs, rel });
    }
  }
  return out;
}

const SERVER_SECRET_ASSIGNMENT_RE =
  /\b(?:SUPABASE_SERVICE_ROLE_KEY|SERVICE_ROLE_TOKEN|RESEND_API_KEY|RAZORPAY_KEY_SECRET|RAZORPAY_WEBHOOK_SECRET|RECONCILE_CRON_SECRET|VIDEO_TOKEN_SECRET|VIDEO_MASTER_KEY|TURNSTILE_SECRET_KEY|SMTP_PASSWORD|SMTP_PASS|AWS_SECRET_ACCESS_KEY)\b\s*[:=]\s*["'`]([^"'`\r\n]{12,})["'`]/g;

/**
 * Scans compiled or static bundle text for real leaked credentials while allowing
 * harmless SDK prefix checks (e.g., `startsWith("sb_secret_")`), legitimate anon/publishable
 * keys, and ordinary domain identifiers (e.g., `compare_at_price_paise`).
 * Never includes raw secret values in returned diagnostics.
 */
export function scanTextForSecretLeaks(
  text,
  relPath,
  {
    expectedRef = EXPECTED_REF,
    allowLiveRazorpayKeyId = false,
    expectedRazorpayKeyId = '',
    expectedRazorpayKeyIdSha256 = '',
  } = {}
) {
  const cleanExpectedKey = typeof expectedRazorpayKeyId === 'string' ? expectedRazorpayKeyId.trim() : '';
  const cleanExpectedSha =
    typeof expectedRazorpayKeyIdSha256 === 'string'
      ? expectedRazorpayKeyIdSha256.trim().toLowerCase()
      : '';
  if (cleanExpectedKey && !RAZORPAY_LIVE_KEY_EXACT_RE.test(cleanExpectedKey)) {
    throw new Error('Invalid expectedRazorpayKeyId option: expected rzp_live_* public key format');
  }
  if (cleanExpectedSha && !SHA256_HEX_RE.test(cleanExpectedSha)) {
    throw new Error('Invalid expectedRazorpayKeyIdSha256 option: expected 64-character hex digest');
  }
  const derivedExpectedSha = cleanExpectedKey ? hashRazorpayKeyId(cleanExpectedKey) : '';
  if (derivedExpectedSha && cleanExpectedSha && derivedExpectedSha !== cleanExpectedSha) {
    throw new Error('expectedRazorpayKeyId and expectedRazorpayKeyIdSha256 conflict');
  }
  const resolvedExpectedRazorpaySha = cleanExpectedSha || derivedExpectedSha;

  const findings = [];
  const addFinding = (category, detail) => {
    findings.push({
      category,
      file: relPath,
      message: `${category} detected in ${relPath}${detail ? ` (${detail})` : ''}`,
    });
  };

  if (/\bsb_secret_[A-Za-z0-9_-]{12,}\b/.test(text)) {
    addFinding('supabase_secret_key', 'matches sb_secret_* secret key format');
  }

  if (/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/.test(text)) {
    addFinding('aws_access_key_id', 'matches AWS access/STS key ID format');
  }

  if (/-----BEGIN\s+(?:[A-Z0-9 ]*\s+)?PRIVATE\s+KEY-----/i.test(text)) {
    addFinding('private_key_pem', 'PEM/OpenSSH/PGP private key block');
  }

  if (/\bre_(?:[A-Za-z0-9]{20,}|[A-Za-z0-9]{6,}_[A-Za-z0-9]{15,})\b/.test(text)) {
    addFinding('resend_api_key', 'matches Resend API key token format');
  }

  if (/\brzp_test_[A-Za-z0-9]{10,}\b/.test(text)) {
    addFinding('razorpay_test_key', 'matches test Razorpay key token format in production artifact');
  }

  const liveRazorpayMatches = [...new Set(Array.from(text.matchAll(RAZORPAY_LIVE_KEY_GLOBAL_RE), (m) => m[0]))];
  if (liveRazorpayMatches.length > 0) {
    if (!allowLiveRazorpayKeyId) {
      addFinding('razorpay_live_key', 'matches live Razorpay key token format');
    } else if (resolvedExpectedRazorpaySha) {
      const hasUnexpectedKey = liveRazorpayMatches.some(
        (token) => crypto.createHash('sha256').update(token).digest('hex') !== resolvedExpectedRazorpaySha
      );
      if (hasUnexpectedKey) {
        addFinding(
          'unexpected_razorpay_live_key',
          'matches unexpected rzp_live_* token not matching configured expected public Key ID'
        );
      }
    }
  }

  if (/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{24,}\b/.test(text) || /\bgithub_pat_[A-Za-z0-9_]{30,}\b/.test(text)) {
    addFinding('github_token', 'matches GitHub access token format');
  }

  if (/\bGOCSPX-[A-Za-z0-9_-]{16,}\b/.test(text)) {
    addFinding('google_oauth_secret', 'matches Google OAuth client secret format');
  }

  if (/\b(?:postgres(?:ql)?|rediss?):\/\/[^:\s"'`<>]+:[^@\s"'`<>]+@[^/\s"'`<>]+/i.test(text)) {
    addFinding('credential_uri', 'Database/Redis URI with embedded password');
  }

  for (const match of text.matchAll(SERVER_SECRET_ASSIGNMENT_RE)) {
    const candidate = (match[1] || '').trim().toLowerCase();
    if (
      !candidate.includes('placeholder') &&
      !candidate.includes('example') &&
      !candidate.includes('changeme') &&
      !candidate.includes('your-')
    ) {
      addFinding('server_secret_assignment', 'literal assignment to sensitive server secret key');
      break;
    }
  }

  const seenJwtFindings = new Set();
  for (const jwtMatch of text.matchAll(/\beyJ[A-Za-z0-9_-]{10,}\.([A-Za-z0-9_-]{10,})\.[A-Za-z0-9_-]{10,}\b/g)) {
    try {
      const payload = JSON.parse(Buffer.from(jwtMatch[1], 'base64url').toString('utf8'));
      if (payload?.role === 'service_role' || payload?.role === 'supabase_admin') {
        const key = `role:${payload.role}`;
        if (!seenJwtFindings.has(key)) {
          seenJwtFindings.add(key);
          addFinding('supabase_service_role_jwt', `JWT role="${payload.role}"`);
        }
      }
      if (payload?.iss === 'supabase-demo') {
        if (!seenJwtFindings.has('iss:supabase-demo')) {
          seenJwtFindings.add('iss:supabase-demo');
          addFinding('supabase_demo_jwt', 'JWT iss="supabase-demo"');
        }
      }
      if (payload?.ref && payload.ref !== expectedRef) {
        const key = `ref:${payload.ref}`;
        if (!seenJwtFindings.has(key)) {
          seenJwtFindings.add(key);
          addFinding('unexpected_supabase_ref_jwt', `JWT ref="${payload.ref}" expected="${expectedRef}"`);
        }
      }
    } catch {
      // Non-JSON segment; ignore non-JWT encoded tokens cleanly
    }
  }

  return findings;
}

/**
 * Verifies Apache / LiteSpeed .htaccess security rules, HSTS header, custom 404 handler,
 * directory listing disablement, and dotfile denial.
 */
export function verifyHtaccessSecurity(htaccessText, appId) {
  const errors = [];
  if (!/Options\s+-Indexes/i.test(htaccessText)) {
    errors.push(`[${appId}] .htaccess missing "Options -Indexes" directory listing protection`);
  }
  if (!/ErrorDocument\s+404\s+\/404\.html/i.test(htaccessText)) {
    errors.push(`[${appId}] .htaccess missing "ErrorDocument 404 /404.html"`);
  }
  if (!/Strict-Transport-Security\s+"max-age=\d+/i.test(htaccessText)) {
    errors.push(`[${appId}] .htaccess missing Strict-Transport-Security (HSTS) header`);
  }
  if (/includeSubDomains/i.test(htaccessText)) {
    errors.push(`[${appId}] .htaccess must NOT include "includeSubDomains" on shared subdomains`);
  }
  if (/localhost:8090|http:\/\/localhost/i.test(htaccessText)) {
    errors.push(`[${appId}] .htaccess leaked local development URL (localhost)`);
  }
  if (!/<FilesMatch\b[^>]*\.env/i.test(htaccessText)) {
    errors.push(`[${appId}] .htaccess missing <FilesMatch> denial rule for dotfiles/manifests`);
  }
  if (/\*\.(?:razorpay)\.com/i.test(htaccessText)) {
    errors.push(`[${appId}] .htaccess CSP must not use wildcard *.razorpay.com`);
  }
  if (appId === 'web') {
    if (!htaccessText.includes('https://checkout.razorpay.com') || !htaccessText.includes('https://api.razorpay.com')) {
      errors.push(`[web] .htaccess CSP missing documented Razorpay Checkout origins`);
    }
  } else if (htaccessText.includes('razorpay.com')) {
    errors.push(`[${appId}] .htaccess CSP must not include Razorpay payment origins on non-checkout app`);
  }
  return errors;
}

export function readZipCentralEntries(zipPath) {
  const buf = fs.readFileSync(zipPath);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error(`Invalid ZIP archive (missing EOCD): ${zipPath}`);
  }
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  const entries = [];
  let ptr = cdOffset;
  for (let idx = 0; idx < totalEntries; idx++) {
    if (buf.readUInt32LE(ptr) !== 0x02014b50) {
      throw new Error(`Corrupt central directory entry in ${zipPath}`);
    }
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const name = buf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
    entries.push(name);
    ptr += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

export function verifyZipArchive(app, zipPath) {
  if (!fs.existsSync(zipPath)) {
    throw new Error(`[${app.id}] Missing release archive: ${zipPath}`);
  }
  const zipEntries = readZipCentralEntries(zipPath);
  for (const reqFile of app.requiredFiles) {
    if (!zipEntries.includes(reqFile)) {
      throw new Error(`ZIP archive ${app.zipName} missing root entry: ${reqFile}`);
    }
  }
  if (zipEntries.some((e) => e.startsWith('dist/'))) {
    throw new Error(`ZIP archive ${app.zipName} must not wrap entries inside dist/`);
  }
  if (zipEntries.some((e) => path.posix.basename(e).startsWith('.env') || e.endsWith('.map'))) {
    throw new Error(`ZIP archive ${app.zipName} contains forbidden .env or .map entry`);
  }
  return zipEntries;
}

export function scanBuiltDist(
  app,
  overrideDistDir,
  { expectedRazorpayKeyId = '', expectedRazorpayKeyIdSha256 = '' } = {}
) {
  const distDir = overrideDistDir ?? path.join(app.dir, 'dist');
  if (!fs.existsSync(distDir)) {
    throw new Error(`[${app.id}] Missing build directory: ${distDir}`);
  }

  for (const reqFile of app.requiredFiles) {
    const p = path.join(distDir, reqFile);
    if (!fs.existsSync(p)) {
      throw new Error(`[${app.id}] Missing required built file: dist/${reqFile}`);
    }
  }

  let paymentsEnabled = false;
  try {
    const versionData = JSON.parse(fs.readFileSync(path.join(distDir, 'version.json'), 'utf8'));
    if (versionData?.app && versionData.app !== app.id) {
      throw new Error(`[${app.id}] dist/version.json app mismatch: got "${versionData.app}"`);
    }
    const flags = versionData?.featureFlags;
    if (
      !flags ||
      typeof flags.emailAuthEnabled !== 'boolean' ||
      typeof flags.paymentsEnabled !== 'boolean' ||
      typeof flags.videoCoursesEnabled !== 'boolean'
    ) {
      throw new Error(
        `[${app.id}] dist/version.json missing strict boolean featureFlags (emailAuthEnabled, paymentsEnabled, videoCoursesEnabled)`
      );
    }
    paymentsEnabled = flags.paymentsEnabled;
  } catch (err) {
    if (err instanceof Error && err.message.startsWith(`[${app.id}]`)) {
      throw err;
    }
    throw new Error(
      `[${app.id}] Invalid dist/version.json: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  const robotsTxt = fs.readFileSync(path.join(distDir, 'robots.txt'), 'utf8');
  if (app.mustHaveRobotsDisallowAll) {
    if (!/Disallow:\s*\//i.test(robotsTxt)) {
      throw new Error(`[${app.id}] robots.txt must disallow indexing`);
    }
  } else {
    if (!/Sitemap:\s*https:\/\/abrainoconscious\.com\/sitemap\.xml/i.test(robotsTxt)) {
      throw new Error(`[${app.id}] landing robots.txt must point to canonical sitemap`);
    }
    const sitemapXml = fs.readFileSync(path.join(distDir, 'sitemap.xml'), 'utf8');
    if (!sitemapXml.includes(EXPECTED_ROOT_DOMAIN) || !/<urlset\b/i.test(sitemapXml)) {
      throw new Error(`[${app.id}] landing sitemap.xml missing canonical domain (${EXPECTED_ROOT_DOMAIN}) or <urlset>`);
    }
  }

  const files = walkFiles(distDir);
  const hasJsBundle = files.some((f) => f.rel.startsWith('assets/') && f.rel.endsWith('.js'));
  const hasCssBundle = files.some((f) => f.rel.startsWith('assets/') && f.rel.endsWith('.css'));
  const hasImgAsset = files.some((f) => f.rel.startsWith('img/'));
  if (!hasJsBundle || !hasCssBundle) {
    throw new Error(`[${app.id}] Expected built JS and CSS assets inside dist/assets/`);
  }
  if (!hasImgAsset) {
    throw new Error(`[${app.id}] Expected static image assets inside dist/img/`);
  }

  const issues = [];
  for (const file of files) {
    const base = path.basename(file.rel);
    if (base.endsWith('.map')) {
      issues.push(`Forbidden source map in dist: ${file.rel}`);
      continue;
    }
    if (base.startsWith('.env') || base === 'Thumbs.db' || base === '.DS_Store') {
      issues.push(`Forbidden file in dist: ${file.rel}`);
      continue;
    }

    const isText =
      file.rel === '.htaccess' ||
      /\.(html|js|mjs|css|txt|xml|webmanifest|json)$/i.test(file.rel);
    if (!isText) continue;

    const text = fs.readFileSync(file.abs, 'utf8');
    const isJsBundle = file.rel.startsWith('assets/') && /\.(?:js|mjs)$/i.test(file.rel);
    const allowLiveRazorpayKeyId = paymentsEnabled && app.id === 'web' && isJsBundle;
    const scanOpts = allowLiveRazorpayKeyId
      ? {
          allowLiveRazorpayKeyId: true,
          expectedRazorpayKeyId,
          expectedRazorpayKeyIdSha256,
        }
      : { allowLiveRazorpayKeyId: false };
    for (const secretFinding of scanTextForSecretLeaks(text, `dist/${file.rel}`, scanOpts)) {
      issues.push(secretFinding.message);
    }

    if (text.toLowerCase().includes(FORBIDDEN_DOMAIN_TYPO)) {
      issues.push(`Domain spelling typo in dist/${file.rel}`);
    }
    for (const ref of RETIRED_REFS) {
      if (text.includes(ref)) {
        issues.push(`Retired Supabase project ref ${ref} in dist/${file.rel}`);
      }
    }

    if (file.rel === '.htaccess') {
      issues.push(...verifyHtaccessSecurity(text, app.id));
    } else {
      if (
        /127\.0\.0\.1:(5432\d|8090|3000)|localhost:(5432\d|8090|3000)|placeholder\.supabase\.co|placeholder_anon_key/i.test(
          text
        )
      ) {
        issues.push(`Forbidden local backend/placeholder endpoint in dist/${file.rel}`);
      }
      if (app.id === 'landing') {
        const bannedCopy = text.match(/\b(streak|streaks|quiz|quizzes)\b/i);
        if (bannedCopy) {
          issues.push(`Disallowed word "${bannedCopy[0]}" in landing dist/${file.rel}`);
        }
        if (file.rel === 'index.html' && /\bbadge(s)?\b/i.test(text)) {
          issues.push(`Disallowed word "badge" in landing dist/${file.rel}`);
        }
      }
    }
  }

  if (issues.length > 0) {
    throw new Error(`[release:hostinger] Hygiene scan failed for ${app.id}:\n  - ${issues.join('\n  - ')}`);
  }

  return files;
}
