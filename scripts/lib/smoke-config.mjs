/**
 * scripts/lib/smoke-config.mjs
 *
 * Strict feature-flag configuration and build-metadata resolver for scripts/smoke-test-prod.mjs.
 * Never infers expected flags from rendered DOM UI and never silently defaults missing/invalid
 * flags to false.
 */

import fs from 'node:fs';
import path from 'node:path';
import { hashRazorpayKeyId, scanTextForSecretLeaks } from './release-security.mjs';

export const PRODUCTION_LANDING_DOMAIN = 'abrainoconscious.com';
export const TEMPORARY_LANDING_DOMAIN = 'winged-blue-lion-59.hostingersite.com';
export const HOSTING_MODES = ['production', 'temporary-hostinger'];
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

export const REQUIRED_FEATURE_FLAG_KEYS = [
  'emailAuthEnabled',
  'paymentsEnabled',
  'videoCoursesEnabled',
];

/**
 * Strictly parses a boolean or `"true"` / `"false"` string flag without fallback defaults.
 */
export function parseStrictBooleanFlag(rawValue, label) {
  if (typeof rawValue === 'boolean') {
    return rawValue;
  }
  if (typeof rawValue === 'string') {
    const normalized = rawValue.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  throw new Error(
    `Invalid or missing boolean feature flag "${label}": expected true/false, received ${JSON.stringify(rawValue)}.`
  );
}

/**
 * Validates and extracts `{ emailAuthEnabled, paymentsEnabled, videoCoursesEnabled }`
 * from a plain metadata object.
 */
export function extractFeatureFlagsObject(rawObj, contextLabel) {
  if (!rawObj || typeof rawObj !== 'object' || Array.isArray(rawObj)) {
    throw new Error(`Missing feature flag metadata object in ${contextLabel}.`);
  }
  return {
    emailAuthEnabled: parseStrictBooleanFlag(
      rawObj.emailAuthEnabled,
      `${contextLabel}.emailAuthEnabled`
    ),
    paymentsEnabled: parseStrictBooleanFlag(
      rawObj.paymentsEnabled,
      `${contextLabel}.paymentsEnabled`
    ),
    videoCoursesEnabled: parseStrictBooleanFlag(
      rawObj.videoCoursesEnabled,
      `${contextLabel}.videoCoursesEnabled`
    ),
  };
}

function readJsonFile(filePath, label) {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`${label} file does not exist: ${resolved}`);
  }
  const rawText = fs.readFileSync(resolved, 'utf8');
  try {
    return JSON.parse(rawText);
  } catch (err) {
    throw new Error(
      `Invalid JSON in ${label} (${resolved}): ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

/**
 * Resolves strict per-target expected feature flags from `--manifest`, `--version-json`,
 * and/or explicit CLI flags (`--expected-email-auth`, `--expected-payments`, `--expected-video-courses`).
 *
 * Guarantees:
 *  - Rejects missing or non-boolean values cleanly.
 *  - Rejects conflicts between build metadata and explicit CLI flags.
 *  - Never silently defaults missing flags to `false`.
 */
export function resolveExpectedFeatureFlags({
  activeTargets,
  manifestPath = '',
  versionJsonPath = '',
  expectedEmailAuth,
  expectedPayments,
  expectedVideoCourses,
  skipBrowser = false,
  hasExpectedCommit = false,
}) {
  const perTarget = {};
  for (const t of activeTargets) {
    perTarget[t] = {};
  }

  if (manifestPath) {
    const manifest = readJsonFile(manifestPath, '--manifest');
    if (Array.isArray(manifest?.artifacts)) {
      for (const target of activeTargets) {
        const artifact = manifest.artifacts.find((item) => item?.app === target);
        if (!artifact) {
          throw new Error(
            `Manifest ${manifestPath} does not contain an artifact entry for target "${target}".`
          );
        }
        const source = artifact.featureFlags ?? artifact.envSummary;
        const parsed = extractFeatureFlagsObject(
          source,
          `manifest.artifacts[${target}]`
        );
        perTarget[target] = { ...perTarget[target], ...parsed };
      }
    } else if (manifest?.launchScope && typeof manifest.launchScope === 'object') {
      const parsed = extractFeatureFlagsObject(manifest.launchScope, 'manifest.launchScope');
      for (const target of activeTargets) {
        perTarget[target] = { ...perTarget[target], ...parsed };
      }
    } else {
      throw new Error(
        `Manifest ${manifestPath} must contain artifacts[].featureFlags or launchScope feature flags.`
      );
    }
  }

  if (versionJsonPath) {
    if (activeTargets.length !== 1) {
      throw new Error(
        `--version-json can only be used with a single --target (got active targets: ${activeTargets.join(', ')}). Use --manifest for multi-target runs.`
      );
    }
    const target = activeTargets[0];
    const verData = readJsonFile(versionJsonPath, '--version-json');
    if (verData?.app && verData.app !== target) {
      throw new Error(
        `--version-json app mismatch: expected "${target}", found "${verData.app}".`
      );
    }
    const parsed = extractFeatureFlagsObject(verData?.featureFlags, 'version.json.featureFlags');
    for (const key of REQUIRED_FEATURE_FLAG_KEYS) {
      if (key in perTarget[target] && perTarget[target][key] !== parsed[key]) {
        throw new Error(
          `Feature flag conflict for ${target}.${key}: manifest specifies ${perTarget[target][key]} while version.json specifies ${parsed[key]}.`
        );
      }
      perTarget[target][key] = parsed[key];
    }
  }

  const cliOverrides = {};
  if (expectedEmailAuth !== undefined) {
    cliOverrides.emailAuthEnabled = parseStrictBooleanFlag(
      expectedEmailAuth,
      '--expected-email-auth'
    );
  }
  if (expectedPayments !== undefined) {
    cliOverrides.paymentsEnabled = parseStrictBooleanFlag(
      expectedPayments,
      '--expected-payments'
    );
  }
  if (expectedVideoCourses !== undefined) {
    cliOverrides.videoCoursesEnabled = parseStrictBooleanFlag(
      expectedVideoCourses,
      '--expected-video-courses'
    );
  }

  for (const target of activeTargets) {
    for (const [key, cliValue] of Object.entries(cliOverrides)) {
      if (key in perTarget[target] && perTarget[target][key] !== cliValue) {
        throw new Error(
          `Feature flag conflict for ${target}.${key}: build metadata specifies ${perTarget[target][key]} while CLI specifies ${cliValue}.`
        );
      }
      perTarget[target][key] = cliValue;
    }
  }

  const requireFlags = !skipBrowser || Boolean(hasExpectedCommit);
  for (const target of activeTargets) {
    const resolved = perTarget[target];
    const missing = REQUIRED_FEATURE_FLAG_KEYS.filter(
      (k) => typeof resolved[k] !== 'boolean'
    );
    if (missing.length > 0 && (requireFlags || Object.keys(resolved).length > 0)) {
      throw new Error(
        `Missing expected feature flag(s) for target "${target}": ${missing.join(', ')}. ` +
          `Provide --manifest <release-manifest.json>, --version-json <version.json>, or explicit ` +
          `--expected-email-auth <true|false> --expected-payments <true|false> --expected-video-courses <true|false>.`
      );
    }
  }

  return perTarget;
}

/**
 * Resolves strict per-target Razorpay live Key ID policy from trusted build metadata
 * (--manifest, --version-json) and explicit CLI flags without trusting live HTTP responses.
 *
 * Security policy:
 *  - Only the Student Portal (`web`) JS bundle with `paymentsEnabled === true` permits a live Key ID.
 *  - Landing, Admin Studio, and payments-disabled builds strictly reject any `rzp_live_*` token.
 *  - When an expected Key ID or SHA-256 digest is present, all configured sources must agree
 *    and any mismatched or extra `rzp_live_*` key in the JS bundle is rejected.
 */
export function resolveExpectedRazorpayPolicy({
  activeTargets,
  expectedFlagsByTarget,
  manifestPath = '',
  versionJsonPath = '',
  expectedRazorpayKeyId = '',
  expectedRazorpayKeySha256 = '',
}) {
  const cleanKeyArg = typeof expectedRazorpayKeyId === 'string' ? expectedRazorpayKeyId.trim() : '';
  let cliKeySha = '';
  if (cleanKeyArg) {
    if (cleanKeyArg.startsWith('rzp_test_')) {
      throw new Error(
        '--expected-razorpay-key-id must never contain a test key (rzp_test_*) in production smoke verification.'
      );
    }
    cliKeySha = hashRazorpayKeyId(cleanKeyArg);
  }

  const cleanShaArg =
    typeof expectedRazorpayKeySha256 === 'string'
      ? expectedRazorpayKeySha256.trim().toLowerCase()
      : '';
  if (cleanShaArg && !SHA256_HEX_RE.test(cleanShaArg)) {
    throw new Error(
      'Invalid --expected-razorpay-key-sha256: expected 64-character hex SHA-256 digest.'
    );
  }
  if (cliKeySha && cleanShaArg && cliKeySha !== cleanShaArg) {
    throw new Error(
      'Conflict between --expected-razorpay-key-id and --expected-razorpay-key-sha256.'
    );
  }
  const explicitCliSha = cliKeySha || cleanShaArg || '';

  if (explicitCliSha && !activeTargets.includes('web')) {
    throw new Error(
      `Razorpay Live Key ID expectation is only valid for Student Portal ("web"/"student"); active targets: ${activeTargets.join(', ')}.`
    );
  }

  let manifestWebSha = '';
  if (manifestPath) {
    const manifest = readJsonFile(manifestPath, '--manifest');
    if (Array.isArray(manifest?.artifacts)) {
      for (const artifact of manifest.artifacts) {
        if (!artifact || typeof artifact !== 'object') continue;
        const appId = artifact.app;
        const rawArtSha =
          artifact.razorpayKeyIdSha256 ?? artifact.envSummary?.razorpayKeyIdSha256 ?? null;
        const rawArtKey =
          artifact.razorpayKeyId ?? artifact.envSummary?.razorpayKeyId ?? null;

        if (appId !== 'web') {
          if (rawArtSha || rawArtKey) {
            throw new Error(
              `Security violation: manifest artifact "${appId}" must not declare a Razorpay Key ID.`
            );
          }
          continue;
        }

        let derivedKeySha = '';
        if (typeof rawArtKey === 'string' && rawArtKey.trim()) {
          if (rawArtKey.trim().startsWith('rzp_test_')) {
            throw new Error('Manifest web artifact contains forbidden rzp_test_* key.');
          }
          derivedKeySha = hashRazorpayKeyId(rawArtKey.trim());
        }
        let explicitArtSha = '';
        if (typeof rawArtSha === 'string' && rawArtSha.trim()) {
          explicitArtSha = rawArtSha.trim().toLowerCase();
          if (!SHA256_HEX_RE.test(explicitArtSha)) {
            throw new Error(`Invalid razorpayKeyIdSha256 in manifest artifact "${appId}".`);
          }
        }
        if (derivedKeySha && explicitArtSha && derivedKeySha !== explicitArtSha) {
          throw new Error(
            'Manifest web artifact razorpayKeyId and razorpayKeyIdSha256 do not match.'
          );
        }
        manifestWebSha = explicitArtSha || derivedKeySha || '';

        const artifactPaymentsFlag =
          artifact.featureFlags?.paymentsEnabled ?? artifact.envSummary?.paymentsEnabled;
        if (artifactPaymentsFlag === false && manifestWebSha) {
          throw new Error(
            'Manifest web artifact declares razorpayKeyId while paymentsEnabled=false.'
          );
        }
      }
    }
  }

  let versionWebSha = '';
  if (versionJsonPath && activeTargets.length === 1) {
    const singleTarget = activeTargets[0];
    const verData = readJsonFile(versionJsonPath, '--version-json');
    if (typeof verData?.razorpayKeyIdSha256 === 'string' && verData.razorpayKeyIdSha256.trim()) {
      if (singleTarget !== 'web') {
        throw new Error(
          `Security violation: non-web version.json (${singleTarget}) must not declare razorpayKeyIdSha256.`
        );
      }
      const sha = verData.razorpayKeyIdSha256.trim().toLowerCase();
      if (!SHA256_HEX_RE.test(sha)) {
        throw new Error('Invalid razorpayKeyIdSha256 in --version-json.');
      }
      versionWebSha = sha;
    }
  }

  const distinctWebShas = [
    ...new Set([explicitCliSha, manifestWebSha, versionWebSha].filter(Boolean)),
  ];
  if (distinctWebShas.length > 1) {
    throw new Error(
      'Conflict between configured expected Razorpay Key ID values across manifest, version.json, and CLI arguments.'
    );
  }
  const resolvedWebSha = distinctWebShas[0] || '';

  const policyByTarget = {};
  for (const target of activeTargets) {
    if (target !== 'web') {
      policyByTarget[target] = {
        allowLiveRazorpayKeyId: false,
        expectedRazorpayKeyIdSha256: '',
      };
      continue;
    }

    const webPaymentsEnabled = Boolean(expectedFlagsByTarget?.web?.paymentsEnabled);
    if (!webPaymentsEnabled) {
      if (resolvedWebSha) {
        throw new Error(
          'Expected Razorpay Live Key ID was provided while expected paymentsEnabled=false for Student Portal (web).'
        );
      }
      policyByTarget.web = {
        allowLiveRazorpayKeyId: false,
        expectedRazorpayKeyIdSha256: '',
      };
    } else {
      policyByTarget.web = {
        allowLiveRazorpayKeyId: true,
        expectedRazorpayKeyIdSha256: resolvedWebSha,
      };
    }
  }

  return policyByTarget;
}

function stripUnsafeControlChars(input) {
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code === 10 || code === 13 || code === 9) {
      out += ' ';
    } else if (code >= 32 && code !== 127) {
      out += input[i];
    }
  }
  return out;
}

/**
 * Produces a safe single-line excerpt for HTTP smoke failure diagnostics.
 * Removes control characters, collapses whitespace, caps length, and redacts secret matches.
 */
export function sanitizeResponseExcerpt(rawBody, maxChars = 220) {
  const text = typeof rawBody === 'string' ? rawBody : String(rawBody ?? '');
  const leaks = scanTextForSecretLeaks(text, 'http-response-excerpt');
  if (leaks.length > 0) {
    return `[REDACTED response excerpt: ${leaks.map((f) => f.category).join(', ')}]`;
  }
  const cleaned = stripUnsafeControlChars(text).replace(/\s+/g, ' ').trim();
  if (!cleaned) return '<empty>';
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars)}...`;
}

/**
 * Formats HTTP response status, Content-Type, Server header, and sanitized excerpt.
 */
export function formatResponseDiagnostic({ status, headers = {}, body = '', maxExcerptChars = 220 }) {
  const contentType = String(headers['content-type'] || headers['Content-Type'] || 'none').trim() || 'none';
  const server = String(headers.server || headers.Server || 'none').trim() || 'none';
  const excerpt = sanitizeResponseExcerpt(body, maxExcerptChars);
  return `HTTP ${status || 0}, content-type="${contentType}", server="${server}", body="${excerpt}"`;
}

export function extractRobotsMetadataFromFiles({ manifestPath = '', versionJsonPath = '', target = 'landing' }) {
  let manifestRobotsSha256 = '';
  let versionRobotsSha256 = '';

  if (manifestPath) {
    const manifest = readJsonFile(manifestPath, '--manifest');
    const artifact = Array.isArray(manifest?.artifacts)
      ? manifest.artifacts.find((item) => item?.app === target)
      : null;
    if (artifact && typeof artifact.robotsSha256 === 'string') {
      manifestRobotsSha256 = artifact.robotsSha256.trim().toLowerCase();
    }
  }

  if (versionJsonPath) {
    const verData = readJsonFile(versionJsonPath, '--version-json');
    if (verData && typeof verData.robotsSha256 === 'string') {
      versionRobotsSha256 = verData.robotsSha256.trim().toLowerCase();
    }
  }

  if (manifestRobotsSha256 && versionRobotsSha256 && manifestRobotsSha256 !== versionRobotsSha256) {
    throw new Error(
      `robots.txt SHA-256 mismatch between manifest (${manifestRobotsSha256}) and version.json (${versionRobotsSha256}).`
    );
  }

  return versionRobotsSha256 || manifestRobotsSha256 || '';
}

/**
 * Resolves explicit hosting mode and origin robots.txt SHA-256 provenance for landing SEO checks.
 * Never permits temporary-domain overrides for student/admin targets or arbitrary hostnames.
 */
export function resolveLandingVerificationConfig({
  activeTargets,
  landingUrl = '',
  hostingMode = 'production',
  temporaryDomain = '',
  originRobotsSha256 = '',
  expectedBuildRobotsSha256 = '',
}) {
  const normalizedMode = String(hostingMode || 'production').trim().toLowerCase();
  if (!HOSTING_MODES.includes(normalizedMode)) {
    throw new Error(
      `Invalid --hosting-mode "${hostingMode}". Expected: ${HOSTING_MODES.join(' or ')}.`
    );
  }

  const normalizedTempArg = String(temporaryDomain || '').trim().toLowerCase();
  if (normalizedTempArg) {
    if (normalizedMode !== 'temporary-hostinger') {
      throw new Error('--temporary-domain requires --hosting-mode temporary-hostinger.');
    }
    if (normalizedTempArg !== TEMPORARY_LANDING_DOMAIN) {
      throw new Error(
        `Refusing unapproved temporary domain "${normalizedTempArg}". Strictly allowed: ${TEMPORARY_LANDING_DOMAIN}.`
      );
    }
  }

  const cleanOriginSha = String(originRobotsSha256 || '').trim().toLowerCase();
  if (cleanOriginSha && !SHA256_HEX_RE.test(cleanOriginSha)) {
    throw new Error(`Invalid --origin-robots-sha256 digest "${originRobotsSha256}". Expected 64 hex chars.`);
  }

  const cleanBuildSha = String(expectedBuildRobotsSha256 || '').trim().toLowerCase();
  if (cleanBuildSha && !SHA256_HEX_RE.test(cleanBuildSha)) {
    throw new Error(`Invalid build robotsSha256 metadata "${expectedBuildRobotsSha256}".`);
  }

  if (cleanOriginSha && cleanBuildSha && cleanOriginSha !== cleanBuildSha) {
    throw new Error(
      `Origin public_html/robots.txt SHA-256 (${cleanOriginSha}) does not match build artifact (${cleanBuildSha}).`
    );
  }

  const originRobotsSha256Verified = Boolean(
    cleanOriginSha && (!cleanBuildSha || cleanOriginSha === cleanBuildSha)
  );

  if (!activeTargets.includes('landing')) {
    if (normalizedMode !== 'production') {
      throw new Error(
        `--hosting-mode=${normalizedMode} is only allowed when target includes landing (active: ${activeTargets.join(', ')}).`
      );
    }
    return {
      hostingMode: 'production',
      hostname: '',
      isTemporaryLanding: false,
      originRobotsSha256: cleanOriginSha,
      originRobotsSha256Verified: false,
    };
  }

  let hostname = '';
  try {
    hostname = new URL(landingUrl).hostname.toLowerCase();
  } catch {
    throw new Error(`Invalid --landing URL "${landingUrl}".`);
  }

  if (normalizedMode === 'temporary-hostinger') {
    if (hostname === PRODUCTION_LANDING_DOMAIN) {
      throw new Error(
        `Temporary-domain exception is strictly prohibited on production domain "${PRODUCTION_LANDING_DOMAIN}".`
      );
    }
    if (hostname !== TEMPORARY_LANDING_DOMAIN) {
      throw new Error(
        `Temporary-domain mode is strictly restricted to "${TEMPORARY_LANDING_DOMAIN}"; refusing host "${hostname}".`
      );
    }
    return {
      hostingMode: 'temporary-hostinger',
      hostname,
      isTemporaryLanding: true,
      originRobotsSha256: cleanOriginSha,
      originRobotsSha256Verified,
    };
  }

  return {
    hostingMode: 'production',
    hostname,
    isTemporaryLanding: false,
    originRobotsSha256: cleanOriginSha,
    originRobotsSha256Verified,
  };
}

function getDirectiveLines(rawBody) {
  return String(rawBody || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
}

function hasHtmlMarkers(rawBody) {
  return /<(?:!doctype|html|head|body|script|title|meta)\b/i.test(String(rawBody || ''));
}

/**
 * Evaluates landing /robots.txt against canonical production rules and, only when explicitly
 * enabled for winged-blue-lion-59.hostingersite.com with verified origin SHA-256, accepts the
 * exact Hostinger CDN (Server: hcdn) temporary-domain override as a non-fatal warning.
 */
export function evaluateLandingRobotsResponse({
  url,
  status,
  headers = {},
  body = '',
  hostingMode = 'production',
  originRobotsSha256Verified = false,
}) {
  const normalizedMode = String(hostingMode || 'production').trim().toLowerCase();
  if (!HOSTING_MODES.includes(normalizedMode)) {
    throw new Error(`Invalid hostingMode "${hostingMode}".`);
  }

  let hostname = '';
  try {
    hostname = new URL(url).hostname.toLowerCase();
  } catch {
    return {
      ok: false,
      warning: false,
      kind: 'invalid_url',
      message: 'landing /robots.txt check received invalid URL',
      detail: `url=${url}`,
    };
  }

  const detail = formatResponseDiagnostic({ status, headers, body });
  if (status !== 200) {
    return {
      ok: false,
      warning: false,
      kind: 'http_error',
      message: 'landing /robots.txt failed HTTP 200 check',
      detail,
    };
  }

  const contentType = String(headers['content-type'] || headers['Content-Type'] || '').trim();
  if (!/^text\/plain(?:;|\s|$)/i.test(contentType) || hasHtmlMarkers(body)) {
    return {
      ok: false,
      warning: false,
      kind: 'invalid_content_type_or_html',
      message: 'landing /robots.txt must return plain text (not HTML or unexpected MIME type)',
      detail,
    };
  }

  const lines = getDirectiveLines(body);
  const expectedSitemapRe = new RegExp(
    `^Sitemap:\\s*https:\\/\\/${PRODUCTION_LANDING_DOMAIN.replace(/\./g, '\\.')}\\/sitemap\\.xml$`,
    'i'
  );

  const isCanonicalProduction =
    lines.some((l) => /^User-agent:\s*\*$/i.test(l)) &&
    lines.some((l) => /^Allow:\s*\/$/i.test(l)) &&
    lines.some((l) => /^Disallow:\s*\/preview$/i.test(l)) &&
    lines.some((l) => /^Disallow:\s*\/design-system$/i.test(l)) &&
    lines.some((l) => expectedSitemapRe.test(l)) &&
    !lines.some((l) => /^User-agent:\s*Googlebot$/i.test(l)) &&
    !lines.some((l) => /^Disallow:\s*\/$/i.test(l));

  if (isCanonicalProduction) {
    return {
      ok: true,
      warning: false,
      kind: 'production_valid',
      message: 'landing /robots.txt valid',
      detail,
    };
  }

  const isExactHostingerOverrideBody =
    lines.length === 4 &&
    /^User-agent:\s*Googlebot$/i.test(lines[0]) &&
    /^Disallow:\s*\/$/i.test(lines[1]) &&
    /^User-agent:\s*\*$/i.test(lines[2]) &&
    /^Allow:\s*\/$/i.test(lines[3]);

  const serverHeader = String(headers.server || headers.Server || '').trim();
  const isHostingerCdn = /\bhcdn\b/i.test(serverHeader);

  if (isExactHostingerOverrideBody && isHostingerCdn) {
    if (normalizedMode !== 'temporary-hostinger') {
      return {
        ok: false,
        warning: false,
        kind: 'disallowed_override_mode',
        message: 'landing /robots.txt returned Hostinger Googlebot-disallow override while production SEO mode is enforced',
        detail,
      };
    }
    if (hostname !== TEMPORARY_LANDING_DOMAIN) {
      return {
        ok: false,
        warning: false,
        kind: 'disallowed_override_domain',
        message: `landing /robots.txt returned Hostinger override on unexpected host "${hostname}" (strictly restricted to ${TEMPORARY_LANDING_DOMAIN})`,
        detail,
      };
    }
    if (!originRobotsSha256Verified) {
      return {
        ok: false,
        warning: false,
        kind: 'unverified_origin_robots',
        message:
          'landing /robots.txt returned Hostinger temporary-domain override without verified origin public_html/robots.txt SHA-256 match',
        detail,
      };
    }

    return {
      ok: true,
      warning: true,
      kind: 'temporary_hostinger_cdn_override',
      message:
        `Hostinger CDN (Server: hcdn) serves staging robots.txt override on ${TEMPORARY_LANDING_DOMAIN}; origin public_html/robots.txt SHA-256 matches build artifact`,
      detail,
    };
  }

  return {
    ok: false,
    warning: false,
    kind: 'invalid_content',
    message: 'landing /robots.txt failed strict SEO directive validation',
    detail,
  };
}

/**
 * Strictly validates landing canonical URL tags on production and public routes.
 */
export function evaluateLandingCanonicalUrl({
  canonicalHref,
  routePath = '/',
  hostingMode = 'production',
  pageUrl = '',
}) {
  const raw = String(canonicalHref || '').trim();
  if (!raw) {
    return {
      ok: false,
      message: `Landing ${routePath} missing <link rel="canonical"> tag`,
      detail: `pageUrl=${pageUrl} canonical=null`,
    };
  }

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return {
      ok: false,
      message: `Landing ${routePath} rendered malformed canonical URL`,
      detail: `canonical=${raw}`,
    };
  }

  const canonicalHost = parsed.hostname.toLowerCase();
  if (parsed.protocol !== 'https:') {
    return {
      ok: false,
      message: `Landing ${routePath} canonical URL must use HTTPS`,
      detail: `canonical=${raw}`,
    };
  }
  if (
    canonicalHost === TEMPORARY_LANDING_DOMAIN ||
    canonicalHost === `www.${PRODUCTION_LANDING_DOMAIN}`
  ) {
    return {
      ok: false,
      message: `Landing ${routePath} canonical URL must not target staging or www host`,
      detail: `canonical=${raw}`,
    };
  }
  if (
    String(hostingMode || 'production').trim().toLowerCase() === 'production' &&
    canonicalHost !== PRODUCTION_LANDING_DOMAIN
  ) {
    return {
      ok: false,
      message: `Landing ${routePath} canonical URL must point to ${PRODUCTION_LANDING_DOMAIN}`,
      detail: `canonical=${raw}`,
    };
  }
  if (parsed.search || parsed.hash) {
    return {
      ok: false,
      message: `Landing ${routePath} canonical URL must not contain query params or fragments`,
      detail: `canonical=${raw}`,
    };
  }

  const expectedPath = routePath === '/' ? '/' : routePath.replace(/\/$/, '');
  if (parsed.pathname !== expectedPath) {
    return {
      ok: false,
      message: `Landing ${routePath} canonical path mismatch (expected ${expectedPath})`,
      detail: `canonical=${raw}`,
    };
  }

  return {
    ok: true,
    message: `Landing ${routePath} canonical URL valid (${raw})`,
    detail: `canonical=${raw}`,
  };
}

/**
 * Evaluates landing /sitemap.xml response strictly (must stay canonical even on staging).
 */
export function evaluateSitemapResponse({ status, headers = {}, body = '' }) {
  const detail = formatResponseDiagnostic({ status, headers, body });
  const rawBody = String(body || '');
  const contentType = String(headers['content-type'] || headers['Content-Type'] || '').trim();
  const isXmlMime = /xml/i.test(contentType);
  const hasUrlset = rawBody.includes('<urlset');
  const hasCanonicalDomain = rawBody.includes(`https://${PRODUCTION_LANDING_DOMAIN}/`);
  const hasForbiddenDomain =
    rawBody.includes(TEMPORARY_LANDING_DOMAIN) ||
    rawBody.includes(`https://www.${PRODUCTION_LANDING_DOMAIN}`);

  if (
    status === 200 &&
    isXmlMime &&
    !hasHtmlMarkers(rawBody) &&
    hasUrlset &&
    hasCanonicalDomain &&
    !hasForbiddenDomain
  ) {
    return {
      ok: true,
      message: 'landing /sitemap.xml valid XML',
      detail,
    };
  }

  return {
    ok: false,
    message: 'landing /sitemap.xml valid XML check failed',
    detail,
  };
}

/**
 * Strictly validates non-indexable student/admin robots.txt responses (zero temporary exceptions).
 */
export function evaluateRestrictedRobotsResponse({ appName, status, headers = {}, body = '' }) {
  const detail = formatResponseDiagnostic({ status, headers, body });
  const contentType = String(headers['content-type'] || headers['Content-Type'] || '').trim();
  const lines = getDirectiveLines(body);
  const hasUserAgentAll = lines.some((l) => /^User-agent:\s*\*$/i.test(l));
  const hasDisallowRoot = lines.some((l) => /^Disallow:\s*\/$/i.test(l));
  const hasAllowRule = lines.some((l) => /^Allow:/i.test(l));
  const hasGooglebotOnly = lines.some((l) => /^User-agent:\s*Googlebot$/i.test(l));

  if (
    status === 200 &&
    /^text\/plain(?:;|\s|$)/i.test(contentType) &&
    !hasHtmlMarkers(body) &&
    hasUserAgentAll &&
    hasDisallowRoot &&
    !hasAllowRule &&
    !hasGooglebotOnly
  ) {
    return {
      ok: true,
      message: `${appName} /robots.txt disallows crawlers`,
      detail,
    };
  }

  return {
    ok: false,
    message: `${appName} /robots.txt crawler disallow check failed`,
    detail,
  };
}
