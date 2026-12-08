import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  useAuth,
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogBody,
  DialogFooter,
  Badge,
  ErrorDetailsAlert,
  PasswordStrengthMeter,
} from '@abrainoconscious/ui';
import {
  manageTeamApi,
  formatDateIST,
  ROLE_PERMISSIONS,
  TeamCreateMemberSchema,
  TeamResetTempPasswordSchema,
  PASSWORD_MIN_LENGTH,
  type TeamMemberRecord,
} from '@abrainoconscious/shared';
import {
  ShieldCheck,
  UserPlus,
  RefreshCw,
  Lock,
  UserX,
  Edit2,
  Copy,
  Check,
  Info,
  Mail,
  KeyRound,
  Ban,
  ShieldAlert,
  Eye,
  EyeOff,
  Wand2,
  CheckCircle2,
  Send,
} from 'lucide-react';

function generateCompliantTempPassword(length = 16): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%^&*-_+=?';
  const all = upper + lower + digits + symbols;

  const pick = (pool: string): string => {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    return pool[arr[0] % pool.length];
  };

  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  while (chars.length < length) {
    chars.push(pick(all));
  }

  for (let i = chars.length - 1; i > 0; i--) {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    const j = arr[0] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export const AdminTeamPage: React.FC = () => {
  const { supabase, profile, user: currentUser } = useAuth();
  const queryClient = useQueryClient();

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [blockModalOpen, setBlockModalOpen] = useState(false);
  const [tempResetModalOpen, setTempResetModalOpen] = useState(false);
  const [removeModalOpen, setRemoveModalOpen] = useState(false);
  const [oneTimeCredentialModal, setOneTimeCredentialModal] = useState<{
    email: string;
    password: string;
    note: string;
  } | null>(null);

  // Create Member state
  const [createName, setCreateName] = useState('');
  const [createEmail, setCreateEmail] = useState('');
  const [createRole, setCreateRole] = useState<'admin' | 'staff'>('staff');
  const [creationMode, setCreationMode] = useState<'invite' | 'temp_password'>('invite');
  const [createTempPassword, setCreateTempPassword] = useState('');
  const [showCreateTempPw, setShowCreateTempPw] = useState(false);
  const [requireFirstLoginReset, setRequireFirstLoginReset] = useState(true);
  const [promotablePrompt, setPromotablePrompt] = useState<string | null>(null);

  // Edit Member state
  const [activeMember, setActiveMember] = useState<TeamMemberRecord | null>(null);
  const [editName, setEditName] = useState('');
  const [editRole, setEditRole] = useState<'admin' | 'staff'>('staff');

  // Block / Suspend state
  const [blockReason, setBlockReason] = useState('');

  // Reset Temp Password state
  const [resetTempPw, setResetTempPw] = useState('');
  const [showResetTempPw, setShowResetTempPw] = useState(false);
  const [resetRequireFirstLogin, setResetRequireFirstLogin] = useState(true);

  // Remove state
  const [alsoBlockOnRemove, setAlsoBlockOnRemove] = useState(false);

  // Feedback & Clipboard
  const [actionError, setActionError] = useState<string | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  if (profile && profile.role !== 'admin') {
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center p-6 text-center text-white">
        <div className="max-w-md rounded-2xl border border-rose-500/30 bg-[#081619] p-8 shadow-2xl space-y-4">
          <div className="h-12 w-12 rounded-full bg-rose-500/20 text-rose-400 mx-auto flex items-center justify-center">
            <Lock className="h-6 w-6" />
          </div>
          <h2 className="font-serif text-2xl font-bold text-white">Administrator Access Required</h2>
          <p className="text-xs text-[#8D9FA4] leading-relaxed">
            Team permissions and role allocations are restricted exclusively to Administrators. Staff members do not have permission to manage team privileges.
          </p>
        </div>
      </div>
    );
  }

  const {
    data: teamData,
    isLoading,
    isError,
    error,
    refetch,
    isFetching,
  } = useQuery({
    queryKey: ['admin-team-list'],
    queryFn: () => manageTeamApi(supabase, { action: 'list_team' }),
    staleTime: 1000 * 30,
  });

  const teamMembers: TeamMemberRecord[] = teamData?.team || [];

  const handleCopyText = (key: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  // Create Member Mutation (invite OR temp password OR explicit existing promotion)
  const createMemberMutation = useMutation<any, Error, boolean>({
    mutationFn: async (allowExistingPromotion: boolean) => {
      setActionError(null);
      setPromotablePrompt(null);

      if (!allowExistingPromotion) {
        const validation = TeamCreateMemberSchema.safeParse({
          fullName: createName,
          email: createEmail,
          role: createRole,
          creationMode,
          temporaryPassword: creationMode === 'temp_password' ? createTempPassword : undefined,
          requirePasswordChange: requireFirstLoginReset,
          sendSetupNotification: true,
        });
        if (!validation.success) {
          throw new Error(validation.error.issues[0]?.message || 'Please check member details.');
        }
      }

      const res = await manageTeamApi(supabase, {
        action: 'create_member',
        full_name: createName.trim() || createEmail.split('@')[0] || 'Team Member',
        email: createEmail.trim(),
        role: createRole,
        creation_mode: creationMode,
        temporary_password: creationMode === 'temp_password' ? createTempPassword : undefined,
        require_password_change: requireFirstLoginReset,
        allow_existing_promotion: allowExistingPromotion,
      });

      if (res && res.error === 'EXISTING_USER_PROMOTABLE') {
        setPromotablePrompt(
          res.message ||
            'An existing student account already uses this email. Promote them without modifying their password?'
        );
        return { promotable: true };
      }

      if (!res || res.ok === false || res.error) {
        throw new Error(res?.message || res?.error || 'Failed to provision team member');
      }

      return res;
    },
    onSuccess: (res: any) => {
      if (res?.promotable) return;
      queryClient.invalidateQueries({ queryKey: ['admin-team-list'] });
      const issuedEmail = createEmail.trim().toLowerCase();
      const issuedPw = createTempPassword;
      const usedTemp = creationMode === 'temp_password' && !res?.promoted_existing;

      setCreateModalOpen(false);
      setCreateName('');
      setCreateEmail('');
      setCreateRole('staff');
      setCreationMode('invite');
      setCreateTempPassword('');
      setShowCreateTempPw(false);
      setRequireFirstLoginReset(true);
      setPromotablePrompt(null);
      setBannerSuccess(res?.message || 'Team member provisioned successfully.');

      if (usedTemp && issuedPw) {
        setOneTimeCredentialModal({
          email: issuedEmail,
          password: issuedPw,
          note:
            res?.warning ||
            'Email verification has been dispatched. Deliver this temporary password separately over a private channel. The user must verify their email and set a permanent password on first login.',
        });
      }
    },
    onError: (err: any) => {
      setActionError(err?.message || 'Failed to add team member');
    },
  });

  // Update Member Mutation
  const updateMemberMutation = useMutation({
    mutationFn: async () => {
      if (!activeMember) return;
      setActionError(null);
      if (editName.trim().length < 2) {
        throw new Error('Full name must be at least 2 characters.');
      }

      const res = await manageTeamApi(supabase, {
        action: 'update_member',
        user_id: activeMember.id,
        full_name: editName.trim(),
        role: editRole,
      });

      if (!res || res.ok === false || res.error) {
        throw new Error(res?.message || res?.error || 'Failed to update member details');
      }
      return res;
    },
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['admin-team-list'] });
      setEditModalOpen(false);
      setActiveMember(null);
      setBannerSuccess(res?.message || 'Member updated.');
    },
    onError: (err: any) => {
      setActionError(err?.message || 'Failed to update member');
    },
  });

  // Block / Unblock Mutation
  const toggleBlockMutation = useMutation({
    mutationFn: async () => {
      if (!activeMember) return;
      setActionError(null);
      const res = activeMember.is_blocked
        ? await manageTeamApi(supabase, {
            action: 'unblock_member',
            user_id: activeMember.id,
          })
        : await manageTeamApi(supabase, {
            action: 'block_member',
            user_id: activeMember.id,
            reason: blockReason.trim() || undefined,
          });

      if (!res || res.ok === false || res.error) {
        throw new Error(res?.message || res?.error || 'Failed to update member suspension status');
      }
      return res;
    },
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['admin-team-list'] });
      setBlockModalOpen(false);
      setActiveMember(null);
      setBlockReason('');
      setBannerSuccess(res?.message || 'Account status updated.');
    },
    onError: (err: any) => {
      setActionError(err?.message || 'Failed to update member status');
    },
  });

  // Reset Temp Password Mutation
  const resetTempPasswordMutation = useMutation({
    mutationFn: async () => {
      if (!activeMember) return;
      setActionError(null);
      const validation = TeamResetTempPasswordSchema.safeParse({
        userId: activeMember.id,
        temporaryPassword: resetTempPw,
        requirePasswordChange: resetRequireFirstLogin,
      });
      if (!validation.success) {
        throw new Error(validation.error.issues[0]?.message || 'Password does not meet complexity policy.');
      }

      const res = await manageTeamApi(supabase, {
        action: 'reset_temp_password',
        user_id: activeMember.id,
        temporary_password: resetTempPw,
        require_password_change: resetRequireFirstLogin,
      });

      if (!res || res.ok === false || res.error) {
        throw new Error(res?.message || res?.error || 'Failed to set temporary password');
      }
      return res;
    },
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['admin-team-list'] });
      const targetEmail = activeMember?.email || 'Member';
      const issuedPw = resetTempPw;
      setTempResetModalOpen(false);
      setActiveMember(null);
      setResetTempPw('');
      setShowResetTempPw(false);
      setBannerSuccess(res?.message || 'Temporary password updated and sessions terminated.');

      setOneTimeCredentialModal({
        email: targetEmail,
        password: issuedPw,
        note: 'All prior sessions were signed out. Copy and share this temporary password securely; it is never stored in plain text or viewable again.',
      });
    },
    onError: (err: any) => {
      setActionError(err?.message || 'Failed to reset temporary password');
    },
  });

  // Inline Quick Actions: Send Password Reset Email OR Resend Verification
  const quickEmailActionMutation = useMutation({
    mutationFn: async (params: { action: 'send_password_reset' | 'resend_invite'; user_id: string }) => {
      setBannerError(null);
      setBannerSuccess(null);
      const res = await manageTeamApi(supabase, params);
      if (!res || res.ok === false || res.error) {
        throw new Error(res?.message || res?.error || 'Action failed');
      }
      return res;
    },
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['admin-team-list'] });
      setBannerSuccess(res?.message || 'Email dispatched.');
    },
    onError: (err: any) => {
      setBannerError(err?.message || 'Failed to dispatch email.');
    },
  });

  // Remove Member Mutation
  const removeMemberMutation = useMutation({
    mutationFn: async () => {
      if (!activeMember) return;
      setActionError(null);
      const res = await manageTeamApi(supabase, {
        action: 'remove_member',
        user_id: activeMember.id,
        block_account: alsoBlockOnRemove,
      });

      if (!res || res.ok === false || res.error) {
        throw new Error(res?.message || res?.error || 'Failed to revoke member access');
      }
      return res;
    },
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['admin-team-list'] });
      setRemoveModalOpen(false);
      setActiveMember(null);
      setAlsoBlockOnRemove(false);
      setBannerSuccess(res?.message || 'Team access revoked.');
    },
    onError: (err: any) => {
      setActionError(err?.message || 'Failed to remove member');
    },
  });

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#1A373E] pb-6">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-6 w-6 text-amber-500" />
            <h1 className="font-serif text-2xl sm:text-3xl font-bold text-white">
              Team &amp; Role-Based Access
            </h1>
          </div>
          <p className="text-xs text-[#8D9FA4] mt-1">
            Invite staff or administrators, enforce first-login password setup, manage suspensions, and review permission boundaries.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="outline"
            size="sm"
            onClick={() => refetch()}
            disabled={isFetching}
            className="border-[#1A373E] bg-[#0E2024] text-xs text-[#8D9FA4] hover:text-white"
          >
            <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${isFetching ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </Button>

          <Button
            size="sm"
            onClick={() => {
              setActionError(null);
              setPromotablePrompt(null);
              setCreateName('');
              setCreateEmail('');
              setCreateRole('staff');
              setCreationMode('invite');
              setCreateTempPassword('');
              setRequireFirstLoginReset(true);
              setCreateModalOpen(true);
            }}
            className="bg-amber-500 hover:bg-amber-400 text-black font-semibold text-xs"
          >
            <UserPlus className="h-3.5 w-3.5 mr-1.5" />
            <span>Add Member</span>
          </Button>
        </div>
      </div>

      {bannerSuccess && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs text-emerald-300 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
            <span>{bannerSuccess}</span>
          </div>
          <button
            type="button"
            onClick={() => setBannerSuccess(null)}
            className="text-emerald-200 hover:text-white underline underline-offset-2 shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {bannerError && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3.5 text-xs text-rose-300 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-rose-400 shrink-0" />
            <span>{bannerError}</span>
          </div>
          <button
            type="button"
            onClick={() => setBannerError(null)}
            className="text-rose-200 hover:text-white underline underline-offset-2 shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {isError && (
        <div className="space-y-2">
          <ErrorDetailsAlert title="Failed to Load Team Members" error={error} />
          <Button variant="outline" size="sm" onClick={() => refetch()}>
            Retry Loading
          </Button>
        </div>
      )}

      {/* Team Members Directory (Mobile Cards + Desktop Table) */}
      <div className="overflow-hidden rounded-xl border border-[#1A373E] bg-[#081619]">
        <div className="p-4 border-b border-[#1A373E] bg-[#0E2024]/40 font-semibold text-xs text-white flex items-center justify-between gap-2">
          <span>Active &amp; Invited Studio Personnel</span>
          <span className="text-[11px] font-normal text-[#8D9FA4]">{teamMembers.length} member(s)</span>
        </div>

        {/* Mobile Stacked Card Layout */}
        <div className="md:hidden divide-y divide-[#1A373E]/60">
          {isLoading ? (
            <div className="py-10 text-center text-xs text-[#8D9FA4]">
              <RefreshCw className="h-5 w-5 animate-spin mx-auto mb-2 text-amber-500" />
              <span>Loading team directory...</span>
            </div>
          ) : teamMembers.length === 0 ? (
            <div className="py-10 text-center text-xs text-[#8D9FA4]">
              <ShieldCheck className="h-7 w-7 mx-auto mb-2 opacity-50" />
              <div>No team members configured.</div>
            </div>
          ) : (
            teamMembers.map((member) => {
              const isCurrent = member.id === currentUser?.id;
              return (
                <div key={member.id} className="p-4 space-y-3 text-xs text-white">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="h-9 w-9 rounded-full bg-[#1A373E] flex items-center justify-center font-bold text-amber-400 shrink-0">
                        {member.full_name?.charAt(0).toUpperCase() || 'U'}
                      </div>
                      <div className="min-w-0">
                        <div className="font-semibold text-white flex flex-wrap items-center gap-1.5">
                          <span className="truncate">{member.full_name || 'Team Member'}</span>
                          {isCurrent && (
                            <span className="text-[10px] bg-amber-500/10 text-amber-400 border border-amber-500/20 px-1.5 py-0.5 rounded">
                              You
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 mt-0.5">
                          <span className="text-[11px] text-[#E1E8EA] truncate">{member.email || '—'}</span>
                          {member.email && (
                            <button
                              type="button"
                              onClick={() => handleCopyText(`m-email-${member.id}`, member.email!)}
                              className="text-[#8D9FA4] hover:text-white shrink-0"
                              title="Copy Email"
                            >
                              {copiedKey === `m-email-${member.id}` ? (
                                <Check className="h-3 w-3 text-emerald-400" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge
                      variant={member.role === 'admin' ? 'amber' : 'neutral'}
                      className="text-[10px] capitalize"
                    >
                      {member.role}
                    </Badge>
                    {member.is_blocked ? (
                      <Badge variant="outline" className="text-[10px] border-rose-500/40 bg-rose-500/15 text-rose-300">
                        Suspended
                      </Badge>
                    ) : member.must_change_password ? (
                      <Badge variant="amber" className="text-[10px]">
                        Pending Reset
                      </Badge>
                    ) : member.is_email_verified === false ? (
                      <Badge variant="neutral" className="text-[10px]">
                        Unverified Email
                      </Badge>
                    ) : (
                      <Badge variant="teal" className="text-[10px]">
                        Active
                      </Badge>
                    )}
                  </div>

                  {member.is_blocked && member.blocked_reason && (
                    <div className="text-[11px] text-rose-300/90">{member.blocked_reason}</div>
                  )}

                  <div className="text-[11px] text-[#8D9FA4] flex flex-wrap justify-between gap-x-4 gap-y-1">
                    <span>Added: {formatDateIST(member.created_at)}</span>
                    <span>Active: {member.last_seen_at ? formatDateIST(member.last_seen_at) : 'Never'}</span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setActionError(null);
                        setActiveMember(member);
                        setEditName(member.full_name || '');
                        setEditRole(member.role === 'admin' ? 'admin' : 'staff');
                        setEditModalOpen(true);
                      }}
                      className="h-7 px-2 border-[#1A373E] bg-[#0E2024] text-[11px] text-amber-400 hover:text-white"
                    >
                      <Edit2 className="h-3 w-3 mr-1" />
                      <span>Edit</span>
                    </Button>

                    <Button
                      size="sm"
                      variant="outline"
                      disabled={isCurrent}
                      onClick={() => {
                        setActionError(null);
                        setActiveMember(member);
                        setBlockReason('');
                        setBlockModalOpen(true);
                      }}
                      className={`h-7 px-2 border-[#1A373E] bg-[#0E2024] text-[11px] ${
                        member.is_blocked ? 'text-emerald-400 hover:text-white' : 'text-amber-300 hover:text-white'
                      } ${isCurrent ? 'opacity-40 cursor-not-allowed' : ''}`}
                    >
                      <Ban className="h-3 w-3 mr-1" />
                      <span>{member.is_blocked ? 'Unblock' : 'Block'}</span>
                    </Button>

                    <Button
                      size="sm"
                      variant="outline"
                      disabled={quickEmailActionMutation.isPending}
                      onClick={() =>
                        quickEmailActionMutation.mutate({
                          action: 'send_password_reset',
                          user_id: member.id,
                        })
                      }
                      className="h-7 px-2 border-[#1A373E] bg-[#0E2024] text-[11px] text-[#E1E8EA] hover:text-white"
                    >
                      <Mail className="h-3 w-3 mr-1" />
                      <span>Reset Email</span>
                    </Button>

                    <Button
                      size="sm"
                      variant="outline"
                      disabled={isCurrent}
                      onClick={() => {
                        setActionError(null);
                        setActiveMember(member);
                        setResetTempPw('');
                        setShowResetTempPw(false);
                        setResetRequireFirstLogin(true);
                        setTempResetModalOpen(true);
                      }}
                      className={`h-7 px-2 border-[#1A373E] bg-[#0E2024] text-[11px] text-[#E1E8EA] hover:text-white ${
                        isCurrent ? 'opacity-40 cursor-not-allowed' : ''
                      }`}
                    >
                      <KeyRound className="h-3 w-3 mr-1" />
                      <span>Temp PW</span>
                    </Button>

                    {member.is_email_verified === false && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={quickEmailActionMutation.isPending}
                        onClick={() =>
                          quickEmailActionMutation.mutate({
                            action: 'resend_invite',
                            user_id: member.id,
                          })
                        }
                        className="h-7 px-2 border-[#1A373E] bg-[#0E2024] text-[11px] text-sky-400 hover:text-white"
                      >
                        <Send className="h-3 w-3 mr-1" />
                        <span>Resend Verify</span>
                      </Button>
                    )}

                    <Button
                      size="sm"
                      variant="outline"
                      disabled={isCurrent}
                      onClick={() => {
                        setActionError(null);
                        setActiveMember(member);
                        setAlsoBlockOnRemove(false);
                        setRemoveModalOpen(true);
                      }}
                      className={`h-7 px-2 border-rose-900/40 text-rose-400 hover:bg-rose-500 hover:text-white text-[11px] ${
                        isCurrent ? 'opacity-40 cursor-not-allowed' : ''
                      }`}
                    >
                      <UserX className="h-3 w-3 mr-1" />
                      <span>Revoke</span>
                    </Button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Desktop Table Layout */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#1A373E] bg-[#0E2024]/60 text-[#8D9FA4]">
              <tr>
                <th className="py-3 px-3 font-semibold">Team Member</th>
                <th className="py-3 px-3 font-semibold">Email</th>
                <th className="py-3 px-3 font-semibold">Role &amp; Status</th>
                <th className="py-3 px-3 font-semibold">Added / Last Active</th>
                <th className="py-3 px-3 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1A373E]/50 text-white">
              {isLoading ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-[#8D9FA4]">
                    <RefreshCw className="h-6 w-6 animate-spin mx-auto mb-2 text-amber-500" />
                    <span>Loading team directory...</span>
                  </td>
                </tr>
              ) : teamMembers.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-[#8D9FA4]">
                    <ShieldCheck className="h-8 w-8 mx-auto mb-2 opacity-50" />
                    <div>No team members configured.</div>
                  </td>
                </tr>
              ) : (
                teamMembers.map((member) => {
                  const isCurrent = member.id === currentUser?.id;
                  return (
                    <tr key={member.id} className="hover:bg-[#0E2024]/40 transition-colors align-top">
                      <td className="py-3.5 px-3">
                        <div className="flex items-center gap-3">
                          <div className="h-8 w-8 rounded-full bg-[#1A373E] flex items-center justify-center font-bold text-amber-400 shrink-0">
                            {member.full_name?.charAt(0).toUpperCase() || 'U'}
                          </div>
                          <div>
                            <div className="font-semibold text-white flex flex-wrap items-center gap-1.5">
                              <span>{member.full_name || 'Team Member'}</span>
                              {isCurrent && (
                                <span className="text-[10px] bg-amber-500/10 text-amber-400 border border-amber-500/20 px-1.5 py-0.5 rounded">
                                  You
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] text-[#8D9FA4] font-mono truncate max-w-[130px]" title={member.id}>{member.id}</div>
                          </div>
                        </div>
                      </td>

                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[#E1E8EA]">{member.email || '—'}</span>
                          {member.email && (
                            <button
                              type="button"
                              onClick={() => handleCopyText(`email-${member.id}`, member.email!)}
                              className="text-[#8D9FA4] hover:text-white shrink-0"
                              title="Copy Email"
                              aria-label={`Copy email for ${member.full_name || member.email}`}
                            >
                              {copiedKey === `email-${member.id}` ? (
                                <Check className="h-3 w-3 text-emerald-400" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                            </button>
                          )}
                        </div>
                      </td>

                      <td className="py-3.5 px-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge
                            variant={member.role === 'admin' ? 'amber' : 'neutral'}
                            className="text-[10px] capitalize"
                          >
                            {member.role}
                          </Badge>
                          {member.is_blocked ? (
                            <Badge variant="outline" className="text-[10px] border-rose-500/40 bg-rose-500/15 text-rose-300">
                              Suspended
                            </Badge>
                          ) : member.must_change_password ? (
                            <Badge variant="amber" className="text-[10px]">
                              Pending Reset
                            </Badge>
                          ) : member.is_email_verified === false ? (
                            <Badge variant="neutral" className="text-[10px]">
                              Unverified Email
                            </Badge>
                          ) : (
                            <Badge variant="teal" className="text-[10px]">
                              Active
                            </Badge>
                          )}
                        </div>
                        {member.is_blocked && member.blocked_reason && (
                          <div className="text-[10px] text-rose-300/90 mt-1 max-w-xs">
                            {member.blocked_reason}
                          </div>
                        )}
                      </td>

                      <td className="py-3.5 px-3 text-[#8D9FA4] space-y-0.5 text-[11px]">
                        <div>Added: {formatDateIST(member.created_at)}</div>
                        <div className="text-[10px]">
                          Active: {member.last_seen_at ? formatDateIST(member.last_seen_at) : 'Never'}
                        </div>
                      </td>

                      <td className="py-3.5 px-3 text-right">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setActionError(null);
                              setActiveMember(member);
                              setEditName(member.full_name || '');
                              setEditRole(member.role === 'admin' ? 'admin' : 'staff');
                              setEditModalOpen(true);
                            }}
                            className="h-7 px-2 border-[#1A373E] bg-[#0E2024] text-[11px] text-amber-400 hover:text-white"
                            title="Edit Member Name & Role"
                          >
                            <Edit2 className="h-3 w-3 mr-1" />
                            <span>Edit</span>
                          </Button>

                          <Button
                            size="sm"
                            variant="outline"
                            disabled={isCurrent}
                            onClick={() => {
                              setActionError(null);
                              setActiveMember(member);
                              setBlockReason('');
                              setBlockModalOpen(true);
                            }}
                            className={`h-7 px-2 border-[#1A373E] bg-[#0E2024] text-[11px] ${
                              member.is_blocked
                                ? 'text-emerald-400 hover:text-white'
                                : 'text-amber-300 hover:text-white'
                            } ${isCurrent ? 'opacity-40 cursor-not-allowed' : ''}`}
                            title={
                              isCurrent
                                ? 'You cannot suspend your own account'
                                : member.is_blocked
                                  ? 'Restore studio access'
                                  : 'Suspend access across Email & Google'
                            }
                          >
                            <Ban className="h-3 w-3 mr-1" />
                            <span>{member.is_blocked ? 'Unblock' : 'Block'}</span>
                          </Button>

                          <Button
                            size="sm"
                            variant="outline"
                            disabled={quickEmailActionMutation.isPending}
                            onClick={() =>
                              quickEmailActionMutation.mutate({
                                action: 'send_password_reset',
                                user_id: member.id,
                              })
                            }
                            className="h-7 px-2 border-[#1A373E] bg-[#0E2024] text-[11px] text-[#E1E8EA] hover:text-white"
                            title="Email member a self-service password reset link"
                          >
                            <Mail className="h-3 w-3 mr-1" />
                            <span>Reset Email</span>
                          </Button>

                          <Button
                            size="sm"
                            variant="outline"
                            disabled={isCurrent}
                            onClick={() => {
                              setActionError(null);
                              setActiveMember(member);
                              setResetTempPw('');
                              setShowResetTempPw(false);
                              setResetRequireFirstLogin(true);
                              setTempResetModalOpen(true);
                            }}
                            className={`h-7 px-2 border-[#1A373E] bg-[#0E2024] text-[11px] text-[#E1E8EA] hover:text-white ${
                              isCurrent ? 'opacity-40 cursor-not-allowed' : ''
                            }`}
                            title={
                              isCurrent
                                ? 'Change your own password in Settings -> Security'
                                : 'Set temporary password & require first-login change'
                            }
                          >
                            <KeyRound className="h-3 w-3 mr-1" />
                            <span>Temp PW</span>
                          </Button>

                          {member.is_email_verified === false && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={quickEmailActionMutation.isPending}
                              onClick={() =>
                                quickEmailActionMutation.mutate({
                                  action: 'resend_invite',
                                  user_id: member.id,
                                })
                              }
                              className="h-7 px-2 border-[#1A373E] bg-[#0E2024] text-[11px] text-sky-400 hover:text-white"
                              title="Resend account verification or invite link"
                            >
                              <Send className="h-3 w-3 mr-1" />
                              <span>Resend Verify</span>
                            </Button>
                          )}

                          <Button
                            size="sm"
                            variant="outline"
                            disabled={isCurrent}
                            onClick={() => {
                              setActionError(null);
                              setActiveMember(member);
                              setAlsoBlockOnRemove(false);
                              setRemoveModalOpen(true);
                            }}
                            className={`h-7 px-2 border-rose-900/40 text-rose-400 hover:bg-rose-500 hover:text-white text-[11px] ${
                              isCurrent ? 'opacity-40 cursor-not-allowed' : ''
                            }`}
                            title={isCurrent ? 'You cannot remove yourself' : 'Revoke Studio Access'}
                            aria-label={isCurrent ? 'Cannot revoke own studio access' : `Revoke studio access for ${member.full_name || member.email}`}
                          >
                            <UserX className="h-3 w-3 mr-1" />
                            <span>Revoke</span>
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Role Permission Matrix Table */}
      <div className="rounded-xl border border-[#1A373E] bg-[#081619] p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Info className="h-5 w-5 text-amber-500" />
          <h3 className="font-serif text-base font-bold text-white">Role Permission Matrix (RBAC)</h3>
        </div>
        <p className="text-xs text-[#8D9FA4]">
          Studio privileges are partitioned strictly by role. Staff members manage content and broadcasts, while sensitive financial and administrative security functions require Administrator privileges.
        </p>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#1A373E] bg-[#0E2024]/60 text-[#8D9FA4]">
              <tr>
                <th className="py-2.5 px-3 font-semibold">Feature Area</th>
                <th className="py-2.5 px-3 font-semibold">Scope</th>
                <th className="py-2.5 px-3 font-semibold text-center">Administrator</th>
                <th className="py-2.5 px-3 font-semibold text-center">Staff</th>
                <th className="py-2.5 px-3 font-semibold">Description</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1A373E]/50 text-white">
              {ROLE_PERMISSIONS.map((perm, idx) => (
                <tr key={idx} className="hover:bg-[#0E2024]/30">
                  <td className="py-2.5 px-3 font-semibold">{perm.feature}</td>
                  <td className="py-2.5 px-3">
                    <Badge variant="outline" className="text-[10px]">
                      {perm.category}
                    </Badge>
                  </td>
                  <td className="py-2.5 px-3 text-center">
                    {perm.admin ? (
                      <Check className="h-4 w-4 text-emerald-400 mx-auto" />
                    ) : (
                      <span className="text-[#8D9FA4]">—</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-center">
                    {perm.staff ? (
                      <Check className="h-4 w-4 text-emerald-400 mx-auto" />
                    ) : (
                      <span className="text-[#8D9FA4] text-xs font-mono">No</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-[#8D9FA4] text-[11px]">{perm.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* =========================================================================
          Create Team Member Modal
         ========================================================================= */}
      <Dialog open={createModalOpen} onOpenChange={setCreateModalOpen}>
        <DialogContent className="max-w-lg max-h-[90dvh] flex flex-col bg-[#081619] border border-[#1A373E] text-white">
          <DialogHeader>
            <DialogTitle className="font-serif text-xl font-bold text-white flex items-center gap-2">
              <UserPlus className="h-5 w-5 text-amber-500" />
              <span>Add Team Member</span>
            </DialogTitle>
            <DialogDescription className="text-xs text-[#8D9FA4]">
              Provision an Administrator or Staff Moderator via invitation link or verified temporary password.
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="space-y-4 overflow-y-auto">
            {actionError && (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
                {actionError}
              </div>
            )}

            {promotablePrompt && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-200 space-y-2">
                <p className="leading-relaxed">{promotablePrompt}</p>
                <Button
                  size="sm"
                  onClick={() => createMemberMutation.mutate(true)}
                  disabled={createMemberMutation.isPending}
                  className="bg-amber-500 hover:bg-amber-400 text-black font-semibold text-xs"
                >
                  {createMemberMutation.isPending
                    ? 'Promoting...'
                    : `Promote Existing Account to ${createRole}`}
                </Button>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="team-create-name" className="block text-xs font-semibold text-[#8D9FA4] mb-1">
                  Full Name *
                </label>
                <input
                  id="team-create-name"
                  type="text"
                  placeholder="Meera Nair"
                  value={createName}
                  onChange={(e) => setCreateName(e.target.value)}
                  className="w-full rounded-lg border border-[#1A373E] bg-[#0E2024] px-3 py-2 text-xs text-white placeholder-[#8D9FA4]/70 focus:outline-none focus:border-amber-500/50"
                />
              </div>

              <div>
                <label htmlFor="team-create-role" className="block text-xs font-semibold text-[#8D9FA4] mb-1">
                  Assigned Role *
                </label>
                <select
                  id="team-create-role"
                  value={createRole}
                  onChange={(e) => setCreateRole(e.target.value as 'admin' | 'staff')}
                  className="w-full rounded-lg border border-[#1A373E] bg-[#0E2024] px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-500/50"
                >
                  <option value="staff">Staff (Sessions, Programs &amp; Moderation)</option>
                  <option value="admin">Administrator (Full Studio Access)</option>
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="team-create-email" className="block text-xs font-semibold text-[#8D9FA4] mb-1">
                Work Email Address *
              </label>
              <input
                id="team-create-email"
                type="email"
                placeholder="colleague@abrainoconscious.com"
                value={createEmail}
                onChange={(e) => {
                  setCreateEmail(e.target.value);
                  setPromotablePrompt(null);
                }}
                className="w-full rounded-lg border border-[#1A373E] bg-[#0E2024] px-3 py-2 text-xs text-white placeholder-[#8D9FA4]/70 focus:outline-none focus:border-amber-500/50"
              />
            </div>

            <div className="space-y-2">
              <span className="block text-xs font-semibold text-[#8D9FA4]">Onboarding Method</span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setCreationMode('invite')}
                  className={`rounded-xl border p-3 text-left transition-colors ${
                    creationMode === 'invite'
                      ? 'border-amber-500 bg-amber-500/10 text-white'
                      : 'border-[#1A373E] bg-[#040C0E] text-[#8D9FA4] hover:border-[#284D56]'
                  }`}
                >
                  <div className="text-xs font-semibold flex items-center gap-1.5">
                    <Mail className="h-3.5 w-3.5 text-amber-400" />
                    <span>Send Invite Email</span>
                  </div>
                  <p className="text-[11px] mt-1 opacity-85">
                    Recommended: member verifies via email link and sets their own password.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setCreationMode('temp_password')}
                  className={`rounded-xl border p-3 text-left transition-colors ${
                    creationMode === 'temp_password'
                      ? 'border-amber-500 bg-amber-500/10 text-white'
                      : 'border-[#1A373E] bg-[#040C0E] text-[#8D9FA4] hover:border-[#284D56]'
                  }`}
                >
                  <div className="text-xs font-semibold flex items-center gap-1.5">
                    <KeyRound className="h-3.5 w-3.5 text-amber-400" />
                    <span>Temporary Password</span>
                  </div>
                  <p className="text-[11px] mt-1 opacity-85">
                    Requires email verification plus mandatory password reset on first login.
                  </p>
                </button>
              </div>
            </div>

            {creationMode === 'temp_password' ? (
              <div className="space-y-3 rounded-xl border border-[#1A373E] bg-[#040C0E] p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="team-create-temp-pw" className="text-xs font-semibold text-white">
                    Temporary Password *
                  </label>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setCreateTempPassword(generateCompliantTempPassword());
                        setShowCreateTempPw(true);
                      }}
                      className="text-[11px] text-amber-400 hover:underline flex items-center gap-1"
                    >
                      <Wand2 className="h-3 w-3" />
                      <span>Generate Strong</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowCreateTempPw((p) => !p)}
                      className="text-[11px] text-[#8D9FA4] hover:text-white flex items-center gap-1"
                    >
                      {showCreateTempPw ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                      <span>{showCreateTempPw ? 'Hide' : 'Show'}</span>
                    </button>
                  </div>
                </div>

                <input
                  id="team-create-temp-pw"
                  type={showCreateTempPw ? 'text' : 'password'}
                  autoComplete="new-password"
                  placeholder={`Minimum ${PASSWORD_MIN_LENGTH} chars (A-Z, a-z, 0-9, symbol)`}
                  value={createTempPassword}
                  onChange={(e) => setCreateTempPassword(e.target.value)}
                  className="w-full rounded-lg border border-[#1A373E] bg-[#081619] px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-500/50"
                />

                <PasswordStrengthMeter password={createTempPassword} />

                <label className="flex items-start gap-2 text-xs text-[#E1E8EA] cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={requireFirstLoginReset}
                    onChange={(e) => setRequireFirstLoginReset(e.target.checked)}
                    className="mt-0.5 rounded border-[#1A373E] bg-[#081619] text-amber-500"
                  />
                  <span>Require member to set a new password before studio access on first login (recommended).</span>
                </label>

                <p className="text-[11px] text-[#8D9FA4] leading-relaxed">
                  Temporary passwords are never sent in emails or stored in audit logs. A verification email is dispatched automatically (`email_confirm: false`).
                </p>
              </div>
            ) : (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200 leading-relaxed">
                Sends a one-time invitation email via Supabase Auth. No password is created in advance, and studio access activates as soon as the colleague completes first-login setup.
              </div>
            )}
          </DialogBody>

          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setCreateModalOpen(false)}
              disabled={createMemberMutation.isPending}
              className="border-[#1A373E] text-xs text-[#8D9FA4]"
            >
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={() => createMemberMutation.mutate(false)}
              disabled={createMemberMutation.isPending || !createEmail.trim() || !createName.trim()}
              className="bg-amber-500 hover:bg-amber-400 text-black font-semibold text-xs"
            >
              {createMemberMutation.isPending
                ? 'Provisioning...'
                : creationMode === 'invite'
                  ? 'Send Team Invite'
                  : 'Create & Send Verification'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* =========================================================================
          Edit Member Modal
         ========================================================================= */}
      <Dialog open={editModalOpen} onOpenChange={setEditModalOpen}>
        <DialogContent className="max-w-md max-h-[90dvh] flex flex-col bg-[#081619] border border-[#1A373E] text-white">
          <DialogHeader>
            <DialogTitle className="font-serif text-xl font-bold text-white flex items-center gap-2">
              <Edit2 className="h-5 w-5 text-amber-500" />
              <span>Edit Team Member</span>
            </DialogTitle>
            <DialogDescription className="text-xs text-[#8D9FA4]">
              Update member display name and studio permission level.
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="space-y-4 overflow-y-auto">
            {actionError && (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
                {actionError}
              </div>
            )}

            <div>
              <label htmlFor="team-edit-name" className="block text-xs font-semibold text-[#8D9FA4] mb-1">
                Full Name *
              </label>
              <input
                id="team-edit-name"
                type="text"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="w-full rounded-lg border border-[#1A373E] bg-[#0E2024] px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-500/50"
              />
            </div>

            <div>
              <label htmlFor="team-edit-role" className="block text-xs font-semibold text-[#8D9FA4] mb-1">
                Role Assignment *
              </label>
              <select
                id="team-edit-role"
                value={editRole}
                disabled={activeMember?.id === currentUser?.id}
                onChange={(e) => setEditRole(e.target.value as 'admin' | 'staff')}
                className="w-full rounded-lg border border-[#1A373E] bg-[#0E2024] px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-500/50 disabled:opacity-50"
              >
                <option value="staff">Staff (Content &amp; Sessions Only)</option>
                <option value="admin">Administrator (Full Access)</option>
              </select>
              {activeMember?.id === currentUser?.id && (
                <p className="text-[11px] text-[#8D9FA4] mt-1">
                  Your own role cannot be downgraded here to prevent accidental studio lockout.
                </p>
              )}
            </div>
          </DialogBody>

          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setEditModalOpen(false)}
              disabled={updateMemberMutation.isPending}
              className="border-[#1A373E] text-xs text-[#8D9FA4]"
            >
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={() => updateMemberMutation.mutate()}
              disabled={updateMemberMutation.isPending}
              className="bg-amber-500 hover:bg-amber-400 text-black font-semibold text-xs"
            >
              {updateMemberMutation.isPending ? 'Saving...' : 'Save Changes'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* =========================================================================
          Block / Unblock Modal
         ========================================================================= */}
      <Dialog open={blockModalOpen} onOpenChange={setBlockModalOpen}>
        <DialogContent className="max-w-md max-h-[90dvh] flex flex-col bg-[#081619] border border-[#1A373E] text-white">
          <DialogHeader>
            <DialogTitle className="font-serif text-xl font-bold text-white flex items-center gap-2">
              <Ban className="h-5 w-5 text-amber-500" />
              <span>{activeMember?.is_blocked ? 'Restore Team Access' : 'Suspend Team Member'}</span>
            </DialogTitle>
            <DialogDescription className="text-xs text-[#8D9FA4]">
              {activeMember?.is_blocked
                ? 'Unblocks both email/password and Google OAuth access for this member.'
                : 'Immediately revokes active Studio sessions and blocks future Email & Google sign-ins without deleting audit history.'}
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="space-y-4 overflow-y-auto">
            {actionError && (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
                {actionError}
              </div>
            )}

            <div className="rounded-lg border border-[#1A373E] bg-[#040C0E] p-3 text-xs space-y-1">
              <div>
                Member: <span className="font-semibold text-white">{activeMember?.full_name || 'Member'}</span>
              </div>
              <div>
                Email: <span className="text-[#8D9FA4] font-mono">{activeMember?.email}</span>
              </div>
            </div>

            {!activeMember?.is_blocked && (
              <div>
                <label htmlFor="team-block-reason" className="block text-xs font-semibold text-[#8D9FA4] mb-1">
                  Reason (Optional, Recorded in Audit Log)
                </label>
                <input
                  id="team-block-reason"
                  type="text"
                  placeholder="Contract completed / temporary suspension"
                  value={blockReason}
                  onChange={(e) => setBlockReason(e.target.value)}
                  className="w-full rounded-lg border border-[#1A373E] bg-[#0E2024] px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-500/50"
                />
              </div>
            )}
          </DialogBody>

          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setBlockModalOpen(false)}
              disabled={toggleBlockMutation.isPending}
              className="border-[#1A373E] text-xs text-[#8D9FA4]"
            >
              Cancel
            </Button>
            <Button
              size="sm"
              variant={activeMember?.is_blocked ? 'primary' : 'danger'}
              onClick={() => toggleBlockMutation.mutate()}
              disabled={toggleBlockMutation.isPending}
              className="text-xs font-semibold"
            >
              {toggleBlockMutation.isPending
                ? 'Updating...'
                : activeMember?.is_blocked
                  ? 'Confirm Unblock'
                  : 'Suspend & Revoke Sessions'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* =========================================================================
          Reset Temporary Password Modal
         ========================================================================= */}
      <Dialog open={tempResetModalOpen} onOpenChange={setTempResetModalOpen}>
        <DialogContent className="max-w-md max-h-[90dvh] flex flex-col bg-[#081619] border border-[#1A373E] text-white">
          <DialogHeader>
            <DialogTitle className="font-serif text-xl font-bold text-white flex items-center gap-2">
              <KeyRound className="h-5 w-5 text-amber-500" />
              <span>Reset Temporary Password</span>
            </DialogTitle>
            <DialogDescription className="text-xs text-[#8D9FA4]">
              Set a one-time temporary password for {activeMember?.email}. All active sessions for this user are revoked immediately.
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="space-y-4 overflow-y-auto">
            {actionError && (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
                {actionError}
              </div>
            )}

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="team-reset-temp-pw" className="text-xs font-semibold text-white">
                  New Temporary Password *
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setResetTempPw(generateCompliantTempPassword());
                      setShowResetTempPw(true);
                    }}
                    className="text-[11px] text-amber-400 hover:underline flex items-center gap-1"
                  >
                    <Wand2 className="h-3 w-3" />
                    <span>Generate Strong</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowResetTempPw((p) => !p)}
                    className="text-[11px] text-[#8D9FA4] hover:text-white flex items-center gap-1"
                  >
                    {showResetTempPw ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                    <span>{showResetTempPw ? 'Hide' : 'Show'}</span>
                  </button>
                </div>
              </div>

              <input
                id="team-reset-temp-pw"
                type={showResetTempPw ? 'text' : 'password'}
                autoComplete="new-password"
                placeholder={`Minimum ${PASSWORD_MIN_LENGTH} characters`}
                value={resetTempPw}
                onChange={(e) => setResetTempPw(e.target.value)}
                className="w-full rounded-lg border border-[#1A373E] bg-[#0E2024] px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-500/50"
              />

              <PasswordStrengthMeter password={resetTempPw} />
            </div>

            <label className="flex items-start gap-2 text-xs text-[#E1E8EA] cursor-pointer">
              <input
                type="checkbox"
                checked={resetRequireFirstLogin}
                onChange={(e) => setResetRequireFirstLogin(e.target.checked)}
                className="mt-0.5 rounded border-[#1A373E] bg-[#081619] text-amber-500"
              />
              <span>Require member to choose a permanent password on next sign-in.</span>
            </label>
          </DialogBody>

          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setTempResetModalOpen(false)}
              disabled={resetTempPasswordMutation.isPending}
              className="border-[#1A373E] text-xs text-[#8D9FA4]"
            >
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={() => resetTempPasswordMutation.mutate()}
              disabled={resetTempPasswordMutation.isPending || !resetTempPw}
              className="bg-amber-500 hover:bg-amber-400 text-black font-semibold text-xs"
            >
              {resetTempPasswordMutation.isPending ? 'Resetting...' : 'Set Temporary Password'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* =========================================================================
          One-Time Temporary Credential Confirmation Modal
         ========================================================================= */}
      <Dialog
        open={Boolean(oneTimeCredentialModal)}
        onOpenChange={(open) => {
          if (!open) setOneTimeCredentialModal(null);
        }}
      >
        <DialogContent className="max-w-md max-h-[90dvh] flex flex-col bg-[#081619] border border-amber-500/40 text-white">
          <DialogHeader>
            <DialogTitle className="font-serif text-xl font-bold text-white flex items-center gap-2">
              <KeyRound className="h-5 w-5 text-amber-400" />
              <span>Copy Temporary Credentials</span>
            </DialogTitle>
            <DialogDescription className="text-xs text-[#8D9FA4]">
              One-time display only. Once closed, the temporary password is never shown again.
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="space-y-4 overflow-y-auto">
            {oneTimeCredentialModal && (
              <>
                <div className="rounded-xl border border-[#1A373E] bg-[#040C0E] p-3.5 space-y-2 text-xs">
                  <div>
                    <span className="text-[#8D9FA4]">Member Email:</span>
                    <div className="font-mono text-white mt-0.5 break-all">{oneTimeCredentialModal.email}</div>
                  </div>
                  <div>
                    <span className="text-[#8D9FA4]">Temporary Password:</span>
                    <div className="flex items-center justify-between gap-2 mt-1 rounded-lg border border-amber-500/30 bg-[#081619] px-3 py-2">
                      <code className="font-mono text-amber-300 select-all break-all">
                        {oneTimeCredentialModal.password}
                      </code>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleCopyText('one-time-pw', oneTimeCredentialModal.password)}
                        className="shrink-0 h-7 px-2 border-[#1A373E] text-[11px]"
                      >
                        {copiedKey === 'one-time-pw' ? (
                          <Check className="h-3 w-3 text-emerald-400 mr-1" />
                        ) : (
                          <Copy className="h-3 w-3 mr-1" />
                        )}
                        <span>{copiedKey === 'one-time-pw' ? 'Copied' : 'Copy'}</span>
                      </Button>
                    </div>
                  </div>
                </div>
                <p className="text-xs text-[#8D9FA4] leading-relaxed">{oneTimeCredentialModal.note}</p>
              </>
            )}
          </DialogBody>

          <DialogFooter>
            <Button
              size="sm"
              onClick={() => setOneTimeCredentialModal(null)}
              className="bg-amber-500 hover:bg-amber-400 text-black font-semibold text-xs"
            >
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* =========================================================================
          Remove Member Modal
         ========================================================================= */}
      <Dialog open={removeModalOpen} onOpenChange={setRemoveModalOpen}>
        <DialogContent className="max-w-md max-h-[90dvh] flex flex-col bg-[#081619] border border-rose-900/40 text-white">
          <DialogHeader>
            <DialogTitle className="font-serif text-xl font-bold text-rose-400 flex items-center gap-2">
              <UserX className="h-5 w-5" />
              <span>Revoke Studio Access</span>
            </DialogTitle>
            <DialogDescription className="text-xs text-[#8D9FA4]">
              Revoke administrative/staff access and return the account to the standard student role.
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="space-y-4 overflow-y-auto">
            {actionError && (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
                {actionError}
              </div>
            )}

            <div className="rounded-lg border border-[#1A373E] bg-[#040C0E] p-3 text-xs space-y-1">
              <div>
                Member: <span className="font-semibold text-white">{activeMember?.full_name || 'Member'}</span>
              </div>
              <div>
                Email: <span className="text-[#8D9FA4] font-mono">{activeMember?.email}</span>
              </div>
            </div>

            <label className="flex items-start gap-2 text-xs text-[#E1E8EA] cursor-pointer">
              <input
                type="checkbox"
                checked={alsoBlockOnRemove}
                onChange={(e) => setAlsoBlockOnRemove(e.target.checked)}
                className="mt-0.5 rounded border-[#1A373E] bg-[#081619]"
              />
              <span>Also block this account entirely from both Admin Studio and Student Portal (Email + Google).</span>
            </label>

            <p className="text-xs text-rose-300 leading-relaxed">
              This immediately terminates active Studio sessions and removes administrative permissions while preserving audit history.
            </p>
          </DialogBody>

          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setRemoveModalOpen(false)}
              disabled={removeMemberMutation.isPending}
              className="border-[#1A373E] text-xs text-[#8D9FA4]"
            >
              Cancel
            </Button>
            <Button
              size="sm"
              variant="danger"
              onClick={() => removeMemberMutation.mutate()}
              disabled={removeMemberMutation.isPending}
              className="text-xs"
            >
              {removeMemberMutation.isPending ? 'Revoking...' : 'Confirm Revocation'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default AdminTeamPage;
