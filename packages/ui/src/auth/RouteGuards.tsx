import React, { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { UserRole } from '@abrainoconscious/shared';
import { sanitizeRedirectPath, sanitizeProgramSlug, getAppUrl, isDev, evaluatePrivilegedAccess } from '@abrainoconscious/shared';
import { useAuth } from './AuthProvider';
import { ShieldAlert, LogOut, ArrowRight, RefreshCw, AlertTriangle } from 'lucide-react';
import { Button } from '../components/Button';

export interface RequireAuthProps {
  children: React.ReactNode;
  redirectTo?: string;
}

/**
 * Route guard requiring an active user session.
 * Preserves the current path via safe `next` parameter upon redirect to login.
 */
export const RequireAuth: React.FC<RequireAuthProps> = ({
  children,
  redirectTo = '/login',
}) => {
  const { user, loading, passwordRecoveryPending } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    if (!loading && user && passwordRecoveryPending && !location.pathname.startsWith('/reset-password')) {
      navigate('/reset-password?mode=recovery', { replace: true });
      return;
    }
    if (!loading && !user) {
      const currentFull = `${location.pathname}${location.search}`;
      const safePath = sanitizeRedirectPath(currentFull, '/');
      const target = `${redirectTo}?next=${encodeURIComponent(safePath)}`;
      navigate(target, { replace: true });
    }
  }, [user, loading, passwordRecoveryPending, location, redirectTo, navigate]);

  if (loading) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center p-6 text-center text-[#E1E8EA]">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-amber-500 border-t-transparent" />
        <p className="mt-4 text-xs font-medium text-[#8D9FA4]">Connecting to your sanctuary...</p>
      </div>
    );
  }

  if (!user || (passwordRecoveryPending && !location.pathname.startsWith('/reset-password'))) {
    return null;
  }

  return <>{children}</>;
};

export interface RequireRoleProps {
  allowedRoles: UserRole[];
  children: React.ReactNode;
  fallbackPath?: string;
  enforceMfa?: boolean;
}

/**
 * Route guard restricting access to specified roles (e.g., admin and staff for admin portal).
 * Waits cleanly for session AND profile resolution before validating roles:
 * - Loading / profileLoading: renders verification spinner (never assumes unauthorized).
 * - profileError / missing profile: renders recoverable Retry / Sign Out panel without revoking session.
 * - Verified non-privileged role: revokes session and renders Access Denied screen.
 * - Verified privileged role (+ AAL2 if TOTP enrolled when enforceMfa is true): renders children.
 */
