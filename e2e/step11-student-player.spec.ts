import type { Database } from '../packages/shared/src/database.types';
import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const WEB_URL = process.env.E2E_WEB_URL || 'http://127.0.0.1:5173';
const ADMIN_URL = process.env.E2E_ADMIN_URL || 'http://127.0.0.1:5174';
const VIDEO_URL = process.env.E2E_VIDEO_URL || 'http://localhost:8090';
const QA_DIR = path.resolve('docs/qa-step11');

const COURSE_SLUG = 'deep-work-architecture';
const COURSE_ID = 'c3333333-3333-3333-3333-333333333333';
const ARJUN_ID = '33333333-3333-3333-3333-333333333333';
const ARJUN_EMAIL = 'arjun.enrolled@example.com';
const PRIYA_EMAIL = 'priya.new@example.com';
const ADMIN_EMAIL = 'admin@abrainoconscious.com';
const PASSWORD = 'Password123!';

const LESSON_1_PREVIEW = 'fee11111-1111-1111-1111-111111111111';
const LESSON_2_PREVIEW = 'fee22222-2222-2222-2222-222222222222';
const LESSON_3_PAID = 'fee33333-3333-3333-3333-333333333333';
const LESSON_5_DRIP = 'fee55555-5555-5555-5555-555555555555';
const VIDEO_1 = 'f1111111-1111-1111-1111-111111111111';

function parseEnvFile(filePath: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!fs.existsSync(filePath)) return out;
  for (const raw of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
  }
  return out;
}

function loadE2EConfig() {
  // This spec changes seeded enrolments and protection settings. Always use the local stack.
  const status = JSON.parse(execSync('supabase status -o json', {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
  }));
  const supabaseUrl = status.API_URL;
  if (!['localhost', '127.0.0.1'].includes(new URL(supabaseUrl).hostname)) {
    throw new Error('Step 11 tests require the local Supabase stack.');
  }
  const supabaseAnonKey = status.ANON_KEY;
  const serviceRoleKey = status.SERVICE_ROLE_KEY;
  const fnEnv = parseEnvFile(path.resolve('supabase/functions/.env'));
  return {
    supabaseUrl,
    supabaseAnonKey,
    serviceRoleKey,
    videoTokenSecret: fnEnv.VIDEO_TOKEN_SECRET || '',
  };
}

const cfg = loadE2EConfig();
let adminSupabase: SupabaseClient<Database>;

function signHmacToken(payload: Record<string, unknown>, secret: string): string {
  const encHeader = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const encPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(`${encHeader}.${encPayload}`).digest('base64url');
  return `${encHeader}.${encPayload}.${sig}`;
}

async function resetStudentVideoState(userId = ARJUN_ID) {
  await adminSupabase.from('video_sessions').delete().eq('user_id', userId);
  await adminSupabase.from('user_devices').delete().eq('user_id', userId);
  await adminSupabase.from('piracy_flags').delete().eq('user_id', userId);
  await adminSupabase
    .from('lesson_progress')
    .delete()
    .eq('user_id', userId)
    .in('lesson_id', [LESSON_1_PREVIEW, LESSON_2_PREVIEW, LESSON_3_PAID]);
  await adminSupabase
    .from('audit_log')
    .delete()
    .eq('actor_id', userId)
    .eq('action', 'device.self_remove');
  await adminSupabase.from('profiles').update({ is_blocked: false, blocked_reason: null }).eq('id', userId);
  await adminSupabase
    .from('enrollments')
    .update({ status: 'active', access_until: null })
    .eq('user_id', userId)
    .eq('program_id', COURSE_ID);
  await adminSupabase
    .from('site_settings')
    .update({
      watermark_enabled: true,
      watermark_opacity: 0.35,
      watermark_interval_seconds: 5,
      max_devices: 2,
      max_concurrent_streams: 1,
    })
    .not('id', 'is', null);
}

async function loginStudent(page: Page, email = ARJUN_EMAIL) {
  await page.goto(`${WEB_URL}/login`);
  await page.fill('input[placeholder="you@domain.com"]', email);
  await page.fill('input[placeholder="Your account password"]', PASSWORD);
  await page.click('button[type="submit"]:has-text("Sign In")');
  await page.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 15000 });
}

async function loginAdmin(page: Page) {
  await page.goto(`${ADMIN_URL}/login`);
  await page.fill('input[placeholder="admin@abrainoconscious.com"]', ADMIN_EMAIL);
  await page.fill('input[placeholder="Your admin password"]', PASSWORD);
  await page.click('button[type="submit"]:has-text("Sign In to Studio")');
  await page.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 15000 });
}

