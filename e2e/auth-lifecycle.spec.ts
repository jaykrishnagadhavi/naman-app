import { test, expect, type Page } from '@playwright/test';

const ADMIN_URL = 'http://localhost:5174';
const WEB_URL = 'http://localhost:5173';
const SUPABASE_TEST_ORIGIN = 'http://127.0.0.1:54321';

function createJwt({
  sub,
  email,
  aal = 'aal1',
}: {
  sub: string;
  email: string;
  aal?: 'aal1' | 'aal2';
}): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({
      aud: 'authenticated',
      exp: now + 3600,
      iat: now,
      iss: `${SUPABASE_TEST_ORIGIN}/auth/v1`,
      sub,
      email,
      role: 'authenticated',
      aal,
      session_id: '00000000-0000-0000-0000-000000000001',
    })
  ).toString('base64url');
  return `${header}.${payload}.${Buffer.from('mock-signature-valid').toString('base64url')}`;
}

interface MockSupabaseOptions {
  userId: string;
  email: string;
  fullName: string;
  profile: Record<string, unknown> | null;
  profileDelayMs?: number;
  profileFailCount?: number;
  verifiedTotpFactor?: boolean;
  callbackOrigin?: string;
}

async function setupMockSupabase(page: Page, opts: MockSupabaseOptions) {
  let currentAal: 'aal1' | 'aal2' = 'aal1';
  let remainingProfileFailures = opts.profileFailCount ?? 0;
  let logoutCalls = 0;
  let profileFetchCount = 0;
  const callbackBase = opts.callbackOrigin || ADMIN_URL;

  const factors = opts.verifiedTotpFactor
    ? [{ id: 'factor-totp-1', factor_type: 'totp', status: 'verified', friendly_name: 'Authenticator' }]
    : [];

  await page.route(`${SUPABASE_TEST_ORIGIN}/**`, async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    const accept = req.headers()['accept'] || '';

    if (u.pathname === '/auth/v1/authorize') {
      const redirectTo = u.searchParams.get('redirect_to') || `${callbackBase}/auth/callback`;
      const sep = redirectTo.includes('?') ? '&' : '?';
      return route.fulfill({
        status: 302,
        headers: { Location: `${redirectTo}${sep}code=mock-google-pkce-code` },
        body: '',
      });
    }

    if (u.pathname === '/auth/v1/token') {
      const jwt = createJwt({ sub: opts.userId, email: opts.email, aal: currentAal });
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          access_token: jwt,
          token_type: 'bearer',
          expires_in: 3600,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          refresh_token: 'mock-refresh-token',
          user: {
            id: opts.userId,
            aud: 'authenticated',
            role: 'authenticated',
            email: opts.email,
            email_confirmed_at: '2026-11-04T06:25:18Z',
            app_metadata: { provider: 'google', providers: ['email', 'google'] },
            user_metadata: { full_name: opts.fullName },
            factors,
          },
        }),
      });
    }

    if (u.pathname === '/auth/v1/user') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: opts.userId,
          aud: 'authenticated',
          role: 'authenticated',
          email: opts.email,
          factors,
        }),
      });
    }

    if (u.pathname === '/auth/v1/factors') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(factors),
      });
    }

    if (u.pathname.includes('/challenge') || u.pathname.includes('/verify')) {
      currentAal = 'aal2';
      const jwt = createJwt({ sub: opts.userId, email: opts.email, aal: 'aal2' });
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'challenge-1',
          access_token: jwt,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'mock-refresh-token-aal2',
          user: {
            id: opts.userId,
            aud: 'authenticated',
            role: 'authenticated',
            email: opts.email,
            factors,
          },
        }),
      });
    }

    if (u.pathname === '/auth/v1/logout') {
      logoutCalls++;
      return route.fulfill({ status: 204, body: '' });
    }

    if (u.pathname === '/rest/v1/profiles') {
      profileFetchCount++;
      if (opts.profileDelayMs && opts.profileDelayMs > 0) {
        await new Promise((r) => setTimeout(r, opts.profileDelayMs));
      }

      if (remainingProfileFailures > 0) {
        remainingProfileFailures--;
        return route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'Simulated transient database error', code: 'PGRST000' }),
        });
      }

      const row = opts.profile;
      const isSingleObject = accept.includes('application/vnd.pgrst.object+json');
      if (!row) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: isSingleObject ? JSON.stringify(null) : JSON.stringify([]),
        });
      }

      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: isSingleObject ? JSON.stringify(row) : JSON.stringify([row]),
      });
    }

    if (u.pathname.startsWith('/rest/v1/rpc/')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) });
    }

    if (u.pathname.startsWith('/rest/v1/')) {
      const isSingleObject = accept.includes('application/vnd.pgrst.object+json');
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'content-range': '0-0/0' },
        body: isSingleObject ? JSON.stringify(null) : JSON.stringify([]),
      });
    }

    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });

  return {
    getLogoutCalls: () => logoutCalls,
    getProfileFetchCount: () => profileFetchCount,
    setProfileFailureCount: (n: number) => {
      remainingProfileFailures = n;
    },
  };
}

