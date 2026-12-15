import { test, expect, type Page } from '@playwright/test';
import { execSync } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';

const LANDING_URL = `http://127.0.0.1:${process.env.PW_LANDING_PORT || 5175}`;
const WEB_URL = `http://127.0.0.1:${process.env.PW_WEB_PORT || 5173}`;
const ADMIN_URL = `http://127.0.0.1:${process.env.PW_ADMIN_PORT || 5174}`;

function getLocalSupabaseConfig(): { url: string; anonKey: string; serviceKey: string } {
  const raw = execSync('supabase status -o json', {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const parsed = JSON.parse(raw) as { API_URL?: string; ANON_KEY?: string; SERVICE_ROLE_KEY?: string };
  const url = parsed.API_URL || '';
  const hostname = new URL(url).hostname;
  if (hostname !== '127.0.0.1' && hostname !== 'localhost') {
    throw new Error(`Refusing non-local E2E fixture target: ${hostname}`);
  }
  return {
    url,
    anonKey: parsed.ANON_KEY || '',
    serviceKey: parsed.SERVICE_ROLE_KEY || '',
  };
}

async function loginStudent(page: Page, email: string, password: string, querySuffix = '') {
  await page.goto(`${WEB_URL}/login${querySuffix}`);
  await page.fill('input[type="email"]', email);
  await page.fill('input[type="password"]', password);
  await page.click('button[type="submit"]');
}

async function loginAdmin(page: Page) {
  await page.goto(`${ADMIN_URL}/login`);
  await page.fill('input[placeholder="admin@abrainoconscious.com"]', 'admin@abrainoconscious.com');
  await page.fill('input[placeholder="Your admin password"]', 'Password123!');
  await page.click('button[type="submit"]:has-text("Sign In to Studio")');
  await page.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 15000 });
}

