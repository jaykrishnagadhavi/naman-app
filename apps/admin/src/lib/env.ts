import { loadClientEnv, isEmailAuthEnabled, type ClientEnv } from '@abrainoconscious/shared';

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
