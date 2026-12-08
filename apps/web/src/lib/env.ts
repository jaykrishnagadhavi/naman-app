import {
  loadClientEnv,
  isEmailAuthEnabled,
  isPaymentsEnabled,
  isVideoCoursesEnabled,
  getTurnstileSiteKey,
  type ClientEnv,
} from '@abrainoconscious/shared';

export function getWebEnv(rawEnv?: Record<string, unknown>): ClientEnv {
  return loadClientEnv(
    rawEnv ??
      (typeof import.meta !== 'undefined'
        ? ((import.meta as unknown as { env?: Record<string, unknown> }).env ?? {})
        : {})
  );
}

export function isWebEmailAuthEnabled(rawEnv?: Record<string, unknown>): boolean {
  if (rawEnv) {
    return isEmailAuthEnabled(rawEnv);
  }
  return getWebEnv().VITE_EMAIL_AUTH_ENABLED;
}

export function isWebPaymentsEnabled(rawEnv?: Record<string, unknown>): boolean {
  if (rawEnv) {
    return isPaymentsEnabled(rawEnv);
  }
  return getWebEnv().VITE_PAYMENTS_ENABLED;
}

export function isWebVideoCoursesEnabled(rawEnv?: Record<string, unknown>): boolean {
  if (rawEnv) {
    return isVideoCoursesEnabled(rawEnv);
  }
  return getWebEnv().VITE_VIDEO_COURSES_ENABLED;
}

export function getWebTurnstileSiteKey(rawEnv?: Record<string, unknown>): string {
  if (rawEnv) {
    return getTurnstileSiteKey(rawEnv);
  }
  return getWebEnv().VITE_TURNSTILE_SITE_KEY;
}
