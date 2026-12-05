#!/usr/bin/env node
/**
 * scripts/smoke-test-prod.mjs
 *
 * Non-destructive production or Apache Docker smoke verifier for all three static apps:
 *  - landing (https://abrainoconscious.com)
 *  - student app (https://app.abrainoconscious.com)
 *  - admin studio (https://admin.abrainoconscious.com)
 *
 * Usage:
 *   pnpm smoke:prod -- --landing https://abrainoconscious.com --app https://app.abrainoconscious.com --admin https://admin.abrainoconscious.com
 *   pnpm smoke:prod -- --landing http://127.0.0.1:8181 --app http://127.0.0.1:8182 --admin http://127.0.0.1:8183 --allow-http --test-apache-redirects
 */

import http from 'node:http';
import https from 'node:https';

function parseArgs(argv) {
  const opts = {
    landing: 'https://abrainoconscious.com',
    app: 'https://app.abrainoconscious.com',
    admin: 'https://admin.abrainoconscious.com',
    allowHttp: false,
    testApacheRedirects: false,
    skipBrowser: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--landing' && argv[i + 1]) opts.landing = argv[++i].replace(/\/$/, '');
    else if (a === '--app' && argv[i + 1]) opts.app = argv[++i].replace(/\/$/, '');
    else if (a === '--admin' && argv[i + 1]) opts.admin = argv[++i].replace(/\/$/, '');
    else if (a === '--allow-http') opts.allowHttp = true;
    else if (a === '--test-apache-redirects') opts.testApacheRedirects = true;
    else if (a === '--skip-browser') opts.skipBrowser = true;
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
    this.failed = 0;
    this.failures = [];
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
}

async function checkHeadersAndRoutes(runner, name, baseUrl, options) {
  console.log(`\n🌐 Checking HTTP & Security Headers: ${name} (${baseUrl})`);

  const rootRes = await rawRequest(`${baseUrl}/`);
  runner.assert(rootRes.status === 200, `${name} / returns 200`, `got ${rootRes.status}`);
  runner.assert(
    String(rootRes.headers['content-type'] || '').includes('text/html'),
    `${name} / returns text/html`
  );
  runner.assert(
    /no-cache|no-store/i.test(String(rootRes.headers['cache-control'] || '')),
    `${name} / HTML is not immutably cached`,
    `cache-control=${rootRes.headers['cache-control'] || 'none'}`
  );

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
  for (const blockedPath of ['/.env', '/.htaccess', '/package.json']) {
    const secRes = await rawRequest(`${baseUrl}${blockedPath}`);
    runner.assert(
      secRes.status === 403 || secRes.status === 404,
      `${name} blocks ${blockedPath} (${secRes.status})`,
      `got ${secRes.status}`
    );
  }

  // Extract first hashed script/css from index.html to verify MIME type & cache control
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
    runner.assert(
      !/localhost:8090|sb_secret_[A-Za-z0-9_-]{10,}|rzp_live_[A-Za-z0-9]{10,}|pvmbqcyodkqaplivbxiq|tuvwzmlmykbsnvmlkydo/i.test(
        assetRes.body
      ),
      `${name} built JS bundle has zero localhost:8090 / retired refs / secrets`
    );
  } else {
    runner.assert(false, `${name} index.html contains hashed /assets/*.js entry`);
  }

  // App-specific routes & robots
  if (name === 'landing') {
    const robots = await rawRequest(`${baseUrl}/robots.txt`);
    runner.assert(robots.status === 200 && robots.body.includes('Sitemap:'), 'landing /robots.txt valid');
    const sitemap = await rawRequest(`${baseUrl}/sitemap.xml`);
    runner.assert(
      sitemap.status === 200 && sitemap.body.includes('<urlset'),
      'landing /sitemap.xml valid XML'
    );
    for (const spaRoute of ['/privacy', '/terms', '/refund-policy', '/support']) {
      const r = await rawRequest(`${baseUrl}${spaRoute}`);
      runner.assert(r.status === 200 && r.body.includes('<div id="root"'), `landing SPA ${spaRoute} -> 200`);
    }
    const previewRes = await rawRequest(`${baseUrl}/preview`);
    runner.assert(
      previewRes.status === 200 &&
        /noindex/i.test(String(previewRes.headers['x-robots-tag'] || '')),
      'landing /preview serves X-Robots-Tag: noindex',
      `got ${previewRes.headers['x-robots-tag'] || 'none'}`
    );
  } else {
    runner.assert(
      /noindex/i.test(String(rootRes.headers['x-robots-tag'] || '')),
      `${name} sets X-Robots-Tag: noindex, nofollow`,
      `got ${rootRes.headers['x-robots-tag'] || 'none'}`
    );
    const robots = await rawRequest(`${baseUrl}/robots.txt`);
    runner.assert(
      robots.status === 200 && /Disallow:\s*\//i.test(robots.body),
      `${name} /robots.txt disallows crawlers`
    );
    const nested = name === 'web' ? '/explore' : '/login';
    const nestedRes = await rawRequest(`${baseUrl}${nested}`);
    runner.assert(
      nestedRes.status === 200 && nestedRes.body.includes('<div id="root"'),
      `${name} SPA route ${nested} -> 200`
    );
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

async function runBrowserChecks(runner, opts) {
  console.log('\n🧭 Running headless Chromium runtime & CSP console audit...');
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch({ headless: true });

  const checkPage = async (label, url, extraCheck) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const consoleErrors = [];
    const pageErrors = [];
    const cspErrors = [];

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

    if (extraCheck) {
      await extraCheck(page);
    }

    await context.close();
  };

  try {
    await checkPage('Landing /', `${opts.landing}/`, async (page) => {
      const h1 = await page.locator('h1').first().textContent();
      runner.assert(Boolean(h1 && h1.trim().length > 5), 'Landing renders hero heading');
      const html = await page.content();
      runner.assert(
        !/\b(badge|badges|streak|streaks|quiz|quizzes)\b/i.test(html),
        'Landing DOM contains zero badge/streak/quiz copy'
      );
    });

    await checkPage('Landing /support', `${opts.landing}/support`, async (page) => {
      await page.locator('body').waitFor({ state: 'visible' });
      const text = await page.locator('body').innerText();
      runner.assert(text.length > 50, 'Landing /support renders helpline content cleanly');
    });

    await checkPage('Student /login', `${opts.app}/login`, async (page) => {
      const googleBtn = page.getByRole('button', { name: /Continue with Google/i });
      runner.assert(await googleBtn.isVisible(), 'Student /login shows Continue with Google button');
      const emailInputs = await page.locator('input[type="email"]').count();
      runner.assert(emailInputs === 0, 'Student /login hides email/password inputs when VITE_EMAIL_AUTH_ENABLED=false');
    });

    await checkPage('Student /orders paused', `${opts.app}/orders`, async (page) => {
      const bodyText = await page.locator('body').innerText();
      const loginVisible = /Continue with Google/i.test(bodyText);
      const pausedVisible = /Orders & Payments Opening Soon/i.test(bodyText);
      runner.assert(
        pausedVisible || loginVisible,
        'Student /orders renders cleanly paused state (not an error screen)',
        bodyText.slice(0, 120)
      );
    });

    await checkPage('Student /courses/.../watch paused', `${opts.app}/courses/demo/watch/123`, async (page) => {
      const bodyText = await page.locator('body').innerText();
      runner.assert(
        /Recorded Courses Opening Soon/i.test(bodyText),
        'Student /courses/:slug/watch/:id renders cleanly paused notice'
      );
    });

    await checkPage('Admin /login', `${opts.admin}/login`, async (page) => {
      const googleBtn = page.getByRole('button', { name: /Continue with Google/i });
      runner.assert(await googleBtn.isVisible(), 'Admin /login displays Google Sign-In prominently');
      const breakGlassBtn = page.getByRole('button', { name: /Break-Glass Password Sign-In/i });
      runner.assert(await breakGlassBtn.isVisible(), 'Admin /login collapses password login cleanly behind break-glass toggle');
    });
  } finally {
    await browser.close();
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const runner = new SuiteRunner();

  await checkHeadersAndRoutes(runner, 'landing', opts.landing, opts);
  await checkHeadersAndRoutes(runner, 'web', opts.app, opts);
  await checkHeadersAndRoutes(runner, 'admin', opts.admin, opts);

  if (!opts.skipBrowser) {
    await runBrowserChecks(runner, opts);
  }

  console.log(`\n📊 Smoke Summary: ${runner.passed} passed, ${runner.failed} failed`);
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