async function createDeviceContext(browser: Browser, label: string, width = 1440, height = 900): Promise<BrowserContext> {
  const ctx = await browser.newContext({ viewport: { width, height } });
  // Ensure distinct stable device fingerprint per Playwright browser context
  const uniqueHash = `e2e-dev-${label}-${crypto.randomUUID().slice(0, 8)}`;
  await ctx.addInitScript(({ h }) => {
    window.localStorage.setItem('abraino_device_hash', h);
  }, { h: uniqueHash });
  return ctx;
}

async function assertNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => {
    return document.documentElement.scrollWidth > window.innerWidth + 2;
  });
  expect(overflow).toBe(false);
}

test.describe('Step 11 (Lean): Protected Student Video Player & Anti-Piracy E2E', () => {
  test.describe.configure({ mode: 'default', timeout: 120000 });

  test.beforeAll(async () => {
    fs.mkdirSync(QA_DIR, { recursive: true });
    if (!cfg.serviceRoleKey) {
      throw new Error('SUPABASE_SERVICE_ROLE_KEY is required for E2E Step 11 setup/cleanup.');
    }
    adminSupabase = createClient<Database>(cfg.supabaseUrl, cfg.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    await resetStudentVideoState(ARJUN_ID);
  });

  test('1. Video service access matrix (Origin check, token enforcement, preview rejected on /student, /originals 404, Redis anti-scraping 429 + piracy_flags)', async () => {
    await resetStudentVideoState(ARJUN_ID);

    // Log in Arjun directly via auth endpoint to obtain student JWT
    const userClient = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: signInData, error: signInErr } = await userClient.auth.signInWithPassword({
      email: ARJUN_EMAIL,
      password: PASSWORD,
    });
    expect(signInErr).toBeNull();
    const jwt = signInData.session!.access_token;

    // Mint live playback session via get-playback
    const gpRes = await fetch(`${cfg.supabaseUrl}/functions/v1/get-playback`, {
      method: 'POST',
      headers: {
        apikey: cfg.supabaseAnonKey,
        Authorization: `Bearer ${jwt}`,
        'Content-Type': 'application/json',
        Origin: WEB_URL,
      },
      body: JSON.stringify({
        lesson_id: LESSON_1_PREVIEW,
        device_hash: 'e2e-matrix-device-001',
        device_label: 'Matrix Test Agent',
      }),
    });
    expect(gpRes.status).toBe(200);
    const gpJson = await gpRes.json();
    expect(gpJson.token).toBeTruthy();
    expect(gpJson.session_id).toBeTruthy();
    const studentToken: string = gpJson.token;

    // 1a. Disallowed Origin -> 403
    const evilOriginRes = await fetch(`${VIDEO_URL}/student/master/${VIDEO_1}.m3u8`, {
      headers: {
        Authorization: `Bearer ${studentToken}`,
        Origin: 'https://evil-scraper.example.com',
      },
    });
    expect(evilOriginRes.status).toBe(403);

    // 1b. Missing token on master & key -> 401
    const noTokMaster = await fetch(`${VIDEO_URL}/student/master/${VIDEO_1}.m3u8`, {
      headers: { Origin: WEB_URL },
    });
    expect(noTokMaster.status).toBe(401);
    const noTokKey = await fetch(`${VIDEO_URL}/student/key/${VIDEO_1}`, {
      headers: { Origin: WEB_URL },
    });
    expect(noTokKey.status).toBe(401);

    // 1c. Admin preview token rejected on student endpoints -> 403
    if (cfg.videoTokenSecret) {
      const previewTok = signHmacToken(
        {
          role: 'admin',
          user_id: '11111111-1111-1111-1111-111111111111',
          video_id: VIDEO_1,
          expires_at: Math.floor(Date.now() / 1000) + 300,
        },
        cfg.videoTokenSecret
      );
      const previewOnStudent = await fetch(`${VIDEO_URL}/student/key/${VIDEO_1}`, {
        headers: { Authorization: `Bearer ${previewTok}`, Origin: WEB_URL },
      });
      expect(previewOnStudent.status).toBe(403);
    }

    // 1d. /originals/* -> 404 (never exposed)
    const origRes = await fetch(`${VIDEO_URL}/originals/${VIDEO_1}.mp4`);
    expect(origRes.status).toBe(404);

    // 1e. Master, Rendition, Key, Segment, Subtitle with valid student token + Origin -> 200 & proper Cache-Control
    const masterRes = await fetch(`${VIDEO_URL}/student/master/${VIDEO_1}.m3u8`, {
      headers: { Authorization: `Bearer ${studentToken}`, Origin: WEB_URL },
    });
    expect(masterRes.status).toBe(200);
    expect(masterRes.headers.get('cache-control')).toContain('no-store');
    const masterText = await masterRes.text();
    expect(masterText).toContain(`/student/rendition/${VIDEO_1}/360p.m3u8`);

    const renRes = await fetch(`${VIDEO_URL}/student/rendition/${VIDEO_1}/360p.m3u8`, {
      headers: { Authorization: `Bearer ${studentToken}`, Origin: WEB_URL },
    });
    expect(renRes.status).toBe(200);
    const renText = await renRes.text();
    expect(renText).toContain(`/student/key/${VIDEO_1}`);
    expect(renText).toContain(`/student/segment/${VIDEO_1}/`);

    const keyRes = await fetch(`${VIDEO_URL}/student/key/${VIDEO_1}`, {
      headers: { Authorization: `Bearer ${studentToken}`, Origin: WEB_URL },
    });
    expect(keyRes.status).toBe(200);
    expect(keyRes.headers.get('cache-control')).toContain('no-store');
    expect((await keyRes.arrayBuffer()).byteLength).toBe(16);

    const firstSegMatch = renText.match(/\/student\/segment\/[^/\s]+\/([a-zA-Z0-9_-]+\.ts)/);
    expect(firstSegMatch).toBeTruthy();
    const segRes = await fetch(`${VIDEO_URL}/student/segment/${VIDEO_1}/${firstSegMatch![1]}`, {
      headers: { Authorization: `Bearer ${studentToken}`, Origin: WEB_URL },
    });
    expect(segRes.status).toBe(200);
    expect(segRes.headers.get('cache-control')).toContain('private');

    const subRes = await fetch(`${VIDEO_URL}/student/subtitles/${VIDEO_1}/en.vtt`, {
      headers: { Authorization: `Bearer ${studentToken}`, Origin: WEB_URL },
    });
    expect(subRes.status).toBe(200);
    expect(await subRes.text()).toContain('WEBVTT');

    // 1f. Scraping burst (>60s ahead of position 0 -> 3 hits on far-ahead segment -> 429 + piracy_flags row)
    let got429 = false;
    for (const segNum of ['025', '026', '027', '028']) {
      const scrapeRes = await fetch(`${VIDEO_URL}/student/segment/${VIDEO_1}/segment_360p_${segNum}.ts`, {
        headers: { Authorization: `Bearer ${studentToken}`, Origin: WEB_URL },
      });
      if (scrapeRes.status === 429) {
        got429 = true;
        break;
      }
    }
    expect(got429).toBe(true);

    // Wait briefly for batched piracy_flags write
    await new Promise((r) => setTimeout(r, 800));
    const { data: scrapeFlags } = await adminSupabase
      .from('piracy_flags')
      .select('id, type, severity')
      .eq('user_id', ARJUN_ID)
      .eq('type', 'scraping');
    expect((scrapeFlags || []).length).toBeGreaterThan(0);

    await fetch(`${cfg.supabaseUrl}/functions/v1/end-playback`, {
      method: 'POST',
      headers: {
        apikey: cfg.supabaseAnonKey,
        Authorization: `Bearer ${jwt}`,
        'Content-Type': 'application/json',
        Origin: WEB_URL,
      },
      body: JSON.stringify({ session_id: gpJson.session_id, position_seconds: 2, reason: 'test_end' }),
    });
  });

  test('2. Student Course Player plays HLS video, moves watermark, toggles controls/captions, updates Continue Watching & captures 1440px/390px Dark+Light QA', async ({ browser }) => {
    await resetStudentVideoState(ARJUN_ID);
    const ctx = await createDeviceContext(browser, 'student-primary', 1440, 900);
    const page = await ctx.newPage();

    await loginStudent(page, ARJUN_EMAIL);

    // Program course page first -> capture desktop & mobile dark
    await page.goto(`${WEB_URL}/programs/${COURSE_SLUG}`);
    await expect(page.getByText('Mastering Academic Pressure & Deep Work Architecture').first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('Locked').first()).toBeVisible();
    await expect(page.getByText(/Unlocks in \d+ day/).first()).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await page.screenshot({ path: path.join(QA_DIR, 'student-program-course-desktop-1440-dark.png'), fullPage: false });
    await page.setViewportSize({ width: 390, height: 844 });
    await assertNoHorizontalOverflow(page);
    await page.screenshot({ path: path.join(QA_DIR, 'student-program-course-mobile-390-dark.png'), fullPage: false });
    await page.setViewportSize({ width: 1440, height: 900 });

    // Click Start Lesson / Continue Lesson CTA to launch watch page
    await page.locator('button:has-text("Start Lesson"), button:has-text("Continue Lesson")').first().click();
    await page.waitForURL(new RegExp(`/courses/${COURSE_SLUG}/watch/${LESSON_1_PREVIEW}`), { timeout: 15000 });

    // Wait for HLS stream + watermark
    const watermark = page.getByTestId('player-watermark');
    await expect(watermark).toBeVisible({ timeout: 15000 });
    await expect(watermark).toContainText('Arjun Mehta');
    await expect(watermark).toContainText('ar***@example.com');
    await expect(watermark).toContainText('WM-');

    const box1 = await watermark.boundingBox();
    expect(box1).toBeTruthy();

    // Ensure <video> loads and advances time (trigger Play cleanly if unmuted autoplay was paused by browser policy)
    const playBtn = page.locator('button[aria-label="Play"]');
    if (await playBtn.isVisible().catch(() => false)) {
      await playBtn.click().catch(() => {});
    }
    await page.waitForFunction(() => {
      const v = document.querySelector('video') as HTMLVideoElement | null;
      return Boolean(v && v.readyState >= 2 && v.currentTime > 0.5);
    }, undefined, { timeout: 25000 });

    await page.waitForTimeout(6000);
    const box2 = await watermark.boundingBox();
    expect(box2).toBeTruthy();
    const moved = Math.abs((box2?.x || 0) - (box1?.x || 0)) > 1 || Math.abs((box2?.y || 0) - (box1?.y || 0)) > 1;
    expect(moved).toBe(true);

    // Exercise player controls: Captions, Settings (1.5x), Volume mute
    const captionsBtn = page.locator('button[aria-label="Toggle captions"]');
    await expect(captionsBtn).toBeVisible();
    await captionsBtn.click();

    await page.locator('button[aria-label="Player settings"]').click();
    await page.locator('button:has-text("1.5x")').click();

    await page.locator('button[aria-label="Mute"], button[aria-label="Unmute"]').click();

    // Capture 1440px Dark Watch Page
    await assertNoHorizontalOverflow(page);
    await page.screenshot({ path: path.join(QA_DIR, 'student-course-watch-desktop-1440-dark.png'), fullPage: false });

    // Switch to Light mode at 1440px and capture
    await page.locator('button[aria-label="Toggle theme"]').first().click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(QA_DIR, 'student-course-watch-desktop-1440-light.png'), fullPage: false });

    // Shrink to 390px Light -> capture, toggle back to Dark -> capture + open mobile curriculum drawer
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    await assertNoHorizontalOverflow(page);
    await page.screenshot({ path: path.join(QA_DIR, 'student-course-watch-mobile-390-light.png'), fullPage: false });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('button[aria-label="Toggle theme"]').first().click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    await assertNoHorizontalOverflow(page);
    await page.screenshot({ path: path.join(QA_DIR, 'student-course-watch-mobile-390-dark.png'), fullPage: false });

    // Open mobile curriculum drawer
    const openCurBtn = page.locator('button:has-text("Curriculum")').first();
    if (await openCurBtn.isVisible()) {
      await openCurBtn.click();
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(QA_DIR, 'student-curriculum-drawer-mobile-390.png'), fullPage: false });
      const closeDrawerBtn = page.locator('[role="dialog"] button:has-text("Close"), button[aria-label="Close"]').first();
      if (await closeDrawerBtn.isVisible()) await closeDrawerBtn.click();
    }

    // Verify /my-programs & Home Continue Watching cards
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${WEB_URL}/my-programs`);
    await expect(page.getByText('Mastering Academic Pressure & Deep Work Architecture').first()).toBeVisible({ timeout: 15000 });
    await page.screenshot({ path: path.join(QA_DIR, 'student-my-programs-desktop-1440.png'), fullPage: false });

    await page.goto(`${WEB_URL}/`);
    await expect(page.getByText('Continue Watching').first()).toBeVisible({ timeout: 15000 });

    await ctx.close();
  });

  test('3. Two-context concurrent stream enforcement: Browser B stops Browser A at heartbeat with friendly prompt', async ({ browser }) => {
    test.setTimeout(120000);
    await resetStudentVideoState(ARJUN_ID);

    const ctxA = await createDeviceContext(browser, 'takeover-A');
    const ctxB = await createDeviceContext(browser, 'takeover-B');
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    await loginStudent(pageA, ARJUN_EMAIL);
    await pageA.goto(`${WEB_URL}/courses/${COURSE_SLUG}/watch/${LESSON_1_PREVIEW}`);
    await expect(pageA.getByTestId('player-watermark')).toBeVisible({ timeout: 15000 });
    // Keep this short seed clip on the same lesson for the full heartbeat.
    await pageA.locator('video').evaluate(v => { v.muted = true; v.loop = true; return v.play(); });
    await pageA.waitForFunction(() => (document.querySelector('video')?.currentTime ?? 0) > 0.2);
    await pageA.locator('video').evaluate(v => v.pause());

    // Browser B signs in and starts watching the course -> takes over single allowed stream
    await loginStudent(pageB, ARJUN_EMAIL);
    await pageB.goto(`${WEB_URL}/courses/${COURSE_SLUG}/watch/${LESSON_1_PREVIEW}`);
    await expect(pageB.getByTestId('player-watermark')).toBeVisible({ timeout: 15000 });
    // Keep this short seed clip on the same lesson for the full heartbeat.
    await pageB.locator('video').evaluate(v => { v.muted = true; v.loop = true; return v.play(); });
    await pageB.waitForFunction(() => (document.querySelector('video')?.currentTime ?? 0) > 0.2);
    await pageB.locator('video').evaluate(v => v.pause());

    // Wait for Browser A's real 60s heartbeat interval to detect ended_by_new_stream
    await expect(
      pageA.getByText('You started this course on another device. Press Play here to continue.')
    ).toBeVisible({ timeout: 75000 });
    await expect(pageA.getByText('Playback Started Elsewhere')).toBeVisible();

    await ctxA.close();
    await ctxB.close();
  });

  test('4. Device cap (max 2 devices), Profile #devices management & 7-day 2-removal quota', async ({ browser }) => {
    await resetStudentVideoState(ARJUN_ID);

    // Register 2 distinct devices (A & B)
    const ctxA = await createDeviceContext(browser, 'cap-1');
    const pageA = await ctxA.newPage();
    await loginStudent(pageA, ARJUN_EMAIL);
    await pageA.goto(`${WEB_URL}/courses/${COURSE_SLUG}/watch/${LESSON_1_PREVIEW}`);
    await expect(pageA.getByTestId('player-watermark')).toBeVisible({ timeout: 15000 });
    await ctxA.close();

    const ctxB = await createDeviceContext(browser, 'cap-2');
    const pageB = await ctxB.newPage();
    await loginStudent(pageB, ARJUN_EMAIL);
    await pageB.goto(`${WEB_URL}/courses/${COURSE_SLUG}/watch/${LESSON_1_PREVIEW}`);
    await expect(pageB.getByTestId('player-watermark')).toBeVisible({ timeout: 15000 });
    await ctxB.close();

    // 3rd device (Browser C) hits 2-device limit
    const ctxC = await createDeviceContext(browser, 'cap-3', 1440, 900);
    const pageC = await ctxC.newPage();
    await loginStudent(pageC, ARJUN_EMAIL);
    await pageC.goto(`${WEB_URL}/courses/${COURSE_SLUG}/watch/${LESSON_1_PREVIEW}`);

    await expect(pageC.getByText('Device Limit Reached').first()).toBeVisible({ timeout: 15000 });
    await expect(pageC.getByText(/already used on 2 devices/i).first()).toBeVisible();
    await pageC.getByRole('button', { name: /Manage Devices in Profile/i }).click();

    await pageC.waitForURL(/\/profile/, { timeout: 15000 });
    await expect(pageC.getByText('2 / 2 Devices Registered').first()).toBeVisible({ timeout: 15000 });
    await pageC.screenshot({ path: path.join(QA_DIR, 'student-profile-devices-desktop-1440.png'), fullPage: false });

    await pageC.setViewportSize({ width: 390, height: 844 });
    await assertNoHorizontalOverflow(pageC);
    await pageC.screenshot({ path: path.join(QA_DIR, 'student-profile-devices-mobile-390.png'), fullPage: false });
    await pageC.setViewportSize({ width: 1440, height: 900 });

    // Removal #1: click Remove Device -> confirmation modal -> confirm
    await pageC.getByRole('button', { name: 'Remove Device' }).first().click();
    await expect(pageC.getByText('Remove Device?')).toBeVisible();
    await pageC.getByRole('dialog').getByRole('button', { name: 'Remove Device' }).click();
    await expect(pageC.getByText('1 / 2 Devices Registered').first()).toBeVisible({ timeout: 10000 });

    // Now Device 3 succeeds!
    await pageC.goto(`${WEB_URL}/courses/${COURSE_SLUG}/watch/${LESSON_1_PREVIEW}`);
    await expect(pageC.getByTestId('player-watermark')).toBeVisible({ timeout: 15000 });

    // Removal #2 on Profile -> hits 2 removals used (0 remaining) -> 3rd removal within 7 days blocked
    await pageC.goto(`${WEB_URL}/profile#devices`);
    await expect(pageC.getByText('2 / 2 Devices Registered').first()).toBeVisible({ timeout: 15000 });
    await pageC.getByRole('button', { name: 'Remove Device' }).first().click();
    await pageC.getByRole('dialog').getByRole('button', { name: 'Remove Device' }).click();
    await expect(pageC.getByText('1 / 2 Devices Registered').first()).toBeVisible({ timeout: 10000 });
    await expect(pageC.getByText(/0 removals remaining this week/i).first()).toBeVisible();

    // Attempt 3rd removal in 7 days -> must fail cleanly
    await pageC.getByRole('button', { name: 'Remove Device' }).first().click();
    await pageC.getByRole('dialog').getByRole('button', { name: 'Remove Device' }).click();
    await expect(pageC.getByText(/only remove 2 devices every 7 days/i).first()).toBeVisible({ timeout: 10000 });

    await ctxC.close();
  });

  test('5. Watermark DOM tampering pauses player and creates watermark_tampering flag', async ({ browser }) => {
    await resetStudentVideoState(ARJUN_ID);
    const ctx = await createDeviceContext(browser, 'tamper-1');
    const page = await ctx.newPage();

    await loginStudent(page, ARJUN_EMAIL);
    await page.goto(`${WEB_URL}/courses/${COURSE_SLUG}/watch/${LESSON_1_PREVIEW}`);
    const wm = page.getByTestId('player-watermark');
    await expect(wm).toBeVisible({ timeout: 15000 });

    // Hide watermark via DOM style tamper
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="player-watermark"]') as HTMLElement | null;
      if (el) el.style.display = 'none';
    });

    await expect(page.getByText('Playback paused. Please keep the watermark visible.')).toBeVisible({ timeout: 10000 });

    await expect.poll(async () => {
      const { count, error } = await adminSupabase.from('piracy_flags').select('id', { count: 'exact', head: true })
        .eq('user_id', ARJUN_ID).eq('type', 'watermark_tampering');
      if (error) throw error;
      return count || 0;
    }, { timeout: 10000 }).toBeGreaterThan(0);

    await ctx.close();
  });

  test('6. Drip lock, guest free preview prompt, non-enrolled paid refusal, and blocked account refusal', async ({ browser }) => {
    await resetStudentVideoState(ARJUN_ID);
    const { data: previewStudent } = await adminSupabase.from('profiles').select('id').eq('email', PRIYA_EMAIL).single();
    if (previewStudent) await adminSupabase.from('user_devices').delete().eq('user_id', previewStudent.id);

    // 6a. Guest visiting Watch -> free preview signup/signin prompt; ProgramPage free preview dialog
    const guestCtx = await createDeviceContext(browser, 'guest');
    const guestPage = await guestCtx.newPage();
    await guestPage.goto(`${WEB_URL}/courses/${COURSE_SLUG}/watch/${LESSON_1_PREVIEW}`);
    await expect(guestPage.getByText('Create Free Account')).toBeVisible({ timeout: 15000 });
    await expect(guestPage.getByText(/Free preview lessons are available/i)).toBeVisible();

    await guestPage.goto(`${WEB_URL}/programs/${COURSE_SLUG}`);
    await guestPage.getByText('02. The Friction Index: Why Starting Is 80% of the Battle').first().click();
    await expect(guestPage.getByText('Sign In to Watch Free Preview')).toBeVisible({ timeout: 10000 });
    await guestCtx.close();

    // 6b. Logged-in non-enrolled Priya -> Lesson 1 free preview plays, Lesson 3 paid refused
    const priyaCtx = await createDeviceContext(browser, 'priya-free');
    const priyaPage = await priyaCtx.newPage();
    await loginStudent(priyaPage, PRIYA_EMAIL);

    await priyaPage.goto(`${WEB_URL}/courses/${COURSE_SLUG}/watch/${LESSON_2_PREVIEW}`);
    await expect(priyaPage.getByTestId('player-watermark')).toBeVisible({ timeout: 15000 });

    await priyaPage.goto(`${WEB_URL}/courses/${COURSE_SLUG}/watch/${LESSON_3_PAID}`);
    await expect(priyaPage.getByText('Course Enrolment Required').first()).toBeVisible({ timeout: 15000 });
    await priyaCtx.close();

    // 6c. Drip-locked Lesson 5 -> Arjun gets Lesson Not Released Yet
    const arjunCtx = await createDeviceContext(browser, 'arjun-drip');
    const arjunPage = await arjunCtx.newPage();
    await loginStudent(arjunPage, ARJUN_EMAIL);
    await arjunPage.goto(`${WEB_URL}/courses/${COURSE_SLUG}/watch/${LESSON_5_DRIP}`);
    await expect(arjunPage.getByText('Lesson Not Released Yet').first()).toBeVisible({ timeout: 15000 });
    await expect(arjunPage.getByText(/Unlocks on/i).first()).toBeVisible();

    // 6d. Blocked student refused
    await adminSupabase.from('profiles').update({ is_blocked: true, blocked_reason: 'Test moderation lock' }).eq('id', ARJUN_ID);
    await arjunPage.goto(`${WEB_URL}/courses/${COURSE_SLUG}/watch/${LESSON_1_PREVIEW}`);
    await expect(arjunPage.getByText(/Account Temporarily Suspended|Account Temporarily Paused|Account Restricted/i).first()).toBeVisible({ timeout: 15000 });
    await adminSupabase.from('profiles').update({ is_blocked: false, blocked_reason: null }).eq('id', ARJUN_ID);

    await arjunCtx.close();
  });

  test('7. Admin Settings > Playback Protection & Students > Devices drawer (no out-of-scope /piracy UI) + 1440px/390px Dark+Light QA', async ({ browser }) => {
    await resetStudentVideoState(ARJUN_ID);

    // Seed a recent piracy_flag so the read-only Recent Playback Flags table is populated nicely
    await adminSupabase.from('piracy_flags').insert({
      user_id: ARJUN_ID,
      video_id: VIDEO_1,
      type: 'watermark_tampering',
      severity: 'high',
      reason: 'E2E QA sample tamper event',
      evidence: { source: 'e2e_qa' },
      status: 'open',
    });

    // Keep an active student stream running in Context A
    const studentCtx = await createDeviceContext(browser, 'admin-qa-student');
    const studentPage = await studentCtx.newPage();
    await loginStudent(studentPage, ARJUN_EMAIL);
    await studentPage.goto(`${WEB_URL}/courses/${COURSE_SLUG}/watch/${LESSON_1_PREVIEW}`);
    await expect(studentPage.getByTestId('player-watermark')).toBeVisible({ timeout: 15000 });

    // Open Admin Browser Context
    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const adminPage = await adminCtx.newPage();
    await loginAdmin(adminPage);

    // Verify Anti-Piracy (/piracy) link does NOT exist in Admin sidebar
    await expect(adminPage.locator('a[href="/piracy"], button:has-text("Anti-Piracy")')).toHaveCount(0);

    // Open Settings -> Playback Protection
    await adminPage.goto(`${ADMIN_URL}/settings`);
    await expect(adminPage.locator('h1')).toContainText('Platform Settings', { timeout: 15000 });
    await adminPage.getByRole('button', { name: 'Playback Protection' }).click();

    await expect(adminPage.getByText('Moving Student Watermark')).toBeVisible({ timeout: 15000 });
    await expect(adminPage.getByText(/Active Streams Now/)).toBeVisible();
    await expect(adminPage.getByText(/Recent Playback Flags/)).toBeVisible();
    await expect(adminPage.getByText('Arjun Mehta').first()).toBeVisible({ timeout: 10000 });
    await expect(adminPage.getByText('watermark_tampering').first()).toBeVisible();

    // Ensure Recent Flags table is read-only (no Resolve/Dismiss buttons)
    await expect(adminPage.locator('button:has-text("Mark Resolved"), button:has-text("Dismiss Flag")')).toHaveCount(0);

    // 1440px Dark & Light Admin Settings Playback Protection
    await assertNoHorizontalOverflow(adminPage);
    await adminPage.screenshot({
      path: path.join(QA_DIR, 'admin-settings-playback-protection-desktop-1440-dark.png'),
      fullPage: true,
    });

    const adminThemeBtn = adminPage.locator('button[aria-label="Toggle theme"]').last();
    if (await adminThemeBtn.isVisible()) {
      await adminThemeBtn.click();
      await adminPage.waitForTimeout(300);
      await adminPage.screenshot({
        path: path.join(QA_DIR, 'admin-settings-playback-protection-desktop-1440-light.png'),
        fullPage: true,
      });
      await adminThemeBtn.click();
      await adminPage.waitForTimeout(200);
    }

    // 390px Mobile Admin Settings Playback Protection
    await adminPage.setViewportSize({ width: 390, height: 844 });
    await adminPage.waitForTimeout(300);
    await assertNoHorizontalOverflow(adminPage);
    await adminPage.screenshot({
      path: path.join(QA_DIR, 'admin-settings-playback-protection-mobile-390.png'),
      fullPage: true,
    });

    // End the student stream from Active Streams Now
    await adminPage.setViewportSize({ width: 1440, height: 900 });
    adminPage.once('dialog', (dialog) => dialog.accept());
    await adminPage.getByRole('button', { name: 'End stream' }).first().click();
    await expect(adminPage.getByText(/Stream terminated/i)).toBeVisible({ timeout: 10000 });

    // Confirm DB session was terminated by admin_end_stream
    const { data: endedSess } = await adminSupabase
      .from('video_sessions')
      .select('is_active, end_reason')
      .eq('user_id', ARJUN_ID)
      .order('started_at', { ascending: false })
      .limit(1)
      .single();
    expect(endedSess?.is_active).toBe(false);
    expect(endedSess?.end_reason).toBe('revoked_access');

    // Open Students directory -> Arjun Mehta drawer -> Devices panel
    await adminPage.goto(`${ADMIN_URL}/students`);
    await adminPage.fill('input[placeholder*="Search name"]', 'Arjun');
    await adminPage.waitForTimeout(500);
    await adminPage.getByText('Arjun Mehta').first().click();

    await expect(adminPage.getByRole('button', { name: /Force Sign Out All/i })).toBeVisible({ timeout: 15000 });
    await expect(adminPage.getByRole('button', { name: 'Remove', exact: true }).first()).toBeVisible({ timeout: 10000 });

    await adminPage.screenshot({
      path: path.join(QA_DIR, 'admin-students-devices-drawer-desktop-1440.png'),
      fullPage: false,
    });

    await adminPage.setViewportSize({ width: 390, height: 844 });
    await adminPage.waitForTimeout(300);
    await assertNoHorizontalOverflow(adminPage);
    await adminPage.screenshot({
      path: path.join(QA_DIR, 'admin-students-devices-drawer-mobile-390.png'),
      fullPage: false,
    });

    adminPage.once('dialog', dialog => dialog.accept());
    await adminPage.getByRole('button', { name: /Force Sign Out All/i }).click();
    await expect.poll(async () => {
      const { count, error } = await adminSupabase.from('user_devices').select('id', { count: 'exact', head: true }).eq('user_id', ARJUN_ID).is('revoked_at', null);
      if (error) throw error;
      return count;
    }).toBe(0);

    await studentCtx.close();
    await adminCtx.close();
  });
  test('8. Paid lesson resumes, completes and stops after admin revocation', async ({ browser }) => {
    await resetStudentVideoState();
    const student = await browser.newContext();
    const studio = await browser.newContext();
    const page = await student.newPage();
    const admin = await studio.newPage();
    try {
      await loginStudent(page);
      await loginAdmin(admin);
      await page.goto(`${WEB_URL}/courses/${COURSE_SLUG}/watch/${LESSON_3_PAID}`);
      const video = page.locator('video');
      await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2);
      await video.evaluate(v => { v.currentTime = 4; return v.play(); });
      const progress = async () => {
        const { data, error } = await adminSupabase.from('lesson_progress')
          .select('position_seconds,completed_at').eq('user_id', ARJUN_ID).eq('lesson_id', LESSON_3_PAID).maybeSingle();
        if (error) throw error;
        return data;
      };
      await expect.poll(async () => (await progress())?.position_seconds ?? 0, { timeout: 14000 }).toBeGreaterThanOrEqual(4);
      await page.reload();
      await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThanOrEqual(4);
      await video.evaluate(v => { v.currentTime = v.duration - 0.75; return v.play(); });
      await expect.poll(async () => (await progress())?.completed_at).toBeTruthy();
      await page.reload();
      await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2);
      await video.evaluate(v => { v.pause(); v.currentTime = 2; });
      await admin.goto(`${ADMIN_URL}/students`);
      await admin.fill('input[placeholder*="Search name"]', 'Arjun');
      await admin.getByText('Arjun Mehta', {exact:true}).first().click();
      const enrollment = admin.getByText('Mastering Academic Pressure & Deep Work Architecture', { exact: true }).locator('../..');
      await enrollment.getByRole('button', {name: 'Revoke', exact:true}).click();
      await admin.getByRole('button', {name:'Confirm Revocation'}).click();
      await expect(page.getByText('Your access to this course has ended.', {exact:true})).toBeVisible({timeout:75000});
      expect(await video.evaluate(v => v.paused)).toBe(true);
    } finally {
      await studio.close();
      await student.close();
      await resetStudentVideoState();
    }
  });

});
