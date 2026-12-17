import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile as execFileCb } from 'node:child_process';
import { promisify } from 'node:util';

const execFile = promisify(execFileCb);

const LANDING_URL = 'http://127.0.0.1:5175';
const WEB_URL = 'http://127.0.0.1:5173';
const ADMIN_URL = 'http://127.0.0.1:5174';
const SUPABASE_LOCAL_ORIGIN = 'http://127.0.0.1:54321';

const MOCK_LANDING_CONTENT = {
  sections: {
    hero: {
      eyebrow: 'Four Pillars of Personal Growth',
      headline: 'Master Your Mind, Emotions, Studies & Habits — Together.',
      subhead: 'Structured live challenges and courses by Naman across India.',
      primary_cta: 'Join Free Challenge',
      secondary_cta: 'Explore Pillars',
      default_program_slug: 'clarity-challenge',
    },
    stats_config: {
      show_students: true,
      show_programs: true,
      show_lessons: true,
      show_hours: true,
      labels: {
        students: 'Learners Joined',
        programs: 'Published Programs',
        lessons: 'Focused Lessons',
        hours: 'Hours of Guidance',
      },
    },
    story: { title: 'Why I Built ABrainoConscious', paragraphs: ['To replace confusion with calm structure.'] },
    empathy: { heading: "Let's talk about YOU.", items: [] },
    pillars: { heading: 'Four Growth Pillars', items: [] },
    process: { heading: 'How It Works', steps: [] },
    channel: { heading: 'Watch on YouTube', videos: [] },
    creator_bio: {
      name: 'Naman',
      headline: 'Practical clarity for real struggles.',
      bio: 'Educator and mentor.',
      credentials: ['Structured daily challenges'],
      youtube_url: 'https://youtube.com/@abrainoconscious',
    },
    footer: {
      tagline: 'Four Pillars of Personal Growth',
      disclaimer_title: 'Educational Scope Notice',
      disclaimer_body: 'Educational self-growth only — not clinical therapy.',
      copyright: '© ABrainoConscious',
    },
  },
  stats: { students: 42, programs: 3, lessons: 12, hours: 8 },
  site_settings: {
    brand_name: 'ABrainoConscious',
    support_email: 'support@abrainoconscious.com',
    channel_subscriber_count: 1500,
    maintenance_mode: false,
    support_helplines: [
      { name: 'Tele-MANAS', number: '14416 / 1800-891-4416', hours: '24x7', region: 'India', verified: true },
    ],
  },
  testimonials: [],
  faqs: [{ id: 'f1', question: 'Is this therapy?', answer: 'No, all programs are strictly educational.' }],
};

async function mockPublicSupabase(
  page: Page,
  overrideLanding?: unknown,
  options?: { failLandingRpc?: boolean }
) {
  const payload = overrideLanding ?? MOCK_LANDING_CONTENT;
  await page.route(`${SUPABASE_LOCAL_ORIGIN}/**`, async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if (u.pathname.endsWith('/rpc/get_landing_content')) {
      if (options?.failLandingRpc) {
        return route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'Simulated database outage', code: 'PGRST000' }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(payload),
      });
    }
    if (u.pathname.endsWith('/rpc/get_catalog')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items: [], total_count: 0 }),
      });
    }
    if (u.pathname.endsWith('/rpc/get_trending_programs')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([]),
      });
    }
    if (u.pathname.endsWith('/rpc/get_public_site_settings')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify((payload as typeof MOCK_LANDING_CONTENT).site_settings),
      });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
}