export const RequireRole: React.FC<RequireRoleProps> = ({
  allowedRoles,
  children,
  fallbackPath = '/login',
  enforceMfa = false,
}) => {
  const {
    user,
    profile,
    loading,
    profileLoading,
    profileError,
    passwordRecoveryPending,
    refreshProfile,
    signOut,
    supabase,
  } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [denied, setDenied] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [mfaChecking, setMfaChecking] = useState(false);
  const [mfaError, setMfaError] = useState<string | null>(null);
  const [mfaVerifiedForUserId, setMfaVerifiedForUserId] = useState<string | null>(null);

  const verdict = evaluatePrivilegedAccess({
    sessionLoading: loading,
    hasUser: Boolean(user),
    profileLoading,
    profileError,
    profile,
    allowedRoles,
  });

  useEffect(() => {
    if (!loading && !user && !denied) {
      const currentPath = `${location.pathname}${location.search}`;
      const target =
        currentPath && currentPath !== '/' && currentPath !== fallbackPath
          ? `${fallbackPath}?next=${encodeURIComponent(currentPath)}`
          : fallbackPath;
      navigate(target, { replace: true });
      return;
    }

    // Enforce mandatory password recovery / admin-issued temp password change before portal entry
    if (
      user &&
      verdict === 'authorized' &&
      (passwordRecoveryPending || Boolean((profile as { must_change_password?: boolean } | null)?.must_change_password)) &&
      !location.pathname.startsWith('/reset-password')
    ) {
      navigate(
        passwordRecoveryPending ? '/reset-password?mode=recovery' : '/reset-password?required=1',
        { replace: true }
      );
      return;
    }

    // Only decide authorization AFTER session + profile loading finish and a profile row is present
    if (user && verdict === 'denied') {
      setDenied(true);
      // Automatically sign out verified non-privileged session from the admin subdomain
      signOut().catch((err) => {
        console.warn('Auto sign-out after role check failed:', err);
      });
    } else if (user && verdict === 'authorized' && denied) {
      setDenied(false);
    }
  }, [
    user,
    loading,
    verdict,
    profile,
    passwordRecoveryPending,
    fallbackPath,
    location.pathname,
    location.search,
    navigate,
    signOut,
    denied,
  ]);

  // Reset MFA check when active user changes or signs out
  useEffect(() => {
    if (!user?.id) {
      setMfaVerifiedForUserId(null);
      setMfaError(null);
      setMfaChecking(false);
    }
  }, [user?.id]);

  // Enforce AAL2 if user has TOTP factors enrolled and enforceMfa is enabled (fail closed on error)
  const checkMfaAssurance = React.useCallback(async () => {
    if (
      !enforceMfa ||
      loading ||
      profileLoading ||
      !user ||
      profileError ||
      !profile ||
      profile.is_blocked ||
      !allowedRoles.includes(profile.role)
    ) {
      return;
    }

    const mfaApi = supabase?.auth?.mfa;
    if (!mfaApi || typeof mfaApi.getAuthenticatorAssuranceLevel !== 'function') {
      setMfaError('Multi-factor verification service is unavailable. Please retry.');
      return;
    }

    setMfaChecking(true);
    setMfaError(null);
    try {
      const { data, error } = await mfaApi.getAuthenticatorAssuranceLevel();
      if (error || !data) {
        setMfaError(error?.message || 'Unable to verify MFA security level. Please retry.');
        return;
      }
      if (data.nextLevel === 'aal2' && data.currentLevel === 'aal1') {
        const currentPath = `${location.pathname}${location.search}`;
        const safeNext = sanitizeRedirectPath(currentPath, '/');
        navigate(`${fallbackPath}?next=${encodeURIComponent(safeNext)}&mfa=required`, { replace: true });
        return;
      }
      setMfaVerifiedForUserId(user.id);
    } catch (err) {
      setMfaError(err instanceof Error ? err.message : 'Unable to verify MFA security level.');
    } finally {
      setMfaChecking(false);
    }
  }, [
    enforceMfa,
    loading,
    profileLoading,
    user,
    profileError,
    profile,
    allowedRoles,
    supabase,
    location.pathname,
    location.search,
    fallbackPath,
    navigate,
  ]);

  useEffect(() => {
    if (
      !enforceMfa ||
      loading ||
      profileLoading ||
      !user ||
      profileError ||
      !profile ||
      profile.is_blocked ||
      !allowedRoles.includes(profile.role)
    ) {
      return;
    }

    if (mfaVerifiedForUserId === user.id || mfaError) {
      return;
    }

    checkMfaAssurance();
  }, [
    enforceMfa,
    loading,
    profileLoading,
    user,
    profileError,
    profile,
    allowedRoles,
    mfaVerifiedForUserId,
    mfaError,
    checkMfaAssurance,
  ]);

  const handleRetryProfile = async () => {
    setRetrying(true);
    try {
      await refreshProfile();
    } finally {
      setRetrying(false);
    }
  };

  const handleManualSignOut = async () => {
    await signOut();
    navigate(fallbackPath, { replace: true });
  };

  if (denied) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#040C0E] p-6 text-center text-[#E1E8EA]">
        <div className="max-w-md space-y-6 rounded-2xl border border-red-500/30 bg-[#081619] p-8 shadow-2xl">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-red-500/10 border border-red-500/30 text-red-400">
            <ShieldAlert className="h-7 w-7" />
          </div>

          <div className="space-y-2">
            <h2 className="font-serif text-2xl font-bold tracking-tight text-white">Access Denied</h2>
            <p className="text-xs text-[#8D9FA4] leading-relaxed">
              This portal is restricted exclusively to ABrainoConscious administrators and staff.
              Your account does not possess administrative privileges.
            </p>
          </div>

          <div className="pt-2 space-y-3">
            <Button
              variant="primary"
              className="w-full flex items-center justify-center gap-2"
              onClick={() => {
                window.location.href = getAppUrl();
              }}
            >
              <span>Return to Student App</span>
              <ArrowRight className="h-4 w-4" />
            </Button>

            <Button
              variant="outline"
              className="w-full flex items-center justify-center gap-2 text-xs"
              onClick={() => {
                navigate('/login', { replace: true });
                setDenied(false);
              }}
            >
              <LogOut className="h-4 w-4" />
              <span>Sign In with Different Account</span>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (loading || (user && profileLoading)) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center p-6 text-center text-[#E1E8EA]">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-amber-500 border-t-transparent" />
        <p className="mt-4 text-xs font-medium text-[#8D9FA4]">Verifying administrative credentials...</p>
      </div>
    );
  }

  if (!user) {
    return null;
  }

  // Recoverable error / missing profile screen: fail closed WITHOUT automatically calling signOut()
  if (profileError || !profile) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#040C0E] p-6 text-center text-[#E1E8EA]">
        <div className="max-w-md w-full space-y-5 rounded-2xl border border-amber-500/30 bg-[#081619] p-8 shadow-2xl">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-400">
            <AlertTriangle className="h-7 w-7" />
          </div>

          <div className="space-y-2">
            <h2 className="font-serif text-xl font-bold tracking-tight text-white">
              Unable to Verify Admin Profile
            </h2>
            <p className="text-xs text-[#8D9FA4] leading-relaxed">
              {profileError
                ? 'We encountered a temporary issue while checking your studio permissions. Your session is still active — please retry verification.'
                : 'Your account profile could not be loaded yet. Please retry verification or sign in again.'}
            </p>
          </div>

          {profileError && isDev() && (
            <details className="text-left border border-[#1A373E] bg-[#040C0E] rounded-xl p-3 text-[11px] text-[#8D9FA4]">
              <summary className="cursor-pointer font-semibold text-amber-400 select-none">
                Technical error details
              </summary>
              <p className="mt-2 font-mono text-[10px] text-rose-300 break-words">{profileError}</p>
            </details>
          )}

          <div className="pt-1 space-y-2.5">
            <Button
              variant="primary"
              className="w-full flex items-center justify-center gap-2"
              disabled={retrying}
              onClick={handleRetryProfile}
            >
              <RefreshCw className={`h-4 w-4 ${retrying ? 'animate-spin' : ''}`} />
              <span>{retrying ? 'Retrying Verification...' : 'Retry Verification'}</span>
            </Button>

            <Button
              variant="outline"
              className="w-full flex items-center justify-center gap-2 text-xs"
              onClick={handleManualSignOut}
            >
              <LogOut className="h-4 w-4" />
              <span>Sign Out</span>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (profile.is_blocked) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#040C0E] p-6 text-center text-[#E1E8EA]">
        <div className="max-w-md space-y-5 rounded-2xl border border-red-500/30 bg-[#081619] p-8 shadow-2xl">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-red-500/10 border border-red-500/30 text-red-400">
            <ShieldAlert className="h-7 w-7" />
          </div>
          <div className="space-y-2">
            <h2 className="font-serif text-xl font-bold text-white">Account Suspended</h2>
            <p className="text-xs text-[#8D9FA4] leading-relaxed">
              This administrative account is currently suspended. Contact the primary platform owner for assistance.
            </p>
          </div>
          <Button
            variant="outline"
            className="w-full flex items-center justify-center gap-2 text-xs"
            onClick={handleManualSignOut}
          >
            <LogOut className="h-4 w-4" />
            <span>Sign Out</span>
          </Button>
        </div>
      </div>
    );
  }

  if (!allowedRoles.includes(profile.role)) {
    return null;
  }

  if (
    verdict === 'authorized' &&
    (passwordRecoveryPending || Boolean((profile as { must_change_password?: boolean } | null)?.must_change_password)) &&
    !location.pathname.startsWith('/reset-password')
  ) {
    return null;
  }

  if (enforceMfa && mfaError) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#040C0E] p-6 text-center text-[#E1E8EA]">
        <div className="max-w-md w-full space-y-5 rounded-2xl border border-amber-500/30 bg-[#081619] p-8 shadow-2xl">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-400">
            <AlertTriangle className="h-7 w-7" />
          </div>
          <div className="space-y-2">
            <h1 className="font-serif text-xl font-bold tracking-tight text-white">
              Security Verification Required
            </h1>
            <p className="text-xs text-[#98AAB0] leading-relaxed">
              We could not confirm your two-factor authentication level right now. Retry verification or sign out.
            </p>
          </div>
          {isDev() && (
            <p className="font-mono text-[10px] text-rose-300 break-words">{mfaError}</p>
          )}
          <div className="pt-1 space-y-2.5">
            <Button
              variant="primary"
              className="w-full flex items-center justify-center gap-2"
              disabled={mfaChecking}
              onClick={() => checkMfaAssurance()}
            >
              <RefreshCw className={`h-4 w-4 ${mfaChecking ? 'animate-spin' : ''}`} />
              <span>Retry Verification</span>
            </Button>
            <Button
              variant="outline"
              className="w-full flex items-center justify-center gap-2 text-xs"
              onClick={handleManualSignOut}
            >
              <LogOut className="h-4 w-4" />
              <span>Sign Out</span>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (enforceMfa && (mfaChecking || mfaVerifiedForUserId !== user.id)) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center p-6 text-center text-[#E1E8EA]">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-amber-500 border-t-transparent" />
        <p className="mt-4 text-xs font-medium text-[#8D9FA4]">Checking session security...</p>
      </div>
    );
  }

  return <>{children}</>;
};

