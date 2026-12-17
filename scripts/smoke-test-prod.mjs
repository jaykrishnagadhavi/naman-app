#!/usr/bin/env node
/**
 * scripts/smoke-test-prod.mjs
 *
 * Non-destructive production or Apache Docker smoke verifier for ABrainoConscious static apps:
 *  - landing (https://abrainoconscious.com)
 *  - student app (https://app.abrainoconscious.com)
 *  - admin studio (https://admin.abrainoconscious.com)
 *
 * Supports checking all three sites together or an individual deployment target (--target landing|student|admin).
 *
 * Usage:
 *   pnpm smoke:prod -- --target landing --landing https://abrainoconscious.com --hosting-mode production --expected-commit <sha> --manifest release/hostinger/release-manifest.json
 *   pnpm smoke:prod -- --target student --app https://app.abrainoconscious.com --expected-commit <sha> --manifest downloaded-artifact/release/release-manifest.json
 *   pnpm smoke:prod -- --target admin --admin https://admin.abrainoconscious.com --expected-commit <sha> --expected-email-auth true --expected-payments false --expected-video-courses false
 *   pnpm smoke:prod -- --landing http://127.0.0.1:8181 --app http://127.0.0.1:8182 --admin http://127.0.0.1:8183 --allow-http --test-apache-redirects --manifest release/hostinger/release-manifest.json
 */

import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { scanTextForSecretLeaks } from './lib/release-security.mjs';
import {
  resolveExpectedFeatureFlags,
  resolveExpectedRazorpayPolicy,
  extractRobotsMetadataFromFiles,
  resolveLandingVerificationConfig,
  evaluateLandingRobotsResponse,
  evaluateLandingCanonicalUrl,
  evaluateSitemapResponse,
  evaluateRestrictedRobotsResponse,
  formatResponseDiagnostic,
} from './lib/smoke-config.mjs';

function normalizeTarget(raw) {
  const val = String(raw || 'all').trim().toLowerCase();
  if (val === 'student') return 'web';
  if (['all', 'landing', 'web', 'admin'].includes(val)) return val;
  throw new Error(`Invalid --target value "${raw}". Expected: all, landing, student, web, or admin.`);
}

function takeFlagValue(argv, index, flagName) {
  const next = argv[index + 1];
  if (next === undefined || next.startsWith('--')) {
    throw new Error(`Flag ${flagName} requires an explicit value.`);
  }
  return next;
}

function parseArgs(argv) {
  const opts = {
    target: 'all',
    landing: 'https://abrainoconscious.com',
    app: 'https://app.abrainoconscious.com',
    admin: 'https://admin.abrainoconscious.com',
    expectedCommit: '',
    expectedEntry: '',
    manifestPath: '',
    versionJsonPath: '',
    expectedEmailAuth: undefined,
    expectedPayments: undefined,
    expectedVideoCourses: undefined,
    expectedRazorpayKeyId: '',
    expectedRazorpayKeySha256: '',
    hostingMode: 'production',
    temporaryDomain: '',
    originRobotsSha256: '',
    seoWarningFile: '',
    allowHttp: false,
    testApacheRedirects: false,
    skipBrowser: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--target') opts.target = normalizeTarget(takeFlagValue(argv, i++, a));
    else if (a === '--landing') opts.landing = takeFlagValue(argv, i++, a).replace(/\/$/, '');
    else if (a === '--app') opts.app = takeFlagValue(argv, i++, a).replace(/\/$/, '');
    else if (a === '--admin') opts.admin = takeFlagValue(argv, i++, a).replace(/\/$/, '');
    else if (a === '--expected-commit') opts.expectedCommit = takeFlagValue(argv, i++, a).trim();
    else if (a === '--expected-entry') opts.expectedEntry = takeFlagValue(argv, i++, a).trim().replace(/^\//, '');
    else if (a === '--manifest') opts.manifestPath = takeFlagValue(argv, i++, a).trim();
    else if (a === '--version-json') opts.versionJsonPath = takeFlagValue(argv, i++, a).trim();
    else if (a === '--expected-email-auth') opts.expectedEmailAuth = takeFlagValue(argv, i++, a);
    else if (a === '--expected-payments') opts.expectedPayments = takeFlagValue(argv, i++, a);
    else if (a === '--expected-video-courses') opts.expectedVideoCourses = takeFlagValue(argv, i++, a);
    else if (a === '--expected-razorpay-key-id') opts.expectedRazorpayKeyId = takeFlagValue(argv, i++, a).trim();
    else if (a === '--expected-razorpay-key-sha256') opts.expectedRazorpayKeySha256 = takeFlagValue(argv, i++, a).trim();
    else if (a === '--hosting-mode') opts.hostingMode = takeFlagValue(argv, i++, a).trim();
    else if (a === '--temporary-domain') opts.temporaryDomain = takeFlagValue(argv, i++, a).trim();
    else if (a === '--origin-robots-sha256') opts.originRobotsSha256 = takeFlagValue(argv, i++, a).trim();
    else if (a === '--seo-warning-file') opts.seoWarningFile = takeFlagValue(argv, i++, a).trim();
    else if (a === '--allow-http') opts.allowHttp = true;
    else if (a === '--test-apache-redirects') opts.testApacheRedirects = true;
    else if (a === '--skip-browser') opts.skipBrowser = true;
    else if (a.startsWith('--')) throw new Error(`Unknown smoke-test flag: ${a}`);
  }
  return opts;
}

function rawRequest(urlStr, headers = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.request(
      parsed,
      { method: 'GET', headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error(`Timeout requesting ${urlStr}`)));
    req.end();
  });
}