test.describe('Pre-Launch Security, Accessibility, Navbar & Stats Regression Suite', () => {
  test('1. Landing navbar adapts contrast over dark & cream paper bands + light mode', async ({ page }) => {
    await mockPublicSupabase(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(LANDING_URL, { waitUntil: 'networkidle' });

    const header = page.locator('header').first();
    const darkBg = await header.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(darkBg).not.toBe('rgba(0, 0, 0, 0)');

    const storyBand = page.locator('#story');
    if ((await storyBand.count()) > 0) {
      await storyBand.evaluate((el) => {
        const y = el.getBoundingClientRect().top + window.scrollY - 20;
        window.scrollTo({ top: Math.max(0, y), behavior: 'instant' as ScrollBehavior });
      });
      await page.waitForTimeout(250);
      const paperStyle = await page.evaluate(() => {
        const hdr = document.querySelector('header');
        const link = hdr?.querySelector('nav a');
        return {
          surface: hdr?.getAttribute('data-surface-tone') ?? '',
          bg: hdr ? getComputedStyle(hdr).backgroundColor : '',
          color: link ? getComputedStyle(link).color : '',
        };
      });
      expect(paperStyle.surface).toBe('paper');
      expect(paperStyle.bg).not.toBe('rgba(0, 0, 0, 0)');
      expect(paperStyle.color).toBe('rgb(20, 34, 37)');
    }

    const themeBtn = page.getByRole('button', { name: /Switch to light mode/i });
    await themeBtn.click();
    await expect(page.locator('html')).toHaveClass(/light/);
  });

  test('2. Admin-toggleable landing stats display when > 0 and hide when toggled false', async ({ page }) => {
    const externalSupabaseRequests: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes('.supabase.co')) {
        externalSupabaseRequests.push(req.url());
      }
    });

    await mockPublicSupabase(page);
    await page.goto(LANDING_URL, { waitUntil: 'networkidle' });

    const strip = page.getByTestId('landing-stats-strip');
    await expect(strip).toBeVisible();
    await expect(strip.getByText('Learners Joined')).toBeVisible();
    await expect(strip.getByText('42')).toBeVisible();
    await expect(strip.getByText('Published Programs')).toBeVisible();
    await expect(strip.getByText('Focused Lessons')).toBeVisible();
    await expect(strip.getByText('Hours of Guidance')).toBeVisible();

    // Zero-value stats remain hidden while enabled positive stats stay visible
    const partialZeros = structuredClone(MOCK_LANDING_CONTENT);
    partialZeros.stats = { students: 42, programs: 0, lessons: 12, hours: 0 };
    await page.unrouteAll();
    await mockPublicSupabase(page, partialZeros);
    await page.reload({ waitUntil: 'networkidle' });
    await expect(strip).toBeVisible();
    await expect(strip.getByText('Learners Joined')).toBeVisible();
    await expect(strip.getByText('Focused Lessons')).toBeVisible();
    await expect(strip.getByText('Published Programs')).toHaveCount(0);
    await expect(strip.getByText('Hours of Guidance')).toHaveCount(0);

    // Individual toggles and admin-edited labels reflect on reload without redeploying
    const toggledSubset = structuredClone(MOCK_LANDING_CONTENT);
    toggledSubset.sections.stats_config.show_students = false;
    toggledSubset.sections.stats_config.show_hours = false;
    toggledSubset.sections.stats_config.show_programs = true;
    toggledSubset.sections.stats_config.show_lessons = true;
    toggledSubset.sections.stats_config.labels.programs = 'Cohort Programs';
    await page.unrouteAll();
    await mockPublicSupabase(page, toggledSubset);
    await page.reload({ waitUntil: 'networkidle' });
    await expect(strip).toBeVisible();
    await expect(strip.getByText('Cohort Programs')).toBeVisible();
    await expect(strip.getByText('Focused Lessons')).toBeVisible();
    await expect(strip.getByText('Learners Joined')).toHaveCount(0);
    await expect(strip.getByText('Hours of Guidance')).toHaveCount(0);

    // Entire section disappears with zero leftover gap when all stats are disabled
    const hiddenStats = structuredClone(MOCK_LANDING_CONTENT);
    hiddenStats.sections.stats_config.show_students = false;
    hiddenStats.sections.stats_config.show_programs = false;
    hiddenStats.sections.stats_config.show_lessons = false;
    hiddenStats.sections.stats_config.show_hours = false;
    await page.unrouteAll();
    await mockPublicSupabase(page, hiddenStats);
    await page.reload({ waitUntil: 'networkidle' });
    await expect(strip).toHaveCount(0);
    await expect(page.getByText('Learners Joined')).toHaveCount(0);

    const heroBox = await page.locator('section').first().boundingBox();
    const pillarsBox = await page.locator('#pillars').boundingBox();
    expect(heroBox).not.toBeNull();
    expect(pillarsBox).not.toBeNull();
    if (heroBox && pillarsBox) {
      expect(Math.abs(pillarsBox.y - (heroBox.y + heroBox.height))).toBeLessThanOrEqual(2);
    }

    // Entire section disappears when all stats are zero even if enabled
    const allZeroStats = structuredClone(MOCK_LANDING_CONTENT);
    allZeroStats.stats = { students: 0, programs: 0, lessons: 0, hours: 0 };
    await page.unrouteAll();
    await mockPublicSupabase(page, allZeroStats);
    await page.reload({ waitUntil: 'networkidle' });
    await expect(strip).toHaveCount(0);

    // No fabricated fallback statistics appear if get_landing_content fails
    await page.unrouteAll();
    await mockPublicSupabase(page, MOCK_LANDING_CONTENT, { failLandingRpc: true });
    await page.reload({ waitUntil: 'networkidle' });
    await expect(strip).toHaveCount(0);
    await expect(page.getByText('Learners Joined')).toHaveCount(0);
    await expect(page.getByText('Active Learners')).toHaveCount(0);
    await expect(page.getByText('25,000+')).toHaveCount(0);
    await expect(page.getByText('150K+')).toHaveCount(0);

    expect(externalSupabaseRequests).toEqual([]);
  });

  test('3. Crisis helplines render split clickable tel: links without invalid concatenated numbers', async ({ page }) => {
    await mockPublicSupabase(page);
    await page.goto(`${LANDING_URL}/support`, { waitUntil: 'networkidle' });

    await expect(page.locator('a[href="tel:14416"]')).toBeVisible();
    await expect(page.locator('a[href="tel:18008914416"]')).toBeVisible();
    await expect(page.locator('a[href*="tel:144161800"]')).toHaveCount(0);
  });

  test('4. Mobile hamburger drawer closes cleanly on Escape and updates aria-expanded', async ({ page }) => {
    await mockPublicSupabase(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(LANDING_URL, { waitUntil: 'networkidle' });

    const menuBtn = page.getByRole('button', { name: /Open navigation menu|Close navigation menu/i });
    await menuBtn.click();
    await expect(page.locator('#landing-mobile-nav')).toBeVisible();
    await expect(menuBtn).toHaveAttribute('aria-expanded', 'true');

    await page.keyboard.press('Escape');
    await expect(page.locator('#landing-mobile-nav')).toHaveCount(0);
    await expect(menuBtn).toHaveAttribute('aria-expanded', 'false');
  });

  test('5. WCAG 2.2 AA axe-core scan passes on Landing, Support, Student Portal & Admin Login', async ({ page }) => {
    await mockPublicSupabase(page);
    const urls = [
      LANDING_URL,
      `${LANDING_URL}/privacy`,
      `${LANDING_URL}/support`,
      `${WEB_URL}/`,
      `${WEB_URL}/login`,
      `${ADMIN_URL}/login`,
    ];

    for (const url of urls) {
      await page.goto(url, { waitUntil: 'networkidle' });
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      const blocking = results.violations.filter(
        (v) => v.impact === 'critical' || v.impact === 'serious'
      );
      expect(blocking, `Blocking A11y violations at ${url}: ${JSON.stringify(blocking)}`).toEqual([]);
    }
  });

  test('6. Client 404 route and offline status indicator render cleanly', async ({ page, context }) => {
    await mockPublicSupabase(page);
    await page.goto(`${LANDING_URL}/does-not-exist-404`, { waitUntil: 'networkidle' });
    await expect(page.getByRole('heading', { name: /Page Not Found/i })).toBeVisible();

    await page.goto(LANDING_URL, { waitUntil: 'networkidle' });
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await expect(page.getByText(/You appear to be offline/i)).toBeVisible();
    await context.setOffline(false);
  });

  test('7. smoke-test-prod.mjs executes full browser canonical checks without --skip-browser', async () => {
    test.setTimeout(60000);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abraino-smoke-browser-e2e-'));
    const jsSha = 'deadbeef';
    const canonicalRobots = [
      'User-agent: *',
      'Allow: /',
      'Disallow: /preview',
      'Disallow: /design-system',
      '',
      'Sitemap: https://abrainoconscious.com/sitemap.xml',
      '',
    ].join('\n');
    const validSitemap = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      '  <url><loc>https://abrainoconscious.com/</loc></url>',
      '</urlset>',
    ].join('\n');
    const versionJson = {
      app: 'landing',
      commit: 'abc1234',
      fullCommit: 'abc1234deadbeef',
      entryScript: `assets/index-${jsSha}.js`,
      robotsSha256: crypto.createHash('sha256').update(canonicalRobots).digest('hex'),
      featureFlags: {
        emailAuthEnabled: true,
        paymentsEnabled: false,
        videoCoursesEnabled: false,
      },
    };
    const versionPath = path.join(tmpDir, 'version.json');
    fs.writeFileSync(versionPath, JSON.stringify(versionJson), 'utf8');

    let canonicalOverrideHost = 'abrainoconscious.com';
    const server = http.createServer((req, res) => {
      const reqPath = new URL(req.url || '/', 'http://127.0.0.1').pathname;
      if (reqPath === '/robots.txt') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(canonicalRobots);
        return;
      }
      if (reqPath === '/sitemap.xml') {
        res.writeHead(200, { 'Content-Type': 'application/xml' });
        res.end(validSitemap);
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
        res.end('console.log("landing ok");');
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

      const canonicalPath = reqPath === '/' ? '/' : reqPath;
      const headers: Record<string, string> = {
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'SAMEORIGIN',
        'content-security-policy': "default-src 'self'",
        'cross-origin-opener-policy': 'same-origin-allow-popups',
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
        ...(reqPath === '/preview' ? { 'X-Robots-Tag': 'noindex, nofollow' } : {}),
      };
      res.writeHead(200, headers);
      res.end(
        `<!DOCTYPE html><html><head><link rel="stylesheet" href="/assets/index-${jsSha}.css"><link rel="canonical" href="https://${canonicalOverrideHost}${canonicalPath}"></head><body><div id="root"><main><h1>Master Your Mind, Emotions, Studies &amp; Habits</h1><p>Structured educational live cohorts and focused courses across emotional, mental, academic, and personal growth.</p></main></div><script src="/assets/index-${jsSha}.js"></script></body></html>`
      );
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Unexpected server address');
      const baseUrl = `http://127.0.0.1:${address.port}`;

      const { stdout } = await execFile(
        process.execPath,
        [
          'scripts/smoke-test-prod.mjs',
          '--target',
          'landing',
          '--landing',
          baseUrl,
          '--hosting-mode',
          'production',
          '--allow-http',
          '--version-json',
          versionPath,
          '--expected-commit',
          'abc1234',
          '--expected-entry',
          `assets/index-${jsSha}.js`,
          '--expected-email-auth',
          'true',
          '--expected-payments',
          'false',
          '--expected-video-courses',
          'false',
        ],
        { encoding: 'utf8' }
      );
      expect(stdout).toContain('Landing / canonical URL valid (https://abrainoconscious.com/)');
      expect(stdout).toContain('Landing /support canonical URL valid (https://abrainoconscious.com/support)');
      expect(stdout).toContain('0 warnings, 0 failed');

      // Also verify production mode rejects a canonical tag pointing at staging domain during browser checks
      canonicalOverrideHost = 'winged-blue-lion-59.hostingersite.com';
      let badCanonicalFailed = false;
      try {
        await execFile(
          process.execPath,
          [
            'scripts/smoke-test-prod.mjs',
            '--target',
            'landing',
            '--landing',
            baseUrl,
            '--hosting-mode',
            'production',
            '--allow-http',
            '--version-json',
            versionPath,
          ],
          { encoding: 'utf8' }
        );
      } catch (err: unknown) {
        badCanonicalFailed = true;
        const e = err as { stderr?: string };
        expect(String(e.stderr || '')).toContain('must not target staging or www host');
      }
      expect(badCanonicalFailed).toBe(true);
    } finally {
      server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
