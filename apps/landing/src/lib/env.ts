import { loadClientEnv, type ClientEnv } from '@abrainoconscious/shared';

export function getLandingEnv(rawEnv?: Record<string, unknown>): ClientEnv {
  return loadClientEnv(
    rawEnv ??
      (typeof import.meta !== 'undefined'
        ? ((import.meta as unknown as { env?: Record<string, unknown> }).env ?? {})
        : {})
  );
}
