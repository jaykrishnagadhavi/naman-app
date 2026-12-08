import { defineConfig, devices } from '@playwright/test';
import { execSync } from 'node:child_process';

function getLocalSupabaseServerEnv(): Record<string, string> {
  const baseEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === 'string') baseEnv[k] = v;
  }
  try {
    const raw = execSync('supabase status -o json', {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const status = JSON.parse(raw) as { API_URL?: string; ANON_KEY?: string };
    if (status.API_URL && status.ANON_KEY) {
      const hostname = new URL(status.API_URL).hostname;
      if (hostname === '127.0.0.1' || hostname === 'localhost') {
        baseEnv.VITE_SUPABASE_URL = status.API_URL;
        baseEnv.VITE_SUPABASE_ANON_KEY = status.ANON_KEY;
      }
    }
  } catch {
    // Fall back to deterministic local mock Supabase defaults when local CLI is unavailable (e.g., GitHub Actions)
  }
  baseEnv.VITE_SUPABASE_URL = baseEnv.VITE_SUPABASE_URL || 'http://127.0.0.1:54321';
  baseEnv.VITE_SUPABASE_ANON_KEY =
    baseEnv.VITE_SUPABASE_ANON_KEY || 'local-test-anon-key-overridden-by-playwright';
  return baseEnv;
}

const serverEnv = getLocalSupabaseServerEnv();
const reuseExistingServer = !process.env.CI;

export default defineConfig({
  testDir: './e2e',
  timeout: 45000,
  expect: {
    timeout: 10000,
  },
  fullyParallel: false,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:5173',
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: 'pnpm --filter @abrainoconscious/web dev:test',
      url: 'http://127.0.0.1:5173',
      reuseExistingServer,
      timeout: 30000,
      env: { ...serverEnv, VITE_EMAIL_AUTH_ENABLED: 'true' },
    },
    {
      command: 'pnpm --filter @abrainoconscious/admin dev:test',
      url: 'http://127.0.0.1:5174',
      reuseExistingServer,
      timeout: 30000,
      env: { ...serverEnv, VITE_EMAIL_AUTH_ENABLED: 'true' },
    },
    {
      command: 'pnpm --filter @abrainoconscious/landing dev:test',
      url: 'http://127.0.0.1:5175',
      reuseExistingServer,
      timeout: 30000,
      env: serverEnv,
    },
  ],
});