class SuiteRunner {
  constructor() {
    this.passed = 0;
    this.warned = 0;
    this.failed = 0;
    this.failures = [];
    this.warnings = [];
  }

  assert(condition, label, detail = '') {
    if (condition) {
      this.passed++;
      console.log(`  ✅ ${label}`);
    } else {
      this.failed++;
      const msg = detail ? `${label} — ${detail}` : label;
      this.failures.push(msg);
      console.error(`  ❌ ${msg}`);
    }
  }

  warn(label, detail = '') {
    this.warned++;
    const msg = detail ? `${label} — ${detail}` : label;
    this.warnings.push(msg);
    console.warn(`  ⚠️  ${msg}`);
  }
}

function isLoopbackHost(hostname) {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '0.0.0.0';
}

function commitMatches(actual, expected) {
  if (!actual || !expected) return false;
  const a = String(actual).trim().toLowerCase();
  const e = String(expected).trim().toLowerCase();
  return a === e || a.startsWith(e) || e.startsWith(a);
}

async function checkHeadersAndRoutes(runner, name, baseUrl, options) {
  console.log(`\n🌐 Checking HTTP & Security Headers: ${name} (${baseUrl})`);

  const parsedBase = new URL(baseUrl);
  if (!options.allowHttp) {
    runner.assert(parsedBase.protocol === 'https:', `${name} uses HTTPS origin`, baseUrl);
  }

  const rootRes = await rawRequest(`${baseUrl}/`);
  runner.assert(rootRes.status === 200, `${name} / returns 200`, formatResponseDiagnostic(rootRes));
  runner.assert(
    String(rootRes.headers['content-type'] || '').includes('text/html'),
    `${name} / returns text/html`,
    formatResponseDiagnostic(rootRes)
  );
  runner.assert(
    /no-cache|no-store/i.test(String(rootRes.headers['cache-control'] || '')),
    `${name} / HTML is not immutably cached`,
    `cache-control=${rootRes.headers['cache-control'] || 'none'}`
  );

  // Release verification metadata (version.json commit, entry, & featureFlags)
  const expectedTargetFlags = options.expectedFlagsByTarget?.[name];
  const hasCompleteExpectedFlags =
    expectedTargetFlags &&
    typeof expectedTargetFlags.emailAuthEnabled === 'boolean' &&
    typeof expectedTargetFlags.paymentsEnabled === 'boolean' &&
    typeof expectedTargetFlags.videoCoursesEnabled === 'boolean';

  if (options.expectedCommit || hasCompleteExpectedFlags) {
    const versionRes = await rawRequest(`${baseUrl}/version.json?nocache=${Date.now()}`);
    let parsedVer = null;
    try {
      parsedVer = JSON.parse(versionRes.body);
    } catch {
      parsedVer = null;
    }
    runner.assert(
      versionRes.status === 200 && Boolean(parsedVer),
      `${name} /version.json returns 200 JSON`,
      formatResponseDiagnostic(versionRes)
    );
    runner.assert(
      /no-cache|no-store/i.test(String(versionRes.headers['cache-control'] || '')),
      `${name} /version.json is not immutably cached`,
      `cache-control=${versionRes.headers['cache-control'] || 'none'}`
    );
    if (options.expectedCommit) {
      const liveCommit = parsedVer?.fullCommit || parsedVer?.commit || '';
      runner.assert(
        commitMatches(liveCommit, options.expectedCommit),
        `${name} live commit matches expected (${options.expectedCommit.slice(0, 7)})`,
        `got ${liveCommit || 'missing'}`
      );
    }
    if (hasCompleteExpectedFlags) {
      const liveFlags = parsedVer?.featureFlags;
      runner.assert(
        Boolean(liveFlags && typeof liveFlags === 'object'),
        `${name} live /version.json includes featureFlags metadata`
      );
      if (liveFlags && typeof liveFlags === 'object') {
        runner.assert(
          liveFlags.emailAuthEnabled === expectedTargetFlags.emailAuthEnabled &&
            liveFlags.paymentsEnabled === expectedTargetFlags.paymentsEnabled &&
            liveFlags.videoCoursesEnabled === expectedTargetFlags.videoCoursesEnabled,
          `${name} live /version.json featureFlags match manifest (email=${expectedTargetFlags.emailAuthEnabled}, payments=${expectedTargetFlags.paymentsEnabled}, video=${expectedTargetFlags.videoCoursesEnabled})`,
          `got ${JSON.stringify(liveFlags)}`
        );
      }
    }
  }

  if (options.expectedEntry) {
    runner.assert(
      rootRes.body.includes(`/${options.expectedEntry}`),
      `${name} index.html references expected entry asset (${options.expectedEntry})`
    );
  }

  // Common security headers
  runner.assert(
    String(rootRes.headers['x-content-type-options'] || '').toLowerCase() === 'nosniff',
    `${name} X-Content-Type-Options: nosniff`
  );
  runner.assert(
    ['deny', 'sameorigin'].includes(String(rootRes.headers['x-frame-options'] || '').toLowerCase()),
    `${name} X-Frame-Options present`
  );
  const csp = String(rootRes.headers['content-security-policy'] || '');
  runner.assert(csp.includes("default-src 'self'"), `${name} Content-Security-Policy present`);
  runner.assert(
    !csp.includes('localhost') && !csp.includes("'unsafe-eval'"),
    `${name} CSP free of localhost and unsafe-eval`
  );
  runner.assert(
    String(rootRes.headers['cross-origin-opener-policy'] || '').includes('same-origin-allow-popups'),
    `${name} COOP allows OAuth popups`
  );

  // Missing asset check must return 404 (not 200 index.html)
  const missingJs = await rawRequest(`${baseUrl}/assets/nonexistent-step14-check.js`);
  runner.assert(
    missingJs.status === 404,
    `${name} missing /assets/*.js returns 404 (not SPA index.html)`,
    `got ${missingJs.status}`
  );
  const missingImg = await rawRequest(`${baseUrl}/img/nonexistent-step14-check.webp`);
  runner.assert(
    missingImg.status === 404,
    `${name} missing /img/*.webp returns 404`,
    `got ${missingImg.status}`
  );

  // Sensitive file block check
  for (const blockedPath of ['/.env', '/.htaccess', '/package.json', '/.git/config']) {
    const secRes = await rawRequest(`${baseUrl}${blockedPath}`);
    runner.assert(
      secRes.status === 403 || secRes.status === 404,
      `${name} blocks ${blockedPath} (${secRes.status})`,
      `got ${secRes.status}`
    );
  }

  // Extract hashed script & stylesheet from index.html to verify loading, MIME types & hygiene
  const jsMatch = rootRes.body.match(/src="(\/assets\/[^"]+\.js)"/);
  if (jsMatch) {
    const assetRes = await rawRequest(`${baseUrl}${jsMatch[1]}`);
    runner.assert(assetRes.status === 200, `${name} hashed JS bundle loads (200)`);
    runner.assert(
      /javascript/i.test(String(assetRes.headers['content-type'] || '')),
      `${name} hashed JS has JavaScript MIME type`,
      `got ${assetRes.headers['content-type']}`
    );
    runner.assert(
      /max-age=31536000|immutable/i.test(String(assetRes.headers['cache-control'] || '')),
      `${name} hashed JS uses long-term immutable Cache-Control`,
      `got ${assetRes.headers['cache-control']}`
    );
    const razorpayPolicy = options.expectedRazorpayPolicyByTarget?.[name];
    const allowLiveRazorpayKeyId = Boolean(razorpayPolicy?.allowLiveRazorpayKeyId);
    const expectedRazorpayKeyIdSha256 = razorpayPolicy?.expectedRazorpayKeyIdSha256 || '';
    const secretFindings = scanTextForSecretLeaks(
      assetRes.body,
      jsMatch[1],
      allowLiveRazorpayKeyId
        ? { allowLiveRazorpayKeyId: true, expectedRazorpayKeyIdSha256 }
        : { allowLiveRazorpayKeyId: false }
    );
    runner.assert(
      !/localhost:8090|pvmbqcyodkqaplivbxiq|tuvwzmlmykbsnvmlkydo/i.test(assetRes.body) &&
        secretFindings.length === 0,
      `${name} built JS bundle has zero localhost:8090 / retired refs / leaked secrets`,
      secretFindings.map((f) => f.message).join('; ')
    );
    runner.assert(
      !/sourceMappingURL=/i.test(assetRes.body),
      `${name} JS bundle omits sourceMappingURL`
    );
    const mapRes = await rawRequest(`${baseUrl}${jsMatch[1]}.map`);
    runner.assert(
      mapRes.status === 403 || mapRes.status === 404,
      `${name} source map is absent/blocked (${mapRes.status})`,
      `got ${mapRes.status}`
    );
  } else {
    runner.assert(false, `${name} index.html contains hashed /assets/*.js entry`);
  }

  const cssMatch = rootRes.body.match(/href="(\/assets\/[^"]+\.css)"/);
  if (cssMatch) {
    const cssRes = await rawRequest(`${baseUrl}${cssMatch[1]}`);
    runner.assert(cssRes.status === 200 && cssRes.body.length > 0, `${name} hashed CSS bundle loads (200)`);
    runner.assert(
      /text\/css/i.test(String(cssRes.headers['content-type'] || '')),
      `${name} hashed CSS has text/css MIME type`,
      `got ${cssRes.headers['content-type']}`
    );
    runner.assert(
      /max-age=31536000|immutable/i.test(String(cssRes.headers['cache-control'] || '')),
      `${name} hashed CSS uses long-term immutable Cache-Control`,
      `got ${cssRes.headers['cache-control']}`
    );
  } else {
    runner.assert(false, `${name} index.html contains hashed /assets/*.css entry`);
  }

  // App-specific routes & robots
  if (name === 'landing') {
    const robotsUrl = `${baseUrl}/robots.txt`;
    const robots = await rawRequest(robotsUrl);
    const robotsEval = evaluateLandingRobotsResponse({
      url: robotsUrl,
      status: robots.status,
      headers: robots.headers,
      body: robots.body,
      hostingMode: options.landingConfig?.hostingMode || 'production',
      originRobotsSha256Verified: Boolean(options.landingConfig?.originRobotsSha256Verified),
    });
    options.onRobotsEvaluation?.(robotsEval);
    if (!robotsEval.ok) {
      runner.assert(false, robotsEval.message, robotsEval.detail);
    } else if (robotsEval.warning) {
      runner.warn(robotsEval.message, robotsEval.detail);
    } else {
      runner.assert(true, robotsEval.message);
    }

    const sitemap = await rawRequest(`${baseUrl}/sitemap.xml`);
    const sitemapEval = evaluateSitemapResponse({
      status: sitemap.status,
      headers: sitemap.headers,
      body: sitemap.body,
    });
    runner.assert(sitemapEval.ok, sitemapEval.message, sitemapEval.detail);

    for (const spaRoute of ['/privacy', '/terms', '/refund-policy', '/support']) {
      const r = await rawRequest(`${baseUrl}${spaRoute}`);
      runner.assert(
        r.status === 200 && r.body.includes('<div id="root"'),
        `landing SPA ${spaRoute} -> 200`,
        formatResponseDiagnostic(r)
      );
    }
    const previewRes = await rawRequest(`${baseUrl}/preview`);
    runner.assert(
      previewRes.status === 200 &&
        /noindex/i.test(String(previewRes.headers['x-robots-tag'] || '')),
      'landing /preview serves X-Robots-Tag: noindex',
      `x-robots-tag=${previewRes.headers['x-robots-tag'] || 'none'}; ${formatResponseDiagnostic(previewRes)}`
    );
  } else {
    runner.assert(
      /noindex/i.test(String(rootRes.headers['x-robots-tag'] || '')),
      `${name} sets X-Robots-Tag: noindex, nofollow`,
      `x-robots-tag=${rootRes.headers['x-robots-tag'] || 'none'}; ${formatResponseDiagnostic(rootRes)}`
    );
    const robots = await rawRequest(`${baseUrl}/robots.txt`);
    const restrictedRobotsEval = evaluateRestrictedRobotsResponse({
      appName: name,
      status: robots.status,
      headers: robots.headers,
      body: robots.body,
    });
    runner.assert(restrictedRobotsEval.ok, restrictedRobotsEval.message, restrictedRobotsEval.detail);
    const deepRoutes = name === 'web' ? ['/explore', '/login', '/auth/callback?code=dummy'] : ['/login', '/auth/callback?code=dummy'];
    for (const nested of deepRoutes) {
      const nestedRes = await rawRequest(`${baseUrl}${nested}`);
      runner.assert(
        nestedRes.status === 200 && nestedRes.body.includes('<div id="root"'),
        `${name} SPA route ${nested} -> 200`,
        formatResponseDiagnostic(nestedRes)
      );
    }
  }

  // Optional local Apache VirtualHost header redirect checks
  if (options.testApacheRedirects && name === 'landing') {
    const wwwRedirect = await rawRequest(`${baseUrl}/privacy`, {
      Host: 'www.abrainoconscious.com',
      'X-Forwarded-Proto': 'https',
    });
    runner.assert(
      wwwRedirect.status === 301 &&
        wwwRedirect.headers.location === 'https://abrainoconscious.com/privacy',
      'Apache www -> apex canonical 301 redirect works',
      `status=${wwwRedirect.status} location=${wwwRedirect.headers.location}`
    );

    const httpRedirect = await rawRequest(`${baseUrl}/support`, {
      Host: 'abrainoconscious.com',
    });
    runner.assert(
      httpRedirect.status === 301 &&
        httpRedirect.headers.location === 'https://abrainoconscious.com/support',
      'Apache HTTP -> HTTPS 301 redirect works',
      `status=${httpRedirect.status} location=${httpRedirect.headers.location}`
    );
  }
}

