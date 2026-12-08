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
  sanitizeProgramSlug,
} from '@abrainoconscious/shared';
import { isWebEmailAuthEnabled } from '../../lib/env';
import { Eye, EyeOff, AlertCircle, CheckCircle2, KeyRound, Sparkles } from 'lucide-react';

export const ResetPasswordPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const {
    supabase,
    user,
    profile,
    loading: authLoading,
    passwordRecoveryPending,
    updatePassword,
    clearPasswordRecovery,
    refreshProfile,
  } = useAuth();

  const programParam = sanitizeProgramSlug(searchParams.get('program'));
  const emailAuthEnabled = isWebEmailAuthEnabled();
  const modeParam = searchParams.get('mode');

  const newPwId = useId();
  const confirmPwId = useId();

  const [linkStatus, setLinkStatus] = useState<'verifying' | 'ready' | 'invalid'>('verifying');
  const [linkError, setLinkError] = useState<string | null>(null);

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const verifiedOnceRef = useRef(false);

  useEffect(() => {
    if (linkStatus === 'verifying' && user && (passwordRecoveryPending || modeParam === 'recovery' || modeParam === 'invite')) {
      setLinkStatus('ready');
    }
  }, [linkStatus, user, passwordRecoveryPending, modeParam]);

  useEffect(() => {
    let cancelled = false;
    const parsed = parseAuthCallbackParams(location.search, location.hash);

    if (parsed.error && !parsed.hasAuthParams) {
      setLinkError(mapAuthError({ message: parsed.errorDescription || parsed.error, code: parsed.error }));
      setLinkStatus('invalid');
      return;
    }

    if (parsed.hasAuthParams) {
      (async () => {
        try {
          const result = await processOAuthCallback({
            supabase,
            code: parsed.code,
            tokenHash: parsed.tokenHash,
            type: parsed.type || 'recovery',
            accessToken: parsed.accessToken,
            refreshToken: parsed.refreshToken,
            timeoutMs: 10000,
          });
          if (cancelled) return;

          if (result.session?.user) {
            stripAuthParamsFromUrl();
            setLinkStatus('ready');
            return;
          }

          const errMsg = result.error ? mapAuthError(result.error) : '';
          setLinkError(
            errMsg ||
              'This recovery link has expired or could not be verified. Please request a fresh password reset link.'
          );
          setLinkStatus('invalid');
        } catch (err) {
          if (!cancelled) {
            setLinkError(mapAuthError(err as Error));
            setLinkStatus('invalid');
          }
        }
      })();
      return () => {
        cancelled = true;
      };
    }

    if (authLoading) return;

    (async () => {
      const {
        data: { session: activeSession },
      } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));

      if (cancelled) return;

      if (
        activeSession?.user &&
        (passwordRecoveryPending || modeParam === 'recovery' || modeParam === 'invite' || Boolean(user))
      ) {
        setLinkStatus('ready');
        return;
      }

      if (!verifiedOnceRef.current) {
        verifiedOnceRef.current = true;
        setLinkError(
          'Your password reset link is missing or has expired. Request a new recovery email to choose a new password.'
        );
        setLinkStatus('invalid');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [supabase, location.search, location.hash, authLoading, passwordRecoveryPending, modeParam]);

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
      await refreshProfile().catch(() => null);
      setSuccess(true);
      setLoading(false);
    } catch (err) {
      setErrorMessage(mapAuthError(err as Error));
      setLoading(false);
    }
  };

  const postResetDestination = !profile?.onboarding_completed_at
    ? `/onboarding${programParam ? `?program=${encodeURIComponent(programParam)}` : ''}`
    : programParam
    ? `/programs/${encodeURIComponent(programParam)}`
    : '/my-programs';

  const forgotLink = `/forgot-password${programParam ? `?program=${encodeURIComponent(programParam)}` : ''}`;
  const loginLink = `/login${programParam ? `?program=${encodeURIComponent(programParam)}` : ''}`;

  return (
    <AuthSplitLayout
      title="Set New Password"
      subtitle={`Choose a strong password with at least ${PASSWORD_MIN_LENGTH} characters, upper & lowercase letters, a number, and a symbol.`}
      badgeText="Account Recovery"
      quote="“Clarity begins with deliberate boundaries. Protect your focus and your sanctuary.”"
      quoteAuthor="Naman — ABrainoConscious"
    >
      <div className="space-y-6">
        {linkStatus === 'verifying' ? (
          <div className="py-8 text-center space-y-4">
            <div className="relative mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-amber-500/10 border border-amber-500/30 text-amber-400">
              <div className="absolute inset-0 rounded-full border-2 border-amber-500 border-t-transparent animate-spin" />
              <Sparkles className="h-5 w-5 text-amber-400 animate-pulse" />
            </div>
            <div className="space-y-1">
              <h2 className="font-serif text-lg font-bold text-white">Verifying Recovery Link</h2>
              <p className="text-xs text-[#98AAB0]">Confirming your password reset session...</p>
            </div>
          </div>
        ) : linkStatus === 'invalid' && !success ? (
          <div className="space-y-4 rounded-xl border border-red-500/30 bg-red-500/10 p-5 text-center">
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-red-500/20 text-red-400">
              <AlertCircle className="h-5 w-5" />
            </div>
            <div className="space-y-1">
              <h2 className="font-semibold text-white text-sm">Reset Link Expired or Invalid</h2>
              <p className="text-xs text-[#98AAB0] leading-relaxed">{linkError}</p>
            </div>
            <div className="pt-2 flex flex-col gap-2">
              {emailAuthEnabled && (
                <Button
                  type="button"
                  variant="primary"
                  className="w-full font-bold"
                  onClick={() => navigate(forgotLink, { replace: true })}
                >
                  Request New Reset Link
                </Button>
              )}
              <Link
                to={loginLink}
                className="inline-flex items-center justify-center rounded-xl border border-[#1A373E] px-4 py-2 text-xs font-semibold text-[#E1E8EA] hover:bg-[#0E2024]"
              >
                Return to Sign In
              </Link>
            </div>
          </div>
        ) : success ? (
          <div className="space-y-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-5 text-center animate-in fade-in">
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400">
              <CheckCircle2 className="h-5 w-5" />
            </div>
            <div className="space-y-1">
              <h2 className="font-semibold text-white text-sm">Password Updated</h2>
              <p className="text-xs text-[#98AAB0] leading-relaxed">
                Your new password is saved and active for your account.
              </p>
            </div>
            <div className="pt-2 flex flex-col gap-2">
              <Button
                type="button"
                variant="primary"
                className="w-full font-bold"
                onClick={() => navigate(postResetDestination, { replace: true })}
              >
                Continue to Student Portal
              </Button>
              <Link to={loginLink} className="inline-block text-xs font-semibold text-amber-400 hover:underline pt-1">
                Go to Sign In &rarr;
              </Link>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            {errorMessage && (
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3.5 text-xs text-red-300 flex items-start gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-red-400 mt-0.5" />
                <span>{errorMessage}</span>
              </div>
            )}

            <div className="rounded-xl border border-[#1A373E] bg-[#040C0E]/60 p-3 flex items-center gap-2.5 text-xs text-[#98AAB0]">
              <KeyRound className="h-4 w-4 text-amber-400 shrink-0" />
              <span>Setting password for verified student account{user?.email ? `: ${user.email}` : ''}.</span>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label htmlFor={newPwId} className="block text-xs font-semibold text-white">
                  New Password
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
                className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3.5 py-2.5 text-xs text-white placeholder-[#98AAB0]/60 transition-colors focus:border-amber-500 focus:outline-none"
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
                placeholder="Re-enter your new password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3.5 py-2.5 text-xs text-white placeholder-[#98AAB0]/60 transition-colors focus:border-amber-500 focus:outline-none"
              />
            </div>

            <Button type="submit" variant="primary" disabled={loading} className="w-full font-bold">
              {loading ? 'Updating Password...' : 'Save New Password & Continue'}
            </Button>
          </form>
        )}
      </div>
    </AuthSplitLayout>
  );
};


