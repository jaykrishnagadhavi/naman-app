import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  EXPECTED_SUPABASE_PROJECT_REF,
  EXPECTED_ROOT_DOMAIN,
  isEmailAuthEnabled,
  isPaymentsEnabled,
  isVideoCoursesEnabled,
  validateProductionClientEnv,
  assertProductionClientEnv,
} from '../index';

const ROOT_DIR = path.resolve(__dirname, '../../../../');

const VALID_PROD_ENV = {
  VITE_SUPABASE_URL: `https://${EXPECTED_SUPABASE_PROJECT_REF}.supabase.co`,
  VITE_SUPABASE_ANON_KEY: 'sb_publishable_exampleValidLengthKey123456',
  VITE_ROOT_DOMAIN: EXPECTED_ROOT_DOMAIN,
  VITE_RAZORPAY_KEY_ID: '',
  VITE_VIDEO_DOMAIN: '',
  VITE_EMAIL_AUTH_ENABLED: 'false',
  VITE_PAYMENTS_ENABLED: 'false',
  VITE_VIDEO_COURSES_ENABLED: 'false',
};

describe('Step 14 Launch Feature Switches', () => {
  it('defaults payments and video courses switches to false when omitted or empty', () => {
    expect(isPaymentsEnabled({})).toBe(false);
    expect(isPaymentsEnabled({ VITE_PAYMENTS_ENABLED: '' })).toBe(false);
    expect(isPaymentsEnabled({ VITE_PAYMENTS_ENABLED: 'false' })).toBe(false);
    expect(isVideoCoursesEnabled({})).toBe(false);
    expect(isVideoCoursesEnabled({ VITE_VIDEO_COURSES_ENABLED: '' })).toBe(false);
    expect(isVideoCoursesEnabled({ VITE_VIDEO_COURSES_ENABLED: '0' })).toBe(false);
  });

  it('enables switches only on explicit truthy values', () => {
    expect(isEmailAuthEnabled({ VITE_EMAIL_AUTH_ENABLED: 'true' })).toBe(true);
    expect(isPaymentsEnabled({ VITE_PAYMENTS_ENABLED: 'true' })).toBe(true);
    expect(isVideoCoursesEnabled({ VITE_VIDEO_COURSES_ENABLED: '1' })).toBe(true);
  });
});

