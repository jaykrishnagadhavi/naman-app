import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseStrictBooleanFlag,
  resolveExpectedFeatureFlags,
} from '../../../../scripts/lib/smoke-config.mjs';

describe('Smoke Test Feature-Flag Resolver & Validation', () => {
  it('strictly parses true/false booleans and rejects invalid or empty values', () => {
    expect(parseStrictBooleanFlag(true, 'flag')).toBe(true);
    expect(parseStrictBooleanFlag(false, 'flag')).toBe(false);
    expect(parseStrictBooleanFlag('true', 'flag')).toBe(true);
    expect(parseStrictBooleanFlag(' FALSE ', 'flag')).toBe(false);

    for (const invalid of ['', undefined, null, 'yes', '1', '0', 'maybe', 1, {}]) {
      expect(() => parseStrictBooleanFlag(invalid, 'test_flag')).toThrow(/Invalid or missing boolean feature flag/);
    }
  });

  it('resolves expected flags from release-manifest.json and single-target version.json', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abraino-smoke-cfg-'));
    try {
      const manifestPath = path.join(tmpDir, 'release-manifest.json');
      const webVersionPath = path.join(tmpDir, 'version.json');

      fs.writeFileSync(
        manifestPath,
        JSON.stringify({
          launchScope: {
            emailAuthEnabled: true,
            paymentsEnabled: false,
            videoCoursesEnabled: false,
          },
          artifacts: [
            {
              app: 'landing',
              featureFlags: { emailAuthEnabled: true, paymentsEnabled: false, videoCoursesEnabled: false },
            },
            {
              app: 'web',
              featureFlags: { emailAuthEnabled: true, paymentsEnabled: false, videoCoursesEnabled: false },
            },
            {
              app: 'admin',
              featureFlags: { emailAuthEnabled: true, paymentsEnabled: false, videoCoursesEnabled: false },
            },
          ],
        })
      );

      fs.writeFileSync(
        webVersionPath,
        JSON.stringify({
          app: 'web',
          featureFlags: { emailAuthEnabled: true, paymentsEnabled: false, videoCoursesEnabled: false },
        })
      );

      const allFlags = resolveExpectedFeatureFlags({
        activeTargets: ['landing', 'web', 'admin'],
        manifestPath,
        expectedEmailAuth: 'true',
        expectedPayments: 'false',
        expectedVideoCourses: 'false',
      });
      expect(allFlags.web).toEqual({
        emailAuthEnabled: true,
        paymentsEnabled: false,
        videoCoursesEnabled: false,
      });

      const webFlags = resolveExpectedFeatureFlags({
        activeTargets: ['web'],
        manifestPath,
        versionJsonPath: webVersionPath,
        expectedEmailAuth: 'true',
        expectedPayments: 'false',
        expectedVideoCourses: 'false',
      });
      expect(webFlags.web.emailAuthEnabled).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects missing expected flags instead of silently defaulting to false', () => {
    expect(() =>
      resolveExpectedFeatureFlags({
        activeTargets: ['web'],
        skipBrowser: false,
      })
    ).toThrow(/Missing expected feature flag/);

    expect(() =>
      resolveExpectedFeatureFlags({
        activeTargets: ['web'],
        expectedEmailAuth: 'true',
        skipBrowser: false,
      })
    ).toThrow(/paymentsEnabled/);
  });

  it('rejects conflicts between release manifest and explicit CLI feature flags', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abraino-smoke-conflict-'));
    try {
      const manifestPath = path.join(tmpDir, 'release-manifest.json');
      fs.writeFileSync(
        manifestPath,
        JSON.stringify({
          artifacts: [
            {
              app: 'web',
              featureFlags: { emailAuthEnabled: true, paymentsEnabled: false, videoCoursesEnabled: false },
            },
          ],
        })
      );

      expect(() =>
        resolveExpectedFeatureFlags({
          activeTargets: ['web'],
          manifestPath,
          expectedEmailAuth: 'false',
          expectedPayments: 'false',
          expectedVideoCourses: 'false',
        })
      ).toThrow(/Feature flag conflict/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports enabled payments and video feature flags without hardcoding false', () => {
    const resolved = resolveExpectedFeatureFlags({
      activeTargets: ['web', 'admin'],
      expectedEmailAuth: 'true',
      expectedPayments: 'true',
      expectedVideoCourses: 'true',
    });

    expect(resolved.web).toEqual({
      emailAuthEnabled: true,
      paymentsEnabled: true,
      videoCoursesEnabled: true,
    });
    expect(resolved.admin.paymentsEnabled).toBe(true);
    expect(resolved.admin.videoCoursesEnabled).toBe(true);
  });
});
