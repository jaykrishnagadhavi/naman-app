import { describe, it, expect, vi } from 'vitest';
import { adminRevokeStudentEnrollment, adminRestoreStudentEnrollment } from '../enrolled';
import type { Database } from '../database.types';

describe('Audit Log & Enrollment Lifecycle Helpers', () => {
  it('types: audit_log table definition includes entity_name', () => {
    type AuditLogRow = Database['public']['Tables']['audit_log']['Row'];
    type AuditLogInsert = Database['public']['Tables']['audit_log']['Insert'];

    // TypeScript compilation checks
    const sampleRow: AuditLogRow = {
      id: '00000000-0000-0000-0000-000000000001',
      actor_id: '00000000-0000-0000-0000-000000000002',
      actor_role: 'admin',
      action: 'revoke_enrollment',
      entity: 'enrollments',
      entity_id: '00000000-0000-0000-0000-000000000003',
      entity_name: 'Emotional Mastery - Aarav Patel',
      diff: { reason: 'refund' },
      ip_address: null,
      created_at: new Date().toISOString(),
    };

    expect(sampleRow.entity_name).toBe('Emotional Mastery - Aarav Patel');

    const sampleInsert: AuditLogInsert = {
      action: 'restore_enrollment',
      entity: 'enrollments',
      entity_id: '00000000-0000-0000-0000-000000000003',
      entity_name: 'Emotional Mastery - Aarav Patel',
    };

    expect(sampleInsert.entity_name).toBe('Emotional Mastery - Aarav Patel');
  });

  it('adminRevokeStudentEnrollment calls admin_revoke_enrollment RPC with correct parameters', async () => {
    const mockRpc = vi.fn().mockResolvedValue({
      data: { ok: true, enrollment_id: 'enr-123' },
      error: null,
    });

    const mockSupabase = {
      rpc: mockRpc,
    } as any;

    const res = await adminRevokeStudentEnrollment(mockSupabase, {
      enrollmentId: 'enr-123',
      reason: 'Course refund',
    });

    expect(res.ok).toBe(true);
    expect(mockRpc).toHaveBeenCalledWith('admin_revoke_enrollment', {
      p_enrollment_id: 'enr-123',
      p_reason: 'Course refund',
    });
  });

  it('adminRestoreStudentEnrollment calls admin_restore_enrollment RPC with correct parameters', async () => {
    const mockRpc = vi.fn().mockResolvedValue({
      data: { ok: true, enrollment_id: 'enr-456' },
      error: null,
    });

    const mockSupabase = {
      rpc: mockRpc,
    } as any;

    const res = await adminRestoreStudentEnrollment(mockSupabase, {
      enrollmentId: 'enr-456',
    });

    expect(res.ok).toBe(true);
    expect(mockRpc).toHaveBeenCalledWith('admin_restore_enrollment', {
      p_enrollment_id: 'enr-456',
    });
  });

  it('adminRestoreStudentEnrollment falls back gracefully if RPC is not yet pushed', async () => {
    const mockRpc = vi.fn().mockResolvedValue({
      data: null,
      error: { code: 'PGRST202', message: 'Could not find the function admin_restore_enrollment' },
    });

    const mockUpdate = vi.fn().mockReturnThis();
    const mockEq = vi.fn().mockResolvedValue({ error: null });
    const mockFrom = vi.fn().mockReturnValue({
      update: mockUpdate,
      eq: mockEq,
    });

    // Make chained update eq call work
    mockUpdate.mockReturnValue({ eq: mockEq });

    const mockSupabase = {
      rpc: mockRpc,
      from: mockFrom,
    } as any;

    const res = await adminRestoreStudentEnrollment(mockSupabase, {
      enrollmentId: 'enr-456',
    });

    expect(res.ok).toBe(true);
    expect(mockFrom).toHaveBeenCalledWith('enrollments');
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'active',
        revoked_at: null,
      })
    );
  });

  it('types: profiles table definition includes email', () => {
    type ProfileRow = Database['public']['Tables']['profiles']['Row'];
    type ProfileInsert = Database['public']['Tables']['profiles']['Insert'];

    const sampleProfile: ProfileRow = {
      id: '00000000-0000-0000-0000-000000000002',
      email: 'student@example.com',
      full_name: 'Test Student',
      phone: '+919876543210',
      avatar_url: null,
      role: 'student',
      goal_tag: null,
      goal_pillars: null,
      is_blocked: false,
      blocked_reason: null,
      blocked_at: null,
      last_seen_at: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      onboarding_completed_at: null,
      terms_accepted_at: null,
      referral_source: null,
      must_change_password: false,
      temp_password_issued_at: null,
      password_changed_at: null,
      invited_at: null,
    };

    expect(sampleProfile.email).toBe('student@example.com');

    const sampleInsert: ProfileInsert = {
      id: '00000000-0000-0000-0000-000000000002',
      email: 'student@example.com',
      full_name: 'Test Student',
    };

    expect(sampleInsert.email).toBe('student@example.com');
  });
});
