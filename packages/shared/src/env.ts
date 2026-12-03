import { z } from 'zod';

export function parseEnvBoolean(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
    if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === '') return false;
  }
  return fallback;
}

export function isEmailAuthEnabled(rawEnv?: Record<string, unknown>): boolean {
  const metaEnv =
    typeof import.meta !== 'undefined' && 'env' in import.meta
      ? (import.meta as unknown as { env?: Record<string, unknown> }).env
      : undefined;
  const procEnv =
    typeof process !== 'undefined' && process.env
      ? (process.env as Record<string, unknown>)
      : undefined;

  const source = rawEnv ?? metaEnv ?? procEnv ?? {};
  return parseEnvBoolean(source.VITE_EMAIL_AUTH_ENABLED, false);
}

export const ClientEnvSchema = z.object({
  VITE_SUPABASE_URL: z.string().url('VITE_SUPABASE_URL must be a valid URL'),
  VITE_SUPABASE_ANON_KEY: z.string().min(1, 'VITE_SUPABASE_ANON_KEY is required'),
  VITE_ROOT_DOMAIN: z.string().min(1, 'VITE_ROOT_DOMAIN is required (default: abrainoconscious.com)'),
  VITE_RAZORPAY_KEY_ID: z.string().min(1, 'VITE_RAZORPAY_KEY_ID is required'),
  VITE_VIDEO_DOMAIN: z.string().min(1, 'VITE_VIDEO_DOMAIN is required (default: video.abrainoconscious.com)'),
  VITE_EMAIL_AUTH_ENABLED: z.boolean().default(false)
});

export type ClientEnv = z.infer<typeof ClientEnvSchema>;

export function loadClientEnv(rawEnv?: Record<string, unknown>): ClientEnv {
  const metaEnv = typeof import.meta !== 'undefined' && 'env' in import.meta
    ? (import.meta as unknown as { env?: Record<string, unknown> }).env
    : undefined;
  const procEnv =
    typeof process !== 'undefined' && process.env
      ? (process.env as Record<string, unknown>)
      : undefined;
  const envSource = rawEnv || metaEnv || procEnv || {};

  // Apply safe fallback defaults for local development if not yet populated
  const safeEnv = {
    VITE_SUPABASE_URL: envSource.VITE_SUPABASE_URL || 'https://placeholder.supabase.co',
    VITE_SUPABASE_ANON_KEY: envSource.VITE_SUPABASE_ANON_KEY || 'placeholder_anon_key_for_scaffold',
    VITE_ROOT_DOMAIN: envSource.VITE_ROOT_DOMAIN || 'abrainoconscious.com',
    VITE_RAZORPAY_KEY_ID: envSource.VITE_RAZORPAY_KEY_ID || 'rzp_test_placeholder',
    VITE_VIDEO_DOMAIN: envSource.VITE_VIDEO_DOMAIN || 'video.abrainoconscious.com',
    VITE_EMAIL_AUTH_ENABLED: parseEnvBoolean(envSource.VITE_EMAIL_AUTH_ENABLED, false)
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

export function isDev(): boolean {
  if (typeof import.meta !== 'undefined' && 'env' in import.meta) {
    const env = (import.meta as unknown as { env?: { DEV?: boolean; MODE?: string } }).env;
    return Boolean(env?.DEV || env?.MODE === 'development');
  }
  return typeof process !== 'undefined' && process.env?.NODE_ENV !== 'production';
}