describe('Step 14 Production Client Env Guard', () => {
  it('accepts valid free-challenge production configuration', () => {
    expect(
      validateProductionClientEnv(VALID_PROD_ENV, {
        appName: 'web',
        requireEmailAuthDisabled: true,
        requirePaymentsDisabled: true,
        requireVideoDisabled: true,
      })
    ).toEqual([]);

    expect(() =>
      assertProductionClientEnv(VALID_PROD_ENV, {
        appName: 'landing',
        requireEmailAuthDisabled: true,
        requirePaymentsDisabled: true,
        requireVideoDisabled: true,
      })
    ).not.toThrow();
  });

  it('rejects localhost, retired refs, typo domains, wrong project, server secrets, and unsafe switches', () => {
    const withLocalVideo = { ...VALID_PROD_ENV, VITE_VIDEO_DOMAIN: 'localhost:8090' };
    expect(
      validateProductionClientEnv(withLocalVideo, { appName: 'web' }).some((e) =>
        e.includes('localhost')
      )
    ).toBe(true);

    const withSecret = { ...VALID_PROD_ENV, VITE_SUPABASE_ANON_KEY: 'sb_secret_leaked_key_1234567890' };
    expect(
      validateProductionClientEnv(withSecret, { appName: 'admin' }).some((e) =>
        e.includes('service_role') || e.includes('sb_publishable_')
      )
    ).toBe(true);

    const withRetiredRef = {
      ...VALID_PROD_ENV,
      VITE_SUPABASE_URL: 'https://pvmbqcyodkqaplivbxiq.supabase.co',
    };
    expect(
      validateProductionClientEnv(withRetiredRef, { appName: 'landing' }).some((e) =>
        e.includes('pvmbqcyodkqaplivbxiq')
      )
    ).toBe(true);

    const typoHost = 'abraino' + 'con' + 'cious.com';
    const withTypo = { ...VALID_PROD_ENV, VITE_ROOT_DOMAIN: typoHost };
    expect(validateProductionClientEnv(withTypo, { appName: 'web' }).length).toBeGreaterThan(0);

    const withUnsafeFlags = {
      ...VALID_PROD_ENV,
      VITE_EMAIL_AUTH_ENABLED: 'true',
      VITE_PAYMENTS_ENABLED: 'true',
      VITE_VIDEO_COURSES_ENABLED: 'true',
    };
    const errors = validateProductionClientEnv(withUnsafeFlags, {
      appName: 'web',
      requireEmailAuthDisabled: true,
      requirePaymentsDisabled: true,
      requireVideoDisabled: true,
    });
    expect(errors.length).toBeGreaterThanOrEqual(3);

    // Controlled payment activation checks
    const paymentsMissingKey = validateProductionClientEnv(
      { ...VALID_PROD_ENV, VITE_PAYMENTS_ENABLED: 'true', VITE_RAZORPAY_KEY_ID: '' },
      { appName: 'web', requirePaymentsDisabled: false, requireVideoDisabled: true }
    );
    expect(paymentsMissingKey.some((e) => e.includes('VITE_RAZORPAY_KEY_ID'))).toBe(true);

    const paymentsWithTestKey = validateProductionClientEnv(
      { ...VALID_PROD_ENV, VITE_PAYMENTS_ENABLED: 'true', VITE_RAZORPAY_KEY_ID: 'rzp_test_1234567890' },
      { appName: 'web', requirePaymentsDisabled: false, requireVideoDisabled: true }
    );
    expect(paymentsWithTestKey.some((e) => e.includes('rzp_test_*'))).toBe(true);

    const paymentsValidLive = validateProductionClientEnv(
      { ...VALID_PROD_ENV, VITE_PAYMENTS_ENABLED: 'true', VITE_RAZORPAY_KEY_ID: 'rzp_live_1234567890' },
      { appName: 'web', requirePaymentsDisabled: false, requireVideoDisabled: true }
    );
    expect(paymentsValidLive).toEqual([]);

    const landingWithoutRazorpayKey = validateProductionClientEnv(
      { ...VALID_PROD_ENV, VITE_PAYMENTS_ENABLED: 'true', VITE_RAZORPAY_KEY_ID: '' },
      { appName: 'landing', requirePaymentsDisabled: false, requireVideoDisabled: true }
    );
    expect(landingWithoutRazorpayKey).toEqual([]);

    const landingWithTestKey = validateProductionClientEnv(
      { ...VALID_PROD_ENV, VITE_PAYMENTS_ENABLED: 'true', VITE_RAZORPAY_KEY_ID: 'rzp_test_1234567890' },
      { appName: 'landing', requirePaymentsDisabled: false, requireVideoDisabled: true }
    );
    expect(landingWithTestKey.some((e) => e.includes('rzp_test_*'))).toBe(true);

    const withCronSecret = validateProductionClientEnv(
      { ...VALID_PROD_ENV, VITE_RECONCILE_CRON_SECRET: 'cron_secret_value_should_never_be_in_vite_env_0001' },
      { appName: 'admin', requireEmailAuthDisabled: false, requirePaymentsDisabled: false, requireVideoDisabled: true }
    );
    expect(withCronSecret.some((e) => e.includes('VITE_RECONCILE_CRON_SECRET'))).toBe(true);
  });

  it('keeps tracked .env.example files free of live Supabase refs, secrets, and localhost video domains', () => {
    const exampleFiles = [
      '.env.example',
      'apps/landing/.env.example',
      'apps/web/.env.example',
      'apps/admin/.env.example',
      'supabase/functions/.env.example',
      'services/video/.env.example',
    ];
    for (const rel of exampleFiles) {
      const text = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
      expect(text).not.toContain('qwzmonsevvpbxvclnlhw');
      expect(text).not.toContain('pvmbqcyodkqaplivbxiq');
      expect(text).not.toContain('tuvwzmlmykbsnvmlkydo');
      expect(text).not.toMatch(/sb_secret_|sb_publishable_|rzp_live_/);
      if (rel.startsWith('apps/')) {
        expect(text).not.toContain('localhost:8090');
      }
    }
  });
});
