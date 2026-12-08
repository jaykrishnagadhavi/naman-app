import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams, useLocation, Link } from 'react-router-dom';
import {
  AuthSplitLayout,
  GoogleButton,
  TurnstileCaptcha,
  useAuth,
  Button
} from '@abrainoconscious/ui';
import {
  LoginSchema,
  MagicLinkSchema,
  mapAuthError,
  sanitizeRedirectPath,
  sanitizeProgramSlug,
  getAppUrl
} from '@abrainoconscious/shared';
import { isWebEmailAuthEnabled, getWebTurnstileSiteKey } from '../../lib/env';
import { Eye, EyeOff, AlertCircle, Mail, CheckCircle2, Info, ShieldAlert } from 'lucide-react';

const WEB_THROTTLE_KEY = 'sb_web_failed_attempts';
const MAX_FAILED = 5;
const COOLDOWN_SEC = 60;

export const LoginPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { signInWithPassword, signInWithGoogle, sendMagicLink, refreshProfile } = useAuth();
  const emailAuthEnabled = isWebEmailAuthEnabled();
  const turnstileSiteKey = getWebTurnstileSiteKey();

  const nextParam = sanitizeRedirectPath(searchParams.get('next'), '/');
  const programParam = sanitizeProgramSlug(searchParams.get('program'));
  const emailDisabledNotice = searchParams.get('notice') === 'email_disabled';
  const resetSuccessNotice = searchParams.get('reset') === 'success';

  const [mode, setMode] = useState<'password' | 'magic-link'>('password');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [needsVerificationEmail, setNeedsVerificationEmail] = useState<string | null>(null);
  const [magicLinkSent, setMagicLinkSent] = useState(false);
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [cooldownRemaining, setCooldownRemaining] = useState(0);

  useEffect(() => {
    try {
      const stored = sessionStorage.getItem(WEB_THROTTLE_KEY);
      if (stored) {
        const count = parseInt(stored, 10);
        if (!Number.isNaN(count)) setFailedAttempts(count);
      }
    } catch {}
  }, []);

  useEffect(() => {
    if (cooldownRemaining <= 0) return;
    const t = setInterval(() => setCooldownRemaining((prev) => Math.max(0, prev - 1)), 1000);
    return () => clearInterval(t);
  }, [cooldownRemaining]);

  const recordFailure = () => {
    const next = failedAttempts + 1;
    setFailedAttempts(next);
    try {
      sessionStorage.setItem(WEB_THROTTLE_KEY, String(next));
    } catch {}
    if (next >= MAX_FAILED) setCooldownRemaining(COOLDOWN_SEC);
  };

  const resetFailures = () => {
    setFailedAttempts(0);
    try {
      sessionStorage.removeItem(WEB_THROTTLE_KEY);
    } catch {}
  };

  const handleGoogleLogin = async () => {
    setGoogleLoading(true);
    setErrorMessage(null);
    setNeedsVerificationEmail(null);
    try {
      const queryParams = new URLSearchParams();
      if (programParam) queryParams.set('program', programParam);
      if (nextParam && nextParam !== '/') queryParams.set('next', nextParam);

      const qs = queryParams.toString() ? `?${queryParams.toString()}` : '';
      const callbackUrl = `${getAppUrl('/auth/callback')}${qs}`;

      const { error } = await signInWithGoogle({ redirectTo: callbackUrl });
      if (error) {
        setErrorMessage(mapAuthError(error));
        setGoogleLoading(false);
      }
    } catch (err) {
      setErrorMessage(mapAuthError(err as Error));
      setGoogleLoading(false);
    }
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cooldownRemaining > 0) return;
    setErrorMessage(null);
    setNeedsVerificationEmail(null);

    const validation = LoginSchema.safeParse({ email, password });
    if (!validation.success) {
      setErrorMessage(validation.error.issues[0]?.message || 'Please check your inputs.');
      return;
    }

    if (turnstileSiteKey && !captchaToken) {
      setErrorMessage('Please complete the verification check first.');
      return;
    }

    setLoading(true);
    try {
      const cleanEmail = email.trim().toLowerCase();
      const { error } = await signInWithPassword(cleanEmail, password, {
        captchaToken: captchaToken || undefined,
      });
      if (error) {
        const lowerCode = (error.code || '').toLowerCase();
        const lowerMsg = (error.message || '').toLowerCase();
        if (lowerCode === 'email_not_confirmed' || lowerMsg.includes('email not confirmed')) {
          setNeedsVerificationEmail(cleanEmail);
        } else {
          recordFailure();
        }
        setErrorMessage(mapAuthError(error));
        setLoading(false);
        return;
      }

      resetFailures();
      const loadedProfile = await refreshProfile();
      if (loadedProfile && !loadedProfile.onboarding_completed_at) {
        navigate(`/onboarding${location.search}`, { replace: true });
        return;
      }

      // If program slug is present, land on that program's page
      if (programParam) {
        navigate(`/programs/${programParam}`, { replace: true });
        return;
      }

      navigate(nextParam, { replace: true });
    } catch (err) {
      recordFailure();
      setErrorMessage(mapAuthError(err as Error));
      setLoading(false);
    }
  };

  const handleMagicLinkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cooldownRemaining > 0) return;
    setErrorMessage(null);
    setNeedsVerificationEmail(null);

    const validation = MagicLinkSchema.safeParse({ email });
    if (!validation.success) {
      setErrorMessage(validation.error.issues[0]?.message || 'Please enter a valid email.');
      return;
    }

    if (turnstileSiteKey && !captchaToken) {
      setErrorMessage('Please complete the verification check first.');
      return;
    }

    setLoading(true);
    try {
      const queryParams = new URLSearchParams();
      if (programParam) queryParams.set('program', programParam);
      if (nextParam && nextParam !== '/') queryParams.set('next', nextParam);

      const qs = queryParams.toString() ? `?${queryParams.toString()}` : '';
      const emailRedirectTo = `${getAppUrl('/auth/callback')}${qs}`;

      const { error } = await sendMagicLink(email.trim().toLowerCase(), {
        emailRedirectTo,
        captchaToken: captchaToken || undefined,
      });
      if (error) {
        setErrorMessage(mapAuthError(error));
        setLoading(false);
        return;
      }

      setMagicLinkSent(true);
      setLoading(false);
    } catch (err) {
      setErrorMessage(mapAuthError(err as Error));
      setLoading(false);
    }
  };

  const signupLink = `/signup${
    programParam ? `?program=${encodeURIComponent(programParam)}` : ''
  }`;
  const forgotPasswordLink = `/forgot-password${
    programParam ? `?program=${encodeURIComponent(programParam)}` : ''
  }`;

  return (
    <AuthSplitLayout
      title="Welcome Back"
      subtitle="Sign in to your learning sanctuary and continue today’s progress."
      badgeText={programParam ? `Continuing to ${programParam}` : 'Student Portal'}
      quote="“The obstacle is not that you don't know enough. It is that you haven't given yourself permission to practice quietly.”"
      quoteAuthor="Naman — ABrainoConscious"
    >
      <div className="space-y-6">
        {emailDisabledNotice && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-200 flex items-start gap-2.5">
            <Info className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" />
            <span className="leading-relaxed">
              Email sign-in and password registration are temporarily paused while email delivery is rolled out. Please continue with Google to sign in or join.
            </span>
          </div>
        )}

        {resetSuccessNotice && (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs text-emerald-200 flex items-start gap-2.5">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400 mt-0.5" />
            <span className="leading-relaxed">
              Your password has been updated. Sign in below using your new credentials.
            </span>
          </div>
        )}

        {cooldownRemaining > 0 && (
          <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3.5 text-xs text-red-300 flex items-start gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0 text-red-400 mt-0.5" />
            <span>Too many failed sign-in attempts. Please wait <strong className="text-white">{cooldownRemaining}s</strong> before trying again.</span>
          </div>
        )}

        {/* Google OAuth Button */}
        <GoogleButton onClick={handleGoogleLogin} loading={googleLoading} label="Continue with Google" />

        {errorMessage && (
          <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3.5 text-xs text-red-300 space-y-2 animate-in fade-in">
            <div className="flex items-start gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-red-400 mt-0.5" />
              <span className="leading-relaxed">{errorMessage}</span>
            </div>
            {needsVerificationEmail && (
              <div className="pt-1">
                <Link
                  to={`/verify-email?email=${encodeURIComponent(needsVerificationEmail)}${programParam ? `&program=${encodeURIComponent(programParam)}` : ''}`}
                  className="inline-block text-[11px] font-semibold text-amber-400 hover:underline"
                >
                  Open Verification &amp; Resend Link &rarr;
                </Link>
              </div>
            )}
          </div>
        )}

        {emailAuthEnabled ? (
          <>
            <div className="relative flex items-center justify-center">
              <div className="w-full border-t border-[#1A373E]" />
              <span className="absolute bg-[#081619] px-3 text-[11px] uppercase tracking-wider text-[#98AAB0]">
                or sign in with email
              </span>
            </div>

            {magicLinkSent ? (
              <div className="space-y-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-5 text-center animate-in fade-in">
                <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400">
                  <CheckCircle2 className="h-5 w-5" />
                </div>
                <div className="space-y-1">
                  <h2 className="font-semibold text-white text-sm">Sign-in Link Dispatched</h2>
                  <p className="text-xs text-[#98AAB0]">
                    We sent a secure magic link to <strong className="text-white">{email}</strong>. Tap it to enter immediately.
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
                  Back to Password Sign In
                </button>
              </div>
            ) : mode === 'password' ? (
              /* Password Form */
              <form onSubmit={handlePasswordSubmit} noValidate className="space-y-4">
                <div className="space-y-1">
                  <label htmlFor="student-login-email" className="block text-xs font-semibold text-white">Email Address</label>
                  <input
                    id="student-login-email"
                    type="email"
                    required
                    autoComplete="email"
                    placeholder="you@domain.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    disabled={cooldownRemaining > 0}
                    className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3.5 py-2.5 text-xs text-white placeholder-[#98AAB0]/60 transition-colors focus:border-amber-500 focus:outline-none disabled:opacity-50"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label htmlFor="student-login-password" className="block text-xs font-semibold text-white">Password</label>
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
                    id="student-login-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    placeholder="Your account password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={cooldownRemaining > 0}
                    className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3.5 py-2.5 text-xs text-white placeholder-[#98AAB0]/60 transition-colors focus:border-amber-500 focus:outline-none disabled:opacity-50"
                  />
                </div>

                <TurnstileCaptcha siteKey={turnstileSiteKey} onToken={setCaptchaToken} />

                <div className="flex items-center justify-between text-xs pt-1">
                  <button
                    type="button"
                    onClick={() => setMode('magic-link')}
                    className="text-[#98AAB0] hover:text-amber-400 flex items-center gap-1.5 transition-colors"
                  >
                    <Mail className="h-3.5 w-3.5" />
                    <span>Email me a sign-in link</span>
                  </button>
                  <Link to={forgotPasswordLink} className="text-amber-400 hover:text-amber-300 hover:underline">
                    Forgot password?
                  </Link>
                </div>

                <div className="pt-2">
                  <Button type="submit" variant="primary" disabled={loading || cooldownRemaining > 0} className="w-full font-bold">
                    {loading ? 'Signing In...' : 'Sign In'}
                  </Button>
                </div>
              </form>
            ) : (
              /* Magic Link Form */
              <form onSubmit={handleMagicLinkSubmit} noValidate className="space-y-4">
                <div className="space-y-1">
                  <label htmlFor="student-magic-email" className="block text-xs font-semibold text-white">Email Address</label>
                  <input
                    id="student-magic-email"
                    type="email"
                    required
                    autoComplete="email"
                    placeholder="you@domain.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    disabled={cooldownRemaining > 0}
                    className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3.5 py-2.5 text-xs text-white placeholder-[#98AAB0]/60 transition-colors focus:border-amber-500 focus:outline-none disabled:opacity-50"
                  />
                </div>

                <TurnstileCaptcha siteKey={turnstileSiteKey} onToken={setCaptchaToken} />

                <div className="flex items-center justify-between text-xs pt-1">
                  <button
                    type="button"
                    onClick={() => setMode('password')}
                    className="text-[#98AAB0] hover:text-white"
                  >
                    &larr; Use password instead
                  </button>
                </div>

                <div className="pt-2">
                  <Button type="submit" variant="primary" disabled={loading || cooldownRemaining > 0} className="w-full font-bold">
                    {loading ? 'Dispatching Link...' : 'Send Magic Sign-In Link'}
                  </Button>
                </div>
              </form>
            )}

            <p className="text-center text-xs text-[#98AAB0]">
              Don't have an account yet?{' '}
              <Link to={signupLink} className="font-semibold text-amber-400 hover:text-amber-300 hover:underline">
                Join Now &rarr;
              </Link>
            </p>
          </>
        ) : (
          <div className="space-y-3 text-center">
            <p className="text-xs text-[#98AAB0] leading-relaxed">
              Sign in or join in one click using your Google account.
            </p>
            <p className="text-[11px] text-[#98AAB0]">
              By continuing, you agree to our{' '}
              <Link to="/terms" className="text-amber-400 hover:underline">Terms of Service</Link>,{' '}
              <Link to="/privacy" className="text-amber-400 hover:underline">Privacy Policy</Link>, and{' '}
              <Link to="/refund-policy" className="text-amber-400 hover:underline">Refund Policy</Link>.
            </p>
            <p className="text-xs text-[#98AAB0] pt-1">
              New student?{' '}
              <Link to={signupLink} className="font-semibold text-amber-400 hover:text-amber-300 hover:underline">
                Create account with Google &rarr;
              </Link>
            </p>
          </div>
        )}
      </div>
    </AuthSplitLayout>
  );
};

