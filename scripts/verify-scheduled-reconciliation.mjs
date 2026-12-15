#!/usr/bin/env node
/**
 * scripts/verify-scheduled-reconciliation.mjs
 *
 * Live local integration verification for webhook-optional scheduled Razorpay reconciliation.
 * Executes strictly against local Supabase (http://127.0.0.1:54321) and Razorpay Test Mode
 * using private credentials in $USERPROFILE/razorpay-test.env.
 *
 * Verifies:
 *   1. pg_cron schedule ('reconcile-razorpay-payments' at every 2 minutes), pg_net & Vault presence.
 *   2. Unauthorized & misconfigured requests to reconcile-scheduled-payments (401/503).
 *   3. Authorized reconcile-scheduled-payments execution with PAYMENTS_ENABLED=false & empty
 *      RAZORPAY_WEBHOOK_SECRET (webhook-optional recovery while new purchases are paused).
 *   4. Vault-backed invoke_scheduled_payment_reconciliation() -> pg_net -> reconcile-scheduled-payments.
 *   5. Real Razorpay Test Mode Order polling (awaiting_payment + backoff), Disputes API status
 *      ('supported'), Test/Live mode isolation (razorpay_mode='live' untouched), and admin batch RBAC.
 *   6. Recovery without checkout callback + repeat idempotency + partial refund review + full refund
 *      revocation while preserving prior independent valid course entitlements.
 *   7. Preservation of recovered Test Mode order bcc4ae83-6af9-4e0e-b074-ed0da14988a7.
 *
 * Never logs or exposes API keys, cron secrets, or JWTs.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, execSync, spawn } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';

const RECOVERED_ORDER_ID = 'bcc4ae83-6af9-4e0e-b074-ed0da14988a7';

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
    throw new Error(`Refusing non-local Supabase target: ${parsed.hostname}`);
  }
  if (!anonKey || !serviceKey) {
    throw new Error('Missing local Supabase credentials from supabase status');
  }
  return { url, anonKey, serviceKey };
}

function loadPrivateRazorpayTestCredentials() {
  const envPath = path.join(os.homedir(), 'razorpay-test.env');
  if (!fs.existsSync(envPath)) {
    throw new Error('Missing private razorpay-test.env file for local Test Mode verification');
  }
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  const map = {};
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx <= 0) continue;
    const k = trimmed.slice(0, idx).trim();
    let v = trimmed.slice(idx + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    map[k] = v;
  }
  if (!map.RAZORPAY_KEY_ID?.startsWith('rzp_test_') || !map.RAZORPAY_KEY_SECRET) {
    throw new Error('razorpay-test.env must contain rzp_test_* Test Mode credentials');
  }
  return { keyId: map.RAZORPAY_KEY_ID, keySecret: map.RAZORPAY_KEY_SECRET };
}

function runLocalPsql(sql) {
  return execFileSync(
    'docker',
    ['exec', '-i', 'supabase_db_abrainoconscious', 'psql', '-U', 'postgres', '-d', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1'],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
  ).trim();
}

function isLocalPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '0.0.0.0');
  });
}

async function callGatewayEdgeFn(url, anonKey, fnName, { origin, token, body, headers = {} }) {
  const reqHeaders = {
    'Content-Type': 'application/json',
    apikey: anonKey,
    ...headers,
  };
  if (origin) reqHeaders.Origin = origin;
  if (token) reqHeaders.Authorization = token.startsWith('Bearer ') ? token : `Bearer ${token}`;

  const resp = await fetch(`${url}/functions/v1/${fnName}`, {
    method: 'POST',
    headers: reqHeaders,
    body: JSON.stringify(body ?? {}),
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
  const rzpCreds = loadPrivateRazorpayTestCredentials();
  const r = new Runner();

  const adminClient = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const makeAuthClient = () =>
    createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

  const { data: origSettings, error: settingsErr } = await adminClient
    .from('site_settings')
    .select('payments_enabled, gst_enabled, gst_rate_percent, razorpay_mode')
    .eq('id', true)
    .single();
  if (settingsErr || !origSettings) {
    throw new Error(`Could not load site_settings: ${settingsErr?.message}`);
  }

  const suffix = Date.now().toString(36);
  const testCronSecret = `local_cron_verify_${crypto.randomBytes(24).toString('hex')}`;
  const createdUserIds = [];
  const createdProgramIds = [];
  const createdBundleIds = [];
  const createdOrderIds = [];
  const createdRunIds = [];
  let createdTestVaultSecrets = false;
  let denoChild = null;

  try {
    console.log('\n🔄 Live Local Scheduled Razorpay Reconciliation & Vault Integration Verification\n');

    // -----------------------------------------------------------------------
    // 1. Verify pg_cron, pg_net & Vault schema readiness in local Postgres
    // -----------------------------------------------------------------------
    const cronInfoRaw = runLocalPsql(`
      SELECT json_build_object(
        'cron_ext', EXISTS(SELECT 1 FROM pg_extension WHERE extname='pg_cron'),
        'net_ext', EXISTS(SELECT 1 FROM pg_extension WHERE extname='pg_net'),
        'vault_ext', EXISTS(SELECT 1 FROM pg_extension WHERE extname='supabase_vault'),
        'schedule', (SELECT schedule FROM cron.job WHERE jobname='reconcile-razorpay-payments' LIMIT 1),
        'active', (SELECT active FROM cron.job WHERE jobname='reconcile-razorpay-payments' LIMIT 1),
        'vault_secret_exists', EXISTS(SELECT 1 FROM vault.secrets WHERE name='reconcile_cron_secret'),
        'vault_url_exists', EXISTS(SELECT 1 FROM vault.secrets WHERE name='reconcile_edge_function_url')
      )::text;
    `);
    const cronInfo = JSON.parse(cronInfoRaw);
    r.check(
      cronInfo.cron_ext && cronInfo.net_ext && cronInfo.vault_ext,
      'Local Postgres has pg_cron, pg_net, and supabase_vault extensions installed'
    );
    r.check(
      cronInfo.schedule === '*/2 * * * *' && cronInfo.active === true,
      'pg_cron job "reconcile-razorpay-payments" is scheduled active every 2 minutes (*/2 * * * *)',
      JSON.stringify(cronInfo)
    );

    // -----------------------------------------------------------------------
    // 2. Create isolated test student, admin, staff, programs, and bundle
    // -----------------------------------------------------------------------
    const studentEmail = `sched.student.${suffix}@example.com`;
    const adminEmail = `sched.admin.${suffix}@example.com`;
    const staffEmail = `sched.staff.${suffix}@example.com`;
    const pw = `SchedTest!${suffix}9A`;

    async function makeAccount(email, role, fullName) {
      const { data, error } = await adminClient.auth.admin.createUser({
        email,
        password: pw,
        email_confirm: true,
        user_metadata: { full_name: fullName },
      });
      if (error || !data.user) throw new Error(`Create user failed (${role}): ${error?.message}`);
      createdUserIds.push(data.user.id);
      const { error: pErr } = await adminClient.from('profiles').upsert({
        id: data.user.id,
        email,
        full_name: fullName,
        role,
        is_blocked: false,
        must_change_password: false,
      });
      if (pErr) throw new Error(`Profile upsert failed (${role}): ${pErr.message}`);
      const c = makeAuthClient();
      const { data: sess, error: sErr } = await c.auth.signInWithPassword({ email, password: pw });
      if (sErr || !sess.session) throw new Error(`Sign-in failed (${role}): ${sErr?.message}`);
      return { id: data.user.id, jwt: sess.session.access_token };
    }

    const student = await makeAccount(studentEmail, 'student', 'Scheduled Recon Student');
    const admin = await makeAccount(adminEmail, 'admin', 'Scheduled Recon Admin');
    const staff = await makeAccount(staffEmail, 'staff', 'Scheduled Recon Staff');

    const { data: progA, error: pAErr } = await adminClient
      .from('programs')
      .insert({
        slug: `sched-prog-a-${suffix}`,
        type: 'course',
        category: 'mental',
        title: `Sched Verify Course A ${suffix}`,
        short_description: 'Verify course A',
        description: 'Verification course A',
        status: 'published',
        price_paise: 10000,
        thumbnail_url: 'https://cdn.example.com/sched-a-t.webp',
        poster_image_url: 'https://cdn.example.com/sched-a-p.webp',
      })
      .select('id')
      .single();
    if (pAErr || !progA) throw new Error(`Program A failed: ${pAErr?.message}`);
    createdProgramIds.push(progA.id);

    const { data: progB, error: pBErr } = await adminClient
      .from('programs')
      .insert({
        slug: `sched-prog-b-${suffix}`,
        type: 'course',
        category: 'mental',
        title: `Sched Verify Course B ${suffix}`,
        short_description: 'Verify course B',
        description: 'Verification course B',
        status: 'published',
        price_paise: 14900,
        thumbnail_url: 'https://cdn.example.com/sched-b-t.webp',
        poster_image_url: 'https://cdn.example.com/sched-b-p.webp',
      })
      .select('id')
      .single();
    if (pBErr || !progB) throw new Error(`Program B failed: ${pBErr?.message}`);
    createdProgramIds.push(progB.id);

    const { data: bundle, error: bErr } = await adminClient
      .from('bundles')
      .insert({
        slug: `sched-bundle-${suffix}`,
        title: `Sched Verify Bundle ${suffix}`,
        description: 'Combined verification bundle',
        price_paise: 19900,
        status: 'published',
        is_published: true,
        thumbnail_url: 'https://cdn.example.com/sched-bun-t.webp',
        poster_image_url: 'https://cdn.example.com/sched-bun-p.webp',
        cover_image_url: 'https://cdn.example.com/sched-bun-c.webp',
      })
      .select('id')
      .single();
    if (bErr || !bundle) throw new Error(`Bundle insert failed: ${bErr?.message}`);
    createdBundleIds.push(bundle.id);

    await adminClient.from('bundle_items').insert([
      { bundle_id: bundle.id, program_id: progA.id, sort_order: 1 },
      { bundle_id: bundle.id, program_id: progB.id, sort_order: 2 },
    ]);

    // -----------------------------------------------------------------------
    // 3. Ensure payments_enabled=true briefly to mint a real Razorpay Test Order,
    //    then test live gateway reconciliation BOTH while enabled & while paused
    // -----------------------------------------------------------------------
    await adminClient
      .from('site_settings')
      .update({ payments_enabled: true, gst_enabled: false, gst_rate_percent: 0 })
      .eq('id', true);

    const realCreateRes = await callGatewayEdgeFn(url, anonKey, 'create-order', {
      origin: 'http://127.0.0.1:5173',
      token: student.jwt,
      body: {
        item_type: 'program',
        item_id: progB.id,
        idempotency_key: `sched_real_${suffix}`,
      },
    });
    if (realCreateRes.status !== 200 || !realCreateRes.json?.order_id) {
      throw new Error(`Real Test Mode create-order failed: status=${realCreateRes.status} body=${JSON.stringify(realCreateRes.json)}`);
    }
    const realPendingOrderId = realCreateRes.json.order_id;
    createdOrderIds.push(realPendingOrderId);

    // Also insert an isolated synthetic `live` mode order to verify test-mode isolation
    const { data: liveModeOrder, error: liveErr } = await adminClient
      .from('orders')
      .insert({
        user_id: student.id,
        program_id: progA.id,
        razorpay_order_id: `order_SynthLive_${suffix}`,
        receipt: `synth_live_${suffix}`,
        currency: 'INR',
        subtotal_paise: 10000,
        discount_paise: 0,
        gst_paise: 0,
        gst_rate_percent: 0,
        amount_paise: 10000,
        razorpay_mode: 'live',
        status: 'created',
        fulfillment_status: 'pending',
        reconciliation_status: 'pending',
        item_snapshot: { item_type: 'program', item_id: progA.id, title: 'Live Isolation Test' },
      })
      .select('id')
      .single();
    if (liveErr || !liveModeOrder) throw new Error(`Synthetic live-mode order failed: ${liveErr?.message}`);
    createdOrderIds.push(liveModeOrder.id);

    // -----------------------------------------------------------------------
    // 4. Test RBAC & live batch reconciliation through deployed Edge Gateway
    // -----------------------------------------------------------------------
    const schedGatewayUnauth = await callGatewayEdgeFn(url, anonKey, 'reconcile-scheduled-payments', {
      body: {},
    });
    r.check(
      schedGatewayUnauth.status === 401 || schedGatewayUnauth.status === 503,
      'Gateway reconcile-scheduled-payments rejects unauthenticated calls cleanly (401/503)',
      `status=${schedGatewayUnauth.status}`
    );

    const staffBatchRes = await callGatewayEdgeFn(url, anonKey, 'reconcile-orders', {
      origin: 'http://127.0.0.1:5174',
      token: staff.jwt,
      body: {},
    });
    r.check(
      staffBatchRes.status === 403,
      'Staff role rejected from global batch reconciliation (403 FORBIDDEN)',
      `status=${staffBatchRes.status}`
    );

    const studentBatchRes = await callGatewayEdgeFn(url, anonKey, 'reconcile-orders', {
      origin: 'http://127.0.0.1:5173',
      token: student.jwt,
      body: {},
    });
    r.check(
      studentBatchRes.status === 403 && studentBatchRes.json?.error === 'FORBIDDEN',
      'Student calling reconcile-orders without order_id is rejected from global batch (403 FORBIDDEN)',
      `status=${studentBatchRes.status}`
    );

    const studentOwnRes = await callGatewayEdgeFn(url, anonKey, 'reconcile-orders', {
      origin: 'http://127.0.0.1:5173',
      token: student.jwt,
      body: { order_id: realPendingOrderId },
    });
    r.check(
      studentOwnRes.status === 200 &&
        studentOwnRes.json?.ok === true &&
        studentOwnRes.json?.mode !== 'batch',
      'Student calling reconcile-orders with own order_id checks single order cleanly (200)',
      `status=${studentOwnRes.status}`
    );

    // Pause new purchases in DB to prove manual/scheduled recovery & admin refunds still proceed
    await adminClient.from('site_settings').update({ payments_enabled: false }).eq('id', true);

    const pausedRefundProbe = await callGatewayEdgeFn(url, anonKey, 'create-refund', {
      origin: 'http://127.0.0.1:5174',
      token: admin.jwt,
      body: {
        order_id: '00000000-0000-0000-0000-000000000099',
        amount_paise: 1000,
        reason: 'Paused payments admin refund availability probe',
        confirm: true,
      },
    });
    r.check(
      pausedRefundProbe.status === 404 && pausedRefundProbe.json?.error === 'ORDER_NOT_FOUND',
      'Admin create-refund remains accessible while site_settings.payments_enabled=false (404 ORDER_NOT_FOUND on probe)',
      `status=${pausedRefundProbe.status} body=${JSON.stringify(pausedRefundProbe.json)}`
    );

    const adminBatchRes = await callGatewayEdgeFn(url, anonKey, 'reconcile-orders', {
      origin: 'http://127.0.0.1:5174',
      token: admin.jwt,
      body: { limit: 15 },
    });
    if (adminBatchRes.json?.run_id) createdRunIds.push(adminBatchRes.json.run_id);

    r.check(
      adminBatchRes.status === 200 &&
        adminBatchRes.json?.ok === true &&
        adminBatchRes.json?.mode === 'batch' &&
        adminBatchRes.json?.api_errors_count === 0 &&
        adminBatchRes.json?.disputes_api_status === 'supported',
      'Live Admin batch reconciliation polls Razorpay Test Mode & confirms Disputes API status = supported with zero API errors even with payments_enabled=false',
      `status=${adminBatchRes.status} body=${JSON.stringify(adminBatchRes.json)}`
    );

    const { data: polledPendingAfter } = await adminClient
      .from('orders')
      .select('reconciliation_attempts, next_reconciliation_at, reconciliation_lock_until, last_reconciliation_error')
      .eq('id', realPendingOrderId)
      .single();
    const { data: liveModeAfter } = await adminClient
      .from('orders')
      .select('reconciliation_attempts, last_reconciliation_attempt_at')
      .eq('id', liveModeOrder.id)
      .single();

    r.check(
      Number(polledPendingAfter?.reconciliation_attempts || 0) >= 1 &&
        Boolean(polledPendingAfter?.next_reconciliation_at) &&
        polledPendingAfter?.reconciliation_lock_until === null &&
        !polledPendingAfter?.last_reconciliation_error,
      'Polled Test Mode order updates reconciliation_attempts, schedules next_reconciliation_at, and releases lock cleanly',
      JSON.stringify(polledPendingAfter)
    );
    r.check(
      Number(liveModeAfter?.reconciliation_attempts || 0) === 0 &&
        liveModeAfter?.last_reconciliation_attempt_at === null,
      'Strict Test/Live isolation: synthetic razorpay_mode="live" order left untouched during test-mode reconciliation',
      JSON.stringify(liveModeAfter)
    );

    // -----------------------------------------------------------------------
    // 5. Run live reconcile-scheduled-payments Edge Function subprocess with:
    //      - PAYMENTS_ENABLED=false
    //      - RAZORPAY_WEBHOOK_SECRET="" (omitted/webhook-optional)
    //      - Valid 40+ char RECONCILE_CRON_SECRET
    //    AND dispatch via real pg_cron/pg_net Vault function!
    // -----------------------------------------------------------------------
    const port8000Free = await isLocalPortFree(8000);
    if (!port8000Free) {
      throw new Error('Port 8000 is unexpectedly occupied; cannot bind temporary reconcile-scheduled-payments server');
    }

    // Read internal Edge URL fallback (http://127.0.0.1:8000) cleanly
    denoChild = spawn(
      'deno',
      ['run', '--allow-env', '--allow-net', 'supabase/functions/reconcile-scheduled-payments/index.ts'],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          PAYMENTS_ENABLED: 'false',
          RAZORPAY_MODE: 'test',
          RAZORPAY_KEY_ID: rzpCreds.keyId,
          RAZORPAY_KEY_SECRET: rzpCreds.keySecret,
          RAZORPAY_WEBHOOK_SECRET: '',
          RECONCILE_CRON_SECRET: testCronSecret,
          SUPABASE_URL: url,
          SUPABASE_ANON_KEY: anonKey,
          SUPABASE_SERVICE_ROLE_KEY: serviceKey,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    // Wait up to 8s for deno serve to listen on 127.0.0.1:8000
    let ready = false;
    for (let i = 0; i < 40; i++) {
      const probe = await fetch('http://127.0.0.1:8000/', { method: 'GET' }).catch(() => null);
      if (probe) {
        ready = true;
        break;
      }
      await new Promise((res) => setTimeout(res, 200));
    }
    if (!ready) {
      throw new Error('Temporary reconcile-scheduled-payments Deno process did not listen on port 8000 in time');
    }

    // 5a. Unauthorized requests to reconcile-scheduled-payments MUST fail 401
    const noSecretRes = await fetch('http://127.0.0.1:8000/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    const wrongSecretRes = await fetch('http://127.0.0.1:8000/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Reconcile-Cron-Secret': 'forged_cron_secret_00000000000000000000000000',
      },
      body: '{}',
    });
    const jwtInsteadRes = await fetch('http://127.0.0.1:8000/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${student.jwt}`,
      },
      body: '{}',
    });
    r.check(
      noSecretRes.status === 401 && wrongSecretRes.status === 401 && jwtInsteadRes.status === 401,
      'reconcile-scheduled-payments rejects missing secret, forged secret, and student JWT with 401',
      `statuses=${noSecretRes.status}/${wrongSecretRes.status}/${jwtInsteadRes.status}`
    );

    // 5b. Authorized call with PAYMENTS_ENABLED=false & webhook secret empty succeeds cleanly
    const authSchedRes = await fetch('http://127.0.0.1:8000/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Reconcile-Cron-Secret': testCronSecret,
      },
      body: JSON.stringify({ trigger_source: 'scheduled', limit: 15, ignore_backoff: true }),
    });
    const authSchedJson = await authSchedRes.json();
    if (authSchedJson?.run_id) createdRunIds.push(authSchedJson.run_id);

    r.check(
      authSchedRes.status === 200 &&
        authSchedJson.ok === true &&
        authSchedJson.disputes_api_status === 'supported',
      'reconcile-scheduled-payments executes cleanly with PAYMENTS_ENABLED=false, empty webhook secret, and valid X-Reconcile-Cron-Secret',
      `status=${authSchedRes.status} body=${JSON.stringify(authSchedJson)}`
    );

    // 5c. Vault + pg_net invoke_scheduled_payment_reconciliation() end-to-end test
    if (!cronInfo.vault_secret_exists && !cronInfo.vault_url_exists) {
      createdTestVaultSecrets = true;
      const dispatchRaw = runLocalPsql(`
        SELECT vault.create_secret('${testCronSecret}', 'reconcile_cron_secret');
        SELECT vault.create_secret('http://host.docker.internal:8000', 'reconcile_edge_function_url');
        SELECT public.invoke_scheduled_payment_reconciliation()::text;
      `);
      const lastLine = dispatchRaw.split(/\r?\n/).pop() || '{}';
      const dispatchJson = JSON.parse(lastLine);
      r.check(
        dispatchJson.ok === true && dispatchJson.dispatched === true && Boolean(dispatchJson.request_id),
        'pg_net invoke_scheduled_payment_reconciliation() dispatches HTTPS/HTTP POST using Vault secrets',
        lastLine
      );

      if (dispatchJson.request_id) {
        let netHttpStatus = null;
        let netBody = null;
        for (let w = 0; w < 20; w++) {
          const respRaw = runLocalPsql(
            `SELECT status_code || '|' || COALESCE(content::text, '') FROM net._http_response WHERE id = ${Number(dispatchJson.request_id)};`
          );
          if (respRaw) {
            const pipeIdx = respRaw.indexOf('|');
            netHttpStatus = Number(respRaw.slice(0, pipeIdx));
            try {
              netBody = JSON.parse(respRaw.slice(pipeIdx + 1));
            } catch {
              netBody = null;
            }
            if (netBody?.run_id) createdRunIds.push(netBody.run_id);
            break;
          }
          await new Promise((res) => setTimeout(res, 250));
        }
        r.check(
          netHttpStatus === 200 && netBody?.ok === true,
          'pg_net background worker delivers Vault cron request to reconcile-scheduled-payments with HTTP 200',
          `status=${netHttpStatus} run_id=${netBody?.run_id}`
        );
      }
    }

    // -----------------------------------------------------------------------
    // 6. Real Postgres atomic reconciliation & independent entitlement preservation
    // -----------------------------------------------------------------------
    // 6a. Student independently buys Course A (10000p) -> active enrollment on orderA
    const { data: orderA, error: oAErr } = await adminClient
      .from('orders')
      .insert({
        user_id: student.id,
        program_id: progA.id,
        razorpay_order_id: `order_IndepA_${suffix}`,
        receipt: `indep_a_${suffix}`,
        currency: 'INR',
        subtotal_paise: 10000,
        discount_paise: 0,
        gst_paise: 0,
        gst_rate_percent: 0,
        amount_paise: 10000,
        razorpay_mode: 'test',
        status: 'created',
        fulfillment_status: 'pending',
        reconciliation_status: 'pending',
        item_snapshot: { item_type: 'program', item_id: progA.id, title: 'Prog A' },
      })
      .select('id')
      .single();
    if (oAErr || !orderA) throw new Error(`Order A failed: ${oAErr?.message}`);
    createdOrderIds.push(orderA.id);

    const { error: gAErr } = await adminClient.rpc('grant_enrollment', {
      p_order_id: orderA.id,
      p_razorpay_payment_id: `pay_IndepA_${suffix}`,
      p_razorpay_signature: 'a'.repeat(64),
      p_amount_paise: 10000,
      p_method: 'upi',
      p_raw_payload: { verified_via: 'reconcile', fee: 200, tax: 30 },
    });
    if (gAErr) throw new Error(`grant_enrollment A failed: ${gAErr.message}`);

    // 6b. Student later buys Bundle AB containing Prog A + Prog B (browser closes before callback)
    const { data: orderBundle, error: oBErr } = await adminClient
      .from('orders')
      .insert({
        user_id: student.id,
        bundle_id: bundle.id,
        razorpay_order_id: `order_BunAB_${suffix}`,
        receipt: `bun_ab_${suffix}`,
        currency: 'INR',
        subtotal_paise: 19900,
        discount_paise: 0,
        gst_paise: 0,
        gst_rate_percent: 0,
        amount_paise: 19900,
        razorpay_mode: 'test',
        status: 'created',
        fulfillment_status: 'pending',
        reconciliation_status: 'pending',
        item_snapshot: {
          item_type: 'bundle',
          item_id: bundle.id,
          title: 'Bundle AB',
          items: [{ program_id: progA.id }, { program_id: progB.id }],
        },
      })
      .select('id')
      .single();
    if (oBErr || !orderBundle) throw new Error(`Order Bundle failed: ${oBErr?.message}`);
    createdOrderIds.push(orderBundle.id);

    // Fulfill bundle without callback + verify repeat reconciliation idempotency
    const { error: gBErr1 } = await adminClient.rpc('grant_enrollment', {
      p_order_id: orderBundle.id,
      p_razorpay_payment_id: `pay_BunAB_${suffix}`,
      p_razorpay_signature: null,
      p_amount_paise: 19900,
      p_method: 'card',
      p_raw_payload: { verified_via: 'reconcile', fee: 400, tax: 61 },
    });
    const { error: gBErr2 } = await adminClient.rpc('grant_enrollment', {
      p_order_id: orderBundle.id,
      p_razorpay_payment_id: `pay_BunAB_${suffix}`,
      p_razorpay_signature: null,
      p_amount_paise: 19900,
      p_method: 'card',
      p_raw_payload: { verified_via: 'reconcile', fee: 400, tax: 61 },
    });
    if (gBErr1 || gBErr2) throw new Error(`grant_enrollment Bundle failed: ${gBErr1?.message || gBErr2?.message}`);

    const { data: enrolledRows } = await adminClient
      .from('enrollments')
      .select('program_id, order_id, status')
      .eq('user_id', student.id);

    const rowA = enrolledRows?.find((e) => e.program_id === progA.id);
    const rowB = enrolledRows?.find((e) => e.program_id === progB.id);
    r.check(
      enrolledRows?.length === 2 &&
        rowA?.status === 'active' &&
        rowA?.order_id === orderA.id &&
        rowB?.status === 'active' &&
        rowB?.order_id === orderBundle.id,
      'Bundle recovery fulfills Prog B idempotently without hijacking Prog A independent entitlement',
      JSON.stringify(enrolledRows)
    );

    // 6c. Partial refund keeps access open with refund_review; completing full refund revokes Prog B while preserving Prog A!
    const { data: bunPay } = await adminClient
      .from('payments')
      .select('id')
      .eq('order_id', orderBundle.id)
      .single();

    const { data: partRes } = await adminClient.rpc('apply_razorpay_refund', {
      p_order_id: orderBundle.id,
      p_payment_id: bunPay.id,
      p_razorpay_refund_id: `rfnd_Part_${suffix}`,
      p_idempotency_key: `idem_part_${suffix}`,
      p_amount_paise: 5000,
      p_refund_type: 'partial',
      p_reason: 'Partial fee adjustment',
      p_status: 'processed',
      p_initiated_by: admin.id,
      p_raw_payload: {},
      p_failure_reason: null,
    });
    const { data: bunAfterPart } = await adminClient
      .from('orders')
      .select('fulfillment_status, refund_status')
      .eq('id', orderBundle.id)
      .single();
    r.check(
      partRes?.ok === true &&
        Number(partRes?.revoked_enrollments || 0) === 0 &&
        bunAfterPart?.fulfillment_status === 'refund_review' &&
        bunAfterPart?.refund_status === 'partial',
      'Partial refund flags bundle order as refund_review without revoking active enrollments',
      JSON.stringify({ partRes, bunAfterPart })
    );

    const { data: fullRes } = await adminClient.rpc('apply_razorpay_refund', {
      p_order_id: orderBundle.id,
      p_payment_id: bunPay.id,
      p_razorpay_refund_id: `rfnd_Full_${suffix}`,
      p_idempotency_key: `idem_full_${suffix}`,
      p_amount_paise: 14900,
      p_refund_type: 'full',
      p_reason: 'Full cancellation',
      p_status: 'processed',
      p_initiated_by: admin.id,
      p_raw_payload: {},
      p_failure_reason: null,
    });
    const { data: enrolledAfterFull } = await adminClient
      .from('enrollments')
      .select('program_id, order_id, status')
      .eq('user_id', student.id);
    const finalA = enrolledAfterFull?.find((e) => e.program_id === progA.id);
    const finalB = enrolledAfterFull?.find((e) => e.program_id === progB.id);
    r.check(
      fullRes?.ok === true &&
        Number(fullRes?.revoked_enrollments) === 1 &&
        finalA?.status === 'active' &&
        finalB?.status === 'refunded',
      'Full bundle refund revokes bundle-owned Prog B while preserving independent valid Prog A entitlement',
      JSON.stringify({ fullRes, enrolledAfterFull })
    );

    // -----------------------------------------------------------------------
    // 7. Verify Admin Overview RPC & Recovered Test Mode Order Integrity
    // -----------------------------------------------------------------------
    const adminAuthClient = makeAuthClient();
    await adminAuthClient.auth.signInWithPassword({ email: adminEmail, password: pw });
    const { data: overview, error: ovErr } = await adminAuthClient.rpc('admin_reconciliation_overview');
    r.check(
      !ovErr &&
        overview?.scheduler?.cron_scheduled === true &&
        overview?.scheduler?.webhook_dependency === 'optional' &&
        Boolean(overview?.last_run?.id),
      'admin_reconciliation_overview RPC exposes live scheduler readiness, webhook-optional flag, and run telemetry cleanly',
      ovErr?.message
    );

    const { data: recoveredCheck } = await adminClient
      .from('orders')
      .select('id, status, fulfillment_status, amount_paise, razorpay_order_id')
      .eq('id', RECOVERED_ORDER_ID)
      .maybeSingle();
    r.check(
      Boolean(recoveredCheck) &&
        recoveredCheck.status === 'paid' &&
        recoveredCheck.fulfillment_status === 'fulfilled' &&
        recoveredCheck.amount_paise === 10000,
      'Recovered Test Mode CFB order bcc4ae83-6af9-4e0e-b074-ed0da14988a7 remains intact and unmodified',
      JSON.stringify(recoveredCheck)
    );

    console.log(`\n📊 Scheduled Reconciliation Integration Summary: ${r.passed} passed, ${r.failed} failed`);
    if (r.failed > 0) process.exitCode = 1;
  } finally {
    if (denoChild) {
      try {
        denoChild.kill('SIGTERM');
      } catch {
        // ignore
      }
    }

    const safeRun = async (op) => {
      try {
        await op;
      } catch {
        // ignore cleanup failure
      }
    };

    if (createdTestVaultSecrets) {
      try {
        runLocalPsql(`
          DELETE FROM vault.secrets WHERE name IN ('reconcile_cron_secret', 'reconcile_edge_function_url');
        `);
      } catch {
        // ignore
      }
    }

    await safeRun(
      adminClient
        .from('site_settings')
        .update({
          payments_enabled: origSettings.payments_enabled,
          gst_enabled: origSettings.gst_enabled,
          gst_rate_percent: origSettings.gst_rate_percent,
        })
        .eq('id', true)
    );

    if (createdUserIds.length > 0) {
      await safeRun(adminClient.from('notifications').delete().in('user_id', createdUserIds));
      await safeRun(adminClient.from('enrollments').delete().in('user_id', createdUserIds));
      await safeRun(adminClient.from('coupon_redemptions').delete().in('user_id', createdUserIds));
    }
    if (createdOrderIds.length > 0) {
      await safeRun(adminClient.from('payment_disputes').delete().in('order_id', createdOrderIds));
      await safeRun(adminClient.from('payment_refunds').delete().in('order_id', createdOrderIds));
      await safeRun(adminClient.from('payments').delete().in('order_id', createdOrderIds));
      await safeRun(adminClient.from('audit_log').delete().in('entity_id', createdOrderIds));
      await safeRun(adminClient.from('orders').delete().in('id', createdOrderIds));
    }
    if (createdRunIds.length > 0) {
      await safeRun(adminClient.from('payment_reconciliation_runs').delete().in('id', createdRunIds));
    }
    if (createdBundleIds.length > 0) {
      await safeRun(adminClient.from('bundle_items').delete().in('bundle_id', createdBundleIds));
      await safeRun(adminClient.from('bundles').delete().in('id', createdBundleIds));
    }
    if (createdProgramIds.length > 0) {
      await safeRun(adminClient.from('programs').delete().in('id', createdProgramIds));
    }
    for (const uid of createdUserIds) {
      await adminClient.auth.admin.deleteUser(uid).catch(() => {});
    }
  }
}

main().catch((err) => {
  console.error('❌ Scheduled reconciliation integration verification failed:', err?.message || err);
  process.exit(1);
});
