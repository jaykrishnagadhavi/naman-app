import React, { useId, useState, useEffect } from 'react';
import { useSearchParams, Link, Navigate } from 'react-router-dom';
import { AuthSplitLayout, TurnstileCaptcha, useAuth, Button } from '@abrainoconscious/ui';
import { mapAuthError, getAppUrl, sanitizeProgramSlug, ForgotPasswordSchema } from '@abrainoconscious/shared';
import { isWebEmailAuthEnabled, getWebTurnstileSiteKey } from '../../lib/env';
import { Mail, CheckCircle2, AlertCircle, ArrowLeft, Info } from 'lucide-react';

const VERIFY_COOLDOWN_KEY = 'abraino_verify_resend_until';
const COOLDOWN_SEC = 60;

function readRemainingCooldown(): number {
  try {
    const raw = sessionStorage.getItem(VERIFY_COOLDOWN_KEY);
    if (!raw) return 0;
    const until = parseInt(raw, 10);
    if (Number.isNaN(until)) return 0;
    return Math.max(0, Math.ceil((until - Date.now()) / 1000));
  } catch {
    return 0;
  }
}

export const VerifyEmailPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const { resendVerification } = useAuth();

  const initialEmail = (searchParams.get('email') || '').trim();
  const program = sanitizeProgramSlug(searchParams.get('program'));
  const expiredNotice = searchParams.get('expired') === '1';
  const existingHint = searchParams.get('existing_hint') === '1';
  const emailAuthEnabled = isWebEmailAuthEnabled();
  const turnstileSiteKey = getWebTurnstileSiteKey();

  const emailInputId = useId();
  const [email, setEmail] = useState(initialEmail);
  const [cooldown, setCooldown] = useState<number>(() => {
    if (expiredNotice || !initialEmail) return 0;
    const existing = readRemainingCooldown();
    if (existing > 0) return existing;
    try {
      sessionStorage.setItem(VERIFY_COOLDOWN_KEY, String(Date.now() + COOLDOWN_SEC * 1000));
    } catch {}
    return COOLDOWN_SEC;
  });
  const [resending, setResending] = useState(false);
  const [resendSuccess, setResendSuccess] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);

  useEffect(() => {
    if (!emailAuthEnabled || cooldown <= 0) return;
    const timer = setInterval(() => {
      setCooldown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldown, emailAuthEnabled]);

  if (!emailAuthEnabled) {
    const query = new URLSearchParams({ notice: 'email_disabled' });
    if (program) query.set('program', program);
    return <Navigate to={`/login?${query.toString()}`} replace />;
  }

  const handleResend = async () => {
    setErrorMessage(null);
    setResendSuccess(false);

    const check = ForgotPasswordSchema.safeParse({ email });
    if (!check.success) {
      setErrorMessage(check.error.issues[0]?.message || 'Please enter a valid email address.');
      return;
    }

    if (cooldown > 0) return;
    if (turnstileSiteKey && !captchaToken) {
      setErrorMessage('Please complete the verification check first.');
      return;
    }

    setResending(true);
    try {
      const redirectQuery = program ? `?program=${encodeURIComponent(program)}` : '';
      const emailRedirectTo = `${getAppUrl('/auth/callback')}${redirectQuery}`;

      const { error } = await resendVerification(check.data.email.toLowerCase(), {
        emailRedirectTo,
        captchaToken: captchaToken || undefined,
      });
      if (error) {
        setErrorMessage(mapAuthError(error));
        setResending(false);
        return;
      }

      setResendSuccess(true);
      try {
        sessionStorage.setItem(VERIFY_COOLDOWN_KEY, String(Date.now() + COOLDOWN_SEC * 1000));
      } catch {}
      setCooldown(COOLDOWN_SEC);
      setResending(false);
    } catch (err) {
      setErrorMessage(mapAuthError(err as Error));
      setResending(false);
    }
  };

  const loginLink = `/login${program ? `?program=${encodeURIComponent(program)}` : ''}`;

  return (
    <AuthSplitLayout
      title={expiredNotice ? 'Verification Link Expired' : 'Check Your Inbox'}
      subtitle={
        expiredNotice
          ? 'Your confirmation link expired. Request a new verification email below.'
          : 'We sent a confirmation link to activate your student account.'
      }
      badgeText="Email Verification"
      quote="“Every worthwhile transformation starts with taking the first small, deliberate step.”"
      quoteAuthor="Naman — ABrainoConscious"
    >
      <div className="space-y-6 text-center">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-400">
          <Mail className="h-7 w-7" />
        </div>

        <div className="space-y-2">
          <p className="text-xs text-[#98AAB0] leading-relaxed">
            If <strong className="text-white">{email || 'your email'}</strong> is eligible for email signup, a confirmation link has been dispatched. Tap it to verify your inbox before signing in.
          </p>
          <p className="text-[11px] text-[#98AAB0]">
            Didn&apos;t see it after a minute? Check Spam or Promotions. Verification links must open cleanly without email scanners modifying the URL.
          </p>
        </div>

        {existingHint && (
          <div className="rounded-xl border border-[#1A373E] bg-[#040C0E]/70 p-3 text-left text-[11px] text-[#98AAB0] flex items-start gap-2">
            <Info className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
            <span>
              Previously joined with Google? Keep using <strong className="text-white">Continue with Google</strong> or use{' '}
              <Link to="/forgot-password" className="text-amber-400 underline">Forgot Password</Link> to add an email login password.
            </span>
          </div>
        )}

        {!initialEmail && (
          <div className="text-left space-y-1">
            <label htmlFor={emailInputId} className="block text-xs font-semibold text-white">
              Account Email Address
            </label>
            <input
              id={emailInputId}
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@domain.com"
              className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3.5 py-2.5 text-xs text-white placeholder-[#98AAB0]/60 focus:border-amber-500 focus:outline-none"
            />
          </div>
        )}

        {resendSuccess && (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-300 flex items-center justify-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
            <span>If this address is pending verification, a fresh link is on its way.</span>
          </div>
        )}

        {errorMessage && (
          <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300 flex items-center justify-center gap-2">
            <AlertCircle className="h-4 w-4 text-red-400 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}

        <TurnstileCaptcha siteKey={turnstileSiteKey} onToken={setCaptchaToken} />

        <div className="pt-2 space-y-3">
          <Button
            variant="outline"
            disabled={cooldown > 0 || resending || !email.trim()}
            onClick={handleResend}
            className="w-full text-xs font-semibold"
          >
            {resending
              ? 'Sending Link...'
              : cooldown > 0
              ? `Resend Verification Email (${cooldown}s)`
              : 'Resend Verification Email'}
          </Button>

          <div>
            <Link
              to={loginLink}
              className="inline-flex items-center gap-1.5 text-xs text-[#98AAB0] hover:text-white"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Back to Login</span>
            </Link>
          </div>
        </div>
      </div>
    </AuthSplitLayout>
  );
};


