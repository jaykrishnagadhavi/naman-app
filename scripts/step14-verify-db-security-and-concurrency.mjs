#!/usr/bin/env node
/**
 * scripts/step14-verify-db-security-and-concurrency.mjs
 *
 * Verifies against LOCAL Supabase (127.0.0.1:54321 ONLY, refuses remote targets):
 *  1. Parallel race condition test on `enroll_free` with `max_seats = 2` vs 8 concurrent students.
 *  2. Attack-surface RLS & RPC verification for orders forgery, grant_enrollment, draft announcements,
 *     review moderation bypass, unauthenticated get_program_enrolled, task_completions without
 *     enrollment, and blocked-student access revocation.
 */

import { execSync } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';

function getLocalSupabaseCredentials() {
  const raw = execSync('supabase status -o json', {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const status = JSON.parse(raw);
  const url = status.API_URL || '';
  const anonKey = status.ANON_KEY || '';
  const serviceKey = status.SERVICE_ROLE_KEY || '';

  const parsed = new URL(url);
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
    throw new Error(`Refusing to run destructive test against non-local host: ${parsed.hostname}`);
  }
  if (!anonKey || !serviceKey) {
    throw new Error('Missing local Supabase anon or service_role keys from `supabase status -o json`');
  }
  return { url, anonKey, serviceKey };
}

class AssertRunner {
  constructor() {
    this.passed = 0;
    this.failed = 0;
    this.failures = [];
  }

  check(cond, label, detail = '') {
    if (cond) {
      this.passed++;
      console.log(`  ✅ ${label}`);
    } else {
      this.failed++;
      const msg = detail ? `${label} — ${detail}` : label;
      this.failures.push(msg);
      console.error(`  ❌ ${msg}`);
    }
  }
}

async function main() {
  const { url, anonKey, serviceKey } = getLocalSupabaseCredentials();
  const runner = new AssertRunner();

  const adminClient = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const anonClient = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const testSlug = `step14-race-${Date.now()}`;
  const createdUserIds = [];
  let createdProgramId = null;

  try {
    console.log('\n🔒 Step 14 Local Security & Concurrency Verification');

    // =========================================================================
    // 1. Concurrency test on enroll_free (max_seats = 2, 8 parallel callers)
    // =========================================================================
    console.log('\n--- Phase 1: Parallel Seat-Cap Race Test (max_seats = 2 vs 8 students) ---');
    const { data: progRow, error: progErr } = await adminClient
      .from('programs')
      .insert({
        type: 'challenge',
        category: 'mental',
        title: 'Step 14 Concurrency Free Challenge',
        slug: testSlug,
        short_description: 'Temporary free challenge for parallel seat-limit test.',
        description: 'Concurrency seat-limit verification.',
        thumbnail_url: '/img/naman-header-480.webp',
        thumbnail_alt: 'Test challenge card',
        poster_image_url: '/img/naman-header-480.webp',
        poster_image_alt: 'Test challenge poster',
        price_paise: 0,
        status: 'published',
        max_seats: 2,
        starts_at: new Date(Date.now() + 86400_000).toISOString(),
        ends_at: new Date(Date.now() + 8 * 86400_000).toISOString(),
        enrollment_deadline: new Date(Date.now() + 2 * 86400_000).toISOString(),
      })
      .select('id')
      .single();

    if (progErr || !progRow) {
      throw new Error(`Failed creating test challenge: ${progErr?.message}`);
    }
    createdProgramId = progRow.id;

    const studentClients = [];
    for (let i = 0; i < 8; i++) {
      const email = `step14.race.${Date.now()}.${i}@example.com`;
      const password = 'Password123!';
      const { data: created, error: createErr } = await adminClient.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { full_name: `Race Student ${i + 1}`, role: 'student' },
      });
      if (createErr || !created.user) {
        throw new Error(`Failed creating race test user ${i}: ${createErr?.message}`);
      }
      createdUserIds.push(created.user.id);

      const client = createClient(url, anonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { error: signInErr } = await client.auth.signInWithPassword({ email, password });
      if (signInErr) {
        throw new Error(`Failed signing in race test user ${i}: ${signInErr.message}`);
      }
      studentClients.push(client);
    }

    const raceResults = await Promise.all(
      studentClients.map((client) => client.rpc('enroll_free', { p_program_id: createdProgramId }))
    );

    const successes = raceResults.filter((r) => !r.error);
    const rejections = raceResults.filter((r) => !!r.error);

    runner.check(
      successes.length === 2,
      'Parallel enroll_free allows strictly max_seats (2 of 8) enrollments',
      `succeeded=${successes.length}, rejected=${rejections.length}`
    );
    runner.check(
      rejections.length === 6 && rejections.every((r) => /Cohort is full|No seats remaining/i.test(r.error.message)),
      'All excess concurrent requests receive seat-limit rejection cleanly',
      rejections.map((r) => r.error?.message).join('; ')
    );

    const { count: dbCount, error: countErr } = await adminClient
      .from('enrollments')
      .select('id', { count: 'exact', head: true })
      .eq('program_id', createdProgramId)
      .eq('status', 'active');

    runner.check(
      !countErr && dbCount === 2,
      'Database holds exact count=2 active enrollments after race (zero oversell)',
      `dbCount=${dbCount}`
    );

    // =========================================================================
    // 2. Step 14 Attack Surface & Authorization Matrix
    // =========================================================================
    console.log('\n--- Phase 2: Step 14 RLS & RPC Authorization Checks ---');

    // A) Anon cannot call get_program_enrolled
    const { error: anonEnrolledErr } = await anonClient.rpc('get_program_enrolled', {
      p_slug: testSlug,
    });
    runner.check(
      Boolean(anonEnrolledErr),
      'Unauthenticated anon cannot execute get_program_enrolled'
    );

    // Sign in non-enrolled student (Priya)
    const priyaClient = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: priyaLogin, error: priyaErr } = await priyaClient.auth.signInWithPassword({
      email: 'priya.new@example.com',
      password: 'Password123!',
    });
    if (priyaErr || !priyaLogin.user) {
      throw new Error(`Could not sign in priya.new@example.com: ${priyaErr?.message}`);
    }

    // B) Student cannot INSERT forged order
    const { error: orderInsertErr } = await priyaClient.from('orders').insert({
      user_id: priyaLogin.user.id,
      program_id: 'c1111111-1111-1111-1111-111111111111',
      amount_paise: 1,
      status: 'paid',
    });
    runner.check(Boolean(orderInsertErr), 'Student cannot insert forged orders directly');

    // C) Student cannot call grant_enrollment directly
    const { error: grantErr } = await priyaClient.rpc('grant_enrollment', {
      p_order_id: '00000000-0000-0000-0000-000000000001',
    });
    runner.check(Boolean(grantErr), 'Authenticated student blocked from grant_enrollment RPC');

    // D) Student cannot read draft announcements
    const { data: draftAnn, error: draftAnnErr } = await adminClient
      .from('announcements')
      .insert({
        title: 'Internal Draft Step 14 Leak Probe',
        body: 'Should never be visible to students',
        kind: 'info',
        audience: 'all',
        is_draft: true,
        publish_at: new Date().toISOString(),
      })
      .select('id')
      .single();
    if (draftAnnErr || !draftAnn) {
      throw new Error(`Failed inserting probe draft announcement: ${draftAnnErr?.message}`);
    }

    try {
      const { data: visibleDrafts } = await priyaClient
        .from('announcements')
        .select('id')
        .eq('id', draftAnn.id);
      runner.check(
        !visibleDrafts || visibleDrafts.length === 0,
        'Student cannot read is_draft=true announcements via direct table SELECT'
      );
    } finally {
      await adminClient.from('announcements').delete().eq('id', draftAnn.id);
    }

    // E) Student submitting review with is_approved=true gets forced pending / is_approved=false
    const arjunClient = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: arjunLogin, error: arjunErr } = await arjunClient.auth.signInWithPassword({
      email: 'arjun.enrolled@example.com',
      password: 'Password123!',
    });
    if (arjunErr || !arjunLogin.user) {
      throw new Error(`Could not sign in arjun.enrolled@example.com: ${arjunErr?.message}`);
    }

    const { data: insertedRev, error: revErr } = await arjunClient
      .from('reviews')
      .insert({
        user_id: arjunLogin.user.id,
        program_id: 'c1111111-1111-1111-1111-111111111111',
        rating: 5,
        body: 'Step 14 self-approval probe review',
        is_approved: true,
        status: 'approved',
      })
      .select('id, is_approved, status')
      .maybeSingle();

    if (insertedRev?.id) {
      try {
        runner.check(
          insertedRev.is_approved === false && insertedRev.status === 'pending',
          'Student review insert forces is_approved=false and status=pending'
        );
      } finally {
        await adminClient.from('reviews').delete().eq('id', insertedRev.id);
      }
    } else {
      runner.check(Boolean(revErr), 'Student review self-approval prevented cleanly');
    }

    // F) Non-enrolled student cannot complete a daily task
    const { error: taskErr } = await priyaClient.rpc('complete_task', {
      p_session_id: 'e1111111-1111-1111-1111-111111111111',
      p_completed: true,
    });
    runner.check(Boolean(taskErr), 'Non-enrolled student cannot call complete_task');

    // G) Blocked student cannot read session_links or get_session_link even when enrolled
    await adminClient
      .from('profiles')
      .update({ is_blocked: true, blocked_reason: 'Step 14 probe' })
      .eq('id', arjunLogin.user.id);
    try {
      const { data: blockedLinks } = await arjunClient.from('session_links').select('id');
      runner.check(
        !blockedLinks || blockedLinks.length === 0,
        'Blocked enrolled student reads 0 session_links'
      );

      const { error: blockedJoinErr } = await arjunClient.rpc('get_session_link', {
        p_session_id: 'e1111111-1111-1111-1111-111111111111',
      });
      runner.check(
        Boolean(blockedJoinErr),
        'Blocked enrolled student denied get_session_link'
      );
    } finally {
      await adminClient
        .from('profiles')
        .update({ is_blocked: false, blocked_reason: null, blocked_at: null })
        .eq('id', arjunLogin.user.id);
    }
  } finally {
    if (createdProgramId) {
      await adminClient.from('enrollments').delete().eq('program_id', createdProgramId);
      await adminClient.from('programs').delete().eq('id', createdProgramId);
    }
    for (const uid of createdUserIds) {
      await adminClient.from('notifications').delete().eq('user_id', uid);
      await adminClient.auth.admin.deleteUser(uid).catch(() => {});
    }
  }

  console.log(`\n📊 DB Security & Concurrency Summary: ${runner.passed} passed, ${runner.failed} failed`);
  if (runner.failed > 0) {
    console.error('\nFailures:');
    for (const f of runner.failures) console.error(`  - ${f}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('❌ Verification failed:', err);
  process.exit(1);
});