async function runBrowserChecks(runner, opts, activeTargets, expectedFlagsByTarget, landingConfig) {
  if (activeTargets.includes('landing') && !landingConfig?.hostingMode) {
    throw new Error('Internal smoke-test error: landingConfig.hostingMode is required for landing browser checks.');
  }
  console.log('\n🧭 Running headless Chromium runtime, feature-flag & OAuth URL construction audit...');
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch({ headless: true });

  const checkPage = async (label, url, extraCheck) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const pageHost = new URL(url).hostname;
    const consoleErrors = [];
    const pageErrors = [];
    const cspErrors = [];
    const localhostRequests = [];
    const assetFailures = [];

    page.on('request', (req) => {
      try {
        const u = new URL(req.url());
        if (!opts.allowHttp && isLoopbackHost(u.hostname)) {
          localhostRequests.push(req.url());
        }
      } catch {}
    });

    page.on('response', (res) => {
      const resUrl = res.url();
      if (resUrl.includes('/assets/') && res.status() >= 400 && new URL(resUrl).hostname === pageHost) {
        assetFailures.push(`${res.status()} ${resUrl}`);
      }
    });

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const txt = msg.text();
        if (/Content Security Policy|CSP/i.test(txt)) cspErrors.push(txt);
        else if (!/ERR_CONNECTION|Failed to fetch|net::ERR/i.test(txt)) {
          consoleErrors.push(txt);
        }
      }
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 });
    await page.waitForTimeout(1800);

    runner.assert(pageErrors.length === 0, `${label} has zero uncaught page errors`, pageErrors.join('; '));
    runner.assert(cspErrors.length === 0, `${label} has zero CSP violations`, cspErrors.join('; '));
    runner.assert(
      consoleErrors.length === 0,
      `${label} has zero unexpected browser console errors`,
      consoleErrors.join('; ')
    );
    runner.assert(
      localhostRequests.length === 0,
      `${label} makes zero localhost/loopback requests`,
      localhostRequests.join('; ')
    );
    runner.assert(
      assetFailures.length === 0,
      `${label} loads all /assets/* bundles without 4xx/5xx`,
      assetFailures.join('; ')
    );

    if (extraCheck) {
      await extraCheck(page);
    }

    await context.close();
  };

  try {
    if (activeTargets.includes('landing')) {
      const landingHost = new URL(opts.landing).host;
      await checkPage('Landing /', `${opts.landing}/`, async (page) => {
        const currentHost = new URL(page.url()).host;
        runner.assert(
          currentHost === landingHost,
          `Landing remains accessible on host (${landingHost}) without unintended redirect`,
          `landed on ${currentHost}`
        );
        const h1 = await page.locator('h1').first().textContent({ timeout: 5000 }).catch(() => null);
        runner.assert(Boolean(h1 && h1.trim().length > 5), 'Landing renders hero heading');
        await page.locator('link[rel="canonical"]').first().waitFor({ state: 'attached', timeout: 5000 }).catch(() => {});
        const canonicalHref =
          (await page.locator('link[rel="canonical"]').count()) > 0
            ? await page.locator('link[rel="canonical"]').first().getAttribute('href')
            : null;
        const canonicalEval = evaluateLandingCanonicalUrl({
          canonicalHref,
          routePath: '/',
          hostingMode: landingConfig.hostingMode,
          pageUrl: page.url(),
        });
        runner.assert(canonicalEval.ok, canonicalEval.message, canonicalEval.detail);
        const metaRobotsValues = await page
          .locator('meta[name="robots"]')
          .evaluateAll((els) => els.map((el) => el.getAttribute('content') || ''));
        const metaRobots = metaRobotsValues.join(', ') || null;
        runner.assert(
          metaRobotsValues.every((v) => !/noindex/i.test(v)),
          'Landing / is indexable (no noindex meta robots tag)',
          `metaRobots=${metaRobots}`
        );
        const html = await page.content();
        runner.assert(
          !/\b(badge|badges|streak|streaks|quiz|quizzes)\b/i.test(html),
          'Landing DOM contains zero badge/streak/quiz copy'
        );
      });

      for (const routePath of ['/privacy', '/terms', '/refund-policy', '/support']) {
        await checkPage(`Landing ${routePath}`, `${opts.landing}${routePath}`, async (page) => {
          await page.locator('body').waitFor({ state: 'visible' });
          const text = await page.locator('body').innerText();
          runner.assert(text.length > 80, `Landing ${routePath} renders content cleanly`);
          await page.locator('link[rel="canonical"]').first().waitFor({ state: 'attached', timeout: 5000 }).catch(() => {});
          const routeCanonical =
            (await page.locator('link[rel="canonical"]').count()) > 0
              ? await page.locator('link[rel="canonical"]').first().getAttribute('href')
              : null;
          const routeCanonicalEval = evaluateLandingCanonicalUrl({
            canonicalHref: routeCanonical,
            routePath,
            hostingMode: landingConfig.hostingMode,
            pageUrl: page.url(),
          });
          runner.assert(routeCanonicalEval.ok, routeCanonicalEval.message, routeCanonicalEval.detail);
        });
      }
    }

    if (activeTargets.includes('web')) {
      const webFlags = expectedFlagsByTarget.web;
      const expectedStudentHost = new URL(opts.app).hostname;
      console.log(
        `  ℹ️  Student expected flags: emailAuth=${webFlags.emailAuthEnabled}, payments=${webFlags.paymentsEnabled}, video=${webFlags.videoCoursesEnabled}`
      );

      await checkPage('Student /login', `${opts.app}/login`, async (page) => {
        const googleBtn = page.getByRole('button', { name: /Continue with Google/i });
        runner.assert(await googleBtn.isVisible(), 'Student /login shows Continue with Google button');

        const emailCount = await page.locator('input[type="email"]').count();
        const passwordCount = await page.locator('input[type="password"]').count();
        const forgotLinkCount = await page.locator('a[href^="/forgot-password"]').count();

        if (webFlags.emailAuthEnabled) {
          runner.assert(
            emailCount === 1 && (await page.locator('input[type="email"]').first().isVisible()),
            'Student /login displays email input when VITE_EMAIL_AUTH_ENABLED=true',
            `count=${emailCount}`
          );
          runner.assert(
            passwordCount === 1 && (await page.locator('input[type="password"]').first().isVisible()),
            'Student /login displays password input when VITE_EMAIL_AUTH_ENABLED=true',
            `count=${passwordCount}`
          );
          runner.assert(
            await page.getByRole('button', { name: /^Sign In$/i }).isVisible(),
            'Student /login displays Sign In submit button when VITE_EMAIL_AUTH_ENABLED=true'
          );
          runner.assert(
            await page.getByRole('button', { name: /Email me a sign-in link/i }).isVisible(),
            'Student /login displays magic-link sign-in option when VITE_EMAIL_AUTH_ENABLED=true'
          );
          runner.assert(
            forgotLinkCount === 1 && (await page.locator('a[href^="/forgot-password"]').first().isVisible()),
            'Student /login displays Forgot password link when VITE_EMAIL_AUTH_ENABLED=true'
          );
          runner.assert(
            await page.locator('a[href^="/signup"]').first().isVisible(),
            'Student /login displays registration link (/signup) when VITE_EMAIL_AUTH_ENABLED=true'
          );
        } else {
          runner.assert(
            emailCount === 0 && passwordCount === 0,
            'Student /login hides email/password inputs when VITE_EMAIL_AUTH_ENABLED=false',
            `email=${emailCount} password=${passwordCount}`
          );
          runner.assert(
            forgotLinkCount === 0,
            'Student /login hides Forgot password link when VITE_EMAIL_AUTH_ENABLED=false'
          );
          runner.assert(
            await page.locator('a[href^="/signup"]').first().isVisible(),
            'Student /login still provides Google signup link when VITE_EMAIL_AUTH_ENABLED=false'
          );
        }

        let interceptedAuthUrl = '';
        await page.route('https://*.supabase.co/auth/v1/authorize*', async (route) => {
          interceptedAuthUrl = route.request().url();
          await route.abort();
        });
        await googleBtn.click().catch(() => {});
        await page.waitForTimeout(800);

        if (interceptedAuthUrl) {
          const parsedOAuth = new URL(interceptedAuthUrl);
          const redirectTo = parsedOAuth.searchParams.get('redirect_to') || '';
          const expectedOrigin = isLoopbackHost(expectedStudentHost)
            ? `http://${expectedStudentHost === '127.0.0.1' ? '127.0.0.1' : 'localhost'}:5173`
            : `${new URL(opts.app).origin}`;
          runner.assert(
            parsedOAuth.searchParams.get('provider') === 'google' &&
              Boolean(parsedOAuth.searchParams.get('code_challenge')) &&
              redirectTo.startsWith(`${expectedOrigin}/auth/callback`),
            'Student Google OAuth URL uses PKCE and /auth/callback redirect_to',
            `redirect_to=${redirectTo}`
          );
        } else {
          runner.assert(false, 'Student Google OAuth authorize URL intercepted on button click');
        }
      });

      await checkPage('Student /signup', `${opts.app}/signup`, async (page) => {
        const googleBtn = page.getByRole('button', { name: /Continue with Google/i });
        runner.assert(await googleBtn.isVisible(), 'Student /signup shows Continue with Google button');
        const emailCount = await page.locator('input[type="email"]').count();
        const passwordCount = await page.locator('input[type="password"]').count();
        if (webFlags.emailAuthEnabled) {
          runner.assert(
            emailCount === 1 && passwordCount === 2,
            'Student /signup displays email and password registration fields when VITE_EMAIL_AUTH_ENABLED=true',
            `email=${emailCount} password=${passwordCount}`
          );
          runner.assert(
            await page.getByRole('button', { name: /Create Account/i }).isVisible(),
            'Student /signup renders Create Account button (not submitted) when VITE_EMAIL_AUTH_ENABLED=true'
          );
        } else {
          runner.assert(
            emailCount === 0 && passwordCount === 0,
            'Student /signup hides email/password registration inputs when VITE_EMAIL_AUTH_ENABLED=false',
            `email=${emailCount} password=${passwordCount}`
          );
        }
      });

      await checkPage('Student /forgot-password', `${opts.app}/forgot-password`, async (page) => {
        const bodyText = await page.locator('body').innerText();
        const emailCount = await page.locator('input[type="email"]').count();
        if (webFlags.emailAuthEnabled) {
          runner.assert(
            new URL(page.url()).pathname === '/forgot-password' &&
              /Reset Your Password/i.test(bodyText) &&
              emailCount === 1,
            'Student /forgot-password renders password recovery form when VITE_EMAIL_AUTH_ENABLED=true'
          );
        } else {
          runner.assert(
            new URL(page.url()).pathname === '/login' &&
              emailCount === 0 &&
              /temporarily paused/i.test(bodyText),
            'Student /forgot-password redirects cleanly to /login with notice when VITE_EMAIL_AUTH_ENABLED=false'
          );
        }
      });

      await checkPage('Student /auth/callback', `${opts.app}/auth/callback?error=access_denied`, async (page) => {
        const text = await page.locator('body').innerText();
        runner.assert(
          /Sign-In|Unsuccessful|Return to Login/i.test(text),
          'Student /auth/callback handles error param cleanly without crash'
        );
      });

      await checkPage('Student /orders', `${opts.app}/orders`, async (page) => {
        const bodyText = await page.locator('body').innerText();
        const pausedVisible = /Orders & Payments Opening Soon/i.test(bodyText);
        if (webFlags.paymentsEnabled) {
          const redirectedToLogin =
            new URL(page.url()).pathname === '/login' || /Continue with Google/i.test(bodyText);
          runner.assert(
            !pausedVisible && redirectedToLogin,
            'Student /orders enforces auth gate without paused notice when VITE_PAYMENTS_ENABLED=true',
            `path=${new URL(page.url()).pathname}`
          );
        } else {
          const loginVisible = /Continue with Google/i.test(bodyText);
          runner.assert(
            pausedVisible || loginVisible,
            'Student /orders renders cleanly paused state when VITE_PAYMENTS_ENABLED=false',
            bodyText.slice(0, 120)
          );
        }
      });

      await checkPage('Student /courses/.../watch', `${opts.app}/courses/demo/watch/123`, async (page) => {
        const bodyText = await page.locator('body').innerText();
        const pausedVisible = /Recorded Courses Opening Soon/i.test(bodyText);
        if (webFlags.videoCoursesEnabled) {
          runner.assert(
            !pausedVisible && /Sign in to watch|Unable to load course|Back to Course/i.test(bodyText),
            'Student /courses/:slug/watch/:id renders CourseWatchPage without paused notice when VITE_VIDEO_COURSES_ENABLED=true',
            bodyText.slice(0, 140)
          );
        } else {
          runner.assert(
            pausedVisible,
            'Student /courses/:slug/watch/:id renders cleanly paused notice when VITE_VIDEO_COURSES_ENABLED=false'
          );
        }
      });
    }

    if (activeTargets.includes('admin')) {
      const adminFlags = expectedFlagsByTarget.admin;
      const expectedAdminHost = new URL(opts.admin).hostname;
      console.log(
        `  ℹ️  Admin expected flags: emailAuth=${adminFlags.emailAuthEnabled}, payments=${adminFlags.paymentsEnabled}, video=${adminFlags.videoCoursesEnabled}`
      );

      await checkPage('Admin /login', `${opts.admin}/login`, async (page) => {
        const googleBtn = page.getByRole('button', { name: /Continue with Google/i });
        runner.assert(await googleBtn.isVisible(), 'Admin /login displays Google Sign-In prominently');

        const emailCount = await page.locator('input[type="email"]').count();
        const passwordCount = await page.locator('input[type="password"]').count();
        const breakGlassCount = await page.getByRole('button', { name: /Break-Glass Password Sign-In/i }).count();
        const forgotLinkCount = await page.locator('a[href^="/forgot-password"]').count();

        if (adminFlags.emailAuthEnabled) {
          runner.assert(
            emailCount === 1 && passwordCount === 1,
            'Admin /login displays email & password inputs directly when VITE_EMAIL_AUTH_ENABLED=true',
            `email=${emailCount} password=${passwordCount}`
          );
          runner.assert(
            await page.getByRole('button', { name: /Sign In to Studio/i }).isVisible(),
            'Admin /login displays Sign In to Studio button when VITE_EMAIL_AUTH_ENABLED=true'
          );
          runner.assert(
            await page.getByRole('button', { name: /Email me a sign-in link/i }).isVisible(),
            'Admin /login displays admin magic-link option when VITE_EMAIL_AUTH_ENABLED=true'
          );
          runner.assert(
            forgotLinkCount === 1 && (await page.locator('a[href^="/forgot-password"]').first().isVisible()),
            'Admin /login displays Forgot password link when VITE_EMAIL_AUTH_ENABLED=true'
          );
          runner.assert(
            breakGlassCount === 0,
            'Admin /login does not collapse password form behind break-glass toggle when VITE_EMAIL_AUTH_ENABLED=true'
          );
        } else {
          runner.assert(
            breakGlassCount === 1 &&
              (await page.getByRole('button', { name: /Break-Glass Password Sign-In/i }).isVisible()),
            'Admin /login collapses password login cleanly behind break-glass toggle when VITE_EMAIL_AUTH_ENABLED=false'
          );
          runner.assert(
            emailCount === 0 && passwordCount === 0 && forgotLinkCount === 0,
            'Admin /login hides email/password inputs & forgot link initially when VITE_EMAIL_AUTH_ENABLED=false',
            `email=${emailCount} password=${passwordCount} forgot=${forgotLinkCount}`
          );
        }

        let interceptedAuthUrl = '';
        await page.route('https://*.supabase.co/auth/v1/authorize*', async (route) => {
          interceptedAuthUrl = route.request().url();
          await route.abort();
        });
        await googleBtn.click().catch(() => {});
        await page.waitForTimeout(800);

        if (interceptedAuthUrl) {
          const parsedOAuth = new URL(interceptedAuthUrl);
          const redirectTo = parsedOAuth.searchParams.get('redirect_to') || '';
          const expectedOrigin = isLoopbackHost(expectedAdminHost)
            ? `http://${expectedAdminHost === '127.0.0.1' ? '127.0.0.1' : 'localhost'}:5174`
            : `${new URL(opts.admin).origin}`;
          runner.assert(
            parsedOAuth.searchParams.get('provider') === 'google' &&
              Boolean(parsedOAuth.searchParams.get('code_challenge')) &&
              redirectTo.startsWith(`${expectedOrigin}/auth/callback`),
            'Admin Google OAuth URL uses PKCE and /auth/callback redirect_to',
            `redirect_to=${redirectTo}`
          );
        } else {
          runner.assert(false, 'Admin Google OAuth authorize URL intercepted on button click');
        }
      });

      await checkPage('Admin /forgot-password', `${opts.admin}/forgot-password`, async (page) => {
        const bodyText = await page.locator('body').innerText();
        const emailCount = await page.locator('input[type="email"]').count();
        if (adminFlags.emailAuthEnabled) {
          runner.assert(
            new URL(page.url()).pathname === '/forgot-password' &&
              /Admin Password Recovery/i.test(bodyText) &&
              emailCount === 1,
            'Admin /forgot-password renders password recovery form when VITE_EMAIL_AUTH_ENABLED=true'
          );
        } else {
          runner.assert(
            new URL(page.url()).pathname === '/login' &&
              emailCount === 0 &&
              /recovery links are paused/i.test(bodyText),
            'Admin /forgot-password redirects cleanly to /login with notice when VITE_EMAIL_AUTH_ENABLED=false'
          );
        }
      });

      await checkPage('Admin /auth/callback', `${opts.admin}/auth/callback?error=access_denied`, async (page) => {
        const text = await page.locator('body').innerText();
        runner.assert(
          /Authentication Unsuccessful|Return to Admin Sign In|Timed Out/i.test(text),
          'Admin /auth/callback handles error param cleanly without crash'
        );
      });
    }
  } finally {
    await browser.close();
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const activeTargets = opts.target === 'all' ? ['landing', 'web', 'admin'] : [opts.target];

  const expectedFlagsByTarget = resolveExpectedFeatureFlags({
    activeTargets,
    manifestPath: opts.manifestPath,
    versionJsonPath: opts.versionJsonPath,
    expectedEmailAuth: opts.expectedEmailAuth,
    expectedPayments: opts.expectedPayments,
    expectedVideoCourses: opts.expectedVideoCourses,
    skipBrowser: opts.skipBrowser,
    hasExpectedCommit: Boolean(opts.expectedCommit),
  });

  const expectedRazorpayPolicyByTarget = resolveExpectedRazorpayPolicy({
    activeTargets,
    expectedFlagsByTarget,
    manifestPath: opts.manifestPath,
    versionJsonPath: opts.versionJsonPath,
    expectedRazorpayKeyId: opts.expectedRazorpayKeyId,
    expectedRazorpayKeySha256: opts.expectedRazorpayKeySha256,
  });

  const expectedBuildRobotsSha256 = activeTargets.includes('landing')
    ? extractRobotsMetadataFromFiles({
        manifestPath: opts.manifestPath,
        versionJsonPath: opts.versionJsonPath,
        target: 'landing',
      })
    : '';

  const landingConfig = resolveLandingVerificationConfig({
    activeTargets,
    landingUrl: opts.landing,
    hostingMode: opts.hostingMode,
    temporaryDomain: opts.temporaryDomain,
    originRobotsSha256: opts.originRobotsSha256,
    expectedBuildRobotsSha256,
  });

  const runner = new SuiteRunner();
  let landingRobotsEval = null;
  const routeOpts = {
    ...opts,
    expectedFlagsByTarget,
    expectedRazorpayPolicyByTarget,
    landingConfig,
    onRobotsEvaluation: (ev) => {
      landingRobotsEval = ev;
    },
  };

  if (activeTargets.includes('landing')) {
    console.log(
      `  ℹ️  Landing SEO verification mode: ${landingConfig.hostingMode} (host=${landingConfig.hostname}, originRobotsSha256Verified=${landingConfig.originRobotsSha256Verified})`
    );
    if (landingConfig.originRobotsSha256) {
      runner.assert(
        landingConfig.originRobotsSha256Verified,
        'landing origin public_html/robots.txt SHA-256 matches verified build artifact',
        `origin=${landingConfig.originRobotsSha256}`
      );
    }
    await checkHeadersAndRoutes(runner, 'landing', opts.landing, routeOpts);
  }
  if (activeTargets.includes('web')) {
    await checkHeadersAndRoutes(runner, 'web', opts.app, routeOpts);
  }
  if (activeTargets.includes('admin')) {
    await checkHeadersAndRoutes(runner, 'admin', opts.admin, routeOpts);
  }

  if (!opts.skipBrowser) {
    await runBrowserChecks(runner, opts, activeTargets, expectedFlagsByTarget, landingConfig);
  }

  if (activeTargets.includes('landing') && landingConfig.hostingMode === 'production') {
    runner.assert(
      !landingRobotsEval?.warning && runner.warned === 0,
      'Strict production SEO mode permits zero Hostinger temporary-domain warnings',
      runner.warnings.join(' | ')
    );
  }

  if (opts.seoWarningFile) {
    fs.mkdirSync(path.dirname(path.resolve(opts.seoWarningFile)), { recursive: true });
    fs.writeFileSync(
      opts.seoWarningFile,
      JSON.stringify(
        {
          hostingMode: landingConfig.hostingMode,
          landingHost: landingConfig.hostname,
          originRobotsSha256Verified: landingConfig.originRobotsSha256Verified,
          landingRobotsKind: landingRobotsEval?.kind || null,
          warnings: runner.warnings,
          failures: runner.failures,
        },
        null,
        2
      ) + '\n',
      'utf8'
    );
  }

  console.log(
    `\n📊 Smoke Summary (${opts.target}): ${runner.passed} passed, ${runner.warned} warnings, ${runner.failed} failed`
  );
  if (runner.warnings.length > 0) {
    console.warn('\nWarnings:');
    for (const w of runner.warnings) console.warn(`  - ${w}`);
  }
  if (runner.failed > 0) {
    console.error('\nFailed checks:');
    for (const f of runner.failures) console.error(`  - ${f}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('❌ Smoke test crashed:', err);
  process.exit(1);
});
