import React, { createContext, useContext, useEffect, useState, useMemo, useCallback, useRef } from 'react';
import type { Session, User, AuthError } from '@supabase/supabase-js';
import {
  getBrowserClient,
  type TypedSupabaseClient,
  type Profile,
  type UserRole,
  WEB_AUTH_STORAGE_KEY
} from '@abrainoconscious/shared';
import { AlertCircle, RefreshCw } from 'lucide-react';

export type ProfileStatus = 'idle' | 'loading' | 'loaded' | 'error';

export interface FetchProfileOutcome {
  profile: Profile | null;
  error: string | null;
  status: 'loaded' | 'missing' | 'error';
}

export interface AuthContextValue {
  session: Session | null;
  user: User | null;
  profile: Profile | null;
  role: UserRole | null;
  loading: boolean;
  profileLoading: boolean;
  profileError: string | null;
  profileStatus: ProfileStatus;
  passwordRecoveryPending: boolean;
  clearPasswordRecovery: () => void;
  supabase: TypedSupabaseClient;
  signInWithPassword: (
    email: string,
    password: string,
    options?: { captchaToken?: string }
  ) => Promise<{ error: AuthError | null }>;
  signUp: (
    email: string,
    password: string,
    options?: {
      fullName?: string;
      phone?: string;
      emailRedirectTo?: string;
      captchaToken?: string;
    }
  ) => Promise<{ error: AuthError | null; user: User | null }>;
  signInWithGoogle: (options?: { redirectTo?: string }) => Promise<{ error: AuthError | null }>;
  sendMagicLink: (
    email: string,
    options?: { emailRedirectTo?: string; captchaToken?: string }
  ) => Promise<{ error: AuthError | null }>;
  sendPasswordReset: (
    email: string,
    options?: { redirectTo?: string; captchaToken?: string }
  ) => Promise<{ error: AuthError | null }>;
  updatePassword: (newPassword: string) => Promise<{ error: AuthError | null }>;
  resendVerification: (
    email: string,
    options?: { emailRedirectTo?: string; captchaToken?: string }
  ) => Promise<{ error: AuthError | null }>;
  signOut: () => Promise<{ error: AuthError | null }>;
  signOutEverywhere: () => Promise<{ error: AuthError | null }>;
  refreshProfile: () => Promise<Profile | null>;
  refreshProfileResult: (userIdOverride?: string) => Promise<FetchProfileOutcome>;
}

const PROFILE_FETCH_TIMEOUT_MS = 10000;
const PROFILE_MAX_ATTEMPTS = 3;
const PROFILE_RETRY_DELAYS_MS = [350, 900];
const PROFILE_MISSING_RETRY_DELAY_MS = 400;

export const AuthContext = createContext<AuthContextValue | null>(null);

export interface AuthProviderProps {
  children: React.ReactNode;
  supabaseClient?: TypedSupabaseClient;
  storageKey?: string;
  onAuthReset?: () => void;
}

