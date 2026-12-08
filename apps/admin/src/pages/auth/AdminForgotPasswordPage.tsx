import React, { useEffect, useId, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { AuthSplitLayout, TurnstileCaptcha, useAuth, Button } from '@abrainoconscious/ui';
import { ForgotPasswordSchema, mapAuthError, getAdminUrl } from '@abrainoconscious/shared';
import { AlertCircle, CheckCircle2, ArrowLeft } from 'lucide-react';
import { isAdminEmailAuthEnabled, getAdminTurnstileSiteKey } from '../../lib/env';

const ADMIN_RESET_COOLDOWN_KEY = 'abraino_admin_reset_until';
const RESET_COOLDOWN_SEC = 60;

export const AdminForgotPasswordPage: React.FC = () => {
  const { sendPasswordReset } = useAuth();
  const emailAuthEnabled = isAdminEmailAuthEnabled();
  const turnstileSiteKey = getAdminTurnstileSiteKey();

  const emailId = useId();
  const [email, setEmail] = useState('');
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState<number>(() => {
    try {
      const raw = sessionStorage.getItem(ADMIN_RESET_COOLDOWN_KEY);
      if (!raw) return 0;
      return Math.max(0, Math.ceil((parseInt(raw, 10) - Date.now()) / 1000));
    } catch {
      return 0;
    }
  });

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setInterval(() => setCooldown((prev) => Math.max(0, prev - 1)), 1000);
    return () => clearInterval(timer);
  }, [cooldown]);

  if (!emailAuthEnabled) {
    return <Navigate to="/login?notice=email_disabled" replace />;
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    if (cooldown > 0) return;

    const validation = ForgotPasswordSchema.safeParse({ email });
    if (!validation.success) {
      setErrorMessage(validation.error.issues[0]?.message || 'Please enter a valid administrator email.');
      return;
    }

    if (turnstileSiteKey && !captchaToken) {
      setErrorMessage('Please complete verification before sending a reset link.');
      return;
    }

    setLoading(true);
    try {
      const resetRedirectUrl = getAdminUrl('/reset-password');
      const { error } = await sendPasswordReset(validation.data.email.toLowerCase(), {
        redirectTo: resetRedirectUrl,
        captchaToken: captchaToken || undefined,
      });

      if (error) {
        setErrorMessage(mapAuthError(error));
        setLoading(false);
        return;
      }

      try {
        sessionStorage.setItem(ADMIN_RESET_COOLDOWN_KEY, String(Date.now() + RESET_COOLDOWN_SEC * 1000));
      } catch {}
      setCooldown(RESET_COOLDOWN_SEC);
      setSent(true);
      setLoading(false);
    } catch (err) {
      setErrorMessage(mapAuthError(err as Error));
      setLoading(false);
    }
  };

  return (
    <AuthSplitLayout
      title="Admin Password Recovery"
      subtitle="Enter your administrator or staff email to receive a password creation or reset link."
      badgeText="Naman Studio Security"
      quote="“Admins and staff establish private passwords through verified email links.”"
      quoteAuthor="ABrainoConscious Security Policy"
    >
      <div className="space-y-6">
        {errorMessage && (
          <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3.5 text-xs text-red-300 flex items-start gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-red-400 mt-0.5" />
            <span>{errorMessage}</span>
          </div>
        )}

        {sent ? (
          <div className="space-y-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-5 text-center animate-in fade-in">
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400">
              <CheckCircle2 className="h-5 w-5" />
            </div>
            <div className="space-y-1">
              <h2 className="font-semibold text-white text-sm">Check Your Inbox</h2>
              <p className="text-xs text-[#98AAB0] leading-relaxed">
                If a Studio account exists for <strong className="text-white">{email}</strong>, instructions to reset your password have been sent.
              </p>
            </div>
            <div className="pt-2 space-y-2">
              <Button
                type="button"
                variant="outline"
                disabled={cooldown > 0}
                onClick={() => setSent(false)}
                className="w-full text-xs"
              >
                {cooldown > 0 ? `Send Another Link (${cooldown}s)` : 'Send Another Link'}
              </Button>
              <Link to="/login" className="inline-block text-xs font-semibold text-amber-400 hover:underline pt-1">
                Return to Admin Login
              </Link>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <div className="space-y-1">
              <label htmlFor={emailId} className="block text-xs font-semibold text-white">Administrator Email</label>
              <input
                id={emailId}
                type="email"
                required
                autoComplete="email"
                placeholder="admin@abrainoconscious.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3.5 py-2.5 text-xs text-white placeholder-[#98AAB0]/60 focus:border-amber-500 focus:outline-none"
              />
            </div>

            <TurnstileCaptcha siteKey={turnstileSiteKey} onToken={setCaptchaToken} />

            <Button type="submit" variant="primary" disabled={loading || cooldown > 0} className="w-full font-bold">
              {loading
                ? 'Sending Instructions...'
                : cooldown > 0
                ? `Wait ${cooldown}s Before Resending`
                : 'Send Password Reset Link'}
            </Button>
          </form>
        )}

        <div className="text-center pt-2">
          <Link
            to="/login"
            className="inline-flex items-center gap-1.5 text-xs text-[#98AAB0] hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Admin Login</span>
          </Link>
        </div>
      </div>
    </AuthSplitLayout>
  );
};


