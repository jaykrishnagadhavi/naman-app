import { createClient, SupabaseClient, Session, AuthError } from '@supabase/supabase-js';
import type { Database } from './database.types';
import type { UserRole } from './types';

export type TypedSupabaseClient = SupabaseClient<Database>;

export const WEB_AUTH_STORAGE_KEY = 'sb-web-auth';
export const ADMIN_AUTH_STORAGE_KEY = 'sb-admin-auth';
export const LANDING_AUTH_STORAGE_KEY = 'sb-landing-auth';

export interface BrowserClientOptions {
  storageKey?: string;
  supabaseUrl?: string;
  supabaseAnonKey?: string;
}

// Global symbol for persisting client singletons across Vite HMR, multiple package resolutions, and re-renders
const SUPABASE_CLIENTS_GLOBAL_KEY = Symbol.for('__abrainoconscious_supabase_clients__');

type GlobalSupabaseStore = typeof globalThis & {
  [SUPABASE_CLIENTS_GLOBAL_KEY]?: Map<string, TypedSupabaseClient>;
};

function getClientStore(): Map<string, TypedSupabaseClient> {
  const g = globalThis as GlobalSupabaseStore;
  if (!g[SUPABASE_CLIENTS_GLOBAL_KEY]) {
    g[SUPABASE_CLIENTS_GLOBAL_KEY] = new Map<string, TypedSupabaseClient>();
  }
  return g[SUPABASE_CLIENTS_GLOBAL_KEY]!;
}

/**
 * Returns a cached module-level singleton Supabase browser client for the requested storage key.
 * Guaranteed to instantiate only once per storageKey across React Strict Mode, HMR, and duplicate imports.
 */
export function getBrowserClient(
  storageKey: string = WEB_AUTH_STORAGE_KEY,
  options?: BrowserClientOptions
): TypedSupabaseClient {
  const store = getClientStore();
  const effectiveKey = storageKey || options?.storageKey || WEB_AUTH_STORAGE_KEY;

  const existing = store.get(effectiveKey);
  if (existing) {
    return existing;
  }

  const metaEnv =
    typeof import.meta !== 'undefined'
      ? (import.meta as unknown as { env?: Record<string, unknown> }).env
      : undefined;

  const isProdBrowser =
    process.env.NODE_ENV === 'production' || metaEnv?.MODE === 'production';

  const url =
    options?.supabaseUrl ||
    (typeof process !== 'undefined' && process.env?.VITE_SUPABASE_URL) ||
    (typeof metaEnv?.VITE_SUPABASE_URL === 'string' ? metaEnv.VITE_SUPABASE_URL : '') ||
    (isProdBrowser ? '' : 'http://127.0.0.1:54321');

  const key =
    options?.supabaseAnonKey ||
    (typeof process !== 'undefined' && process.env?.VITE_SUPABASE_ANON_KEY) ||
    (typeof metaEnv?.VITE_SUPABASE_ANON_KEY === 'string' ? metaEnv.VITE_SUPABASE_ANON_KEY : '') ||
    (isProdBrowser ? '' : 'sb_anon_mock_key_for_testing');

  if (!url || !key) {
    throw new Error(
      'Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY in production build. Aborting unsafe fallback.'
    );
  }

  const client = createClient<Database>(url, key, {
    auth: {
      flowType: 'pkce',
      persistSession: true,
      autoRefreshToken: true,
      // detectSessionInUrl is false to avoid GoTrue background auto-exchange races.
      // PKCE exchange is executed deterministically and safely by processOAuthCallback.
      detectSessionInUrl: false,
      storageKey: effectiveKey,
    },
  });

  store.set(effectiveKey, client);
  return client;
}

/**
 * Backwards-compatible alias for getBrowserClient.
 * Always returns the singleton instance for the requested storageKey.
 */
export function createBrowserClient(
  options?: BrowserClientOptions
): TypedSupabaseClient {
  return getBrowserClient(options?.storageKey || WEB_AUTH_STORAGE_KEY, options);
}

/**
 * Creates a privileged service-role Supabase client strictly for backend Edge Functions or secure API routes.
 */
