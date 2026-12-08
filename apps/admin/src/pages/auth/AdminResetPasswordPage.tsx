import React, { useEffect, useId, useRef, useState } from 'react';
import { useNavigate, Link, useLocation, useSearchParams } from 'react-router-dom';
import { AuthSplitLayout, PasswordStrengthMeter, useAuth, Button } from '@abrainoconscious/ui';
import {
  ResetPasswordSchema,
  PASSWORD_MIN_LENGTH,
  mapAuthError,
  parseAuthCallbackParams,
  processOAuthCallback,
  stripAuthParamsFromUrl,
  evaluatePrivilegedAccess,
  getAppUrl,
} from '@abrainoconscious/shared';
import { Eye, EyeOff, AlertCircle, CheckCircle2, ShieldAlert, ArrowRight, Sparkles, Lock } from 'lucide-react';
import { isAdminEmailAuthEnabled } from '../../lib/env';

export const AdminResetPasswordPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const {
    supabase,
    user,
    profile,
    loading: authLoading,
    updatePassword,
    clearPasswordRecovery,
    refreshProfileResult,
    signOut,
  } = useAuth();

  const emailAuthEnabled = isAdminEmailAuthEnabled();
  const isForcedChange = searchParams.get('required') === '1' || searchParams.get('mode') === 'invite';

  const newPwId = useId();
  const confirmPwId = useId();

  const [linkStatus, setLinkStatus] = useState<'verifying' | 'ready' | 'invalid' | 'denied' | 'blocked'>('verifying');
  const [linkError, setLinkError] = useState<string | null>(null);

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const checkedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    const parsed = parseAuthCallbackParams(location.search, location.hash);

    if (parsed.error && !parsed.hasAuthParams) {
      setLinkError(mapAuthError({ message: parsed.errorDescription || parsed.error, code: parsed.error }));
      setLinkStatus('invalid');
      return;
    }

    if (!parsed.hasAuthParams && authLoading) {
      return;
    }

    const verifyAccessAndToken = async () => {
      let activeUserId: string | null = null;
      if (parsed.hasAuthParams) {
        try {
          const result = await processOAuthCallback({
            supabase,
            code: parsed.code,
            tokenHash: parsed.tokenHash,
            type: parsed.type || 'recovery',
            accessToken: parsed.accessToken,
            refreshToken: parsed.refreshToken,
            timeoutMs: 12000,
          });
          if (cancelled) return;
          if (!result.session?.user) {
            const msg = result.error ? mapAuthError(result.error) : '';
            setLinkError(msg || 'This administrative reset or invite link has expired or is invalid.');
            setLinkStatus('invalid');
            return;
          }
          stripAuthParamsFromUrl();
          activeUserId = result.session.user.id;
        } catch (err) {
          if (!cancelled) {
            setLinkError(mapAuthError(err as Error));
            setLinkStatus('invalid');
          }
          return;
        }
      } else {
        const {
          data: { session: existingSession },
        } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
        if (cancelled) return;
        activeUserId = existingSession?.user?.id || user?.id || null;
      }

      if (!activeUserId) {
        if (!checkedRef.current) {
          checkedRef.current = true;
          setLinkError('No active reset session was found. Please open a valid reset link or sign in again.');
          setLinkStatus('invalid');
        }
        return;
      }

      // Enforce strictly unblocked admin/staff authorization before displaying admin password form
      const outcome = await refreshProfileResult(activeUserId);
      if (cancelled) return;

      const verdict = evaluatePrivilegedAccess({
        sessionLoading: false,
        hasUser: true,
        profileLoading: false,
        profileError: outcome.error,
        profile: outcome.profile,
        allowedRoles: ['admin', 'staff'],
      });

      if (verdict === 'denied') {
        await signOut().catch(() => {});
        if (!cancelled) setLinkStatus('denied');
        return;
      }

      if (verdict === 'blocked') {
        await signOut().catch(() => {});
        if (!cancelled) setLinkStatus('blocked');
        return;
      }

      if (verdict === 'profile_error' || !outcome.profile) {
        setLinkError(outcome.error || 'Could not verify your administrative profile. Please retry.');
        setLinkStatus('invalid');
        return;
      }

      setLinkStatus('ready');
    };

    void verifyAccessAndToken();
    return () => {
      cancelled = true;
    };
  }, [
    supabase,
    location.search,
    location.hash,
    authLoading,
    refreshProfileResult,
    signOut,
  ]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const validation = ResetPasswordSchema.safeParse({ password, confirmPassword });
    if (!validation.success) {
      setErrorMessage(validation.error.issues[0]?.message || 'Please verify your password inputs.');
      return;
    }

    setLoading(true);
    try {
      const { error } = await updatePassword(password);
      if (error) {
        setErrorMessage(mapAuthError(error));
        setLoading(false);
        return;
      }

      clearPasswordRecovery();
      await refreshProfileResult(user?.id).catch(() => null);
      setSuccess(true);
      setLoading(false);
    } catch (err) {
      setErrorMessage(mapAuthError(err as Error));
      setLoading(false);
    }
  };

  if (linkStatus === 'denied') {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#040C0E] p-6 text-center text-[#E1E8EA]">
        <div className="max-w-md space-y-5 rounded-2xl border border-red-500/30 bg-[#081619] p-8 shadow-2xl">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-red-500/10 border border-red-500/30 text-red-400">
            <ShieldAlert className="h-7 w-7" />
          </div>
          <h2 className="font-serif text-2xl font-bold text-white">Access Denied</h2>
          <p className="text-xs text-[#98AAB0] leading-relaxed">
            This portal is restricted to ABrainoConscious administrators and staff.
          </p>
          <Button
            variant="primary"
            className="w-full flex items-center justify-center gap-2"
            onClick={() => {
              window.location.href = getAppUrl();
            }}
          >
            <span>Return to Student Portal</span>
            <ArrowRight className="h-4 w-4" />
          </Button>
        </div>
      </div>
    );
  }

  if (linkStatus === 'blocked') {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#040C0E] p-6 text-center text-[#E1E8EA]">
        <div className="max-w-md space-y-5 rounded-2xl border border-red-500/30 bg-[#081619] p-8 shadow-2xl">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-red-500/10 border border-red-500/30 text-red-400">
            <ShieldAlert className="h-7 w-7" />
          </div>
          <h2 className="font-serif text-2xl font-bold text-white">Account Suspended</h2>
          <p className="text-xs text-[#98AAB0] leading-relaxed">
            This administrative account is currently suspended. Contact the platform owner for assistance.
          </p>
          <Button variant="outline" className="w-full" onClick={() => navigate('/login', { replace: true })}>
            Back to Admin Login
          </Button>
        </div>
      </div>
    );
  }

  const mustChangeFlag = Boolean(
    (profile as { must_change_password?: boolean } | null)?.must_change_password
  );

  return (
    <AuthSplitLayout
      title={isForcedChange || mustChangeFlag ? 'Password Change Required' : 'Set Administrator Password'}
      subtitle={`Establish a permanent password with at least ${PASSWORD_MIN_LENGTH} characters, upper & lowercase letters, a number, and a symbol.`}
      badgeText="Staff & Admin Security"
      quote="“Strong passwords protect the sanctity of student data and platform operations.”"
      quoteAuthor="ABrainoConscious Security Policy"
    >
      <div className="space-y-6">
        {linkStatus === 'verifying' ? (
          <div className="py-8 text-center space-y-4">
            <div className="relative mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-amber-500/10 border border-amber-500/30 text-amber-400">
              <div className="absolute inset-0 rounded-full border-2 border-amber-500 border-t-transparent animate-spin" />
              <Sparkles className="h-5 w-5 text-amber-400 animate-pulse" />
            </div>
            <div className="space-y-1">
              <h2 className="font-serif text-lg font-bold text-white">Verifying Studio Authorization</h2>
              <p className="text-xs text-[#98AAB0]">Validating reset link &amp; team permissions...</p>
            </div>
          </div>
        ) : linkStatus === 'invalid' && !success ? (
          <div className="space-y-4 rounded-xl border border-red-500/30 bg-red-500/10 p-5 text-center">
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-red-500/20 text-red-400">
              <AlertCircle className="h-5 w-5" />
            </div>
            <div className="space-y-1">
              <h2 className="font-semibold text-white text-sm">Link Expired or Invalid</h2>
              <p className="text-xs text-[#98AAB0] leading-relaxed">{linkError}</p>
            </div>
            <div className="pt-2 flex flex-col gap-2">
              {emailAuthEnabled && (
                <Button
                  type="button"
                  variant="primary"
                  className="w-full font-bold"
                  onClick={() => navigate('/forgot-password', { replace: true })}
                >
                  Request New Reset Link
                </Button>
              )}
              <Link
                to="/login"
                className="inline-flex items-center justify-center rounded-xl border border-[#1A373E] px-4 py-2 text-xs font-semibold text-[#E1E8EA] hover:bg-[#0E2024]"
              >
                Return to Admin Login
              </Link>
            </div>
          </div>
        ) : success ? (
          <div className="space-y-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-5 text-center animate-in fade-in">
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400">
              <CheckCircle2 className="h-5 w-5" />
            </div>
            <div className="space-y-1">
              <h2 className="font-semibold text-white text-sm">Studio Password Updated</h2>
              <p className="text-xs text-[#98AAB0] leading-relaxed">
                Your permanent credentials are verified and active.
              </p>
            </div>
            <div className="pt-2 flex flex-col gap-2">
              <Button
                type="button"
                variant="primary"
                className="w-full font-bold"
                onClick={() => navigate('/', { replace: true })}
              >
                Enter Naman Studio &rarr;
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            {(isForcedChange || mustChangeFlag) && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-200 flex items-start gap-2.5">
                <Lock className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" />
                <span className="leading-relaxed">
                  Your account was provisioned with a temporary password or invitation link. You must choose a personal password before accessing Admin Studio controls.
                </span>
              </div>
            )}

            {errorMessage && (
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3.5 text-xs text-red-300 flex items-start gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-red-400 mt-0.5" />
                <span>{errorMessage}</span>
              </div>
            )}

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label htmlFor={newPwId} className="block text-xs font-semibold text-white">
                  New Permanent Password
                </label>
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="text-[11px] text-[#98AAB0] hover:text-white flex items-center gap-1"
                >
                  {showPassword ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                  <span>{showPassword ? 'Hide' : 'Show'}</span>
                </button>
              </div>
              <input
                id={newPwId}
                type={showPassword ? 'text' : 'password'}
                required
                minLength={PASSWORD_MIN_LENGTH}
                autoComplete="new-password"
                placeholder={`At least ${PASSWORD_MIN_LENGTH} characters`}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3.5 py-2.5 text-xs text-white placeholder-[#98AAB0]/60 focus:border-amber-500 focus:outline-none"
              />
              <PasswordStrengthMeter password={password} />
            </div>

            <div className="space-y-1">
              <label htmlFor={confirmPwId} className="block text-xs font-semibold text-white">
                Confirm New Password
              </label>
              <input
                id={confirmPwId}
                type={showPassword ? 'text' : 'password'}
                required
                minLength={PASSWORD_MIN_LENGTH}
                autoComplete="new-password"
                placeholder="Re-enter your password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3.5 py-2.5 text-xs text-white placeholder-[#98AAB0]/60 focus:border-amber-500 focus:outline-none"
              />
            </div>

            <Button type="submit" variant="primary" disabled={loading} className="w-full font-bold">
              {loading ? 'Updating Password...' : 'Save Permanent Password'}
            </Button>
          </form>
        )}
      </div>
    </AuthSplitLayout>
  );
};