export interface PublicOnlyProps {
  children: React.ReactNode;
  defaultRedirect?: string;
  checkOnboarding?: boolean;
}

/**
 * Route guard for public-only auth routes (e.g. /login, /signup).
 * Redirects authenticated users to their intended destination or onboarding.
 */
export const PublicOnly: React.FC<PublicOnlyProps> = ({
  children,
  defaultRedirect = '/',
  checkOnboarding = true,
}) => {
  const { user, profile, loading, profileLoading, passwordRecoveryPending } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const params = new URLSearchParams(location.search);
  const mfaRequired = params.get('mfa') === 'required';
  const [profileWaitExpired, setProfileWaitExpired] = useState(false);

  useEffect(() => {
    if (!checkOnboarding || !user || !profileLoading || mfaRequired) {
      setProfileWaitExpired(false);
      return;
    }
    const timer = setTimeout(() => setProfileWaitExpired(true), 4000);
    return () => clearTimeout(timer);
  }, [checkOnboarding, user, profileLoading, mfaRequired]);

  useEffect(() => {
    if (!loading && user && !mfaRequired) {
      if (passwordRecoveryPending && !location.pathname.startsWith('/reset-password')) {
        navigate('/reset-password?mode=recovery', { replace: true });
        return;
      }

      if ((profile as { must_change_password?: boolean } | null)?.must_change_password && !location.pathname.startsWith('/reset-password')) {
        navigate('/reset-password?required=1', { replace: true });
        return;
      }

      // Wait for profile to load before deciding onboarding vs destination redirect
      if (checkOnboarding && profileLoading && !profileWaitExpired) {
        return;
      }

      // If checkOnboarding is enabled and user has not finished onboarding yet
      if (checkOnboarding && profile && !profile.onboarding_completed_at) {
        if (location.pathname !== '/onboarding') {
          const search = location.search;
          navigate(`/onboarding${search}`, { replace: true });
          return;
        }
      }

      const nextParam = params.get('next');
      const programParam = sanitizeProgramSlug(params.get('program'));

      if (programParam) {
        navigate(`/programs/${encodeURIComponent(programParam)}`, { replace: true });
        return;
      }

      const safePath = sanitizeRedirectPath(nextParam, defaultRedirect);
      navigate(safePath, { replace: true });
    }
  }, [
    user,
    profile,
    loading,
    profileLoading,
    passwordRecoveryPending,
    location,
    defaultRedirect,
    checkOnboarding,
    navigate,
    mfaRequired,
    profileWaitExpired,
  ]);

  if (loading || (checkOnboarding && user && profileLoading && !profileWaitExpired && !mfaRequired)) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center p-6 text-center text-[#E1E8EA]">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-amber-500 border-t-transparent" />
      </div>
    );
  }

  if (user && !mfaRequired) {
    return null;
  }

  return <>{children}</>;
};