export function createServerClient(
  supabaseUrl?: string,
  serviceRoleKey?: string
): TypedSupabaseClient {
  const url =
    supabaseUrl ||
    (typeof process !== 'undefined' && process.env?.SUPABASE_URL) ||
    'http://127.0.0.1:54321';

  const key =
    serviceRoleKey ||
    (typeof process !== 'undefined' && process.env?.SUPABASE_SERVICE_ROLE_KEY) ||
    '';

  return createClient<Database>(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

/**
 * Testing utility to reset client singletons between test runs.
 */
export function resetBrowserClientsForTesting(): void {
  const store = getClientStore();
  store.clear();
}

// ============================================================================
// Single-Exchange OAuth / PKCE Callback Logic
// ============================================================================

export interface ParsedAuthCallbackParams {
  code: string | null;
  tokenHash: string | null;
  accessToken: string | null;
  refreshToken: string | null;
  error: string | null;
  errorDescription: string | null;
  type: string | null;
  hasAuthParams: boolean;
}

/**
 * Extracts auth parameters from both search query and hash fragments.
 * Handles ?code=..., ?token_hash=...&type=..., #access_token=..., #code=..., and error parameters.
 */
export function parseAuthCallbackParams(search?: string, hash?: string): ParsedAuthCallbackParams {
  const s = search ?? (typeof window !== 'undefined' ? window.location.search : '');
  const h = hash ?? (typeof window !== 'undefined' ? window.location.hash : '');

  const searchParams = new URLSearchParams(s.startsWith('?') ? s.slice(1) : s);
  const cleanHash = h.startsWith('#') ? h.slice(1) : h;
  const hashParams = new URLSearchParams(cleanHash);

  const code = searchParams.get('code') || hashParams.get('code') || null;
  const tokenHash = searchParams.get('token_hash') || hashParams.get('token_hash') || null;
  const accessToken = searchParams.get('access_token') || hashParams.get('access_token') || null;
  const refreshToken = searchParams.get('refresh_token') || hashParams.get('refresh_token') || null;
  const error = searchParams.get('error') || hashParams.get('error') || null;
  const errorDescription = searchParams.get('error_description') || hashParams.get('error_description') || null;
  const type = searchParams.get('type') || hashParams.get('type') || null;

  return {
    code,
    tokenHash,
    accessToken,
    refreshToken,
    error,
    errorDescription,
    type,
    hasAuthParams: Boolean(code || tokenHash || (accessToken && refreshToken)),
  };
}

export function isRecoveryOrInviteAuthType(type: string | null | undefined): boolean {
  const normalized = (type || '').trim().toLowerCase();
  return normalized === 'recovery' || normalized === 'invite';
}

// Module-level map of in-flight and completed exchange promises keyed by code / tokenHash.
// Guarantees that even across React Strict Mode double-mounts, only one network request is made.
const exchangePromises = new Map<string, Promise<{ session: Session | null; error: AuthError | Error | null }>>();

export interface ProcessOAuthCallbackOptions {
  supabase: TypedSupabaseClient;
  code?: string | null;
  tokenHash?: string | null;
  type?: string | null;
  accessToken?: string | null;
  refreshToken?: string | null;
  timeoutMs?: number;
  onStage?: (stage: string) => void;
}

export interface ProcessOAuthCallbackResult {
  success: boolean;
  session: Session | null;
  error: AuthError | Error | null;
  stages: string[];
}

/**
 * Deterministically processes an OAuth PKCE code, email OTP token_hash, or token fragment callback
 * with single-exchange enforcement, session polling for up to timeoutMs (default 10s), and resilient recovery.
 */
export async function processOAuthCallback({
  supabase,
  code = null,
  tokenHash = null,
  type = null,
  accessToken = null,
  refreshToken = null,
  timeoutMs = 10000,
  onStage,
}: ProcessOAuthCallbackOptions): Promise<ProcessOAuthCallbackResult> {
  const stages: string[] = [];

  const recordStage = (stage: string) => {
    stages.push(stage);
    onStage?.(stage);
  };

  recordStage(
    `1_Init: code=${code ? 'present' : 'none'}, token_hash=${tokenHash ? 'present' : 'none'}, type=${type || 'none'}, hash_tokens=${accessToken ? 'present' : 'none'}`
  );

  // CRITICAL: Synchronously register the in-flight exchange promise BEFORE any await
  // so that concurrent effects or React Strict Mode remounts immediately share the exact same promise.
  let inFlightPromise: Promise<{ session: Session | null; error: AuthError | Error | null }> | null = null;
  if (code) {
    inFlightPromise = exchangePromises.get(code) || null;
    if (!inFlightPromise) {
      recordStage('2_RegisterExchange: initiating single network promise');
      inFlightPromise = (async () => {
        try {
          const res = await supabase.auth.exchangeCodeForSession(code);
          if (res.error) {
            recordStage(`2_RegisterExchange: response warning=${res.error.message}`);
            // If the exchange failed (e.g. duplicate attempt where code was already consumed),
            // check if a valid session already exists in the client!
            const { data: { session } } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
            if (session?.user) {
              recordStage('2_RegisterExchange: recovered active session despite exchange warning');
              return { session, error: null };
            }
            return { session: null, error: res.error };
          }
          recordStage('2_RegisterExchange: response success');
          return { session: res.data.session, error: null };
        } catch (err) {
          const { data: { session } } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
          if (session?.user) {
            recordStage('2_RegisterExchange: recovered active session despite exception');
            return { session, error: null };
          }
          const errorObj = err instanceof Error ? err : new Error(String(err));
          recordStage(`2_RegisterExchange: exception=${errorObj.message}`);
          return { session: null, error: errorObj };
        }
      })();
      exchangePromises.set(code, inFlightPromise);
    } else {
      recordStage('2_RegisterExchange: synchronously reusing existing in-flight exchange promise');
    }
  } else if (tokenHash && type) {
    const validOtpTypes = ['signup', 'invite', 'magiclink', 'recovery', 'email_change', 'email'] as const;
    const normalizedType = type.trim().toLowerCase();
    const otpType = (validOtpTypes.includes(normalizedType as (typeof validOtpTypes)[number])
      ? normalizedType
      : 'recovery') as (typeof validOtpTypes)[number];
    const otpKey = `${otpType}:${tokenHash}`;
    inFlightPromise = exchangePromises.get(otpKey) || null;
    if (!inFlightPromise) {
      recordStage(`2_RegisterOtpVerify: verifying token_hash for type=${otpType}`);
      inFlightPromise = (async () => {
        try {
          const res = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: otpType });
          if (res.error) {
            recordStage(`2_RegisterOtpVerify: response warning=${res.error.message}`);
            const { data: { session } } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
            if (session?.user) {
              recordStage('2_RegisterOtpVerify: recovered active session despite warning');
              return { session, error: null };
            }
            return { session: null, error: res.error };
          }
          recordStage('2_RegisterOtpVerify: response success');
          return { session: res.data.session, error: null };
        } catch (err) {
          const errorObj = err instanceof Error ? err : new Error(String(err));
          recordStage(`2_RegisterOtpVerify: exception=${errorObj.message}`);
          return { session: null, error: errorObj };
        }
      })();
      exchangePromises.set(otpKey, inFlightPromise);
    } else {
      recordStage('2_RegisterOtpVerify: reusing existing in-flight verifyOtp promise');
    }
  }

  // 1. If access_token and refresh_token were passed (e.g. from hash fragment), hydrate session once
  if (accessToken && refreshToken) {
    const tokenKey = `hash:${accessToken.slice(0, 24)}:${refreshToken.slice(0, 12)}`;
    let sessionPromise = exchangePromises.get(tokenKey);
    if (!sessionPromise) {
      recordStage('3_SetSessionFromTokens: initiating single setSession promise');
      sessionPromise = (async () => {
        try {
          const { data, error } = await supabase.auth.setSession({
            access_token: accessToken,
            refresh_token: refreshToken,
          });
          if (error) {
            recordStage(`3_SetSessionFromTokens: warning=${error.message}`);
            const { data: { session } } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
            if (session?.user) {
              return { session, error: null };
            }
            return { session: null, error };
          }
          return { session: data?.session || null, error: null };
        } catch (err) {
          const errorObj = err instanceof Error ? err : new Error(String(err));
          recordStage(`3_SetSessionFromTokens: exception=${errorObj.message}`);
          return { session: null, error: errorObj };
        }
      })();
      exchangePromises.set(tokenKey, sessionPromise);
    } else {
      recordStage('3_SetSessionFromTokens: reusing existing in-flight setSession promise');
    }

    const sessionResult = await sessionPromise;
    if (sessionResult.session?.user) {
      recordStage('3_SetSessionFromTokens: success');
      return { success: true, session: sessionResult.session, error: null, stages };
    }
  }

  // 2. Await the shared exchange promise if an authorization code was provided
  let exchangeError: AuthError | Error | null = null;

  if (inFlightPromise) {
    try {
      const exchangeResult = await inFlightPromise;
      if (exchangeResult.error) {
        exchangeError = exchangeResult.error;
      }
      if (exchangeResult.session?.user) {
        recordStage('4_SessionConfirmed: from exchange result');
        return {
          success: true,
          session: exchangeResult.session,
          error: null,
          stages,
        };
      }
    } catch (err) {
      exchangeError = err instanceof Error ? err : new Error(String(err));
    }
  }

  // 3. Resilient Session Polling:
  // Check getSession immediately, and poll every 300ms until timeoutMs expires
  recordStage('5_SessionPolling: started');
  const startTime = Date.now();
  const pollIntervalMs = 300;

  while (Date.now() - startTime < timeoutMs) {
    try {
      const { data: { session }, error: sessionError } = await supabase.auth.getSession();

      if (session?.user) {
        recordStage(`5_SessionPolling: valid session found after ${Date.now() - startTime}ms`);
        return {
          success: true,
          session,
          error: null,
          stages,
        };
      }

      if (sessionError) {
        recordStage(`5_SessionPolling: getSession notice=${sessionError.message}`);
      }
    } catch (err) {
      recordStage(`5_SessionPolling: getSession exception=${err instanceof Error ? err.message : String(err)}`);
    }

    // Wait poll interval
    await new Promise((r) => setTimeout(r, pollIntervalMs));
  }

  // 4. Timeout reached without a valid session
  recordStage(`6_Timeout: exceeded ${timeoutMs}ms without active session`);
  const finalError = exchangeError || new Error(`Session verification timed out after ${Math.round(timeoutMs / 1000)} seconds.`);

  return {
    success: false,
    session: null,
    error: finalError,
    stages,
  };
}

