import { test, expect, type Page } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const WEB_URL = 'http://127.0.0.1:5173';
const ADMIN_URL = 'http://127.0.0.1:5174';
const MAILPIT_URL = 'http://127.0.0.1:54324';
const SCREENSHOT_DIR =
  'C:/Users/jaykr/.gemini/antigravity/brain/67e9e147-8e6c-4295-b7c1-4720ddf408d8/screenshots';

interface LocalEnv {
  apiUrl: string;
  anonKey: string;
  serviceRoleKey: string;
}

function getLocalSupabaseConfig(): LocalEnv {
  const raw = execSync('supabase status -o json', {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const parsed = JSON.parse(raw) as {
    API_URL?: string;
    ANON_KEY?: string;
    SERVICE_ROLE_KEY?: string;
  };
  if (!parsed.API_URL || !parsed.ANON_KEY || !parsed.SERVICE_ROLE_KEY) {
    throw new Error('Local Supabase credentials unavailable from supabase status -o json');
  }
  const hostname = new URL(parsed.API_URL).hostname;
  if (hostname !== '127.0.0.1' && hostname !== 'localhost') {
    throw new Error(`Refusing to run E2E against non-local Supabase host: ${hostname}`);
  }
  return {
    apiUrl: parsed.API_URL,
    anonKey: parsed.ANON_KEY,
    serviceRoleKey: parsed.SERVICE_ROLE_KEY,
  };
}

function execLocalDbSql(sql: string) {
  execSync('docker exec -i supabase_db_abrainoconscious psql -U postgres -d postgres -v ON_ERROR_STOP=1', {
    input: sql,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function decodeHtmlEntities(input: string): string {
  return input.replace(/&amp;/g, '&').replace(/&#x3D;/g, '=').replace(/&#39;/g, "'");
}

async function waitForMailpitEmail(
  recipient: string,
  options?: { subjectIncludes?: string; timeoutMs?: number; minCreatedAtMs?: number }
): Promise<{ id: string; subject: string; html: string; text: string }> {
  const deadline = Date.now() + (options?.timeoutMs ?? 15000);
  const targetEmail = recipient.trim().toLowerCase();

  while (Date.now() < deadline) {
    const listRes = await fetch(`${MAILPIT_URL}/api/v1/messages?limit=50`);
    if (listRes.ok) {
      const data = (await listRes.json()) as {
        messages?: Array<{
          ID: string;
          Subject: string;
          Created: string;
          To?: Array<{ Address: string }>;
        }>;
      };
      const match = (data.messages || []).find((m) => {
        const toMatches = (m.To || []).some((t) => t.Address.trim().toLowerCase() === targetEmail);
        if (!toMatches) return false;
        if (options?.minCreatedAtMs) {
          const createdMs = Date.parse(m.Created);
          if (!Number.isNaN(createdMs) && createdMs < options.minCreatedAtMs - 1500) {
            return false;
          }
        }
        if (
          options?.subjectIncludes &&
          !m.Subject.toLowerCase().includes(options.subjectIncludes.toLowerCase())
        ) {
          return false;
        }
        return true;
      });

      if (match) {
        const msgRes = await fetch(`${MAILPIT_URL}/api/v1/message/${match.ID}`);
        if (msgRes.ok) {
          const detail = (await msgRes.json()) as {
            ID: string;
            Subject: string;
            HTML?: string;
            Text?: string;
          };
          return {
            id: detail.ID,
            subject: detail.Subject || match.Subject,
            html: detail.HTML || '',
            text: detail.Text || '',
          };
        }
      }
    }
    await new Promise((r) => setTimeout(r, 350));
  }

  throw new Error(`Timed out waiting for Mailpit email to ${recipient}`);
}

function extractFirstActionLink(email: { html: string; text: string }): string {
  const htmlMatch = email.html.match(/href=["']([^"']*\/auth\/v1\/verify[^"']*)["']/i);
  if (htmlMatch?.[1]) {
    return decodeHtmlEntities(htmlMatch[1]);
  }
  const textMatch = (email.text || email.html).match(/https?:\/\/[^\s"'<>]*\/auth\/v1\/verify[^\s"'<>]*/i);
  if (textMatch?.[0]) {
    return decodeHtmlEntities(textMatch[0]);
  }
  throw new Error(`No verification/action URL found in email: ${email.text.slice(0, 300)}`);
}

async function assertNoHorizontalOverflowAndVerdana(page: Page, label: string) {
  await page.locator('h1, h2').first().waitFor({ state: 'visible', timeout: 10000 });
  await page.waitForFunction(
    () => window.getComputedStyle(document.body).fontFamily.toLowerCase().includes('verdana'),
    undefined,
    { timeout: 10000 }
  );
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    fontFamily: window.getComputedStyle(document.body).fontFamily,
  }));
  expect(
    metrics.scrollWidth,
    `${label}: horizontal overflow detected (${metrics.scrollWidth} > ${metrics.clientWidth})`
  ).toBeLessThanOrEqual(metrics.clientWidth + 2);
  expect(metrics.fontFamily.toLowerCase(), `${label}: expected Verdana font stack`).toContain('verdana');
}

test.describe('Email Authentication, Resend Templates & Team Provisioning (Live Local Stack)', () => {
  const createdUserIds: string[] = [];
  let localEnv: LocalEnv;
  let supabaseAdmin: ReturnType<typeof createClient>;

  test.beforeAll(async () => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    localEnv = getLocalSupabaseConfig();
    supabaseAdmin = createClient(localEnv.apiUrl, localEnv.serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // Confirm Mailpit is reachable
    const mailpitCheck = await fetch(`${MAILPIT_URL}/api/v1/messages`);
    expect(mailpitCheck.ok).toBe(true);
  });

  test.afterAll(async () => {
    for (const uid of createdUserIds) {
      await supabaseAdmin.auth.admin.deleteUser(uid).catch(() => {});
    }
  });

  test('1. Student signup -> unverified block -> Mailpit confirm -> onboarding -> Daily Checklist removed (Desktop & Mobile)', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    const ts = Date.now();
    const email = `student.live.${ts}@example.com`;
    const password = 'StudentLivePass!2026';

    // 1. Signup validation checks (password policy + confirm password match)
    await page.goto(`${WEB_URL}/signup`, { waitUntil: 'load' });
    await assertNoHorizontalOverflowAndVerdana(page, 'Student Signup Desktop');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'auth-student-signup-desktop.png') });

    await page.getByLabel('Full Name').fill('Asha Rao');
    await page.getByLabel('Email Address').fill(email);
    await page.getByLabel('Create Password').fill(password);
    await page.getByLabel('Confirm Password').fill('WrongMismatch!2026');
    await page.locator('input[type="checkbox"]').check();
    await page.getByRole('button', { name: 'Create Account' }).click();
    await expect(page.getByText(/Passwords do not match/i)).toBeVisible();

    // Fix confirm password & submit
    const sendTs = Date.now();
    await page.getByLabel('Confirm Password').fill(password);
    await page.getByRole('button', { name: 'Create Account' }).click();
    await expect(page).toHaveURL(/\/verify-email/, { timeout: 15000 });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'auth-student-verify-email-desktop.png') });

    // 2. Unverified account MUST be rejected when trying to sign in before clicking link
    await page.goto(`${WEB_URL}/login`, { waitUntil: 'load' });
    await page.fill('#student-login-email', email);
    await page.fill('#student-login-password', password);
    await expect(page.locator('#student-login-email')).toHaveValue(email);
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();
    await expect(page.getByText(/verified yet|verify|confirm your email/i)).toBeVisible({ timeout: 15000 });

    // 3. Read real Mailpit confirmation email & open verification link
    const confirmEmail = await waitForMailpitEmail(email, { minCreatedAtMs: sendTs });
    const confirmLink = extractFirstActionLink(confirmEmail);
    await page.goto(confirmLink, { waitUntil: 'load' });

    // Verify user row is enforced as role = 'student'
    const { data: userLookup } = await supabaseAdmin.auth.admin.listUsers({ perPage: 1000 });
    const createdUser = userLookup?.users?.find((u) => u.email?.toLowerCase() === email);
    expect(createdUser?.id).toBeTruthy();
    if (createdUser?.id) {
      createdUserIds.push(createdUser.id);
      const { data: prof } = await supabaseAdmin
        .from('profiles')
        .select('role')
        .eq('id', createdUser.id)
        .single();
      expect((prof as { role?: string } | null)?.role).toBe('student');

      // Grant enrollment into seeded live challenge to inspect enrolled view & daily task without Daily Checklist
      const { error: enrollErr } = await supabaseAdmin.from('enrollments').insert({
        user_id: createdUser.id,
        program_id: 'c1111111-1111-1111-1111-111111111111',
        status: 'active',
        source: 'manual',
      });
      expect(enrollErr).toBeNull();
    }

    // 4. Complete onboarding if redirected there
    await expect(page).toHaveURL(/\/onboarding|\/programs|\/my-programs/, { timeout: 15000 });
    if (page.url().includes('/onboarding')) {
      await page.fill('input[placeholder*="98765"], input[type="tel"]', '+919876543210');
      await page.getByRole('button', { name: /mental/i }).first().click();
      await page.getByRole('button', { name: /youtube/i }).first().click();
      await page.getByRole('button', { name: 'Complete Setup & Enter Student Portal' }).click();
      await expect(page).toHaveURL(/127\.0\.0\.1:5173\/($|\?|my-programs|programs)/, { timeout: 15000 });
    }

    // 5. Navigate to enrolled live cohort and verify Daily Checklist is REMOVED while daily tasks & schedule remain
    await page.goto(`${WEB_URL}/programs/mental-discipline-sprint`, { waitUntil: 'load' });

    await expect(page.getByText('Your Daily Growth Checklist')).toHaveCount(0);
    await expect(page.getByText('1. Watch')).toHaveCount(0);
    await expect(page.getByText("2. Do Today's Task")).toHaveCount(0);
    await expect(page.getByText('3. Attend Live Call')).toHaveCount(0);
    await expect(page.getByText('4. Community Circle')).toHaveCount(0);
    await expect(page.getByText(/Full Cohort Schedule/i)).toBeVisible({ timeout: 10000 });
    const taskToggleBtn = page.getByRole('button', { name: /Mark.*Complete|Completed/i }).first();
    if (await taskToggleBtn.isVisible().catch(() => false)) {
      await taskToggleBtn.click();
    }

    await assertNoHorizontalOverflowAndVerdana(page, 'Student Enrolled Desktop');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'student-enrolled-no-checklist-desktop.png') });

    // Mobile 390px check
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    await assertNoHorizontalOverflowAndVerdana(page, 'Student Enrolled Mobile');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'student-enrolled-no-checklist-mobile.png') });

    expect(consoleErrors).toEqual([]);
    await context.close();
  });

  test('2. Student recovery link landing on Site URL /, Forgot Password flow & Change Password with current PW check', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    const ts = Date.now();
    const email = `student.reset.${ts}@example.com`;
    const initialPw = 'InitialResetPass!2026';
    const nextPw1 = 'RecoveredPass!2026';
    const nextPw2 = 'SettingsUpdated!2026';

    const { data: created, error: createErr } = await supabaseAdmin.auth.admin.createUser({
      email,
      password: initialPw,
      email_confirm: true,
      user_metadata: { full_name: 'Kiran Verma' },
    });
    expect(createErr).toBeNull();
    if (created.user?.id) {
      createdUserIds.push(created.user.id);
      await supabaseAdmin
        .from('profiles')
        .update({ onboarding_completed_at: new Date().toISOString() })
        .eq('id', created.user.id);
    }

    // Regression Test for Production Recovery Bug:
    // Simulate Supabase Dashboard "Send password recovery" landing on Site URL "/" with ?token_hash=...&type=recovery
    const { data: genRecovery } = await supabaseAdmin.auth.admin.generateLink({
      type: 'recovery',
      email,
    });
    const tokenHash = genRecovery?.properties?.hashed_token;
    expect(tokenHash).toBeTruthy();

    await page.goto(`${WEB_URL}/?token_hash=${encodeURIComponent(tokenHash!)}&type=recovery`, {
      waitUntil: 'load',
    });
    await expect(page).toHaveURL(/\/reset-password/, { timeout: 10000 });
    await expect(page.getByLabel('New Password', { exact: true })).toBeVisible({ timeout: 10000 });

    await page.getByLabel('New Password', { exact: true }).fill(nextPw1);
    await page.getByLabel('Confirm New Password').fill(nextPw1);
    await page.getByRole('button', { name: 'Save New Password & Continue' }).click();
    await expect(page.getByRole('heading', { name: 'Password Updated' })).toBeVisible({ timeout: 10000 });

    // Sign out of recovery session so /login renders instead of PublicOnly redirecting to /
    await page.evaluate(() => localStorage.clear());
    // Log in with recovered password and verify Change Password on Profile requires current password
    await page.goto(`${WEB_URL}/login`, { waitUntil: 'load' });
    await page.fill('#student-login-email', email);
    await page.fill('#student-login-password', nextPw1);
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();
    await expect(page).toHaveURL(/127\.0\.0\.1:5173\/($|\?|my-programs|programs)/, { timeout: 15000 });

    await page.goto(`${WEB_URL}/profile`, { waitUntil: 'load' });
    await expect(page.getByRole('heading', { name: 'Change Password' })).toBeVisible();
    await page.fill('#profile-current-password', 'WrongCurrentPass!1');
    await page.fill('#profile-new-password', nextPw2);
    await page.fill('#profile-confirm-password', nextPw2);
    await page.getByRole('button', { name: 'Update Password' }).click();
    await expect(page.getByText(/Current password is incorrect/i)).toBeVisible({ timeout: 10000 });

    // Valid current password succeeds
    await page.fill('#profile-current-password', nextPw1);
    await page.getByRole('button', { name: 'Update Password' }).click();
    await expect(page.getByText(/Password successfully updated/i)).toBeVisible({ timeout: 10000 });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'auth-student-profile-password-desktop.png') });

    // Forgot Password form -> real Mailpit recovery email
    await page.evaluate(() => localStorage.clear());
    await page.goto(`${WEB_URL}/forgot-password`, { waitUntil: 'load' });
    const forgotTs = Date.now();
    await page.getByLabel('Email Address').fill(email);
    await page.getByRole('button', { name: 'Send Password Reset Link' }).click();
    await expect(page.getByRole('heading', { name: 'Check Your Inbox' })).toBeVisible({ timeout: 10000 });

    const recoveryMail = await waitForMailpitEmail(email, { minCreatedAtMs: forgotTs });
    const recoveryVerifyUrl = extractFirstActionLink(recoveryMail);
    await page.goto(recoveryVerifyUrl, { waitUntil: 'load' });
    await expect(page).toHaveURL(/\/reset-password/, { timeout: 10000 });
    await expect(page.getByLabel('New Password', { exact: true })).toBeVisible();

    await context.close();
  });

  test('3. Google-only student sets password in Profile without duplicating profile', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    const ts = Date.now();
    const email = `google.student.${ts}@example.com`;
    const attachedPw = 'GoogleAttachedPass!2026';

    const { data: created, error } = await supabaseAdmin.auth.admin.createUser({
      email,
      email_confirm: true,
      app_metadata: { provider: 'google', providers: ['google'] },
      user_metadata: { full_name: 'Vikram Google' },
    });
    expect(error).toBeNull();
    const uid = created.user!.id;
    createdUserIds.push(uid);

    await supabaseAdmin
      .from('profiles')
      .update({ onboarding_completed_at: new Date().toISOString() })
      .eq('id', uid);

    // Log in using magiclink verification token (mimics verified Google-only session without email identity)
    const { data: magicLink } = await supabaseAdmin.auth.admin.generateLink({
      type: 'magiclink',
      email,
    });
    await page.goto(`${WEB_URL}/auth/callback?token_hash=${encodeURIComponent(magicLink!.properties!.hashed_token)}&type=magiclink`, {
      waitUntil: 'load',
    });
    await expect(page).toHaveURL(/127\.0\.0\.1:5173\/($|\?|my-programs|programs)/, { timeout: 15000 });

    // Ensure local auth.identities & raw_app_meta_data reflect genuine Google-only identity (no email identity)
    execLocalDbSql(`
      DELETE FROM auth.identities WHERE user_id = '${uid}'::uuid AND provider = 'email';
      INSERT INTO auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
      VALUES ('google-sub-${uid}', '${uid}'::uuid, jsonb_build_object('sub', 'google-sub-${uid}', 'email', '${email}'), 'google', NOW(), NOW(), NOW())
      ON CONFLICT (provider_id, provider) DO NOTHING;
      UPDATE auth.users
      SET raw_app_meta_data = '{"provider":"google","providers":["google"]}'::jsonb
      WHERE id = '${uid}'::uuid;
    `);

    await page.evaluate(
      async ({ apiUrl, anonKey }) => {
        const raw = localStorage.getItem('sb-web-auth');
        if (!raw) throw new Error('Missing sb-web-auth session');
        const parsed = JSON.parse(raw);
        const res = await fetch(`${apiUrl}/auth/v1/token?grant_type=refresh_token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: anonKey },
          body: JSON.stringify({ refresh_token: parsed.refresh_token }),
        });
        if (!res.ok) throw new Error(`Refresh session failed: ${res.status}`);
        const nextSession = await res.json();
        localStorage.setItem('sb-web-auth', JSON.stringify(nextSession));
      },
      { apiUrl: localEnv.apiUrl, anonKey: localEnv.anonKey }
    );

    await page.goto(`${WEB_URL}/profile`, { waitUntil: 'load' });
    await expect(page.getByRole('heading', { name: 'Set Account Password' })).toBeVisible({ timeout: 10000 });
    await page.fill('#profile-new-password', attachedPw);
    await page.fill('#profile-confirm-password', attachedPw);
    await page.getByRole('button', { name: 'Set Password' }).click();
    await expect(page.getByText(/Password added to your account/i)).toBeVisible({ timeout: 10000 });

    // Assert NO duplicate profile was created
    const { count } = await supabaseAdmin
      .from('profiles')
      .select('id', { count: 'exact', head: true })
      .eq('email', email);
    expect(count).toBe(1);

    // Assert user can now sign in with Email + Password
    await page.evaluate(() => localStorage.clear());
    await page.goto(`${WEB_URL}/login`, { waitUntil: 'load' });
    await page.fill('#student-login-email', email);
    await page.fill('#student-login-password', attachedPw);
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();
    await expect(page).toHaveURL(/127\.0\.0\.1:5173\/($|\?|my-programs|programs)/, { timeout: 15000 });

    await context.close();
  });

  test('4. Admin Team Upgrade: Temp PW forced change, Invite Email, Block/Suspend error, Existing user guard, Mobile UI', async ({
    browser,
  }) => {
    const fnCheck = await fetch(`${localEnv.apiUrl}/functions/v1/manage-team`, {
      method: 'OPTIONS',
      headers: { Origin: ADMIN_URL },
    }).catch(() => null);
    expect(
      fnCheck && fnCheck.status < 500,
      'Local Edge Function manage-team must be running (supabase functions serve)'
    ).toBe(true);

    const adminContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const adminPage = await adminContext.newPage();

    const ts = Date.now();
    const tempStaffEmail = `staff.temp.${ts}@abrainoconscious.com`;
    const tempStaffPw = 'TempStaffPass!2026';
    const permStaffPw = 'PermStaffPass!2026';
    const inviteStaffEmail = `staff.invite.${ts}@abrainoconscious.com`;
    const invitePermPw = 'InviteStaffPass!2026';

    // 1. Login Super Admin (`admin@abrainoconscious.com` / `Password123!`)
    await adminPage.goto(`${ADMIN_URL}/login`, { waitUntil: 'load' });
    await assertNoHorizontalOverflowAndVerdana(adminPage, 'Admin Login Desktop');
    await adminPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'auth-admin-login-desktop.png') });

    await adminPage.fill('#admin-login-email', 'admin@abrainoconscious.com');
    await adminPage.fill('#admin-login-password', 'Password123!');
    await adminPage.getByRole('button', { name: 'Sign In to Studio' }).click();
    await expect(adminPage).toHaveURL(/127\.0\.0\.1:5174\/($|\?)/, { timeout: 15000 });

    // Verify Security tab shows TOTP 2FA manager + Studio Password Card
    await adminPage.goto(`${ADMIN_URL}/settings`, { waitUntil: 'load' });
    await adminPage.getByRole('button', { name: /Site.*Security|Security/i }).first().click();
    await expect(adminPage.getByRole('heading', { name: /Two-Step Verification/i })).toBeVisible({ timeout: 10000 });
    await expect(adminPage.getByRole('heading', { name: /Change Studio Password/i })).toBeVisible();
    await adminPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'admin-settings-security-desktop.png') });

    // 2. Navigate to Team Page & create Staff with Temporary Password
    await adminPage.goto(`${ADMIN_URL}/team`, { waitUntil: 'load' });
    await assertNoHorizontalOverflowAndVerdana(adminPage, 'Admin Team Desktop');
    await adminPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'admin-team-desktop.png') });

    // Mobile check on Team page
    await adminPage.setViewportSize({ width: 390, height: 844 });
    await adminPage.waitForTimeout(300);
    await assertNoHorizontalOverflowAndVerdana(adminPage, 'Admin Team Mobile');
    await adminPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'admin-team-mobile.png') });
    await adminPage.setViewportSize({ width: 1440, height: 900 });

    // Create Staff A via Temporary Password
    const tempCreateTs = Date.now();
    await adminPage.getByRole('button', { name: 'Add Member' }).click();
    await adminPage.fill('#team-create-name', 'Rohan Staff Temp');
    await adminPage.fill('#team-create-email', tempStaffEmail);
    await adminPage.getByRole('button', { name: /Temporary Password/i }).click();
    await adminPage.fill('#team-create-temp-pw', tempStaffPw);
    await adminPage.getByRole('button', { name: 'Create & Send Verification' }).click();

    // One-time credential modal appears -> close
    await expect(adminPage.getByRole('heading', { name: 'Copy Temporary Credentials' })).toBeVisible({
      timeout: 15000,
    });
    await adminPage.getByRole('button', { name: 'Done' }).click();

    // Verify new Staff member exists in Mailpit without leaking temp password
    const staffVerifyEmail = await waitForMailpitEmail(tempStaffEmail, { minCreatedAtMs: tempCreateTs });
    expect(staffVerifyEmail.html).not.toContain(tempStaffPw);
    expect(staffVerifyEmail.text).not.toContain(tempStaffPw);

    const { data: staffUsers } = await supabaseAdmin.auth.admin.listUsers({ perPage: 1000 });
    const tempStaffUser = staffUsers?.users?.find((u) => u.email?.toLowerCase() === tempStaffEmail);
    expect(tempStaffUser?.id).toBeTruthy();
    if (tempStaffUser?.id) createdUserIds.push(tempStaffUser.id);

    // 3. Separate browser context for Temp Staff User: verify unverified login blocked -> click email link -> forced reset
    const staffContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const staffPage = await staffContext.newPage();

    await staffPage.goto(`${ADMIN_URL}/login`, { waitUntil: 'load' });
    await staffPage.fill('#admin-login-email', tempStaffEmail);
    await staffPage.fill('#admin-login-password', tempStaffPw);
    await staffPage.getByRole('button', { name: 'Sign In to Studio' }).click();
    await expect(staffPage.getByText(/verified yet|verify|confirm your email/i)).toBeVisible({ timeout: 10000 });

    // Click Mailpit verification link -> auto signs in & routes to /reset-password?required=1
    await staffPage.goto(extractFirstActionLink(staffVerifyEmail), { waitUntil: 'load' });
    await expect(staffPage).toHaveURL(/\/reset-password/, { timeout: 15000 });
    await expect(staffPage.getByText(/Password Change Required/i)).toBeVisible({ timeout: 10000 });
    await staffPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'auth-admin-forced-reset-desktop.png') });

    // Try bypassing directly to /sessions -> bounces back to /reset-password!
    await staffPage.goto(`${ADMIN_URL}/sessions`, { waitUntil: 'load' });
    await expect(staffPage).toHaveURL(/\/reset-password/, { timeout: 10000 });

    // Also test server-side RPC enforcement BEFORE password change using Staff session token
    const staffStorageKey = await staffPage.evaluate(() => {
      return localStorage.getItem('sb-admin-auth');
    });
    expect(staffStorageKey).toBeTruthy();
    const staffAccessToken = JSON.parse(staffStorageKey!)?.access_token as string;
    const staffClient = createClient(localEnv.apiUrl, localEnv.anonKey, {
      global: { headers: { Authorization: `Bearer ${staffAccessToken}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error: blockedRpcErr } = await staffClient.rpc('save_session_with_links', {
      p_program_id: 'c1111111-1111-1111-1111-111111111111',
      p_title: 'Should Be Blocked',
      p_day_number: 50,
      p_scheduled_at: new Date(Date.now() + 86400000).toISOString(),
    });
    expect(blockedRpcErr?.message).toContain('PASSWORD_CHANGE_REQUIRED');

    // Complete forced password change on UI
    await staffPage.getByLabel('New Permanent Password').fill(permStaffPw);
    await staffPage.getByLabel('Confirm New Password').fill(permStaffPw);
    await staffPage.getByRole('button', { name: 'Save Permanent Password' }).click();
    await expect(staffPage.getByRole('heading', { name: 'Studio Password Updated' })).toBeVisible({ timeout: 10000 });

    // Staff can now access /sessions, and /team rejects Staff with Administrator Access Required
    await staffPage.goto(`${ADMIN_URL}/sessions`, { waitUntil: 'load' });
    await expect(staffPage).toHaveURL(/\/sessions/, { timeout: 10000 });

    await staffPage.goto(`${ADMIN_URL}/team`, { waitUntil: 'load' });
    await expect(staffPage.getByRole('heading', { name: 'Administrator Access Required' })).toBeVisible({
      timeout: 10000,
    });

    // 4. Super Admin blocks Temp Staff Member -> verify blocked Staff receives clear authorization error
    await adminPage.getByRole('button', { name: 'Refresh' }).click();
    const staffRow = adminPage.locator('tr', { hasText: tempStaffEmail });
    await expect(staffRow).toBeVisible({ timeout: 10000 });
    await staffRow.getByRole('button', { name: 'Block' }).click();
    await adminPage.fill('#team-block-reason', 'QA revocation test');
    await adminPage.getByRole('button', { name: /Suspend & Revoke Sessions/i }).click();
    await expect(adminPage.getByText(new RegExp(`Suspended ${tempStaffEmail}`))).toBeVisible({ timeout: 10000 });

    // Verify blocked Staff API/RPC attempt receives explicit ACCOUNT_SUSPENDED authorization error
    const { error: suspendedRpcErr } = await staffClient.rpc('save_session_with_links', {
      p_program_id: 'c1111111-1111-1111-1111-111111111111',
      p_title: 'Blocked Publish Attempt',
      p_day_number: 51,
      p_scheduled_at: new Date(Date.now() + 86400000).toISOString(),
    });
    expect(suspendedRpcErr?.message).toContain('ACCOUNT_SUSPENDED');

    // Verify blocked Staff cannot log back in
    await staffPage.evaluate(() => localStorage.clear());
    await staffPage.goto(`${ADMIN_URL}/login`, { waitUntil: 'load' });
    await staffPage.fill('#admin-login-email', tempStaffEmail);
    await staffPage.fill('#admin-login-password', permStaffPw);
    await staffPage.getByRole('button', { name: 'Sign In to Studio' }).click();
    await expect(staffPage.getByText(/suspended|banned|disabled/i).first()).toBeVisible({ timeout: 10000 });
    await staffContext.close();

    // 5. Invite Email onboarding flow -> Mailpit invite link -> sets own password cleanly
    const inviteTs = Date.now();
    await adminPage.getByRole('button', { name: 'Add Member' }).click();
    await adminPage.fill('#team-create-name', 'Meera Invited Staff');
    await adminPage.fill('#team-create-email', inviteStaffEmail);
    await adminPage.getByRole('button', { name: /Send Invite Email/i }).click();
    await adminPage.getByRole('button', { name: 'Send Team Invite' }).click();
    await expect(adminPage.getByText(new RegExp(`Invitation email sent to ${inviteStaffEmail}`))).toBeVisible({
      timeout: 15000,
    });

    const { data: inviteUsers } = await supabaseAdmin.auth.admin.listUsers({ perPage: 1000 });
    const invitedUser = inviteUsers?.users?.find((u) => u.email?.toLowerCase() === inviteStaffEmail);
    expect(invitedUser?.id).toBeTruthy();
    if (invitedUser?.id) createdUserIds.push(invitedUser.id);

    const inviteEmail = await waitForMailpitEmail(inviteStaffEmail, { minCreatedAtMs: inviteTs });
    const inviteContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const invitePage = await inviteContext.newPage();
    await invitePage.goto(extractFirstActionLink(inviteEmail), { waitUntil: 'load' });
    await expect(invitePage).toHaveURL(/\/reset-password/, { timeout: 15000 });
    await invitePage.getByLabel('New Permanent Password').fill(invitePermPw);
    await invitePage.getByLabel('Confirm New Password').fill(invitePermPw);
    await invitePage.getByRole('button', { name: 'Save Permanent Password' }).click();
    await expect(invitePage.getByRole('heading', { name: 'Studio Password Updated' })).toBeVisible({ timeout: 10000 });
    await inviteContext.close();

    // 6. Test existing student email safety (does NOT overwrite student password)
    const { error: studentCreateErr } = await supabaseAdmin.auth.admin.createUser({
      email: `existing.stu.${ts}@example.com`,
      password: 'KeepMyStudentPw!2026',
      email_confirm: true,
      user_metadata: { full_name: 'Existing Student' },
    });
    expect(studentCreateErr).toBeNull();
    const { data: exLookup } = await supabaseAdmin.auth.admin.listUsers({ perPage: 1000 });
    const exUser = exLookup?.users?.find((u) => u.email?.toLowerCase() === `existing.stu.${ts}@example.com`);
    if (exUser?.id) createdUserIds.push(exUser.id);

    await adminPage.getByRole('button', { name: 'Add Member' }).click();
    await adminPage.fill('#team-create-name', 'Existing Student');
    await adminPage.fill('#team-create-email', `existing.stu.${ts}@example.com`);
    await adminPage.getByRole('button', { name: 'Send Team Invite' }).click();
    await expect(adminPage.getByText(/already uses this email/i)).toBeVisible({ timeout: 10000 });
    await adminPage.getByRole('button', { name: /Promote Existing Account to staff/i }).click();
    await expect(adminPage.getByText(/Promoted existing account/i)).toBeVisible({ timeout: 10000 });

    // Confirm existing student password still signs in untouched!
    const verifyOldPwClient = createClient(localEnv.apiUrl, localEnv.anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error: oldPwErr } = await verifyOldPwClient.auth.signInWithPassword({
      email: `existing.stu.${ts}@example.com`,
      password: 'KeepMyStudentPw!2026',
    });
    expect(oldPwErr).toBeNull();

    // 7. Audit log verification: check NO plaintext passwords appear in audit_log diffs
    const { data: logs } = await supabaseAdmin
      .from('audit_log')
      .select('action, diff')
      .like('action', 'team.%')
      .order('created_at', { ascending: false })
      .limit(10);
    const serialized = JSON.stringify(logs || []);
    expect(serialized).not.toContain(tempStaffPw);
    expect(serialized).not.toContain(permStaffPw);

    await adminContext.close();
  });
});
