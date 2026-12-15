import { describe, it, expect } from 'vitest';
import { execFile as execFileCb } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  PRODUCTION_LANDING_DOMAIN,
  TEMPORARY_LANDING_DOMAIN,
  parseStrictBooleanFlag,
  resolveExpectedFeatureFlags,
  resolveExpectedRazorpayPolicy,
  extractRobotsMetadataFromFiles,
  resolveLandingVerificationConfig,
  evaluateLandingRobotsResponse,
  evaluateLandingCanonicalUrl,
  evaluateSitemapResponse,
  evaluateRestrictedRobotsResponse,
  formatResponseDiagnostic,
  sanitizeResponseExcerpt,
} from '../../../../scripts/lib/smoke-config.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '../../../..');
const SMOKE_SCRIPT = path.join(REPO_ROOT, 'scripts/smoke-test-prod.mjs');
const execFile = promisify(execFileCb);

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

describe('Landing Temporary Hostinger CDN vs Strict Production SEO Verification', () => {
  const CANONICAL_ROBOTS = [
    'User-agent: *',
    'Allow: /',
    'Disallow: /preview',
    'Disallow: /design-system',
    '',
    'Sitemap: https://abrainoconscious.com/sitemap.xml',
  ].join('\n');

  const HOSTINGER_CDN_OVERRIDE = [
    'User-agent: Googlebot',
    'Disallow: /',
    '',
    'User-agent: *',
    'Allow: /',
  ].join('\n');

  const VALID_SITEMAP = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://abrainoconscious.com/</loc></url>
</urlset>`;

  it('restricts temporary-hostinger mode strictly to winged-blue-lion-59.hostingersite.com and landing target', () => {
    const prodCfg = resolveLandingVerificationConfig({
      activeTargets: ['landing'],
      landingUrl: `https://${PRODUCTION_LANDING_DOMAIN}`,
    });
    expect(prodCfg.hostingMode).toBe('production');
    expect(prodCfg.isTemporaryLanding).toBe(false);

    const sha = crypto.createHash('sha256').update(CANONICAL_ROBOTS).digest('hex');
    const tempCfg = resolveLandingVerificationConfig({
      activeTargets: ['landing'],
      landingUrl: `https://${TEMPORARY_LANDING_DOMAIN}`,
      hostingMode: 'temporary-hostinger',
      originRobotsSha256: sha,
      expectedBuildRobotsSha256: sha,
    });
    expect(tempCfg.hostingMode).toBe('temporary-hostinger');
    expect(tempCfg.isTemporaryLanding).toBe(true);
    expect(tempCfg.originRobotsSha256Verified).toBe(true);

    // Reject temporary mode on production, unrelated Hostinger domains, student, and admin targets
    expect(() =>
      resolveLandingVerificationConfig({
        activeTargets: ['landing'],
        landingUrl: `https://${PRODUCTION_LANDING_DOMAIN}`,
        hostingMode: 'temporary-hostinger',
      })
    ).toThrow(/prohibited on production domain/);

    for (const badHost of [
      'https://other-site.hostingersite.com',
      'https://lightpink-capybara-371501.hostingersite.com',
      'http://127.0.0.1:8181',
    ]) {
      expect(() =>
        resolveLandingVerificationConfig({
          activeTargets: ['landing'],
          landingUrl: badHost,
          hostingMode: 'temporary-hostinger',
        })
      ).toThrow(/strictly restricted/);
    }

    for (const nonLanding of [['web'], ['admin']]) {
      expect(() =>
        resolveLandingVerificationConfig({
          activeTargets: nonLanding,
          hostingMode: 'temporary-hostinger',
        })
      ).toThrow(/only allowed when target includes landing/);
    }

    expect(() =>
      resolveLandingVerificationConfig({
        activeTargets: ['landing'],
        landingUrl: `https://${TEMPORARY_LANDING_DOMAIN}`,
        hostingMode: 'temporary-hostinger',
        temporaryDomain: 'evil.hostingersite.com',
      })
    ).toThrow(/Refusing unapproved temporary domain/);

    // Reject SHA-256 mismatch between origin public_html/robots.txt and build metadata
    expect(() =>
      resolveLandingVerificationConfig({
        activeTargets: ['landing'],
        landingUrl: `https://${TEMPORARY_LANDING_DOMAIN}`,
        hostingMode: 'temporary-hostinger',
        originRobotsSha256: sha,
        expectedBuildRobotsSha256: '0'.repeat(64),
      })
    ).toThrow(/SHA-256.*does not match/);
  });

  it('accepts valid production robots.txt strictly and recognizes Hostinger hcdn override only in verified temporary mode', () => {
    const prodOk = evaluateLandingRobotsResponse({
      url: `https://${PRODUCTION_LANDING_DOMAIN}/robots.txt`,
      status: 200,
      headers: { 'content-type': 'text/plain; charset=utf-8', server: 'LiteSpeed' },
      body: CANONICAL_ROBOTS,
      hostingMode: 'production',
    });
    expect(prodOk.ok).toBe(true);
    expect(prodOk.warning).toBe(false);
    expect(prodOk.kind).toBe('production_valid');

    const tempOverrideOk = evaluateLandingRobotsResponse({
      url: `https://${TEMPORARY_LANDING_DOMAIN}/robots.txt`,
      status: 200,
      headers: { 'content-type': 'text/plain', server: 'hcdn' },
      body: HOSTINGER_CDN_OVERRIDE,
      hostingMode: 'temporary-hostinger',
      originRobotsSha256Verified: true,
    });
    expect(tempOverrideOk.ok).toBe(true);
    expect(tempOverrideOk.warning).toBe(true);
    expect(tempOverrideOk.kind).toBe('temporary_hostinger_cdn_override');

    // Same override MUST fail in production mode (e.g. after domain cutover or unflagged check)
    const prodOverrideRejected = evaluateLandingRobotsResponse({
      url: `https://${PRODUCTION_LANDING_DOMAIN}/robots.txt`,
      status: 200,
      headers: { 'content-type': 'text/plain', server: 'hcdn' },
      body: HOSTINGER_CDN_OVERRIDE,
      hostingMode: 'production',
      originRobotsSha256Verified: true,
    });
    expect(prodOverrideRejected.ok).toBe(false);
    expect(prodOverrideRejected.warning).toBe(false);
    expect(prodOverrideRejected.kind).toBe('disallowed_override_mode');

    // Also fail if origin SHA-256 verification did not succeed
    const unverifiedOriginRejected = evaluateLandingRobotsResponse({
      url: `https://${TEMPORARY_LANDING_DOMAIN}/robots.txt`,
      status: 200,
      headers: { 'content-type': 'text/plain', server: 'hcdn' },
      body: HOSTINGER_CDN_OVERRIDE,
      hostingMode: 'temporary-hostinger',
      originRobotsSha256Verified: false,
    });
    expect(unverifiedOriginRejected.ok).toBe(false);
    expect(unverifiedOriginRejected.kind).toBe('unverified_origin_robots');

    // Reject unexpected domain even with temporary mode + hcdn header + origin verified
    const unexpectedDomainRejected = evaluateLandingRobotsResponse({
      url: 'https://abrainoconscious.com/robots.txt',
      status: 200,
      headers: { 'content-type': 'text/plain', server: 'hcdn' },
      body: HOSTINGER_CDN_OVERRIDE,
      hostingMode: 'temporary-hostinger',
      originRobotsSha256Verified: true,
    });
    expect(unexpectedDomainRejected.ok).toBe(false);
    expect(unexpectedDomainRejected.kind).toBe('disallowed_override_domain');

    // Reject identical override body if Server header is NOT Hostinger CDN (`hcdn`)
    const nonCdnOverrideRejected = evaluateLandingRobotsResponse({
      url: `https://${TEMPORARY_LANDING_DOMAIN}/robots.txt`,
      status: 200,
      headers: { 'content-type': 'text/plain', server: 'Apache' },
      body: HOSTINGER_CDN_OVERRIDE,
      hostingMode: 'temporary-hostinger',
      originRobotsSha256Verified: true,
    });
    expect(nonCdnOverrideRejected.ok).toBe(false);
    expect(nonCdnOverrideRejected.kind).toBe('invalid_content');
  });

  it('rejects HTTP errors, HTML responses, and arbitrary or partial robots.txt with sanitized diagnostics', () => {
    const httpErr = evaluateLandingRobotsResponse({
      url: `https://${TEMPORARY_LANDING_DOMAIN}/robots.txt`,
      status: 503,
      headers: { 'content-type': 'text/plain', server: 'hcdn' },
      body: 'Service Temporarily Unavailable',
      hostingMode: 'temporary-hostinger',
      originRobotsSha256Verified: true,
    });
    expect(httpErr.ok).toBe(false);
    expect(httpErr.detail).toContain('HTTP 503');
    expect(httpErr.detail).toContain('content-type="text/plain"');
    expect(httpErr.detail).toContain('Service Temporarily Unavailable');

    const htmlResp = evaluateLandingRobotsResponse({
      url: `https://${TEMPORARY_LANDING_DOMAIN}/robots.txt`,
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8', server: 'hcdn' },
      body: '<!DOCTYPE html><html><body><div id="root"></div></body></html>',
      hostingMode: 'temporary-hostinger',
      originRobotsSha256Verified: true,
    });
    expect(htmlResp.ok).toBe(false);
    expect(htmlResp.kind).toBe('invalid_content_type_or_html');
    expect(htmlResp.detail).toContain('content-type="text/html; charset=utf-8"');

    const arbitraryRobots = evaluateLandingRobotsResponse({
      url: `https://${TEMPORARY_LANDING_DOMAIN}/robots.txt`,
      status: 200,
      headers: { 'content-type': 'text/plain', server: 'hcdn' },
      body: 'User-agent: *\nDisallow: /\n',
      hostingMode: 'temporary-hostinger',
      originRobotsSha256Verified: true,
    });
    expect(arbitraryRobots.ok).toBe(false);

    const extraLinesRobots = evaluateLandingRobotsResponse({
      url: `https://${TEMPORARY_LANDING_DOMAIN}/robots.txt`,
      status: 200,
      headers: { 'content-type': 'text/plain', server: 'hcdn' },
      body: `${HOSTINGER_CDN_OVERRIDE}\nDisallow: /something-unexpected\n`,
      hostingMode: 'temporary-hostinger',
      originRobotsSha256Verified: true,
    });
    expect(extraLinesRobots.ok).toBe(false);

    const leakedToken = ['sb_secret', 'LeakShouldNeverPrint12345'].join('_');
    expect(sanitizeResponseExcerpt(`Error token=${leakedToken}`)).not.toContain(leakedToken);
    expect(
      formatResponseDiagnostic({ status: 404, headers: { 'content-type': 'text/html' }, body: 'Not Found' })
    ).toContain('HTTP 404');
  });

  it('enforces strict sitemap.xml and strict Disallow: / on student and admin portals', () => {
    expect(
      evaluateSitemapResponse({
        status: 200,
        headers: { 'content-type': 'application/xml' },
        body: VALID_SITEMAP,
      }).ok
    ).toBe(true);

    expect(
      evaluateSitemapResponse({
        status: 200,
        headers: { 'content-type': 'text/html' },
        body: '<html>not xml</html>',
      }).ok
    ).toBe(false);

    expect(
      evaluateRestrictedRobotsResponse({
        appName: 'web',
        status: 200,
        headers: { 'content-type': 'text/plain' },
        body: 'User-agent: *\nDisallow: /\n',
      }).ok
    ).toBe(true);

    // Reject Hostinger-style Allow: / override if it ever appears on student or admin
    expect(
      evaluateRestrictedRobotsResponse({
        appName: 'admin',
        status: 200,
        headers: { 'content-type': 'text/plain', server: 'hcdn' },
        body: HOSTINGER_CDN_OVERRIDE,
      }).ok
    ).toBe(false);

    // Reject staging or www URLs inside sitemap.xml
    expect(
      evaluateSitemapResponse({
        status: 200,
        headers: { 'content-type': 'application/xml' },
        body: `<?xml version="1.0"?><urlset><url><loc>https://${TEMPORARY_LANDING_DOMAIN}/</loc></url><url><loc>https://abrainoconscious.com/</loc></url></urlset>`,
      }).ok
    ).toBe(false);
    expect(
      evaluateSitemapResponse({
        status: 200,
        headers: { 'content-type': 'application/xml' },
        body: '<?xml version="1.0"?><urlset><url><loc>https://www.abrainoconscious.com/</loc></url><url><loc>https://abrainoconscious.com/</loc></url></urlset>',
      }).ok
    ).toBe(false);
  });

  it('enforces strict HTTPS canonical URLs pointing to abrainoconscious.com in production mode', () => {
    expect(
      evaluateLandingCanonicalUrl({
        canonicalHref: 'https://abrainoconscious.com/',
        routePath: '/',
        hostingMode: 'production',
      }).ok
    ).toBe(true);

    expect(
      evaluateLandingCanonicalUrl({
        canonicalHref: 'https://abrainoconscious.com/privacy',
        routePath: '/privacy',
        hostingMode: 'production',
      }).ok
    ).toBe(true);

    for (const invalidCanonical of [
      null,
      'http://abrainoconscious.com/',
      'https://www.abrainoconscious.com/',
      `https://${TEMPORARY_LANDING_DOMAIN}/`,
      'https://abrainoconscious.com/?utm_source=test',
      'https://abrainoconscious.com/terms',
    ]) {
      expect(
        evaluateLandingCanonicalUrl({
          canonicalHref: invalidCanonical,
          routePath: '/',
          hostingMode: 'production',
        }).ok
      ).toBe(false);
    }
  });

  it('extracts robotsSha256 cleanly from release metadata and runs smoke-test-prod.mjs against a local HTTP server', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abraino-smoke-http-'));
    let robotsMode: 'valid' | 'bad_override' | 'http_500' = 'valid';
    const jsSha = 'deadbeef';
    const versionJson = {
      app: 'landing',
      commit: 'abc1234',
      fullCommit: 'abc1234deadbeef',
      entryScript: `assets/index-${jsSha}.js`,
      robotsSha256: crypto.createHash('sha256').update(CANONICAL_ROBOTS).digest('hex'),
      featureFlags: {
        emailAuthEnabled: true,
        paymentsEnabled: false,
        videoCoursesEnabled: false,
      },
    };
    const versionPath = path.join(tmpDir, 'version.json');
    fs.writeFileSync(versionPath, JSON.stringify(versionJson), 'utf8');
    expect(extractRobotsMetadataFromFiles({ versionJsonPath: versionPath })).toBe(versionJson.robotsSha256);

    const baseHeaders = {
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'SAMEORIGIN',
      'content-security-policy': "default-src 'self'",
      'cross-origin-opener-policy': 'same-origin-allow-popups',
    };

    const server = http.createServer((req, res) => {
      const reqPath = new URL(req.url || '/', 'http://127.0.0.1').pathname;
      if (reqPath === '/robots.txt') {
        if (robotsMode === 'http_500') {
          res.writeHead(500, { 'Content-Type': 'text/html' });
          res.end('<html><body>Origin Error</body></html>');
          return;
        }
        if (robotsMode === 'bad_override') {
          res.writeHead(200, { 'Content-Type': 'text/plain', Server: 'hcdn' });
          res.end(HOSTINGER_CDN_OVERRIDE);
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(CANONICAL_ROBOTS);
        return;
      }
      if (reqPath === '/sitemap.xml') {
        res.writeHead(200, { 'Content-Type': 'application/xml' });
        res.end(VALID_SITEMAP);
        return;
      }
      if (reqPath === '/version.json') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
        res.end(JSON.stringify(versionJson));
        return;
      }
      if (reqPath === `/assets/index-${jsSha}.js`) {
        res.writeHead(200, {
          'Content-Type': 'application/javascript',
          'Cache-Control': 'public, max-age=31536000, immutable',
        });
        res.end('console.log("ok");');
        return;
      }
      if (reqPath === `/assets/index-${jsSha}.css`) {
        res.writeHead(200, {
          'Content-Type': 'text/css',
          'Cache-Control': 'public, max-age=31536000, immutable',
        });
        res.end('body{margin:0}');
        return;
      }
      if (reqPath.startsWith('/assets/') || reqPath.startsWith('/img/') || ['/'.concat('.env'), '/.htaccess', '/package.json', '/.git/config'].includes(reqPath)) {
        res.writeHead(404, { 'Content-Type': 'text/html' });
        res.end('<h1>404</h1>');
        return;
      }
      const routeHeaders: Record<string, string> = {
        ...baseHeaders,
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
      };
      if (reqPath === '/preview') {
        routeHeaders['X-Robots-Tag'] = 'noindex, nofollow';
      }
      res.writeHead(200, routeHeaders);
      res.end(
        `<!DOCTYPE html><html><head><link rel="stylesheet" href="/assets/index-${jsSha}.css"></head><body><div id="root"></div><script src="/assets/index-${jsSha}.js"></script></body></html>`
      );
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Unexpected server address');
      const baseUrl = `http://127.0.0.1:${address.port}`;
      const warningFile = path.join(tmpDir, 'warnings.json');

      const { stdout: okOut } = await execFile(
        process.execPath,
        [
          SMOKE_SCRIPT,
          '--target',
          'landing',
          '--landing',
          baseUrl,
          '--hosting-mode',
          'production',
          '--allow-http',
          '--skip-browser',
          '--version-json',
          versionPath,
          '--origin-robots-sha256',
          versionJson.robotsSha256,
          '--seo-warning-file',
          warningFile,
          '--expected-commit',
          'abc1234',
        ],
        { encoding: 'utf8' }
      );
      expect(okOut).toContain('0 warnings, 0 failed');

      robotsMode = 'bad_override';
      let badOverrideFailed = false;
      try {
        await execFile(
          process.execPath,
          [
            SMOKE_SCRIPT,
            '--target',
            'landing',
            '--landing',
            baseUrl,
            '--hosting-mode',
            'production',
            '--allow-http',
            '--skip-browser',
            '--version-json',
            versionPath,
          ],
          { encoding: 'utf8' }
        );
      } catch (err: unknown) {
        badOverrideFailed = true;
        const e = err as { stderr?: string };
        expect(String(e.stderr || '')).toContain('Hostinger Googlebot-disallow override');
      }
      expect(badOverrideFailed).toBe(true);

      robotsMode = 'http_500';
      let stderrCaptured = '';
      try {
        await execFile(
          process.execPath,
          [
            SMOKE_SCRIPT,
            '--target',
            'landing',
            '--landing',
            baseUrl,
            '--hosting-mode',
            'production',
            '--allow-http',
            '--skip-browser',
            '--version-json',
            versionPath,
          ],
          { encoding: 'utf8' }
        );
      } catch (err: unknown) {
        const e = err as { stderr?: string };
        stderrCaptured = String(e.stderr || '');
      }
      expect(stderrCaptured).toContain('HTTP 500');
      expect(stderrCaptured).toContain('content-type="text/html"');
      expect(stderrCaptured).toContain('Origin Error');

      let tempProdRejected = false;
      try {
        await execFile(
          process.execPath,
          [
            SMOKE_SCRIPT,
            '--target',
            'landing',
            '--landing',
            'https://abrainoconscious.com',
            '--hosting-mode',
            'temporary-hostinger',
            '--skip-browser',
            '--version-json',
            versionPath,
          ],
          { encoding: 'utf8' }
        );
      } catch (err: unknown) {
        tempProdRejected = true;
        const e = err as { stderr?: string };
        expect(String(e.stderr || '')).toContain('prohibited on production domain');
      }
      expect(tempProdRejected).toBe(true);
    } finally {
      server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('enforces configured Razorpay public Key ID policy exclusively for payments-enabled student deployments in smoke-test-prod.mjs', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abraino-smoke-rzp-'));
    const configuredLiveKey = ['rzp_live', 'SyntheticWebKey1234'].join('_');
    const rogueLiveKey = ['rzp_live', 'UnauthorizedKey9999'].join('_');
    const testKey = ['rzp_test', 'TestModeKey12345678'].join('_');
    const leakedSecret = ['Secret', 'Razorpay', 'Key', 'Value1234'].join('');
    const configuredKeySha = crypto.createHash('sha256').update(configuredLiveKey).digest('hex');
    const serviceRoleJwt = [
      Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'),
      Buffer.from(JSON.stringify({ iss: 'supabase', ref: 'qwzmonsevvpbxvclnlhw', role: 'service_role' })).toString('base64url'),
      Buffer.from('sig-segment-value-12345').toString('base64url'),
    ].join('.');

    try {
      const enabledManifestPath = path.join(tmpDir, 'manifest-enabled.json');
      const disabledManifestPath = path.join(tmpDir, 'manifest-disabled.json');

      fs.writeFileSync(
        enabledManifestPath,
        JSON.stringify({
          artifacts: [
            {
              app: 'landing',
              featureFlags: { emailAuthEnabled: true, paymentsEnabled: true, videoCoursesEnabled: false },
              razorpayKeyIdSha256: null,
            },
            {
              app: 'web',
              featureFlags: { emailAuthEnabled: true, paymentsEnabled: true, videoCoursesEnabled: false },
              razorpayKeyIdSha256: configuredKeySha,
            },
            {
              app: 'admin',
              featureFlags: { emailAuthEnabled: true, paymentsEnabled: true, videoCoursesEnabled: false },
              razorpayKeyIdSha256: null,
            },
          ],
        })
      );

      fs.writeFileSync(
        disabledManifestPath,
        JSON.stringify({
          artifacts: [
            {
              app: 'web',
              featureFlags: { emailAuthEnabled: true, paymentsEnabled: false, videoCoursesEnabled: false },
              razorpayKeyIdSha256: null,
            },
            {
              app: 'admin',
              featureFlags: { emailAuthEnabled: true, paymentsEnabled: false, videoCoursesEnabled: false },
              razorpayKeyIdSha256: null,
            },
          ],
        })
      );

      // Direct policy unit checks
      const enabledFlags = resolveExpectedFeatureFlags({
        activeTargets: ['landing', 'web', 'admin'],
        manifestPath: enabledManifestPath,
      });
      const enabledPolicy = resolveExpectedRazorpayPolicy({
        activeTargets: ['landing', 'web', 'admin'],
        expectedFlagsByTarget: enabledFlags,
        manifestPath: enabledManifestPath,
        expectedRazorpayKeyId: configuredLiveKey,
      });
      expect(enabledPolicy.web).toEqual({
        allowLiveRazorpayKeyId: true,
        expectedRazorpayKeyIdSha256: configuredKeySha,
      });
      expect(enabledPolicy.admin).toEqual({
        allowLiveRazorpayKeyId: false,
        expectedRazorpayKeyIdSha256: '',
      });
      expect(enabledPolicy.landing).toEqual({
        allowLiveRazorpayKeyId: false,
        expectedRazorpayKeyIdSha256: '',
      });

      const disabledFlags = resolveExpectedFeatureFlags({
        activeTargets: ['web', 'admin'],
        manifestPath: disabledManifestPath,
      });
      const disabledPolicy = resolveExpectedRazorpayPolicy({
        activeTargets: ['web', 'admin'],
        expectedFlagsByTarget: disabledFlags,
        manifestPath: disabledManifestPath,
      });
      expect(disabledPolicy.web).toEqual({
        allowLiveRazorpayKeyId: false,
        expectedRazorpayKeyIdSha256: '',
      });

      expect(() =>
        resolveExpectedRazorpayPolicy({
          activeTargets: ['web'],
          expectedFlagsByTarget: { web: enabledFlags.web },
          manifestPath: enabledManifestPath,
          expectedRazorpayKeyId: rogueLiveKey,
        })
      ).toThrow(/Conflict/);

      expect(() =>
        resolveExpectedRazorpayPolicy({
          activeTargets: ['admin'],
          expectedFlagsByTarget: { admin: enabledFlags.admin },
          manifestPath: enabledManifestPath,
          expectedRazorpayKeyId: configuredLiveKey,
        })
      ).toThrow(/only valid for Student Portal/);

      expect(() =>
        resolveExpectedRazorpayPolicy({
          activeTargets: ['web'],
          expectedFlagsByTarget: { web: disabledFlags.web },
          manifestPath: disabledManifestPath,
          expectedRazorpayKeyId: configuredLiveKey,
        })
      ).toThrow(/paymentsEnabled=false/);

      expect(() =>
        resolveExpectedRazorpayPolicy({
          activeTargets: ['web'],
          expectedFlagsByTarget: { web: enabledFlags.web },
          expectedRazorpayKeyId: testKey,
        })
      ).toThrow(/test key/);

      // End-to-end smoke-test-prod.mjs HTTP verification across target + bundle scenarios
      const jsSha = 'cafebabe';
      let currentTarget: 'web' | 'admin' | 'landing' = 'web';
      let currentPaymentsEnabled = true;
      let currentJsBody = `window.__ENV={VITE_RAZORPAY_KEY_ID:"${configuredLiveKey}"};`;

      const baseHeaders = {
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'SAMEORIGIN',
        'content-security-policy': "default-src 'self'",
        'cross-origin-opener-policy': 'same-origin-allow-popups',
      };

      const server = http.createServer((req, res) => {
        const reqPath = new URL(req.url || '/', 'http://127.0.0.1').pathname;
        if (reqPath === '/robots.txt') {
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(currentTarget === 'landing' ? CANONICAL_ROBOTS : 'User-agent: *\nDisallow: /\n');
          return;
        }
        if (reqPath === '/sitemap.xml' && currentTarget === 'landing') {
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          res.end(VALID_SITEMAP);
          return;
        }
        if (reqPath === '/version.json') {
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
          res.end(
            JSON.stringify({
              app: currentTarget,
              commit: 'abc1234',
              fullCommit: 'abc1234cafebabe',
              entryScript: `assets/index-${jsSha}.js`,
              featureFlags: {
                emailAuthEnabled: true,
                paymentsEnabled: currentPaymentsEnabled,
                videoCoursesEnabled: false,
              },
            })
          );
          return;
        }
        if (reqPath === `/assets/index-${jsSha}.js`) {
          res.writeHead(200, {
            'Content-Type': 'application/javascript',
            'Cache-Control': 'public, max-age=31536000, immutable',
          });
          res.end(currentJsBody);
          return;
        }
        if (reqPath === `/assets/index-${jsSha}.css`) {
          res.writeHead(200, {
            'Content-Type': 'text/css',
            'Cache-Control': 'public, max-age=31536000, immutable',
          });
          res.end('body{margin:0}');
          return;
        }
        if (
          reqPath.startsWith('/assets/') ||
          reqPath.startsWith('/img/') ||
          ['/'.concat('.env'), '/.htaccess', '/package.json', '/.git/config'].includes(reqPath)
        ) {
          res.writeHead(404, { 'Content-Type': 'text/html' });
          res.end('<h1>404</h1>');
          return;
        }
        const headers: Record<string, string> = {
          ...baseHeaders,
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
          ...(currentTarget === 'landing' && reqPath === '/preview'
            ? { 'X-Robots-Tag': 'noindex, nofollow' }
            : currentTarget !== 'landing'
              ? { 'X-Robots-Tag': 'noindex, nofollow' }
              : {}),
        };
        res.writeHead(200, headers);
        res.end(
          `<!DOCTYPE html><html><head><link rel="stylesheet" href="/assets/index-${jsSha}.css"></head><body><div id="root"></div><script src="/assets/index-${jsSha}.js"></script></body></html>`
        );
      });

      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      try {
        const addr = server.address();
        if (!addr || typeof addr === 'string') throw new Error('Unexpected address');
        const baseUrl = `http://127.0.0.1:${addr.port}`;

        const runSmoke = async (
          targetCli: 'student' | 'admin' | 'landing',
          manifestFile: string,
          extraArgs: string[] = []
        ) => {
          const urlFlag = targetCli === 'student' ? '--app' : targetCli === 'admin' ? '--admin' : '--landing';
          return execFile(
            process.execPath,
            [
              SMOKE_SCRIPT,
              '--target',
              targetCli,
              urlFlag,
              baseUrl,
              '--allow-http',
              '--skip-browser',
              '--expected-commit',
              'abc1234',
              '--expected-entry',
              `assets/index-${jsSha}.js`,
              '--manifest',
              manifestFile,
              '--expected-email-auth',
              'true',
              '--expected-payments',
              String(currentPaymentsEnabled),
              '--expected-video-courses',
              'false',
              ...extraArgs,
            ],
            { encoding: 'utf8' }
          );
        };

        // 1. Payments enabled + Student Portal + matching public live Key ID -> PASSES (both with CLI key & manifest-only hash)
        currentTarget = 'web';
        currentPaymentsEnabled = true;
        currentJsBody = `window.__ENV={VITE_RAZORPAY_KEY_ID:"${configuredLiveKey}"};`;
        const { stdout: webEnabledOut } = await runSmoke('student', enabledManifestPath, [
          '--expected-razorpay-key-id',
          configuredLiveKey,
        ]);
        expect(webEnabledOut).toContain('0 warnings, 0 failed');

        const { stdout: webManifestOnlyOut } = await runSmoke('student', enabledManifestPath);
        expect(webManifestOnlyOut).toContain('0 warnings, 0 failed');

        // 2. Payments enabled + Student Portal + wrong public live Key ID -> FAILS (both CLI & manifest-only)
        currentJsBody = `window.__ENV={VITE_RAZORPAY_KEY_ID:"${rogueLiveKey}"};`;
        await expect(
          runSmoke('student', enabledManifestPath, ['--expected-razorpay-key-id', configuredLiveKey])
        ).rejects.toMatchObject({
          stderr: expect.stringContaining('unexpected_razorpay_live_key'),
        });
        await expect(runSmoke('student', enabledManifestPath)).rejects.toMatchObject({
          stderr: expect.stringContaining('unexpected_razorpay_live_key'),
        });

        // 3. Payments enabled + Student Portal + rzp_test_* Key ID -> FAILS
        currentJsBody = `window.__ENV={VITE_RAZORPAY_KEY_ID:"${configuredLiveKey}",TEST:"${testKey}"};`;
        await expect(
          runSmoke('student', enabledManifestPath, ['--expected-razorpay-key-id', configuredLiveKey])
        ).rejects.toMatchObject({
          stderr: expect.stringContaining('razorpay_test_key'),
        });

        // 4. Payments enabled + Student Portal + actual secrets (Razorpay Key Secret & service_role JWT) -> FAILS
        currentJsBody = `window.__ENV={VITE_RAZORPAY_KEY_ID:"${configuredLiveKey}"};const RAZORPAY_KEY_SECRET="${leakedSecret}";const s="${serviceRoleJwt}";`;
        await expect(
          runSmoke('student', enabledManifestPath, ['--expected-razorpay-key-id', configuredLiveKey])
        ).rejects.toMatchObject({
          stderr: expect.stringMatching(/server_secret_assignment.*supabase_service_role_jwt|supabase_service_role_jwt/),
        });

        // 5. Payments disabled + Student Portal + live Key ID -> FAILS (clean bundle passes)
        currentPaymentsEnabled = false;
        currentJsBody = `window.__ENV={VITE_RAZORPAY_KEY_ID:""};`;
        const { stdout: webDisabledOut } = await runSmoke('student', disabledManifestPath);
        expect(webDisabledOut).toContain('0 warnings, 0 failed');

        currentJsBody = `window.__ENV={VITE_RAZORPAY_KEY_ID:"${configuredLiveKey}"};`;
        await expect(runSmoke('student', disabledManifestPath)).rejects.toMatchObject({
          stderr: expect.stringContaining('razorpay_live_key'),
        });

        // 6. Admin Studio & Landing with payments enabled globally -> REJECTS live Key ID (passes without it)
        currentPaymentsEnabled = true;
        currentTarget = 'admin';
        currentJsBody = `window.__ENV={VITE_RAZORPAY_KEY_ID:""};`;
        const { stdout: adminCleanOut } = await runSmoke('admin', enabledManifestPath);
        expect(adminCleanOut).toContain('0 warnings, 0 failed');

        currentJsBody = `window.__ENV={VITE_RAZORPAY_KEY_ID:"${configuredLiveKey}"};`;
        await expect(runSmoke('admin', enabledManifestPath)).rejects.toMatchObject({
          stderr: expect.stringContaining('razorpay_live_key'),
        });

        currentTarget = 'landing';
        currentJsBody = `window.__ENV={VITE_RAZORPAY_KEY_ID:"${configuredLiveKey}"};`;
        await expect(runSmoke('landing', enabledManifestPath)).rejects.toMatchObject({
          stderr: expect.stringContaining('razorpay_live_key'),
        });
      } finally {
        server.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
