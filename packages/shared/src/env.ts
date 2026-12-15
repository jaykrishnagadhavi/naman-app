import { z } from 'zod';

export const EXPECTED_SUPABASE_PROJECT_REF = 'qwzmonsevvpbxvclnlhw';
export const EXPECTED_ROOT_DOMAIN = 'abrainoconscious.com';
export const DISALLOWED_PROJECT_REFS = ['pvmbqcyodkqaplivbxiq', 'tuvwzmlmykbsnvmlkydo'] as const;

export function parseEnvBoolean(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
    if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === '') return false;
  }
  return fallback;
}

function resolveEnvSource(rawEnv?: Record<string, unknown>): Record<string, unknown> {
  const metaEnv =
    typeof import.meta !== 'undefined' && 'env' in import.meta
      ? (import.meta as unknown as { env?: Record<string, unknown> }).env
      : undefined;
  const procEnv =
    typeof process !== 'undefined' && process.env
      ? (process.env as Record<string, unknown>)
      : undefined;

  return rawEnv ?? metaEnv ?? procEnv ?? {};
}

export function isEmailAuthEnabled(rawEnv?: Record<string, unknown>): boolean {
  const source = resolveEnvSource(rawEnv);
  return parseEnvBoolean(source.VITE_EMAIL_AUTH_ENABLED, false);
}

export function isPaymentsEnabled(rawEnv?: Record<string, unknown>): boolean {
  const source = resolveEnvSource(rawEnv);
  return parseEnvBoolean(source.VITE_PAYMENTS_ENABLED, false);
}

export function isVideoCoursesEnabled(rawEnv?: Record<string, unknown>): boolean {
  const source = resolveEnvSource(rawEnv);
  return parseEnvBoolean(source.VITE_VIDEO_COURSES_ENABLED, false);
}

export const ClientEnvSchema = z.object({
  VITE_SUPABASE_URL: z.string().url('VITE_SUPABASE_URL must be a valid URL'),
  VITE_SUPABASE_ANON_KEY: z.string().min(1, 'VITE_SUPABASE_ANON_KEY is required'),
  VITE_ROOT_DOMAIN: z.string().min(1, 'VITE_ROOT_DOMAIN is required (default: abrainoconscious.com)'),
  VITE_RAZORPAY_KEY_ID: z.string(),
  VITE_VIDEO_DOMAIN: z.string(),
  VITE_TURNSTILE_SITE_KEY: z.string().default(''),
  VITE_EMAIL_AUTH_ENABLED: z.boolean().default(false),
  VITE_PAYMENTS_ENABLED: z.boolean().default(false),
  VITE_VIDEO_COURSES_ENABLED: z.boolean().default(false),
});

export type ClientEnv = z.infer<typeof ClientEnvSchema>;

export function getTurnstileSiteKey(rawEnv?: Record<string, unknown>): string {
  const source = resolveEnvSource(rawEnv);
  return typeof source.VITE_TURNSTILE_SITE_KEY === 'string'
    ? source.VITE_TURNSTILE_SITE_KEY.trim()
    : '';
}