export const AuthProvider: React.FC<AuthProviderProps> = ({
  children,
  supabaseClient,
  storageKey = WEB_AUTH_STORAGE_KEY,
  onAuthReset,
}) => {
  // Use the module-level singleton browser client. Never reinstantiate inside render or effects.
  const supabase = supabaseClient ?? getBrowserClient(storageKey);
  const onAuthResetRef = useRef(onAuthReset);
  onAuthResetRef.current = onAuthReset;

  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [profileStatus, setProfileStatus] = useState<ProfileStatus>('idle');
  const [profileError, setProfileError] = useState<string | null>(null);
  const [passwordRecoveryPending, setPasswordRecoveryPending] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [initError, setInitError] = useState<string | null>(null);

  // Active user ID tracked separately to decouple profile fetches from onAuthStateChange
  const [activeUserId, setActiveUserId] = useState<string | null>(null);

  const isMountedRef = useRef(true);
  const latestUserIdRef = useRef<string | null>(null);
  const loadedProfileUserIdRef = useRef<string | null>(null);
  const hasAuthEventFiredRef = useRef(false);
  const inFlightProfileFetchesRef = useRef<Map<string, Promise<FetchProfileOutcome>>>(new Map());

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Helper to fetch profile from profiles table with deduplication, 10s per-attempt timeout, and transient retries.
  // Distinguishes transient errors/timeouts from verified DB responses so callers never treat errors as unauthorized.
  const fetchProfileOutcome = useCallback(
    (userId: string): Promise<FetchProfileOutcome> => {
      const existing = inFlightProfileFetchesRef.current.get(userId);
      if (existing) {
        return existing;
      }

      const fetchPromise = (async (): Promise<FetchProfileOutcome> => {
        let lastErrorMessage = 'Could not load user profile.';
        let missingRetried = false;

        for (let attempt = 0; attempt < PROFILE_MAX_ATTEMPTS; attempt++) {
          if (!isMountedRef.current || (latestUserIdRef.current && latestUserIdRef.current !== userId)) {
            return { profile: null, error: null, status: 'missing' };
          }

          let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
          try {
            const queryPromise = supabase
              .from('profiles')
              .select('*')
              .eq('id', userId)
              .maybeSingle();

            const timeoutPromise = new Promise<{
              data: null;
              error: { message: string; code?: string };
            }>((resolve) => {
              timeoutHandle = setTimeout(
                () =>
                  resolve({
                    data: null,
                    error: {
                      message: `Profile verification timed out after ${Math.round(PROFILE_FETCH_TIMEOUT_MS / 1000)} seconds.`,
                      code: 'TIMEOUT',
                    },
                  }),
                PROFILE_FETCH_TIMEOUT_MS
              );
            });

            const { data, error } = await Promise.race([queryPromise, timeoutPromise]).finally(() => {
              if (timeoutHandle !== undefined) {
                clearTimeout(timeoutHandle);
              }
            });

            if (error) {
              const errCode = 'code' in error && error.code ? String(error.code) : '';
              const formatted = errCode && errCode !== 'TIMEOUT' ? `[${errCode}] ${error.message}` : error.message;
              lastErrorMessage = formatted || 'Failed to load profile record.';
              console.warn(`Profile fetch attempt ${attempt + 1}/${PROFILE_MAX_ATTEMPTS} failed:`, lastErrorMessage);

              if (attempt < PROFILE_MAX_ATTEMPTS - 1) {
                const retryDelay = PROFILE_RETRY_DELAYS_MS[attempt] ?? 900;
                await new Promise((r) => setTimeout(r, retryDelay));
                continue;
              }
              return { profile: null, error: lastErrorMessage, status: 'error' };
            }

            if (data) {
              return { profile: data as Profile, error: null, status: 'loaded' };
            }

            // If no error and no row yet (e.g., OAuth trigger propagation delay), retry once briefly
            if (!missingRetried && attempt < PROFILE_MAX_ATTEMPTS - 1) {
              missingRetried = true;
              await new Promise((r) => setTimeout(r, PROFILE_MISSING_RETRY_DELAY_MS));
              continue;
            }

            return { profile: null, error: null, status: 'missing' };
          } catch (err) {
            if (timeoutHandle !== undefined) {
              clearTimeout(timeoutHandle);
            }
            lastErrorMessage = err instanceof Error ? err.message : 'Unexpected profile verification error.';
            console.warn(`Profile fetch attempt ${attempt + 1}/${PROFILE_MAX_ATTEMPTS} threw:`, lastErrorMessage);

            if (attempt < PROFILE_MAX_ATTEMPTS - 1) {
              const retryDelay = PROFILE_RETRY_DELAYS_MS[attempt] ?? 900;
              await new Promise((r) => setTimeout(r, retryDelay));
              continue;
            }
            return { profile: null, error: lastErrorMessage, status: 'error' };
          }
        }

        return { profile: null, error: lastErrorMessage, status: 'error' };
      })().finally(() => {
        inFlightProfileFetchesRef.current.delete(userId);
      });

      inFlightProfileFetchesRef.current.set(userId, fetchPromise);
      return fetchPromise;
    },
    [supabase]
  );

  const refreshProfileResult = useCallback(
    async (userIdOverride?: string): Promise<FetchProfileOutcome> => {
      let targetId: string | null = userIdOverride || latestUserIdRef.current;
      if (!targetId) {
        const {
          data: { session: curSession },
        } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
        targetId = curSession?.user?.id ?? null;
      }

      if (!targetId) {
        loadedProfileUserIdRef.current = null;
        if (isMountedRef.current) {
          setProfile(null);
          setProfileError(null);
          setProfileStatus('idle');
        }
        return { profile: null, error: null, status: 'missing' };
      }

      if (isMountedRef.current) {
        setProfileError(null);
        setProfileStatus('loading');
      }

      const outcome = await fetchProfileOutcome(targetId);

      if (!isMountedRef.current) {
        return outcome;
      }

      // Discard stale fetch if active user changed while awaiting network
      if (latestUserIdRef.current && latestUserIdRef.current !== targetId) {
        return outcome;
      }

      if (outcome.status === 'error') {
        loadedProfileUserIdRef.current = null;
        setProfile(null);
        setProfileError(outcome.error || 'Could not load user profile.');
        setProfileStatus('error');
      } else if (outcome.status === 'loaded' && outcome.profile) {
        loadedProfileUserIdRef.current = targetId;
        setProfile(outcome.profile);
        setProfileError(null);
        setProfileStatus('loaded');
      } else {
        loadedProfileUserIdRef.current = targetId;
        setProfile(null);
        setProfileError(null);
        setProfileStatus('loaded');
      }

      return outcome;
    },
    [supabase, fetchProfileOutcome]
  );

  const refreshProfile = useCallback(async (): Promise<Profile | null> => {
    const outcome = await refreshProfileResult();
    return outcome.profile;
  }, [refreshProfileResult]);

  // 1. Initial session load with 5s safety timeout and synchronous onAuthStateChange listener
  useEffect(() => {
    let isMounted = true;
    let sessionResolved = false;

    const applySessionSync = (nextSession: Session | null) => {
      const nextUserId = nextSession?.user?.id ?? null;
      const prevUserId = latestUserIdRef.current;

      setSession(nextSession);
      setUser(nextSession?.user ?? null);
      setActiveUserId(nextUserId);
      setLoading(false);

      if (nextUserId !== prevUserId) {
        if (prevUserId) {
          onAuthResetRef.current?.();
        }
        latestUserIdRef.current = nextUserId;
        loadedProfileUserIdRef.current = null;
        setProfile(null);
        setProfileError(null);
        setProfileStatus(nextUserId ? 'loading' : 'idle');
      } else if (!nextUserId) {
        setProfile(null);
        setProfileError(null);
        setProfileStatus('idle');
      }
    };

    // Safety timeout: Ensure loading state is never indefinitely stuck
    const safetyTimeout = setTimeout(() => {
      if (!sessionResolved && isMounted) {
        console.warn('Initial session fetch exceeded 5s; unblocking loading state.');
        setLoading(false);
      }
    }, 5000);

    // Fetch initial session (never clobber a newer session delivered via onAuthStateChange)
    supabase.auth
      .getSession()
      .then(({ data: { session: initialSession }, error }) => {
        sessionResolved = true;
        clearTimeout(safetyTimeout);
        if (!isMounted) return;
        if (error) {
          console.warn('Initial session fetch notice:', error.message);
        }
        if (hasAuthEventFiredRef.current) {
          setLoading(false);
          return;
        }
        applySessionSync(initialSession);
      })
      .catch((err) => {
        sessionResolved = true;
        clearTimeout(safetyTimeout);
        if (!isMounted) return;
        console.warn('Unexpected error in getSession:', err);
        setInitError(err instanceof Error ? err.message : 'Could not initialize session.');
        setLoading(false);
      });

    // Auth state listener: strictly synchronous callback, NEVER awaiting Supabase calls inside
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, currentSession) => {
      if (!isMounted) return;
      hasAuthEventFiredRef.current = true;
      if (event === 'PASSWORD_RECOVERY') {
        setPasswordRecoveryPending(true);
      } else if (event === 'SIGNED_OUT' || !currentSession) {
        setPasswordRecoveryPending(false);
      }
      applySessionSync(currentSession);
    });

    return () => {
      isMounted = false;
      clearTimeout(safetyTimeout);
      subscription.unsubscribe();
    };
  }, [supabase]);

  // 2. Decoupled profile fetcher: runs asynchronously when activeUserId changes
  useEffect(() => {
    let isCancelled = false;

    if (!activeUserId) {
      loadedProfileUserIdRef.current = null;
      setProfile(null);
      setProfileError(null);
      setProfileStatus('idle');
      return;
    }

    if (loadedProfileUserIdRef.current === activeUserId) {
      setProfileError(null);
      setProfileStatus('loaded');
      return;
    }

    setProfileError(null);
    setProfileStatus('loading');

    // Defer profile fetch to next tick so GoTrue has completely settled its auth state
    const timer = setTimeout(() => {
      if (!isCancelled) {
        void refreshProfileResult(activeUserId);
      }
    }, 0);

    return () => {
      isCancelled = true;
      clearTimeout(timer);
    };
  }, [activeUserId, refreshProfileResult]);

  const clearPasswordRecovery = useCallback(() => {
    setPasswordRecoveryPending(false);
  }, []);

  const signInWithPassword = useCallback(
    async (email: string, password: string, options?: { captchaToken?: string }) => {
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
        options: options?.captchaToken ? { captchaToken: options.captchaToken } : undefined,
      });
      if (!error && data.user) {
        latestUserIdRef.current = data.user.id;
        loadedProfileUserIdRef.current = null;
        setPasswordRecoveryPending(false);
        setUser(data.user);
        setSession(data.session);
        setActiveUserId(data.user.id);
        await refreshProfileResult(data.user.id);
      }
      return { error };
    },
    [supabase, refreshProfileResult]
  );

  const signUp = useCallback(
    async (
      email: string,
      password: string,
      options?: {
        fullName?: string;
        phone?: string;
        emailRedirectTo?: string;
        captchaToken?: string;
      }
    ) => {
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          data: {
            full_name: options?.fullName,
            phone: options?.phone,
          },
          emailRedirectTo: options?.emailRedirectTo,
          captchaToken: options?.captchaToken,
        },
      });
      if (!error && data.user && data.session) {
        latestUserIdRef.current = data.user.id;
        loadedProfileUserIdRef.current = null;
        setUser(data.user);
        setSession(data.session);
        setActiveUserId(data.user.id);
        await refreshProfileResult(data.user.id);
      }
      return { error, user: data.user };
    },
    [supabase, refreshProfileResult]
  );

  const signInWithGoogle = useCallback(
    async (options?: { redirectTo?: string }) => {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: options?.redirectTo,
          queryParams: {
            access_type: 'offline',
            prompt: 'consent',
          },
        },
      });
      return { error };
    },
    [supabase]
  );

  const sendMagicLink = useCallback(
    async (email: string, options?: { emailRedirectTo?: string; captchaToken?: string }) => {
      const { error } = await supabase.auth.signInWithOtp({
        email,
        options: {
          emailRedirectTo: options?.emailRedirectTo,
          captchaToken: options?.captchaToken,
        },
      });
      return { error };
    },
    [supabase]
  );

  const sendPasswordReset = useCallback(
    async (email: string, options?: { redirectTo?: string; captchaToken?: string }) => {
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: options?.redirectTo,
        captchaToken: options?.captchaToken,
      });
      return { error };
    },
    [supabase]
  );

  const updatePassword = useCallback(
    async (newPassword: string) => {
      const { error } = await supabase.auth.updateUser({
        password: newPassword,
      });
      if (!error) {
        setPasswordRecoveryPending(false);
      }
      return { error };
    },
    [supabase]
  );

  const resendVerification = useCallback(
    async (email: string, options?: { emailRedirectTo?: string; captchaToken?: string }) => {
      const { error } = await supabase.auth.resend({
        type: 'signup',
        email,
        options: {
          emailRedirectTo: options?.emailRedirectTo,
          captchaToken: options?.captchaToken,
        },
      });
      return { error };
    },
    [supabase]
  );

  const resetLocalAuthState = useCallback(() => {
    latestUserIdRef.current = null;
    loadedProfileUserIdRef.current = null;
    inFlightProfileFetchesRef.current.clear();
    setSession(null);
    setUser(null);
    setActiveUserId(null);
    setProfile(null);
    setProfileError(null);
    setProfileStatus('idle');
    setPasswordRecoveryPending(false);
    onAuthResetRef.current?.();
  }, []);

  const signOut = useCallback(async () => {
    const { error } = await supabase.auth.signOut();
    resetLocalAuthState();
    return { error };
  }, [supabase, resetLocalAuthState]);

  const signOutEverywhere = useCallback(async () => {
    const { error } = await supabase.auth.signOut({ scope: 'global' });
    resetLocalAuthState();
    return { error };
  }, [supabase, resetLocalAuthState]);

  const handleRetrySession = () => {
    setInitError(null);
    setLoading(true);
    supabase.auth
      .getSession()
      .then(({ data: { session: retrySession } }) => {
        const nextUserId = retrySession?.user?.id ?? null;
        latestUserIdRef.current = nextUserId;
        loadedProfileUserIdRef.current = null;
        setSession(retrySession);
        setUser(retrySession?.user ?? null);
        setActiveUserId(nextUserId);
        setProfileError(null);
        setProfileStatus(nextUserId ? 'loading' : 'idle');
        setLoading(false);
      })
      .catch((err) => {
        setInitError(err instanceof Error ? err.message : 'Could not reconnect session.');
        setLoading(false);
      });
  };

  const profileLoading = Boolean(user) && (profileStatus === 'idle' || profileStatus === 'loading');

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      user,
      profile,
      role: profile?.role ?? null,
      loading,
      profileLoading,
      profileError,
      profileStatus,
      passwordRecoveryPending,
      clearPasswordRecovery,
      supabase,
      signInWithPassword,
      signUp,
      signInWithGoogle,
      sendMagicLink,
      sendPasswordReset,
      updatePassword,
      resendVerification,
      signOut,
      signOutEverywhere,
      refreshProfile,
      refreshProfileResult,
    }),
    [
      session,
      user,
      profile,
      loading,
      profileLoading,
      profileError,
      profileStatus,
      passwordRecoveryPending,
      clearPasswordRecovery,
      supabase,
      signInWithPassword,
      signUp,
      signInWithGoogle,
      sendMagicLink,
      sendPasswordReset,
      updatePassword,
      resendVerification,
      signOut,
      signOutEverywhere,
      refreshProfile,
      refreshProfileResult,
    ]
  );

  // Friendly non-crashing fallback screen when a fatal initialization error occurs
  if (initError) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#040C0E] p-6 text-center text-[#E1E8EA]">
        <div className="max-w-md space-y-4 rounded-2xl border border-amber-500/30 bg-[#081619] p-8 shadow-xl">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-500/10 text-amber-400 border border-amber-500/20">
            <AlertCircle className="h-6 w-6" />
          </div>
          <div className="space-y-1">
            <h2 className="font-serif text-xl font-bold text-white">Connection Notice</h2>
            <p className="text-xs text-[#8D9FA4] leading-relaxed">
              We encountered a temporary connection notice while loading your learning session.
            </p>
          </div>
          <div className="pt-2 flex gap-3">
            <button
              type="button"
              className="flex-1 rounded-xl bg-amber-500 px-4 py-2.5 text-xs font-bold text-black hover:bg-amber-400 flex items-center justify-center gap-2 transition-colors"
              onClick={handleRetrySession}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Try Again</span>
            </button>
            <button
              type="button"
              className="flex-1 rounded-xl border border-[#1A373E] bg-[#040C0E] px-4 py-2.5 text-xs font-medium text-white hover:bg-[#0E2024] transition-colors"
              onClick={() => window.location.reload()}
            >
              Reload Page
            </button>
          </div>
        </div>
      </div>
    );
  }

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an <AuthProvider>');
  }
  return context;
}