test.describe('Step 14 Production Launch Readiness (Browser E2E)', () => {
  test.describe.configure({ mode: 'serial' });

  const uniqueTag = `${Date.now()}`;
  const challengeSlug = `step14-free-e2e-${uniqueTag}`;
  const challengeTitle = `Step 14 Free Focus Challenge ${uniqueTag}`;
  const studentEmail = `step14.e2e.${uniqueTag}@example.com`;
  const studentPassword = 'Password123!';

  let programId = '';
  let sessionId = '';
  let studentId = '';

  test.beforeAll(async () => {
    const { url, serviceKey } = getLocalSupabaseConfig();
    const admin = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: userRes, error: userErr } = await admin.auth.admin.createUser({
      email: studentEmail,
      password: studentPassword,
      email_confirm: true,
      user_metadata: { full_name: 'Step14 E2E Learner', role: 'student' },
    });
    if (userErr || !userRes.user) {
      throw new Error(`Failed creating E2E student: ${userErr?.message}`);
    }
    studentId = userRes.user.id;

    // Ensure profile has not completed onboarding yet
    await admin
      .from('profiles')
      .update({ onboarding_completed_at: null })
      .eq('id', studentId);

    const { data: progRow, error: progErr } = await admin
      .from('programs')
      .insert({
        type: 'challenge',
        category: 'mental',
        title: challengeTitle,
        slug: challengeSlug,
        short_description: 'Free 7-day focus and stillness challenge for launch readiness QA.',
        description: '<p>Daily structured focus sprint and live Q&amp;A session.</p>',
        thumbnail_url: '/img/naman-header-480.webp',
        thumbnail_alt: 'Free Challenge Thumbnail',
        poster_image_url: '/img/naman-header-480.webp',
        poster_image_alt: 'Free Challenge Poster',
        cover_image_url: '/img/naman-header-960.webp',
        cover_image_alt: 'Free Challenge Cover',
        price_paise: 0,
        status: 'published',
        max_seats: 25,
        starts_at: new Date(Date.now() - 3600_000).toISOString(),
        ends_at: new Date(Date.now() + 7 * 86400_000).toISOString(),
        enrollment_deadline: new Date(Date.now() + 2 * 86400_000).toISOString(),
        is_featured: false,
        sort_order: 99,
      })
      .select('id')
      .single();

    if (progErr || !progRow) {
      throw new Error(`Failed creating E2E challenge: ${progErr?.message}`);
    }
    programId = progRow.id;

    const { data: sessRow, error: sessErr } = await admin
      .from('program_sessions')
      .insert({
        program_id: programId,
        day_number: 1,
        title: 'Day 1: Focus Grounding Live',
        description: 'Live kick-off session with daily task.',
        scheduled_at: new Date().toISOString(),
        live_platform: 'zoom',
        status: 'live',
        task_title: 'Complete 20-minute distraction audit',
        task_body: 'Write down your top 3 attention leaks today.',
        resources: [],
      })
      .select('id')
      .single();

    if (sessErr || !sessRow) {
      throw new Error(`Failed creating E2E session: ${sessErr?.message}`);
    }
    sessionId = sessRow.id;

    await admin.from('session_links').insert({
      session_id: sessionId,
      meeting_url: 'https://zoom.us/j/9990001414',
      passcode: '141414',
      is_active: true,
    });
  });

  test.afterAll(async () => {
    try {
      const { url, serviceKey } = getLocalSupabaseConfig();
      const admin = createClient(url, serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      if (programId) {
        await admin.from('enrollments').delete().eq('program_id', programId);
        if (sessionId) {
          await admin.from('task_completions').delete().eq('session_id', sessionId);
          await admin.from('session_links').delete().eq('session_id', sessionId);
        }
        await admin.from('program_sessions').delete().eq('program_id', programId);
        await admin.from('programs').delete().eq('id', programId);
      }
      if (studentId) {
        await admin.from('notifications').delete().eq('user_id', studentId);
        await admin.auth.admin.deleteUser(studentId).catch(() => {});
      }
    } catch (err) {
      console.warn('Step 14 E2E cleanup warning:', err);
    }
  });

  test('1. Public Landing renders cleanly without console errors, waitlist works, and analytics cookies stay absent', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto(`${LANDING_URL}/`, { waitUntil: 'networkidle' });
    await expect(page.locator('h1')).toBeVisible();

    const html = await page.content();
    expect(html.toLowerCase()).not.toMatch(/\b(streak|streaks|quiz|quizzes)\b/);
    expect(html).not.toContain('localhost:8090');

    const notifyBtn = page.getByRole('button', { name: /Notify me when enrolment opens/i }).first();
    if (await notifyBtn.isVisible()) {
      await notifyBtn.click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.fill('#notify-email', `waitlist.${uniqueTag}@example.com`);
      await page.click('button[type="submit"]:has-text("Notify Me")');
      await expect(page.getByText(/You are on the notification list/i)).toBeVisible({ timeout: 10000 });
      await page.click('button:has-text("Close")');
    }

    await page.goto(`${LANDING_URL}/support`, { waitUntil: 'networkidle' });
    await expect(page.getByText('14416').first()).toBeVisible();

    const cookies = await page.context().cookies();
    expect(cookies.filter((c) => /_ga|_fbp|ph_/.test(c.name))).toHaveLength(0);
    expect(errors).toEqual([]);
  });

  test('2. Full Free Challenge Lifecycle: Onboarding -> enroll_free -> My Programs -> Task & Live Link -> Inbox -> Admin Revoke', async ({
    browser,
  }) => {
    test.setTimeout(90000);
    const studentCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const studentPage = await studentCtx.newPage();

    // Sign in and complete onboarding with preserved program intent
    await loginStudent(studentPage, studentEmail, studentPassword, `?program=${challengeSlug}`);
    await studentPage.waitForURL(/\/onboarding/, { timeout: 15000 });

    await studentPage.fill('input[placeholder="e.g. Priya Sharma"]', 'Step14 E2E Learner');
    await studentPage.fill('input[placeholder="+91 9876543210"]', '+91 9811111414');
    await studentPage.locator('button', { hasText: 'Mental Clarity' }).first().click();
    await studentPage.click('button[type="submit"]:has-text("Complete Setup & Enter Student Portal")');

    // Should redirect onto the challenge preview page
    await studentPage.waitForURL(new RegExp(`/programs/${challengeSlug}`), { timeout: 15000 });
    await expect(studentPage.getByRole('heading', { name: challengeTitle })).toBeVisible();

    // Proceed to free checkout and confirm enrollment
    await studentPage.locator('button', { hasText: /JOIN FOR FREE/i }).click();
    await studentPage.waitForURL(new RegExp(`/checkout/${challengeSlug}`), { timeout: 15000 });
    await expect(studentPage.getByText('FREE').first()).toBeVisible();
    await studentPage.check('#terms-check');
    await studentPage.locator('button', { hasText: /CONFIRM FREE ENROLLMENT/i }).click();

    await studentPage.waitForURL(/\/my-programs/, { timeout: 15000 });
    await expect(studentPage.getByText(challengeTitle).first()).toBeVisible({ timeout: 10000 });

    // Open enrolled challenge dashboard: toggle task + verify live session card
    await studentPage.goto(`${WEB_URL}/programs/${challengeSlug}`);
    await expect(studentPage.getByText('ACTIVE ENROLLMENT').first()).toBeVisible({ timeout: 15000 });

    const taskBtn = studentPage.locator('button', { hasText: /Mark Complete|Task Completed/ }).first();
    await expect(taskBtn).toBeVisible();
    await taskBtn.click();
    await expect(studentPage.locator('button', { hasText: /Task Completed|Completed/ }).first()).toBeVisible({
      timeout: 10000,
    });

    await expect(studentPage.locator('button', { hasText: /Join Live/i }).first()).toBeVisible();

    // Inbox notification received for free enrollment
    await studentPage.goto(`${WEB_URL}/inbox`);
    await expect(studentPage.getByText(challengeTitle).first()).toBeVisible({ timeout: 10000 });

    // Admin revokes enrollment from Studio
    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const adminPage = await adminCtx.newPage();
    await loginAdmin(adminPage);
    await adminPage.goto(`${ADMIN_URL}/students`);

    const searchInput = adminPage.locator('input[placeholder*="Search name, phone, or ID"]');
    await searchInput.fill('Step14 E2E Learner');
    await expect(adminPage.locator('tbody').getByText('Step14 E2E Learner').first()).toBeVisible({ timeout: 10000 });
    await adminPage.locator('tbody').getByText('Step14 E2E Learner').first().click();

    const detailDialog = adminPage.getByRole('dialog').last();
    await expect(detailDialog.getByText(challengeTitle).first()).toBeVisible({ timeout: 10000 });
    await detailDialog.locator('button:has-text("Revoke")').first().click();
    await adminPage.getByRole('button', { name: 'Confirm Revocation' }).click();
    await expect(detailDialog.getByText(/revoked/i).first()).toBeVisible({ timeout: 10000 });
    await adminCtx.close();

    // Student reloads challenge and sees revoked state cleanly (no live link access)
    await studentPage.goto(`${WEB_URL}/programs/${challengeSlug}`);
    await expect(studentPage.getByText(/ended or been revoked|expired/i).first()).toBeVisible({ timeout: 15000 });

    await studentCtx.close();
  });

  test('3. Launch Feature Switches pause /orders & /courses cleanly across Web and Admin UI', async ({
    browser,
  }) => {
    const webCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const webPage = await webCtx.newPage();
    await loginStudent(webPage, 'arjun.enrolled@example.com', 'Password123!');
    await webPage.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 15000 });

    await webPage.goto(`${WEB_URL}/orders`);
    await expect(webPage.getByRole('heading', { name: /Orders & Payments Opening Soon/i })).toBeVisible();

    await webPage.goto(`${WEB_URL}/courses/demo/watch/00000000-0000-0000-0000-000000000001`);
    await expect(webPage.getByRole('heading', { name: /Recorded Courses Opening Soon/i })).toBeVisible();
    await webCtx.close();

    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const adminPage = await adminCtx.newPage();
    await loginAdmin(adminPage);

    // Paused sidebar items remain hidden
    await expect(adminPage.locator('aside button:has-text("Courses")')).toHaveCount(0);
    await expect(adminPage.locator('aside button:has-text("Bundles")')).toHaveCount(0);
    await expect(adminPage.locator('aside button:has-text("Payments")')).toHaveCount(0);
    await expect(adminPage.locator('aside button:has-text("Coupons")')).toHaveCount(0);

    // Direct URLs show calm paused panel
    await adminPage.goto(`${ADMIN_URL}/payments`);
    await expect(adminPage.getByRole('heading', { name: /Orders & Payments Paused/i })).toBeVisible();

    await adminPage.goto(`${ADMIN_URL}/courses`);
    await expect(adminPage.getByRole('heading', { name: /Recorded Video Courses Paused/i })).toBeVisible();

    await adminPage.goto(`${ADMIN_URL}/settings`);
    await expect(adminPage.getByRole('button', { name: /Video Server & Storage/i })).toHaveCount(0);
    await expect(adminPage.getByRole('button', { name: /Playback Protection/i })).toHaveCount(0);
    await adminCtx.close();
  });
});
