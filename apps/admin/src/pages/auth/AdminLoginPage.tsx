import React, { useState, useEffect } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import {
  AuthSplitLayout,
  GoogleButton,
  useAuth,
  TotpChallengeModal,
  TurnstileCaptcha,
  Button
} from '@abrainoconscious/ui';
import {
  LoginSchema,
  MagicLinkSchema,
  mapAuthError,
  sanitizeRedirectPath,
  evaluatePrivilegedAccess,
  getAdminUrl,
  getAppUrl,
  isDev
} from '@abrainoconscious/shared';
import { getAdminTurnstileSiteKey, isAdminEmailAuthEnabled } from '../../lib/env';
import { Eye, EyeOff, AlertCircle, Mail, ShieldAlert, CheckCircle2, Clock, ArrowRight, LogOut } from 'lucide-react';

const THROTTLE_STORAGE_KEY = 'sb_admin_failed_attempts';
const MAGIC_COOLDOWN_KEY = 'sb_admin_magic_cooldown_until';
const MAX_FAILED_ATTEMPTS = 5;
const COOLDOWN_SECONDS = 60;

export const AdminLoginPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { signInWithPassword, signInWithGoogle, sendMagicLink, supabase, signOut, refreshProfileResult } = useAuth();
  const emailAuthEnabled = isAdminEmailAuthEnabled();
  const turnstileSiteKey = getAdminTurnstileSiteKey();

  const nextParam = sanitizeRedirectPath(searchParams.get('next'), '/');
  const timeoutReason = searchParams.get('reason') === 'idle_timeout';
  const mfaRequired = searchParams.get('mfa') === 'required';
  const emailDisabledNotice = searchParams.get('notice') === 'email_disabled';

  const [mode, setMode] = useState<'password' | 'magic-link'>('password');
  const [showPasswordFallback, setShowPasswordFallback] = useState(emailAuthEnabled);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [magicLinkSent, setMagicLinkSent] = useState(false);
  const [magicCooldown, setMagicCooldown] = useState(0);

  // Client-side throttling
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [cooldownRemaining, setCooldownRemaining] = useState(0);

  // MFA TOTP Challenge
  const [showTotpChallenge, setShowTotpChallenge] = useState(false);
  const [accessDenied, setAccessDenied] = useState(false);

  useEffect(() => {
    if (!mfaRequired) return;
    let active = true;
    (async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!active || !session) return;
        const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
        if (!active || error || !data) return;
        if (data.nextLevel === 'aal2' && data.currentLevel === 'aal1') {
          setShowTotpChallenge(true);
        } else if (data.currentLevel === 'aal2' || data.nextLevel === 'aal1') {
          navigate(nextParam, { replace: true });
        }
      } catch (err) {
        console.warn('Failed to evaluate MFA assurance level:', err);
      }
    })();
    return () => {
      active = false;
    };
  }, [mfaRequired, supabase, nextParam, navigate]);

  useEffect(() => {
    try {
      const stored = sessionStorage.getItem(THROTTLE_STORAGE_KEY);
      if (stored) {
        const count = parseInt(stored, 10);
        if (!isNaN(count)) setFailedAttempts(count);
      }
      const magicUntil = Number(sessionStorage.getItem(MAGIC_COOLDOWN_KEY) || '0');
      const remaining = Math.ceil((magicUntil - Date.now()) / 1000);
      if (remaining > 0) setMagicCooldown(remaining);
    } catch {}
  }, []);

  useEffect(() => {
    if (cooldownRemaining <= 0) return;
    const interval = setInterval(() => {
      setCooldownRemaining((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearInterval(interval);
  }, [cooldownRemaining]);

  useEffect(() => {
    if (magicCooldown <= 0) return;
    const interval = setInterval(() => {
      setMagicCooldown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearInterval(interval);
  }, [magicCooldown]);

  const recordFailedAttempt = () => {
    const nextCount = failedAttempts + 1;
    setFailedAttempts(nextCount);
    try {
      sessionStorage.setItem(THROTTLE_STORAGE_KEY, nextCount.toString());
    } catch {}

    if (nextCount >= MAX_FAILED_ATTEMPTS) {
      setCooldownRemaining(COOLDOWN_SECONDS);
    }
  };

  const resetFailedAttempts = () => {
    setFailedAttempts(0);
    try {
      sessionStorage.removeItem(THROTTLE_STORAGE_KEY);
    } catch {}
  };

  const checkAalAndProceed = async () => {
    resetFailedAttempts();
    try {
      const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (error || !data) {
        setErrorMessage('Could not verify your MFA assurance level. Please sign in again.');
        setLoading(false);
        return;
      }
      if (data.nextLevel === 'aal2' && data.currentLevel === 'aal1') {
        // TOTP is enrolled on this account: challenge the user
        setShowTotpChallenge(true);
        setLoading(false);
        return;
      }
      navigate(nextParam, { replace: true });
    } catch {
      setErrorMessage('Could not verify your MFA assurance level. Please sign in again.');
      setLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    if (cooldownRemaining > 0) return;
    setGoogleLoading(true);
    setErrorMessage(null);

    try {
      const callbackUrl = `${getAdminUrl('/auth/callback')}${
        nextParam && nextParam !== '/' ? `?next=${encodeURIComponent(nextParam)}` : ''
      }`;

      const { error } = await signInWithGoogle({ redirectTo: callbackUrl });
      if (error) {
        recordFailedAttempt();
        setErrorMessage(mapAuthError(error));
        setGoogleLoading(false);
      }
    } catch (err) {
      recordFailedAttempt();
      setErrorMessage(mapAuthError(err as Error));
      setGoogleLoading(false);
    }
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cooldownRemaining > 0) return;

    setErrorMessage(null);

    const validation = LoginSchema.safeParse({ email, password });
    if (!validation.success) {
      setErrorMessage(validation.error.issues[0]?.message || 'Please check your inputs.');
      return;
    }

    setLoading(true);
    try {
      const { error } = await signInWithPassword(email.trim(), password, {
        captchaToken: captchaToken || undefined,
      });
      if (error) {
        recordFailedAttempt();
        setErrorMessage(mapAuthError(error));
        setLoading(false);
        return;
      }

      // Verify role directly via shared retry-capable profile hydration before proceeding
      const { data: { user: currentUser } } = await supabase.auth.getUser();
      if (!currentUser) {
        await signOut();
        setErrorMessage('Could not confirm your active session. Please try again.');
        setLoading(false);
        return;
      }

      const profileOutcome = await refreshProfileResult(currentUser.id);
      const verdict = evaluatePrivilegedAccess({
        sessionLoading: false,
        hasUser: true,
        profileLoading: false,
        profileError: profileOutcome.error,
        profile: profileOutcome.profile,
        allowedRoles: ['admin', 'staff'],
      });

      if (verdict === 'profile_error') {
        setErrorMessage(
          isDev() && profileOutcome.error
            ? profileOutcome.error
            : 'Could not verify your studio profile right now. Please try again.'
        );
        setLoading(false);
        return;
      }

      if (verdict === 'blocked') {
        await signOut();
        setErrorMessage('This administrative account has been suspended or revoked. Contact the workspace administrator.');
        setLoading(false);
        return;
      }

      if (verdict === 'denied') {
        await signOut();
        setAccessDenied(true);
        setLoading(false);
        return;
      }

      const mustChangePassword = Boolean(
        (profileOutcome.profile as { must_change_password?: boolean } | null)?.must_change_password
      );
      if (mustChangePassword) {
        resetFailedAttempts();
        setLoading(false);
        navigate('/reset-password?required=1', { replace: true });
        return;
      }

      await checkAalAndProceed();
    } catch (err) {
      recordFailedAttempt();
      setErrorMessage(mapAuthError(err as Error));
      setLoading(false);
    }
  };

  const handleMagicLinkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cooldownRemaining > 0 || magicCooldown > 0) return;

    setErrorMessage(null);

    const validation = MagicLinkSchema.safeParse({ email });
    if (!validation.success) {
      setErrorMessage(validation.error.issues[0]?.message || 'Please enter a valid email.');
      return;
    }

    setLoading(true);
    try {
      const emailRedirectTo = `${getAdminUrl('/auth/callback')}${
        nextParam && nextParam !== '/' ? `?next=${encodeURIComponent(nextParam)}` : ''
      }`;

      const { error } = await sendMagicLink(email.trim(), {
        emailRedirectTo,
        captchaToken: captchaToken || undefined,
      });
      if (error) {
        recordFailedAttempt();
        setErrorMessage(mapAuthError(error));
        setLoading(false);
        return;
      }

      setMagicLinkSent(true);
      setMagicCooldown(COOLDOWN_SECONDS);
      try {
        sessionStorage.setItem(MAGIC_COOLDOWN_KEY, String(Date.now() + COOLDOWN_SECONDS * 1000));
      } catch {}
      setLoading(false);
    } catch (err) {
      recordFailedAttempt();
      setErrorMessage(mapAuthError(err as Error));
      setLoading(false);
    }
  };

  if (accessDenied) {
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
                setAccessDenied(false);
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

  return (
    <>
      <AuthSplitLayout
        title="Naman Studio"
        subtitle="Administrative console for cohort management, daily live links, and platform operations."
        badgeText="Staff & Creator Portal"
        photoSrc="/img/naman/naman-header-960.webp"
        quote="“Lead with responsibility. Guard student trust with absolute precision.”"
        quoteAuthor="Naman — ABrainoConscious"
      >
        <div className="space-y-6">
          {timeoutReason && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-300 flex items-start gap-2 animate-in fade-in">
              <Clock className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" />
              <span>Your session locked after 30 minutes of inactivity. Please sign in to resume.</span>
            </div>
          )}

          {emailDisabledNotice && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-200 flex items-start gap-2 animate-in fade-in">
              <AlertCircle className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" />
              <span>
                Email password recovery links are paused until transactional email is enabled. Sign in with Google below or use break-glass credentials if provisioned.
              </span>
            </div>
          )}

          {cooldownRemaining > 0 && (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-xs text-red-300 space-y-1 animate-in fade-in">
              <div className="flex items-center gap-2 font-bold text-red-400">
                <ShieldAlert className="h-4 w-4 shrink-0" />
                <span>Login Attempts Temporarily Throttled</span>
              </div>
              <p>
                Too many failed attempts. For security, please wait{' '}
                <strong className="text-white">{cooldownRemaining}s</strong> before trying again.
              </p>
            </div>
          )}

          {errorMessage && (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3.5 text-xs text-red-300 flex items-start gap-2 animate-in fade-in">
              <AlertCircle className="h-4 w-4 shrink-0 text-red-400 mt-0.5" />
              <span className="leading-relaxed">{errorMessage}</span>
            </div>
          )}

          {/* Google OAuth Button */}
          <GoogleButton
            onClick={handleGoogleLogin}
            loading={googleLoading}
            disabled={cooldownRemaining > 0}
            label="Continue with Google"
          />

          <div className="relative flex items-center justify-center">
            <div className="w-full border-t border-[#1A373E]" />
            <span className="absolute bg-[#081619] px-3 text-[11px] uppercase tracking-wider text-[#98AAB0]">
              or administrative email
            </span>
          </div>

          {!emailAuthEnabled && !showPasswordFallback ? (
            <div className="text-center pt-1">
              <button
                type="button"
                onClick={() => setShowPasswordFallback(true)}
                className="text-xs text-[#8D9FA4] hover:text-amber-400 underline underline-offset-4 transition-colors"
              >
                Staff / Admin Break-Glass Password Sign-In
              </button>
            </div>
          ) : magicLinkSent && emailAuthEnabled ? (
            <div className="space-y-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-5 text-center animate-in fade-in">
              <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400">
                <CheckCircle2 className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <h3 className="font-semibold text-white text-sm">Admin Sign-In Link Sent</h3>
                <p className="text-xs text-[#8D9FA4]">
                  A magic authentication link was dispatched to <strong className="text-white">{email}</strong>.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setMagicLinkSent(false);
                  setMode('password');
                }}
                className="text-xs text-amber-400 hover:underline pt-2 inline-block"
              >
                Use Password Instead
              </button>
            </div>
          ) : mode === 'password' ? (
            <form onSubmit={handlePasswordSubmit} noValidate className="space-y-4">
              <div className="space-y-1">
                <label htmlFor="admin-login-email" className="block text-xs font-semibold text-white">Administrator Email</label>
                <input
                  id="admin-login-email"
                  type="email"
                  required
                  autoComplete="email"
                  placeholder="admin@abrainoconscious.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={cooldownRemaining > 0}
                  className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3.5 py-2.5 text-xs text-white placeholder-[#98AAB0]/60 focus:border-amber-500 focus:outline-none disabled:opacity-50"
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label htmlFor="admin-login-password" className="block text-xs font-semibold text-white">Password</label>
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="text-[11px] text-[#8D9FA4] hover:text-white flex items-center gap-1"
                  >
                    {showPassword ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                    <span>{showPassword ? 'Hide' : 'Show'}</span>
                  </button>
                </div>
                <input
                  id="admin-login-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  placeholder="Your admin password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={cooldownRemaining > 0}
                  className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3.5 py-2.5 text-xs text-white placeholder-[#98AAB0]/60 focus:border-amber-500 focus:outline-none disabled:opacity-50"
                />
              </div>

              {emailAuthEnabled && (
                <div className="flex items-center justify-between text-xs pt-1">
                  <button
                    type="button"
                    onClick={() => setMode('magic-link')}
                    className="text-[#8D9FA4] hover:text-amber-400 flex items-center gap-1.5 transition-colors"
                  >
                    <Mail className="h-3.5 w-3.5" />
                    <span>Email me a sign-in link</span>
                  </button>
                  <Link to="/forgot-password" className="text-amber-400 hover:text-amber-300 hover:underline">
                    Forgot password?
                  </Link>
                </div>
              )}

              <TurnstileCaptcha siteKey={turnstileSiteKey} onToken={setCaptchaToken} />

              <div className="pt-2">
                <Button
                  type="submit"
                  variant="primary"
                  disabled={loading || cooldownRemaining > 0}
                  className="w-full font-bold"
                >
                  {loading ? 'Authenticating...' : 'Sign In to Studio'}
                </Button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleMagicLinkSubmit} className="space-y-4">
              <div className="space-y-1">
                <label htmlFor="admin-magic-email" className="block text-xs font-semibold text-white">Administrator Email</label>
                <input
                  id="admin-magic-email"
                  type="email"
                  required
                  autoComplete="email"
                  placeholder="admin@abrainoconscious.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={cooldownRemaining > 0}
                  className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3.5 py-2.5 text-xs text-white placeholder-[#98AAB0]/60 focus:border-amber-500 focus:outline-none disabled:opacity-50"
                />
              </div>

              <div className="flex items-center justify-between text-xs pt-1">
                <button
                  type="button"
                  onClick={() => setMode('password')}
                  className="text-[#8D9FA4] hover:text-white"
                >
                  &larr; Use password instead
                </button>
              </div>

              <TurnstileCaptcha siteKey={turnstileSiteKey} onToken={setCaptchaToken} />

              <div className="pt-2">
                <Button
                  type="submit"
                  variant="primary"
                  disabled={loading || cooldownRemaining > 0 || magicCooldown > 0}
                  className="w-full font-bold"
                >
                  {loading
                    ? 'Dispatching Link...'
                    : magicCooldown > 0
                      ? `Wait ${magicCooldown}s`
                      : 'Send Magic Sign-In Link'}
                </Button>
              </div>
            </form>
          )}

          <div className="text-center pt-2 text-[11px] text-[#98AAB0]">
            ABrainoConscious Management Dashboard • Staff & Admin Access Only
          </div>
        </div>
      </AuthSplitLayout>

      {/* TOTP 2FA Verification Modal */}
      <TotpChallengeModal
        show={showTotpChallenge}
        onSuccess={() => {
          setShowTotpChallenge(false);
          navigate(nextParam, { replace: true });
        }}
        onCancel={() => {
          setShowTotpChallenge(false);
          signOut().catch(console.warn);
        }}
      />
    </>
  );
};