export function loadClientEnv(rawEnv?: Record<string, unknown>): ClientEnv {
  const envSource = resolveEnvSource(rawEnv);

  // Vite replaces `process.env.NODE_ENV` with `"production"` during production builds cleanly.
  const isNodeEnvProd = typeof process !== 'undefined' ? process.env.NODE_ENV === 'production' : false;
  const mode = typeof envSource.MODE === 'string' ? envSource.MODE : '';
  const isStrictProd =
    process.env.NODE_ENV === 'production' || isNodeEnvProd || mode === 'production';

  const safeEnv = {
    VITE_SUPABASE_URL:
      envSource.VITE_SUPABASE_URL || (isStrictProd ? '' : 'https://placeholder.supabase.co'),
    VITE_SUPABASE_ANON_KEY:
      envSource.VITE_SUPABASE_ANON_KEY || (isStrictProd ? '' : 'placeholder_anon_key_for_scaffold'),
    VITE_ROOT_DOMAIN: envSource.VITE_ROOT_DOMAIN || EXPECTED_ROOT_DOMAIN,
    VITE_RAZORPAY_KEY_ID:
      typeof envSource.VITE_RAZORPAY_KEY_ID === 'string' ? envSource.VITE_RAZORPAY_KEY_ID : '',
    VITE_VIDEO_DOMAIN:
      typeof envSource.VITE_VIDEO_DOMAIN === 'string' ? envSource.VITE_VIDEO_DOMAIN : '',
    VITE_TURNSTILE_SITE_KEY:
      typeof envSource.VITE_TURNSTILE_SITE_KEY === 'string' ? envSource.VITE_TURNSTILE_SITE_KEY.trim() : '',
    VITE_EMAIL_AUTH_ENABLED: parseEnvBoolean(envSource.VITE_EMAIL_AUTH_ENABLED, false),
    VITE_PAYMENTS_ENABLED: parseEnvBoolean(envSource.VITE_PAYMENTS_ENABLED, false),
    VITE_VIDEO_COURSES_ENABLED: parseEnvBoolean(envSource.VITE_VIDEO_COURSES_ENABLED, false),
  };

  const parsed = ClientEnvSchema.safeParse(safeEnv);
  if (!parsed.success) {
    const errorDetails = parsed.error.issues
      .map(issue => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    console.error(`\n❌ [Environment Config Error] Missing or invalid environment variables:\n${errorDetails}\n`);
    throw new Error(`Environment validation failed:\n${errorDetails}`);
  }
  return parsed.data;
}

export interface ProductionEnvCheckOptions {
  appName: 'landing' | 'web' | 'admin';
  expectedProjectRef?: string;
  expectedRootDomain?: string;
  requireEmailAuthDisabled?: boolean;
  requirePaymentsDisabled?: boolean;
  requireVideoDisabled?: boolean;
}

export function validateProductionClientEnv(
  rawEnv: Record<string, unknown>,
  options: ProductionEnvCheckOptions
): string[] {
  const errors: string[] = [];
  const expectedRef = options.expectedProjectRef ?? EXPECTED_SUPABASE_PROJECT_REF;
  const expectedDomain = options.expectedRootDomain ?? EXPECTED_ROOT_DOMAIN;

  const str = (key: string): string =>
    typeof rawEnv[key] === 'string' ? rawEnv[key].trim() : '';

  const supaUrl = str('VITE_SUPABASE_URL');
  const anonKey = str('VITE_SUPABASE_ANON_KEY');
  const rootDomain = str('VITE_ROOT_DOMAIN');
  const videoDomain = str('VITE_VIDEO_DOMAIN');
  const razorpayKeyId = str('VITE_RAZORPAY_KEY_ID');

  // Scan every VITE_* key for forbidden secrets, local refs, old project refs, and domain typos
  for (const [k, rawV] of Object.entries(rawEnv)) {
    if (!k.startsWith('VITE_')) continue;
    const v = typeof rawV === 'string' ? rawV.trim() : '';
    if (!v) continue;
    const lower = v.toLowerCase();
    if (lower.includes('localhost') || lower.includes('127.0.0.1') || lower.includes('0.0.0.0')) {
      errors.push(`${k} must not reference localhost or 127.0.0.1 in production`);
    }
    if (lower.includes('placeholder') || lower.includes('example.com') || lower.includes('mock_key')) {
      errors.push(`${k} contains a placeholder/mock value`);
    }
    if (v.startsWith('sb_secret_') || /service_role/i.test(v)) {
      errors.push(`${k} appears to contain a server secret or service_role key (never expose in VITE_*!)`);
    }
    if (lower.includes('abraino' + 'con' + 'cious')) {
      errors.push(`${k} contains a domain spelling typo`);
    }
    for (const oldRef of DISALLOWED_PROJECT_REFS) {
      if (lower.includes(oldRef)) {
        errors.push(`${k} references retired Supabase project ${oldRef}`);
      }
    }
  }

  // Also reject dangerous server secret env names if passed explicitly into frontend env maps
  for (const forbiddenServerKey of [
    'SUPABASE_SERVICE_ROLE_KEY',
    'RAZORPAY_KEY_SECRET',
    'RAZORPAY_WEBHOOK_SECRET',
    'VIDEO_TOKEN_SECRET',
    'VIDEO_MASTER_KEY',
    'SERVICE_ROLE_TOKEN',
    'RECONCILE_CRON_SECRET',
  ]) {
    if (`VITE_${forbiddenServerKey}` in rawEnv && str(`VITE_${forbiddenServerKey}`) !== '') {
      errors.push(`Forbidden server secret VITE_${forbiddenServerKey} detected in frontend environment`);
    }
  }

  // Supabase URL validation
  if (!supaUrl) {
    errors.push('VITE_SUPABASE_URL is missing');
  } else {
    try {
      const parsedUrl = new URL(supaUrl);
      if (parsedUrl.protocol !== 'https:') {
        errors.push('VITE_SUPABASE_URL must use https:// in production');
      }
      if (parsedUrl.hostname !== `${expectedRef}.supabase.co`) {
        errors.push(
          `VITE_SUPABASE_URL hostname (${parsedUrl.hostname}) does not match expected project ${expectedRef}.supabase.co`
        );
      }
    } catch {
      errors.push('VITE_SUPABASE_URL is not a valid URL');
    }
  }

  // Anon / publishable key validation
  if (!anonKey) {
    errors.push('VITE_SUPABASE_ANON_KEY is missing');
  } else if (anonKey.length < 24 || anonKey.includes('supabase-demo')) {
    errors.push('VITE_SUPABASE_ANON_KEY appears to be a test or demo key');
  } else if (anonKey.startsWith('eyJ')) {
    // Verify JWT payload is anon & matches expected ref if JWT format is used
    try {
      const parts = anonKey.split('.');
      const payloadJson = JSON.parse(
        typeof Buffer !== 'undefined'
          ? Buffer.from(parts[1], 'base64url').toString('utf8')
          : atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'))
      ) as { role?: string; ref?: string; iss?: string };
      if (payloadJson.role && payloadJson.role !== 'anon') {
        errors.push(`VITE_SUPABASE_ANON_KEY JWT role must be "anon", got "${payloadJson.role}"`);
      }
      if (payloadJson.ref && payloadJson.ref !== expectedRef) {
        errors.push(`VITE_SUPABASE_ANON_KEY JWT ref (${payloadJson.ref}) does not match ${expectedRef}`);
      }
      if (payloadJson.iss === 'supabase-demo') {
        errors.push('VITE_SUPABASE_ANON_KEY must not be a local supabase-demo token');
      }
    } catch {
      errors.push('VITE_SUPABASE_ANON_KEY JWT payload could not be verified');
    }
  } else if (!anonKey.startsWith('sb_publishable_')) {
    errors.push('VITE_SUPABASE_ANON_KEY must be a Supabase sb_publishable_* key or anon JWT');
  }

  // Root domain check (bare domain only)
  if (!rootDomain) {
    errors.push('VITE_ROOT_DOMAIN is missing');
  } else if (rootDomain !== expectedDomain) {
    errors.push(`VITE_ROOT_DOMAIN must equal "${expectedDomain}" (got "${rootDomain}")`);
  }

  // Reject any Razorpay test key or secret token embedded into a production client bundle
  if (razorpayKeyId.startsWith('rzp_test_')) {
    errors.push('Test Razorpay key (rzp_test_*) must never be embedded in a production build');
  }
  for (const forbiddenSecretKey of ['RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET', 'RECONCILE_CRON_SECRET', 'SUPABASE_SERVICE_ROLE_KEY']) {
    if (rawEnv[forbiddenSecretKey]) {
      errors.push(`Server secret ${forbiddenSecretKey} must never exist in client build environment`);
    }
  }

  // Switch validation for Step 14 / controlled Razorpay activation
  const emailAuth = parseEnvBoolean(rawEnv.VITE_EMAIL_AUTH_ENABLED, false);
  const paymentsOn = parseEnvBoolean(rawEnv.VITE_PAYMENTS_ENABLED, false);
  const videoOn = parseEnvBoolean(rawEnv.VITE_VIDEO_COURSES_ENABLED, false);

  if (options.requireEmailAuthDisabled === true && emailAuth) {
    errors.push('VITE_EMAIL_AUTH_ENABLED must stay false until Resend custom SMTP is verified');
  }

  if (options.requirePaymentsDisabled && paymentsOn) {
    errors.push('VITE_PAYMENTS_ENABLED must stay false while Razorpay checkout is on hold');
  }
  if (!paymentsOn && razorpayKeyId.startsWith('rzp_live_')) {
    errors.push('Live Razorpay key should not be embedded while VITE_PAYMENTS_ENABLED is false');
  }
  const requiresRazorpayKey = options.appName === 'web';
  if (paymentsOn && requiresRazorpayKey && (!razorpayKeyId || razorpayKeyId.includes('placeholder'))) {
    errors.push('VITE_RAZORPAY_KEY_ID is required when VITE_PAYMENTS_ENABLED=true');
  }
  if (paymentsOn && requiresRazorpayKey && razorpayKeyId && !razorpayKeyId.startsWith('rzp_live_')) {
    errors.push('Live production builds with VITE_PAYMENTS_ENABLED=true require an rzp_live_* VITE_RAZORPAY_KEY_ID');
  }

  if (options.requireVideoDisabled && videoOn) {
    errors.push('VITE_VIDEO_COURSES_ENABLED must stay false while self-hosted video is deferred');
  }
  if (videoOn && (!videoDomain || videoDomain.includes('localhost') || videoDomain.includes('127.0.0.1'))) {
    errors.push('VITE_VIDEO_DOMAIN must point to HTTPS production video host when VITE_VIDEO_COURSES_ENABLED=true');
  }

  return errors;
}

export function assertProductionClientEnv(
  rawEnv: Record<string, unknown>,
  options: ProductionEnvCheckOptions
): void {
  const errors = validateProductionClientEnv(rawEnv, options);
  if (errors.length > 0) {
    throw new Error(
      `[Production Env Guard: ${options.appName}] Build/startup aborted due to invalid production config:\n` +
        errors.map((e) => `  - ${e}`).join('\n')
    );
  }
}

export function isDev(): boolean {
  if (typeof import.meta !== 'undefined' && 'env' in import.meta) {
    const env = (import.meta as unknown as { env?: { DEV?: boolean; MODE?: string } }).env;
    return Boolean(env?.DEV || env?.MODE === 'development');
  }
  return typeof process !== 'undefined' && process.env?.NODE_ENV !== 'production';
}


