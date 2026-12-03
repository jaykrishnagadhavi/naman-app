import { test, expect } from '@playwright/test';

const LANDING_URL = 'http://127.0.0.1:5175';
const WEB_URL = 'http://127.0.0.1:5173';
const ADMIN_URL = 'http://127.0.0.1:5174';

async function loginStudio(page: import('@playwright/test').Page, email = 'admin@abrainoconscious.com') {
  await page.goto(`${ADMIN_URL}/login`);
  await page.fill('input[placeholder="admin@abrainoconscious.com"]', email);
  await page.fill('input[placeholder="Your admin password"]', 'Password123!');
  await page.click('button[type="submit"]:has-text("Sign In to Studio")');
  await page.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 15000 });
}

test.describe('Step 13: Public Landing, Legal, SEO, and Admin Landing Editor', () => {
  test('1. Public landing renders live DB sections, 6 SVG story panels, hides sample testimonials & unconfigured videos', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('response', (res) => {
      if (res.status() >= 400) errors.push(`HTTP ${res.status()} ${res.url()}`);
    });

    await page.goto(`${LANDING_URL}/`, { waitUntil: 'networkidle' });

    // Hero & 4 pillars visible
    await expect(page.locator('h1')).toBeVisible();
    await expect(page.getByText('Emotional Resilience').first()).toBeVisible();
    await expect(page.getByText('Mental Clarity').first()).toBeVisible();
    await expect(page.getByText('Academic Mastery').first()).toBeVisible();
    await expect(page.getByText('Personal Momentum').first()).toBeVisible();

    // Cream paper storytelling band: 6 panels each with inline SVG illustration
    const storySection = page.locator('#story');
    await expect(storySection).toBeVisible();
    const svgs = storySection.locator('svg[role="img"]');
    expect(await svgs.count()).toBe(6);

    // No sample testimonials or fake YouTube placeholders
    await expect(page.locator('#testimonials')).toHaveCount(0);
    await expect(page.locator('#channel')).toHaveCount(0);
    const html = await page.content();
    expect(html).not.toContain('dQw4w9WgXcQ');
    expect(html).not.toContain('25,000+');
    expect(html.toLowerCase()).not.toMatch(/badge|streak|quiz/);

    // Paid cohort waitlist opens shared dialog and submits cleanly
    const notifyBtn = page.getByRole('button', { name: /Notify me when enrolment opens/i }).first();
    if (await notifyBtn.isVisible()) {
      await notifyBtn.click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.fill('#notify-email', 'landing.waitlist.qa@example.com');
      await page.click('button[type="submit"]:has-text("Notify Me")');
      await expect(page.getByText(/You are on the notification list/i)).toBeVisible({ timeout: 10000 });
      await page.click('button:has-text("Close")');
    }

    // Zero third-party analytics cookies
    const cookies = await page.context().cookies();
    expect(cookies.filter((c) => /_ga|_fbp|ph_/.test(c.name))).toHaveLength(0);

    expect(errors).toEqual([]);
  });

  test('2. Legal & Support routes (/privacy, /terms, /refund-policy, /support) render drafts & Tele-MANAS 14416', async ({
    page,
  }) => {
    for (const route of ['/privacy', '/terms', '/refund-policy']) {
      await page.goto(`${LANDING_URL}${route}`, { waitUntil: 'networkidle' });
      await expect(page.getByText(/DRAFT, to be reviewed by Naman and a lawyer/i)).toBeVisible();
      await expect(page.locator('h1')).toBeVisible();
    }

    await page.goto(`${LANDING_URL}/support`, { waitUntil: 'networkidle' });
    await expect(page.getByRole('heading', { name: /Need Support Right Now/i })).toBeVisible();
    await expect(page.getByText('14416').first()).toBeVisible();
    await expect(page.getByText(/Verify before launch/i).first()).toBeVisible();

    // Footer legal links work cleanly from home
    await page.goto(`${LANDING_URL}/`, { waitUntil: 'networkidle' });
    await page.locator('footer a[href="/privacy"]').click();
    await expect(page).toHaveURL(/\/privacy$/);
  });

  test('3. SEO endpoints (sitemap.xml, robots.txt) and meta tags exclude /preview', async ({ page, request }) => {
    const robotsRes = await request.get(`${LANDING_URL}/robots.txt`);
    expect(robotsRes.ok()).toBeTruthy();
    const robotsText = await robotsRes.text();
    expect(robotsText).toContain('Disallow: /preview');
    expect(robotsText).toContain('Sitemap:');

    const sitemapRes = await request.get(`${LANDING_URL}/sitemap.xml`);
    expect(sitemapRes.ok()).toBeTruthy();
    const sitemapXml = await sitemapRes.text();
    expect(sitemapXml).toContain('<loc>');
    expect(sitemapXml).toContain('/privacy');
    expect(sitemapXml).toContain('/support');
    expect(sitemapXml).not.toContain('/preview');

    await page.goto(`${LANDING_URL}/`);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', /^https:\/\/.+\/$/);
    await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', /.+/);
    await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(1);
  });

  test('4. ?program= survives redirect to student portal & unauthenticated /preview is blocked', async ({ page }) => {
    await page.goto(`${LANDING_URL}/preview`);
    await expect(page.getByText(/Preview Access Required/i)).toBeVisible({ timeout: 10000 });

    // ?program= survives login -> landing on program page on web app
    await page.goto(`${WEB_URL}/login?program=21-day-mindset-reset`);
    await expect(page.locator('text=21-day-mindset-reset')).toBeVisible();
  });

  test('5. Admin Landing Editor: save draft (hidden publicly) -> private preview -> publish -> revert', async ({
    browser,
  }) => {
    const adminCtx = await browser.newContext();
    const adminPage = await adminCtx.newPage();
    const publicCtx = await browser.newContext();
    const publicPage = await publicCtx.newPage();

    try {
      await loginStudio(adminPage);
      await adminPage.goto(`${ADMIN_URL}/landing-editor`, { waitUntil: 'networkidle' });
      await expect(adminPage.getByRole('heading', { name: 'Landing Page Editor' })).toBeVisible({ timeout: 15000 });

      // Locate original headline via explicit input id
      const headlineInput = adminPage.locator('#hero-headline-input');
      const originalHeadline = await headlineInput.inputValue();
      const testDraftHeadline = 'Master Calm Focus & Discipline — Step 13 Verified Draft';

      await headlineInput.fill(testDraftHeadline);
      await adminPage.click('button:has-text("Save Hero Draft")');
      await expect(adminPage.getByText(/Saved draft for/i)).toBeVisible({ timeout: 10000 });

      // Public visitor MUST NOT see unpublished draft
      await publicPage.goto(`${LANDING_URL}/`, { waitUntil: 'networkidle' });
      await expect(publicPage.locator('h1')).not.toContainText(testDraftHeadline);

      // Private preview using signed token MUST show unpublished draft
      const [previewPage] = await Promise.all([
        adminCtx.waitForEvent('page'),
        adminPage.click('button:has-text("Private Preview")'),
      ]);
      await previewPage.waitForLoadState('networkidle');
      await expect(previewPage.getByText('Private Draft Preview')).toBeVisible({ timeout: 15000 });
      await expect(previewPage.locator('h1')).toContainText(testDraftHeadline);
      await previewPage.close();

      // Publish live -> confirmation modal -> public sees new headline
      await adminPage.click('button:has-text("Publish Changes")');
      await expect(adminPage.getByRole('dialog')).toBeVisible();
      await adminPage.click('button:has-text("Confirm & Publish Live")');
      await expect(adminPage.getByText(/Published .* updated section/i)).toBeVisible({ timeout: 15000 });

      await publicPage.reload({ waitUntil: 'networkidle' });
      await expect(publicPage.locator('h1')).toContainText(testDraftHeadline);

      // Restore original headline cleanly
      await headlineInput.fill(originalHeadline);
      await adminPage.click('button:has-text("Save Hero Draft")');
      await expect(adminPage.getByText(/Saved draft for/i)).toBeVisible({ timeout: 10000 });
      await adminPage.click('button:has-text("Publish Changes")');
      await adminPage.click('button:has-text("Confirm & Publish Live")');
      await expect(adminPage.getByText(/Published .* updated section/i)).toBeVisible({ timeout: 15000 });
    } finally {
      await adminCtx.close();
      await publicCtx.close();
    }
  });

  test('6. Testimonials CRUD: published non-sample testimonial appears live then cleans up', async ({
    browser,
  }) => {
    const adminCtx = await browser.newContext();
    const adminPage = await adminCtx.newPage();
    const publicCtx = await browser.newContext();
    const publicPage = await publicCtx.newPage();
    const testStudentName = 'Step 13 QA Student';
    const testQuote = 'Structured reflection helped me stay calm before board exams.';

    try {
      await loginStudio(adminPage, 'admin@abrainoconscious.com');
      await adminPage.goto(`${ADMIN_URL}/landing-editor`, { waitUntil: 'networkidle' });
      await adminPage.click('button[role="tab"]:has-text("Testimonials"), button:has-text("Testimonials")');

      // Remove any stale QA entries from prior interrupted runs
      while ((await adminPage.getByRole('button', { name: `Delete testimonial ${testStudentName}` }).count()) > 0) {
        adminPage.once('dialog', (dialog) => dialog.accept());
        await adminPage.getByRole('button', { name: `Delete testimonial ${testStudentName}` }).first().click();
        await expect(adminPage.getByText('Testimonial deleted.')).toBeVisible({ timeout: 10000 });
      }

      await adminPage.click('button:has-text("Add Testimonial")');
      const modal = adminPage.getByRole('dialog');
      await expect(modal).toBeVisible();

      await modal.locator('input[type="text"]').nth(0).fill(testStudentName);
      await modal.locator('input[type="text"]').nth(1).fill('Jaipur');
      await modal.locator('textarea').fill(testQuote);
      // Published checked, Sample unchecked
      await modal.locator('label:has-text("Published") input[type="checkbox"]').first().check();
      await adminPage.click('button:has-text("Save Testimonial")');
      await expect(adminPage.getByText('Testimonial saved.')).toBeVisible({ timeout: 10000 });

      await publicPage.goto(`${LANDING_URL}/`, { waitUntil: 'networkidle' });
      await expect(publicPage.locator('#testimonials')).toBeVisible({ timeout: 10000 });
      await expect(publicPage.locator('#testimonials').getByText(testStudentName).first()).toBeVisible();

      // Clean up test testimonial
      adminPage.once('dialog', (dialog) => dialog.accept());
      await adminPage.getByRole('button', { name: `Delete testimonial ${testStudentName}` }).first().click();
      await expect(adminPage.getByText('Testimonial deleted.')).toBeVisible({ timeout: 10000 });

      await publicPage.reload({ waitUntil: 'networkidle' });
      await expect(publicPage.locator('#testimonials')).toHaveCount(0);
    } finally {
      while ((await adminPage.getByRole('button', { name: `Delete testimonial ${testStudentName}` }).count().catch(() => 0)) > 0) {
        adminPage.once('dialog', (dialog) => dialog.accept());
        await adminPage.getByRole('button', { name: `Delete testimonial ${testStudentName}` }).first().click().catch(() => {});
        await adminPage.waitForTimeout(500);
      }
      await adminCtx.close();
      await publicCtx.close();
    }
  });

  test('7. Staff can access Landing Editor drafts but Legal & Helplines remain Super Admin only', async ({
    page,
  }) => {
    await loginStudio(page, 'staff@abrainoconscious.com');
    await page.goto(`${ADMIN_URL}/landing-editor`, { waitUntil: 'networkidle' });
    await expect(page.getByRole('heading', { name: 'Landing Page Editor' })).toBeVisible({ timeout: 15000 });
    await page.click('button:has-text("Legal & Helplines")');
    await expect(page.getByText(/Super Admin only/i)).toBeVisible();
    await expect(page.getByRole('button', { name: /Save Legal & Helpline Settings/i })).toHaveCount(0);
  });
});
