#!/usr/bin/env node
/**
 * scripts/verify-payment-auth.mjs
 *
 * Live local Edge Function & authentication integration verification against http://127.0.0.1:54321.
 * Exercises actual seeded local accounts + local Edge Functions (never mocks responses, never prints tokens/secrets).
 *
 * Verifies:
 *  1. Valid authenticated student creates orders cleanly via `create-order` (passes auth + Razorpay Test Mode order).
 *  2. `verify-payment` and `reconcile-orders` authenticate caller cleanly (no false 401).
 *  3. Missing, malformed, forged, expired-claim, and server-revoked tokens are rejected with 401.
 *  4. Blocked students are rejected with 403 ACCOUNT_BLOCKED.
 *  5. Cross-student order access (IDOR via REST, verify-payment, reconcile-orders) is rejected.
 *  6. Non-admin callers (student and staff) are rejected from `create-refund` with 403, while admin passes auth/role checks.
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
    throw new Error(`Refusing to run local integration test against non-local host: ${parsed.hostname}`);
  }
  if (!anonKey || !serviceKey) {
    throw new Error('Missing local Supabase anon or service_role keys from `supabase status -o json`');
  }
  return { url, anonKey, serviceKey };
}

async function callEdgeFunction(url, anonKey, fnName, { origin, token, body, headers = {} }) {
  const reqHeaders = {
    Origin: origin,
    'Content-Type': 'application/json',
    apikey: anonKey,
    ...headers,
  };
  if (token !== undefined && token !== null) {
    reqHeaders.Authorization = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
  }
  const resp = await fetch(`${url}/functions/v1/${fnName}`, {
    method: 'POST',
    headers: reqHeaders,
    body: JSON.stringify(body),
  });
  let json = null;
  try {
    json = await resp.json();
  } catch {
    json = null;
  }
  return { status: resp.status, json };
}

class Runner {
  constructor() {
    this.passed = 0;
    this.failed = 0;
  }
  check(cond, label, detail = '') {
    if (cond) {
      this.passed++;
      console.log(`  ✅ ${label}`);
    } else {
      this.failed++;
      console.error(`  ❌ ${label}${detail ? ` — ${detail}` : ''}`);
    }
  }
}

async function main() {
  const { url, anonKey, serviceKey } = getLocalSupabaseCredentials();
  const r = new Runner();

  const adminClient = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const makeAuthClient = () =>
    createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

  // Verify Edge Runtime create-order endpoint is reachable
  const optRes = await fetch(`${url}/functions/v1/create-order`, { method: 'OPTIONS' }).catch(() => null);
  if (!optRes) {
    throw new Error('Local Supabase Edge Functions server is not reachable at http://127.0.0.1:54321/functions/v1');
  }

  const tempOrderIdsToClean = [];
  const tempUserIdsToClean = [];
  const originStudent = 'http://127.0.0.1:5173';
  const originAdmin = 'http://127.0.0.1:5174';

  try {
    console.log('\n🔐 Live Local Payment Auth Integration Verification\n');

    // Locate a published paid program from local seed
    const { data: paidProg, error: progErr } = await adminClient
      .from('programs')
      .select('id, slug, price_paise')
      .gt('price_paise', 0)
      .in('status', ['published', 'live'])
      .is('deleted_at', null)
      .limit(1)
      .maybeSingle();

    if (progErr || !paidProg) {
      throw new Error('Expected a published paid program in local database');
    }

    // Remove any leftover diagnostic order for priya with diag idempotency keys
    await adminClient
      .from('orders')
      .delete()
      .in('idempotency_key', ['diag_fixed_order_test_001', 'verify_payment_auth_idem_001']);

    // 1. Sign in seeded student Priya Nair
    const priyaClient = makeAuthClient();
    const { data: priyaAuth, error: priyaErr } = await priyaClient.auth.signInWithPassword({
      email: 'priya.new@example.com',
      password: 'Password123!',
    });
    if (priyaErr || !priyaAuth.session) {
      throw new Error(`Failed signing in priya.new@example.com: ${priyaErr?.message}`);
    }
    const priyaJwt = priyaAuth.session.access_token;

    // 2. Valid authenticated student creates a Razorpay order
    const idemKey = 'verify_payment_auth_idem_001';
    const createRes = await callEdgeFunction(url, anonKey, 'create-order', {
      origin: originStudent,
      token: priyaJwt,
      headers: { 'x-idempotency-key': idemKey },
      body: {
        item_type: 'program',
        item_id: paidProg.id,
        idempotency_key: idemKey,
      },
    });
    r.check(
      createRes.status === 200 &&
        createRes.json?.ok === true &&
        Boolean(createRes.json?.order_id) &&
        Boolean(createRes.json?.razorpay_order_id),
      'Valid authenticated student creates Test Mode order via create-order (HTTP 200)',
      `status=${createRes.status} error=${createRes.json?.error} msg=${createRes.json?.message}`
    );

    const priyaOrderId = createRes.json?.order_id;
    const priyaRzpOrderId = createRes.json?.razorpay_order_id;
    if (priyaOrderId) tempOrderIdsToClean.push(priyaOrderId);

    // Confirm verify-payment & reconcile-orders pass caller auth for Priya (no 401!)
    if (priyaOrderId && priyaRzpOrderId) {
      const badSigCheck = await callEdgeFunction(url, anonKey, 'verify-payment', {
        origin: originStudent,
        token: priyaJwt,
        body: {
          order_id: priyaOrderId,
          razorpay_order_id: priyaRzpOrderId,
          razorpay_payment_id: 'pay_TestFakeCheck1',
          razorpay_signature: '0'.repeat(64),
        },
      });
      r.check(
        badSigCheck.status === 400 && badSigCheck.json?.error === 'INVALID_SIGNATURE',
        'verify-payment authenticates student session & validates signature (400 INVALID_SIGNATURE, not 401)',
        `status=${badSigCheck.status} error=${badSigCheck.json?.error}`
      );

      const recCheck = await callEdgeFunction(url, anonKey, 'reconcile-orders', {
        origin: originStudent,
        token: priyaJwt,
        body: { order_id: priyaOrderId },
      });
      r.check(
        recCheck.status === 200 && recCheck.json?.ok === true,
        'reconcile-orders authenticates student owner cleanly (HTTP 200)',
        `status=${recCheck.status} error=${recCheck.json?.error}`
      );
    }

    // 3. Reject missing, forged, expired-claim, and revoked tokens with 401 across all endpoints
    const expiredClaimJwt = [
      Buffer.from(JSON.stringify({ alg: 'ES256', typ: 'JWT' })).toString('base64url'),
      Buffer.from(
        JSON.stringify({
          sub: priyaAuth.user.id,
          role: 'authenticated',
          exp: 1_600_000_000,
          iat: 1_599_996_400,
        })
      ).toString('base64url'),
      'forgedSignatureBytes',
    ].join('.');
    const forgedJwt = priyaJwt.slice(0, -8) + (priyaJwt.endsWith('AAAAAAAA') ? 'BBBBBBBB' : 'AAAAAAAA');

    for (const [fn, body] of [
      ['create-order', { item_type: 'program', item_id: paidProg.id }],
      [
        'verify-payment',
        {
          order_id: '00000000-0000-0000-0000-000000000000',
          razorpay_order_id: 'order_Test1234',
          razorpay_payment_id: 'pay_Test1234',
          razorpay_signature: 'a'.repeat(64),
        },
      ],
      ['reconcile-orders', {}],
      ['create-refund', { order_id: '00000000-0000-0000-0000-000000000000', amount_paise: 100, reason: 'auth check', confirm: true }],
    ]) {
      const missingRes = await callEdgeFunction(url, anonKey, fn, { origin: originStudent, token: null, body });
      const expiredRes = await callEdgeFunction(url, anonKey, fn, { origin: originStudent, token: expiredClaimJwt, body });
      const forgedRes = await callEdgeFunction(url, anonKey, fn, { origin: originStudent, token: forgedJwt, body });

      r.check(
        missingRes.status === 401,
        `${fn} rejects missing Authorization header (401)`,
        `status=${missingRes.status}`
      );
      r.check(
        expiredRes.status === 401,
        `${fn} rejects expired JWT token (401)`,
        `status=${expiredRes.status}`
      );
      r.check(
        forgedRes.status === 401,
        `${fn} rejects forged JWT signature (401)`,
        `status=${forgedRes.status}`
      );
    }

    // Also test a real cryptographically valid ES256 token that was signed out/revoked server-side
    const tempEmail = `pay-auth-${Date.now()}@example.com`;
    const { data: createdTemp, error: tempCreateErr } = await adminClient.auth.admin.createUser({
      email: tempEmail,
      password: 'Password123!#',
      email_confirm: true,
      user_metadata: { full_name: 'Temp Payment Auth User', role: 'student' },
    });
    if (tempCreateErr || !createdTemp.user) {
      throw new Error(`Could not create ephemeral user: ${tempCreateErr?.message}`);
    }
    const tempUserId = createdTemp.user.id;
    tempUserIdsToClean.push(tempUserId);

    const tempClient = makeAuthClient();
    const { data: tempLogin } = await tempClient.auth.signInWithPassword({
      email: tempEmail,
      password: 'Password123!#',
    });
    const revokedToken = tempLogin.session.access_token;
    await tempClient.auth.signOut({ scope: 'global' });

    const revokedRes = await callEdgeFunction(url, anonKey, 'create-order', {
      origin: originStudent,
      token: revokedToken,
      body: { item_type: 'program', item_id: paidProg.id },
    });
    r.check(
      revokedRes.status === 401,
      'create-order rejects signed-out / server-revoked session JWT (401)',
      `status=${revokedRes.status} error=${revokedRes.json?.error}`
    );

    // 4. Blocked student rejected (re-sign in as fresh session while blocked)
    await adminClient.from('profiles').update({ is_blocked: true }).eq('id', tempUserId);
    const { data: blockedLogin } = await tempClient.auth.signInWithPassword({
      email: tempEmail,
      password: 'Password123!#',
    });
    const blockedJwt = blockedLogin.session.access_token;

    const blockedCreate = await callEdgeFunction(url, anonKey, 'create-order', {
      origin: originStudent,
      token: blockedJwt,
      body: { item_type: 'program', item_id: paidProg.id },
    });
    r.check(
      blockedCreate.status === 403 && blockedCreate.json?.error === 'ACCOUNT_BLOCKED',
      'Blocked student rejected from create-order (403 ACCOUNT_BLOCKED)',
      `status=${blockedCreate.status} error=${blockedCreate.json?.error}`
    );

    // 5. Cross-student order isolation (Arjun cannot read or verify/reconcile Priya's order)
    const arjunClient = makeAuthClient();
    const { data: arjunLogin } = await arjunClient.auth.signInWithPassword({
      email: 'arjun.enrolled@example.com',
      password: 'Password123!',
    });
    const arjunJwt = arjunLogin.session.access_token;

    if (priyaOrderId) {
      const { data: arjunRead } = await arjunClient
        .from('orders')
        .select('id')
        .eq('id', priyaOrderId);
      r.check(
        Array.isArray(arjunRead) && arjunRead.length === 0,
        'Cross-student REST read on another student order returns 0 rows',
        `rows=${arjunRead?.length}`
      );

      const arjunVerify = await callEdgeFunction(url, anonKey, 'verify-payment', {
        origin: originStudent,
        token: arjunJwt,
        body: {
          order_id: priyaOrderId,
          razorpay_order_id: priyaRzpOrderId,
          razorpay_payment_id: 'pay_OtherStudent01',
          razorpay_signature: 'b'.repeat(64),
        },
      });
      r.check(
        arjunVerify.status === 403 && arjunVerify.json?.error === 'FORBIDDEN_ORDER',
        'verify-payment rejects cross-student order IDOR (403 FORBIDDEN_ORDER)',
        `status=${arjunVerify.status} error=${arjunVerify.json?.error}`
      );

      const arjunReconcile = await callEdgeFunction(url, anonKey, 'reconcile-orders', {
        origin: originStudent,
        token: arjunJwt,
        body: { order_id: priyaOrderId },
      });
      r.check(
        arjunReconcile.status === 403 && arjunReconcile.json?.error === 'FORBIDDEN',
        'reconcile-orders rejects cross-student order lookup (403 FORBIDDEN)',
        `status=${arjunReconcile.status} error=${arjunReconcile.json?.error}`
      );
    }

    // 6. Non-admin users (student & staff) cannot issue refunds; Admin passes auth/role gate
    const dummyRefundBody = {
      order_id: priyaOrderId || '00000000-0000-0000-0000-000000000000',
      amount_paise: 1000,
      reason: 'Unauthorized refund test attempt',
      confirm: true,
    };

    const studentRefund = await callEdgeFunction(url, anonKey, 'create-refund', {
      origin: originAdmin,
      token: priyaJwt,
      body: dummyRefundBody,
    });
    r.check(
      studentRefund.status === 403 && studentRefund.json?.error === 'FORBIDDEN',
      'Student rejected from create-refund (403 FORBIDDEN)',
      `status=${studentRefund.status} error=${studentRefund.json?.error}`
    );

    const staffClient = makeAuthClient();
    const { data: staffLogin } = await staffClient.auth.signInWithPassword({
      email: 'staff@abrainoconscious.com',
      password: 'Password123!',
    });
    const staffRefund = await callEdgeFunction(url, anonKey, 'create-refund', {
      origin: originAdmin,
      token: staffLogin.session.access_token,
      body: dummyRefundBody,
    });
    r.check(
      staffRefund.status === 403 && staffRefund.json?.error === 'FORBIDDEN',
      'Staff role rejected from create-refund (403 FORBIDDEN)',
      `status=${staffRefund.status} error=${staffRefund.json?.error}`
    );

    const adminAuthClient = makeAuthClient();
    const { data: adminLogin } = await adminAuthClient.auth.signInWithPassword({
      email: 'admin@abrainoconscious.com',
      password: 'Password123!',
    });
    const adminRefundCheck = await callEdgeFunction(url, anonKey, 'create-refund', {
      origin: originAdmin,
      token: adminLogin.session.access_token,
      body: {
        order_id: '00000000-0000-0000-0000-000000000000',
        amount_paise: 1000,
        reason: 'Admin auth verification non-existent target',
        confirm: true,
      },
    });
    r.check(
      adminRefundCheck.status === 404 && adminRefundCheck.json?.error === 'ORDER_NOT_FOUND',
      'Admin passes create-refund auth & role check cleanly (404 ORDER_NOT_FOUND on synthetic UUID, zero real refund)',
      `status=${adminRefundCheck.status} error=${adminRefundCheck.json?.error}`
    );

    console.log(`\n📊 Payment Auth Integration Summary: ${r.passed} passed, ${r.failed} failed`);
    if (r.failed > 0) process.exit(1);
  } finally {
    if (tempOrderIdsToClean.length > 0) {
      await adminClient.from('audit_log').delete().in('entity_id', tempOrderIdsToClean);
      await adminClient.from('orders').delete().in('id', tempOrderIdsToClean);
    }
    for (const uid of tempUserIdsToClean) {
      await adminClient.auth.admin.deleteUser(uid).catch(() => {});
    }
  }
}

main().catch((err) => {
  console.error('❌ Payment auth integration check failed:', err?.message || err);
  process.exit(1);
});
