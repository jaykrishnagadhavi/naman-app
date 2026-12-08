import {
  loadClientEnv,
  isEmailAuthEnabled,
  isPaymentsEnabled,
  isVideoCoursesEnabled,
  getTurnstileSiteKey,
  type ClientEnv,
} from '@abrainoconscious/shared';

export function getAdminEnv(rawEnv?: Record<string, unknown>): ClientEnv {
  return loadClientEnv(
    rawEnv ??
      (typeof import.meta !== 'undefined'
        ? ((import.meta as unknown as { env?: Record<string, unknown> }).env ?? {})
        : {})
  );
}

export function isAdminEmailAuthEnabled(rawEnv?: Record<string, unknown>): boolean {
  if (rawEnv) {
    return isEmailAuthEnabled(rawEnv);
  }
  return getAdminEnv().VITE_EMAIL_AUTH_ENABLED;
}

export function isAdminPaymentsEnabled(rawEnv?: Record<string, unknown>): boolean {
  if (rawEnv) {
    return isPaymentsEnabled(rawEnv);
  }
  return getAdminEnv().VITE_PAYMENTS_ENABLED;
}

export function isAdminVideoCoursesEnabled(rawEnv?: Record<string, unknown>): boolean {
  if (rawEnv) {
    return isVideoCoursesEnabled(rawEnv);
  }
  return getAdminEnv().VITE_VIDEO_COURSES_ENABLED;
}

export function getAdminTurnstileSiteKey(rawEnv?: Record<string, unknown>): string {
  if (rawEnv) {
    return getTurnstileSiteKey(rawEnv);
  }
  return getAdminEnv().VITE_TURNSTILE_SITE_KEY;
}
