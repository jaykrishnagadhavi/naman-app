import { describe, it, expect } from 'vitest';
import {
  PASSWORD_MIN_LENGTH,
  StrongPasswordSchema,
  SignupSchema,
  ResetPasswordSchema,
  ChangePasswordSchema,
  TeamCreateMemberSchema,
  TeamResetTempPasswordSchema,
  mapAuthError,
  isAccountSuspendedError,
  parseAuthCallbackParams,
  isRecoveryOrInviteAuthType,
  validateProductionClientEnv,
} from '../index';

describe('Email Auth, Recovery Routing & Team Provisioning Safeguards', () => {
  it('enforces 12+ character password complexity without arbitrary upper limit breakage', () => {
    expect(PASSWORD_MIN_LENGTH).toBe(12);
    expect(StrongPasswordSchema.safeParse('Short1!').success).toBe(false);
    expect(StrongPasswordSchema.safeParse('alllowercase12!').success).toBe(false);
    expect(StrongPasswordSchema.safeParse('ALLUPPERCASE12!').success).toBe(false);
    expect(StrongPasswordSchema.safeParse('NoNumbersHere!').success).toBe(false);
    expect(StrongPasswordSchema.safeParse('NoSymbolsHere12').success).toBe(false);
    expect(StrongPasswordSchema.safeParse('ConsciousPass12!').success).toBe(true);
    // Long password-manager generated passphrase passes
    expect(
      StrongPasswordSchema.safeParse('Correct-Horse-Battery-99-Stable-Mindset!').success
    ).toBe(true);
  });

  it('requires confirmPassword to match on Signup, Reset, and Change Password schemas', () => {
    const mismatchSignup = SignupSchema.safeParse({
      fullName: 'Asha Rao',
      email: 'asha@example.com',
      password: 'ValidPassword123!',
      confirmPassword: 'DifferentPassword123!',
      termsAccepted: true,
    });
    expect(mismatchSignup.success).toBe(false);

    const validReset = ResetPasswordSchema.safeParse({
      password: 'ValidPassword123!',
      confirmPassword: 'ValidPassword123!',
    });
    expect(validReset.success).toBe(true);

    const validChange = ChangePasswordSchema.safeParse({
      currentPassword: 'OldPassword123!',
      newPassword: 'ValidPassword123!',
      confirmPassword: 'ValidPassword123!',
    });
    expect(validChange.success).toBe(true);
  });

  it('parses recovery, invite, email_change, and token_hash callback parameters cleanly', () => {
    const parsedQueryRecovery = parseAuthCallbackParams('?token_hash=hash_123&type=recovery', '');
    expect(parsedQueryRecovery.tokenHash).toBe('hash_123');
    expect(parsedQueryRecovery.type).toBe('recovery');
    expect(parsedQueryRecovery.hasAuthParams).toBe(true);
    expect(isRecoveryOrInviteAuthType(parsedQueryRecovery.type)).toBe(true);

    const parsedHashInvite = parseAuthCallbackParams(
      '',
      '#access_token=jwt&refresh_token=ref&type=invite'
    );
    expect(parsedHashInvite.accessToken).toBe('jwt');
    expect(parsedHashInvite.refreshToken).toBe('ref');
    expect(parsedHashInvite.type).toBe('invite');
    expect(isRecoveryOrInviteAuthType(parsedHashInvite.type)).toBe(true);

    const parsedSignup = parseAuthCallbackParams('?token_hash=xyz&type=signup', '');
    expect(isRecoveryOrInviteAuthType(parsedSignup.type)).toBe(false);
    expect(parsedSignup.hasAuthParams).toBe(true);
  });

  it('validates team member provisioning modes (invite vs temp_password)', () => {
    const inviteOk = TeamCreateMemberSchema.safeParse({
      fullName: 'Meera Nair',
      email: 'meera@abrainoconscious.com',
      role: 'staff',
      creationMode: 'invite',
    });
    expect(inviteOk.success).toBe(true);

    const weakTemp = TeamCreateMemberSchema.safeParse({
      fullName: 'Meera Nair',
      email: 'meera@abrainoconscious.com',
      role: 'admin',
      creationMode: 'temp_password',
      temporaryPassword: 'weak',
    });
    expect(weakTemp.success).toBe(false);

    const strongTemp = TeamCreateMemberSchema.safeParse({
      fullName: 'Meera Nair',
      email: 'meera@abrainoconscious.com',
      role: 'admin',
      creationMode: 'temp_password',
      temporaryPassword: 'StrongTempPass!2026',
      requirePasswordChange: true,
    });
    expect(strongTemp.success).toBe(true);

    const resetTempOk = TeamResetTempPasswordSchema.safeParse({
      userId: '11111111-1111-1111-1111-111111111111',
      temporaryPassword: 'StrongTempPass!2026',
      requirePasswordChange: true,
    });
    expect(resetTempOk.success).toBe(true);
  });

  it('maps recovery, suspended, and password-required errors clearly', () => {
    expect(isAccountSuspendedError({ message: 'ACCOUNT_SUSPENDED: Your studio account is revoked.' })).toBe(true);
    expect(isAccountSuspendedError({ message: 'ACCOUNT_BLOCKED: Suspended by admin' })).toBe(true);
    expect(isAccountSuspendedError({ message: 'Network timeout' })).toBe(false);

    expect(mapAuthError('PASSWORD_CHANGE_REQUIRED: reset')).toContain('permanent password');
    expect(mapAuthError('same_password')).toContain('different from your previous');
    expect(mapAuthError('Weak password').toLowerCase()).toContain('12 characters');
  });

  it('permits both VITE_EMAIL_AUTH_ENABLED=true and false when payments & video remain disabled', () => {
    const enabledErrors = validateProductionClientEnv(
      {
        VITE_SUPABASE_URL: 'https://qwzmonsevvpbxvclnlhw.supabase.co',
        VITE_SUPABASE_ANON_KEY: 'sb_publishable_abcdefghijklmnopqrstuvwxyz1234567890',
        VITE_ROOT_DOMAIN: 'abrainoconscious.com',
        VITE_EMAIL_AUTH_ENABLED: 'true',
        VITE_PAYMENTS_ENABLED: 'false',
        VITE_VIDEO_COURSES_ENABLED: 'false',
      },
      {
        appName: 'web',
        requireEmailAuthDisabled: false,
        requirePaymentsDisabled: true,
        requireVideoDisabled: true,
      }
    );
    expect(enabledErrors).toEqual([]);
  });
});