test.describe('Admin & Student Google OAuth Auth Lifecycle Regression Suite', () => {
  test('1. Admin Google OAuth completes callback, hydrates profile, stays signed in across reload & navigation', async ({
    page,
  }) => {
    const tracker = await setupMockSupabase(page, {
      userId: '11111111-1111-1111-1111-111111111111',
      email: 'admin1@abrainoconscious.com',
      fullName: 'Primary Admin',
      profile: {
        id: '11111111-1111-1111-1111-111111111111',
        role: 'admin',
        full_name: 'Primary Admin',
        email: 'admin1@abrainoconscious.com',
        is_blocked: false,
      },
    });

    await page.goto(`${ADMIN_URL}/login`);
    await page.click('button:has-text("Continue with Google")');

    await page.waitForURL((url) => url.pathname === '/', { timeout: 15000 });
    await expect(page.locator('h1:has-text("Studio Overview")')).toBeVisible();
    await expect(page.getByRole('banner').getByText('admin', { exact: true })).toBeVisible();

    // Wait 2.5s to ensure no delayed auto-logout occurs
    await page.waitForTimeout(2500);
    await expect(page.locator('h1:has-text("Studio Overview")')).toBeVisible();
    expect(tracker.getLogoutCalls()).toBe(0);

    // Navigate to another protected admin route and reload
    await page.click('button:has-text("Sessions Manager")');
    await page.waitForURL((url) => url.pathname === '/sessions');
    await page.reload();
    await page.waitForURL((url) => url.pathname === '/sessions');
    expect(tracker.getLogoutCalls()).toBe(0);

    const hasSession = await page.evaluate(() => Boolean(window.localStorage.getItem('sb-admin-auth')));
    expect(hasSession).toBe(true);
  });

  test('2. Slow profile fetch (>3.5s) waits cleanly and enters Admin dashboard without false logout', async ({
    page,
  }) => {
    const tracker = await setupMockSupabase(page, {
      userId: '11111111-1111-1111-1111-111111111112',
      email: 'admin2@abrainoconscious.com',
      fullName: 'Secondary Admin',
      profileDelayMs: 3600,
      profile: {
        id: '11111111-1111-1111-1111-111111111112',
        role: 'admin',
        full_name: 'Secondary Admin',
        email: 'admin2@abrainoconscious.com',
        is_blocked: false,
      },
    });

    await page.goto(`${ADMIN_URL}/login`);
    await page.click('button:has-text("Continue with Google")');

    // Previously 3s timeout aborted and called signOut() -> Access Denied
    await page.waitForURL((url) => url.pathname === '/', { timeout: 15000 });
    await expect(page.locator('h1:has-text("Studio Overview")')).toBeVisible();
    expect(tracker.getLogoutCalls()).toBe(0);
  });

  test('3. Transient profile fetch failure keeps session intact, renders recoverable retry, and succeeds on retry', async ({
    page,
  }) => {
    // 3 automatic attempts in AuthProvider fail -> profile_error UI appears WITHOUT signOut()
    const tracker = await setupMockSupabase(page, {
      userId: '11111111-1111-1111-1111-111111111113',
      email: 'admin1@abrainoconscious.com',
      fullName: 'Primary Admin',
      profileFailCount: 3,
      profile: {
        id: '11111111-1111-1111-1111-111111111113',
        role: 'admin',
        full_name: 'Primary Admin',
        email: 'admin1@abrainoconscious.com',
        is_blocked: false,
      },
    });

    await page.goto(`${ADMIN_URL}/login`);
    await page.click('button:has-text("Continue with Google")');

    await expect(page.locator('h2:has-text("Unable to Verify Admin Profile")')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('h1:has-text("Studio Overview")')).toHaveCount(0);
    expect(tracker.getLogoutCalls()).toBe(0);

    const hasSessionBeforeRetry = await page.evaluate(() => Boolean(window.localStorage.getItem('sb-admin-auth')));
    expect(hasSessionBeforeRetry).toBe(true);

    // Retry when backend is healthy
    tracker.setProfileFailureCount(0);
    await page.click('button:has-text("Retry Verification")');
    await page.waitForURL((url) => url.pathname === '/', { timeout: 15000 });
    await expect(page.locator('h1:has-text("Studio Overview")')).toBeVisible();
    expect(tracker.getLogoutCalls()).toBe(0);
  });

  test('4. Non-admin student account is denied cleanly on Admin Studio and revoked via signOut', async ({ page }) => {
    const tracker = await setupMockSupabase(page, {
      userId: '22222222-2222-2222-2222-222222222222',
      email: 'student@example.com',
      fullName: 'Learner',
      profile: {
        id: '22222222-2222-2222-2222-222222222222',
        role: 'student',
        full_name: 'Learner',
        email: 'student@example.com',
        is_blocked: false,
      },
    });

    await page.goto(`${ADMIN_URL}/login`);
    await page.click('button:has-text("Continue with Google")');

    await expect(page.locator('h2:has-text("Access Denied")')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('h1:has-text("Studio Overview")')).toHaveCount(0);
    expect(tracker.getLogoutCalls()).toBeGreaterThanOrEqual(1);
  });

  test('5. Admin TOTP MFA enforcement prompts for code and blocks direct dashboard bypass at aal1', async ({ page }) => {
    const tracker = await setupMockSupabase(page, {
      userId: '11111111-1111-1111-1111-111111111114',
      email: 'admin.mfa@abrainoconscious.com',
      fullName: 'MFA Admin',
      verifiedTotpFactor: true,
      profile: {
        id: '11111111-1111-1111-1111-111111111114',
        role: 'admin',
        full_name: 'MFA Admin',
        email: 'admin.mfa@abrainoconscious.com',
        is_blocked: false,
      },
    });

    await page.goto(`${ADMIN_URL}/login`);
    await page.click('button:has-text("Continue with Google")');

    await page.waitForURL((url) => url.pathname === '/login' && url.searchParams.get('mfa') === 'required', {
      timeout: 15000,
    });
    await expect(page.locator('text=Two-Step Verification')).toBeVisible();
    expect(tracker.getLogoutCalls()).toBe(0);

    // Direct navigation to protected / while still aal1 must redirect back to MFA prompt cleanly
    await page.goto(`${ADMIN_URL}/`);
    await page.waitForURL((url) => url.pathname === '/login' && url.searchParams.get('mfa') === 'required', {
      timeout: 15000,
    });

    await page.fill('input[placeholder="123456"]', '123456');
    await page.click('button:has-text("Verify & Continue")');
    await page.waitForURL((url) => url.pathname === '/', { timeout: 15000 });
    await expect(page.locator('h1:has-text("Studio Overview")')).toBeVisible();
    expect(tracker.getLogoutCalls()).toBe(0);
  });

  test('6. Explicit admin Sign Out button logs out and returns to /login', async ({ page }) => {
    const tracker = await setupMockSupabase(page, {
      userId: '11111111-1111-1111-1111-111111111115',
      email: 'admin1@abrainoconscious.com',
      fullName: 'Primary Admin',
      profile: {
        id: '11111111-1111-1111-1111-111111111115',
        role: 'admin',
        full_name: 'Primary Admin',
        email: 'admin1@abrainoconscious.com',
        is_blocked: false,
      },
    });

    await page.goto(`${ADMIN_URL}/login`);
    await page.click('button:has-text("Continue with Google")');
    await page.waitForURL((url) => url.pathname === '/', { timeout: 15000 });

    await page.click('button[title="Sign out of admin console"]');
    await page.waitForURL((url) => url.pathname === '/login', { timeout: 15000 });
    expect(tracker.getLogoutCalls()).toBeGreaterThanOrEqual(1);
    const hasSession = await page.evaluate(() => Boolean(window.localStorage.getItem('sb-admin-auth')));
    expect(hasSession).toBe(false);
  });

  test('7. Student Google OAuth regression check remains intact on Student Web', async ({ page }) => {
    const tracker = await setupMockSupabase(page, {
      userId: '33333333-3333-3333-3333-333333333333',
      email: 'student.google@example.com',
      fullName: 'Student Learner',
      callbackOrigin: WEB_URL,
      profile: {
        id: '33333333-3333-3333-3333-333333333333',
        role: 'student',
        full_name: 'Student Learner',
        email: 'student.google@example.com',
        is_blocked: false,
        onboarding_completed_at: '2026-11-10T10:00:00Z',
      },
    });

    await page.goto(`${WEB_URL}/login`);
    await page.click('button:has-text("Continue with Google")');

    await page.waitForURL((url) => url.pathname === '/my-programs', { timeout: 15000 });
    expect(tracker.getLogoutCalls()).toBe(0);
    const hasWebSession = await page.evaluate(() => Boolean(window.localStorage.getItem('sb-web-auth')));
    expect(hasWebSession).toBe(true);
  });

  test('8. Dashboard reload with transient profile failure preserves session and recovers via Retry Verification', async ({
    page,
  }) => {
    const tracker = await setupMockSupabase(page, {
      userId: '11111111-1111-1111-1111-111111111116',
      email: 'admin1@abrainoconscious.com',
      fullName: 'Primary Admin',
      profile: {
        id: '11111111-1111-1111-1111-111111111116',
        role: 'admin',
        full_name: 'Primary Admin',
        email: 'admin1@abrainoconscious.com',
        is_blocked: false,
      },
    });

    await page.goto(`${ADMIN_URL}/login`);
    await page.click('button:has-text("Continue with Google")');
    await page.waitForURL((url) => url.pathname === '/', { timeout: 15000 });
    await expect(page.locator('h1:has-text("Studio Overview")')).toBeVisible();

    // Inject transient profile DB error on reload -> RequireRole must NOT auto-signOut()
    tracker.setProfileFailureCount(3);
    await page.reload();

    await expect(page.locator('h2:has-text("Unable to Verify Admin Profile")')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('h1:has-text("Studio Overview")')).toHaveCount(0);
    expect(tracker.getLogoutCalls()).toBe(0);

    // Recover cleanly without losing session or re-authenticating
    tracker.setProfileFailureCount(0);
    await page.click('button:has-text("Retry Verification")');
    await expect(page.locator('h1:has-text("Studio Overview")')).toBeVisible({ timeout: 15000 });
    expect(tracker.getLogoutCalls()).toBe(0);
  });
});