/**
 * Cleans authorization code, tokens, and error parameters from window.location
 * without causing a page reload, preserving other query parameters.
 */
export function stripAuthParamsFromUrl(): void {
  if (typeof window === 'undefined' || !window.history?.replaceState) {
    return;
  }
  try {
    const url = new URL(window.location.href);
    let searchChanged = false;

    // Remove OAuth / OTP / recovery query parameters
    const queryParamsToRemove = ['code', 'token_hash', 'type', 'error', 'error_description', 'error_code'];
    for (const param of queryParamsToRemove) {
      if (url.searchParams.has(param)) {
        url.searchParams.delete(param);
        searchChanged = true;
      }
    }

    // Remove hash fragment tokens if present
    let hashChanged = false;
    if (url.hash) {
      const cleanHash = url.hash.replace(/^#/, '');
      const hashParams = new URLSearchParams(cleanHash);
      const hashParamsToRemove = ['access_token', 'refresh_token', 'expires_at', 'expires_in', 'token_type', 'code', 'token_hash', 'error', 'error_description', 'type'];
      for (const param of hashParamsToRemove) {
        if (hashParams.has(param)) {
          hashParams.delete(param);
          hashChanged = true;
        }
      }
      if (hashChanged) {
        const remaining = hashParams.toString();
        url.hash = remaining ? `#${remaining}` : '';
      }
    }

    if (searchChanged || hashChanged) {
      const cleanPath = url.pathname + (url.search ? url.search : '') + (url.hash ? url.hash : '');
      window.history.replaceState(null, '', cleanPath);
    }
  } catch {}
}

/**
 * Testing utility to reset OAuth callback tracking state.
 */
export function resetOAuthCallbackStateForTesting(): void {
  exchangePromises.clear();
}

export type PrivilegedAccessVerdict =
  | 'loading'
  | 'authorized'
  | 'profile_error'
  | 'blocked'
  | 'denied';

export interface EvaluatePrivilegedAccessInput {
  sessionLoading: boolean;
  hasUser: boolean;
  profileLoading: boolean;
  profileError: string | null;
  profile: { role: UserRole; is_blocked?: boolean | null } | null;
  allowedRoles?: UserRole[];
}

/**
 * Shared fail-closed authorization evaluator used by Admin callback, login, and RequireRole guards.
 * Strictly separates loading states and transient profile fetch errors from verified non-privileged roles.
 */
export function evaluatePrivilegedAccess({
  sessionLoading,
  hasUser,
  profileLoading,
  profileError,
  profile,
  allowedRoles = ['admin', 'staff'],
}: EvaluatePrivilegedAccessInput): PrivilegedAccessVerdict {
  if (sessionLoading || (hasUser && profileLoading)) {
    return 'loading';
  }
  if (!hasUser) {
    return 'denied';
  }
  if (profileError || !profile) {
    return 'profile_error';
  }
  if (profile.is_blocked) {
    return 'blocked';
  }
  if (!allowedRoles.includes(profile.role)) {
    return 'denied';
  }
  return 'authorized';
}
