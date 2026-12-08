/**
 * scripts/lib/smoke-config.mjs
 *
 * Strict feature-flag configuration and build-metadata resolver for scripts/smoke-test-prod.mjs.
 * Never infers expected flags from rendered DOM UI and never silently defaults missing/invalid
 * flags to false.
 */

import fs from 'node:fs';
import path from 'node:path';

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
