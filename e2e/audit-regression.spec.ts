import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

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

async function mockPublicSupabase(page: Page, overrideLanding?: unknown) {
  const payload = overrideLanding ?? MOCK_LANDING_CONTENT;
  await page.route(`${SUPABASE_LOCAL_ORIGIN}/**`, async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if (u.pathname.endsWith('/rpc/get_landing_content')) {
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
    await mockPublicSupabase(page);
    await page.goto(LANDING_URL, { waitUntil: 'networkidle' });
    await expect(page.getByText('Learners Joined')).toBeVisible();
    await expect(page.getByText('42')).toBeVisible();

    const hiddenStats = structuredClone(MOCK_LANDING_CONTENT);
    hiddenStats.sections.stats_config.show_students = false;
    hiddenStats.sections.stats_config.show_programs = false;
    hiddenStats.sections.stats_config.show_lessons = false;
    hiddenStats.sections.stats_config.show_hours = false;

    await page.unrouteAll();
    await mockPublicSupabase(page, hiddenStats);
    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.getByText('Learners Joined')).toHaveCount(0);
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
});
