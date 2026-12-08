import React, { useState } from 'react';
import { KeyRound, CheckCircle2, AlertCircle, Eye, EyeOff } from 'lucide-react';
import { Button, PasswordStrengthMeter, useAuth } from '@abrainoconscious/ui';
import {
  ChangePasswordSchema,
  PASSWORD_MIN_LENGTH,
  mapAuthError,
} from '@abrainoconscious/shared';

/**
 * Self-service password management card for Studio admins/staff inside Admin Settings -> Security.
 * Enforces current password verification for existing email credentials and 12+ character complexity.
 */
export const AdminPasswordSecurityCard: React.FC = () => {
  const { user, supabase, updatePassword, refreshProfile } = useAuth();

  const isGoogleOnly =
    user?.app_metadata?.provider === 'google' &&
    (!user?.identities || !user.identities.some((id) => id.provider === 'email'));

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [saving, setSaving] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    if (!isGoogleOnly && !currentPassword) {
      setErrorMessage('Please enter your current password to verify this change.');
      return;
    }

    const validation = ChangePasswordSchema.safeParse({
      currentPassword: isGoogleOnly ? undefined : currentPassword,
      newPassword,
      confirmPassword,
    });
    if (!validation.success) {
      setErrorMessage(validation.error.issues[0]?.message || 'Please check your password inputs.');
      return;
    }

    if (!isGoogleOnly && currentPassword === newPassword) {
      setErrorMessage('New password must be different from your current password.');
      return;
    }

    setSaving(true);
    try {
      if (!isGoogleOnly) {
        const accountEmail = user?.email?.trim();
        if (!accountEmail) {
          setErrorMessage('No verified email address was found on your studio account.');
          setSaving(false);
          return;
        }
        const { error: verifyErr } = await supabase.auth.signInWithPassword({
          email: accountEmail,
          password: currentPassword,
        });
        if (verifyErr) {
          setErrorMessage('Current password is incorrect.');
          setSaving(false);
          return;
        }
      }

      const { error } = await updatePassword(newPassword);
      if (error) {
        setErrorMessage(mapAuthError(error));
        setSaving(false);
        return;
      }

      await refreshProfile();
      setSuccessMessage(
        isGoogleOnly
          ? 'Studio password added to your account. Both Google Sign-In and email/password are now active.'
          : 'Your studio password has been updated.'
      );
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setShowCurrentPassword(false);
      setShowNewPassword(false);
      setShowConfirmPassword(false);
      setSaving(false);
    } catch (err) {
      setErrorMessage(mapAuthError(err as Error));
      setSaving(false);
    }
  };

  return (
    <div className="rounded-2xl border border-[#1A373E] bg-[#081619] p-6 space-y-4">
      <div className="flex items-center gap-3 border-b border-[#1A373E] pb-4">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-400">
          <KeyRound className="h-5 w-5" />
        </div>
        <div>
          <h3 className="font-serif text-base font-bold text-white">
            {isGoogleOnly ? 'Add Backup Studio Password' : 'Change Studio Password'}
          </h3>
          <p className="text-xs text-[#8D9FA4]">
            {isGoogleOnly
              ? `Attach a strong ${PASSWORD_MIN_LENGTH}+ character password without creating a second profile.`
              : `Requires current password confirmation and ${PASSWORD_MIN_LENGTH}+ characters with uppercase, lowercase, number, and symbol.`}
          </p>
        </div>
      </div>

      {successMessage && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          <span>{successMessage}</span>
        </div>
      )}

      {errorMessage && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300 flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
          <span>{errorMessage}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} noValidate className="space-y-4 max-w-md">
        {!isGoogleOnly && (
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <label htmlFor="admin-settings-current-pw" className="block text-xs font-semibold text-white">
                Current Password
              </label>
              <button
                type="button"
                onClick={() => setShowCurrentPassword((p) => !p)}
                className="text-[11px] text-[#8D9FA4] hover:text-white flex items-center gap-1"
              >
                {showCurrentPassword ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                <span>{showCurrentPassword ? 'Hide' : 'Show'}</span>
              </button>
            </div>
            <input
              id="admin-settings-current-pw"
              type={showCurrentPassword ? 'text' : 'password'}
              autoComplete="current-password"
              required
              placeholder="Enter your current password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3.5 py-2.5 text-xs text-white placeholder-[#98AAB0]/60 focus:border-amber-500 focus:outline-none"
            />
          </div>
        )}

        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <label htmlFor="admin-settings-new-pw" className="block text-xs font-semibold text-white">
              {isGoogleOnly ? 'Studio Password' : 'New Password'}
            </label>
            <button
              type="button"
              onClick={() => setShowNewPassword((p) => !p)}
              className="text-[11px] text-[#8D9FA4] hover:text-white flex items-center gap-1"
            >
              {showNewPassword ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
              <span>{showNewPassword ? 'Hide' : 'Show'}</span>
            </button>
          </div>
          <input
            id="admin-settings-new-pw"
            type={showNewPassword ? 'text' : 'password'}
            autoComplete="new-password"
            required
            placeholder={`Minimum ${PASSWORD_MIN_LENGTH} characters`}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3.5 py-2.5 text-xs text-white placeholder-[#98AAB0]/60 focus:border-amber-500 focus:outline-none"
          />
          <PasswordStrengthMeter password={newPassword} />
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <label htmlFor="admin-settings-confirm-pw" className="block text-xs font-semibold text-white">
              Confirm New Password
            </label>
            <button
              type="button"
              onClick={() => setShowConfirmPassword((p) => !p)}
              className="text-[11px] text-[#8D9FA4] hover:text-white flex items-center gap-1"
            >
              {showConfirmPassword ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
              <span>{showConfirmPassword ? 'Hide' : 'Show'}</span>
            </button>
          </div>
          <input
            id="admin-settings-confirm-pw"
            type={showConfirmPassword ? 'text' : 'password'}
            autoComplete="new-password"
            required
            placeholder="Re-enter password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            className="w-full rounded-xl border border-[#1A373E] bg-[#040C0E] px-3.5 py-2.5 text-xs text-white placeholder-[#98AAB0]/60 focus:border-amber-500 focus:outline-none"
          />
        </div>

        <Button type="submit" variant="primary" size="sm" disabled={saving}>
          {saving ? 'Updating...' : isGoogleOnly ? 'Set Studio Password' : 'Update Studio Password'}
        </Button>
      </form>
    </div>
  );
};
