#!/usr/bin/env node
/**
 * scripts/verify-payment-amounts.mjs
 *
 * Live local Edge Function + database integer-paise amount integration verification.
 * Runs exclusively against local Supabase (http://127.0.0.1:54321) and Razorpay Test Mode.
 * Never logs or prints secrets, API keys, or JWTs.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
    throw new Error(`Refusing non-local Supabase target: ${parsed.hostname}`);
  }
  if (!anonKey || !serviceKey) {
    throw new Error('Missing local Supabase credentials from supabase status');
  }
  return { url, anonKey, serviceKey };
}

function loadPrivateRazorpayTestCredentials() {
  const envPath = path.join(os.homedir(), 'razorpay-test.env');
  if (!fs.existsSync(envPath)) return null;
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
    return null;
  }
  return { keyId: map.RAZORPAY_KEY_ID, keySecret: map.RAZORPAY_KEY_SECRET };
}

async function callEdgeFunction(url, anonKey, fnName, { origin, token, body, headers = {} }) {
  const reqHeaders = {
    Origin: origin,
    'Content-Type': 'application/json',
    apikey: anonKey,
    ...headers,
  };
  if (token) {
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
  const rzpCreds = loadPrivateRazorpayTestCredentials();
  const r = new Runner();

  const adminClient = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const makeAuthClient = () =>
    createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

  const optRes = await fetch(`${url}/functions/v1/create-order`, { method: 'OPTIONS' }).catch(() => null);
  if (!optRes) {
    throw new Error('Local Edge Functions runtime not reachable at http://127.0.0.1:54321/functions/v1');
  }

  const { data: origSettings, error: settingsErr } = await adminClient
    .from('site_settings')
    .select('gst_enabled, gst_rate_percent, payments_enabled')
    .eq('id', true)
    .single();
  if (settingsErr || !origSettings) {
    throw new Error(`Could not load site_settings: ${settingsErr?.message}`);
  }

  const suffix = Date.now().toString(36);
  const createdProgramIds = [];
  const createdCouponIds = [];
  const createdOrderIds = [];
  const createdUserIds = [];

  try {
    console.log('\n💰 Live Local Razorpay Amount & Reconciliation Integration Verification\n');

    // Create isolated test student (guaranteed verified & clean)
    const testEmail = `verify.amt.${suffix}@example.com`;
    const testPassword = `AmtVerify!${suffix}9A`;
    const { data: createdUser, error: userErr } = await adminClient.auth.admin.createUser({
      email: testEmail,
      password: testPassword,
      email_confirm: true,
      user_metadata: { full_name: 'Amount Verification Student' },
    });
    if (userErr || !createdUser.user) {
      throw new Error(`Failed creating test student: ${userErr?.message}`);
    }
    const studentId = createdUser.user.id;
    createdUserIds.push(studentId);

    const { error: profErr } = await adminClient.from('profiles').upsert({
      id: studentId,
      email: testEmail,
      full_name: 'Amount Verification Student',
      role: 'student',
      is_blocked: false,
    });
    if (profErr) throw new Error(`Failed preparing student profile: ${profErr.message}`);

    const studentClient = makeAuthClient();
    const { data: loginData, error: loginErr } = await studentClient.auth.signInWithPassword({
      email: testEmail,
      password: testPassword,
    });
    if (loginErr || !loginData.session) {
      throw new Error(`Failed signing in test student: ${loginErr?.message}`);
    }
    const studentJwt = loginData.session.access_token;
    const originStudent = 'http://127.0.0.1:5173';

    // Create 2 synthetic published programs: exact ₹100 (10000) and odd-paise ₹99.99 (9999)
    const { data: prog100, error: p1Err } = await adminClient
      .from('programs')
      .insert({
        slug: `verify-amt-100-${suffix}`,
        type: 'course',
        category: 'mental',
        title: `Verify Amount Course 100 ${suffix}`,
        short_description: 'Test ₹100 course',
        description: 'Synthetic test course for live amount verification',
        status: 'published',
        price_paise: 10000,
        thumbnail_url: 'https://cdn.example.com/test-thumb.webp',
        poster_image_url: 'https://cdn.example.com/test-poster.webp',
      })
      .select('id, price_paise')
      .single();
    if (p1Err || !prog100) throw new Error(`Program 100 insert failed: ${p1Err?.message}`);
    createdProgramIds.push(prog100.id);

    const { data: progOdd, error: p2Err } = await adminClient
      .from('programs')
      .insert({
        slug: `verify-amt-9999-${suffix}`,
        type: 'course',
        category: 'mental',
        title: `Verify Amount Course 9999 ${suffix}`,
        short_description: 'Test ₹99.99 course',
        description: 'Synthetic test course for coupon & GST rounding verification',
        status: 'published',
        price_paise: 9999,
        thumbnail_url: 'https://cdn.example.com/test-thumb.webp',
        poster_image_url: 'https://cdn.example.com/test-poster.webp',
      })
      .select('id, price_paise')
      .single();
    if (p2Err || !progOdd) throw new Error(`Program 9999 insert failed: ${p2Err?.message}`);
    createdProgramIds.push(progOdd.id);

    // Create synthetic coupons: 15% percent, 2555 paise fixed, and 100% free
    const { data: coupons, error: cErr } = await adminClient
      .from('coupons')
      .insert([
        {
          code: `PCT15_${suffix.toUpperCase()}`,
          discount_type: 'percent',
          value: 15,
          max_uses: 10,
          per_user_limit: 5,
          is_active: true,
        },
        {
          code: `FIX2555_${suffix.toUpperCase()}`,
          discount_type: 'flat',
          value: 2555,
          max_uses: 10,
          per_user_limit: 5,
          is_active: true,
        },
        {
          code: `FREE100_${suffix.toUpperCase()}`,
          discount_type: 'percent',
          value: 100,
          max_uses: 10,
          per_user_limit: 1,
          is_active: true,
        },
      ])
      .select('id, code');
    if (cErr || !coupons) throw new Error(`Coupons insert failed: ${cErr?.message}`);
    coupons.forEach((c) => createdCouponIds.push(c.id));

    // -----------------------------------------------------------------------
    // 1. ₹100 course with GST disabled (inclusive) and no coupon
    // -----------------------------------------------------------------------
    await adminClient
      .from('site_settings')
      .update({ payments_enabled: true, gst_enabled: false, gst_rate_percent: 18 })
      .eq('id', true);

    const ord100Res = await callEdgeFunction(url, anonKey, 'create-order', {
      origin: originStudent,
      token: studentJwt,
      body: {
        item_type: 'program',
        item_id: prog100.id,
        idempotency_key: `amt_100_${suffix}`,
      },
    });
    if (ord100Res.json?.order_id) createdOrderIds.push(ord100Res.json.order_id);

    r.check(
      ord100Res.status === 200 &&
        ord100Res.json?.ok === true &&
        ord100Res.json?.subtotal_paise === 10000 &&
        ord100Res.json?.discount_paise === 0 &&
        ord100Res.json?.gst_paise === 0 &&
        ord100Res.json?.amount_paise === 10000 &&
        ord100Res.json?.currency === 'INR',
      '₹100 course (GST disabled, no coupon) -> create-order computes 10000 paise',
      `status=${ord100Res.status} body=${JSON.stringify(ord100Res.json)}`
    );

    if (rzpCreds && ord100Res.json?.razorpay_order_id) {
      const rzpAuth = `Basic ${Buffer.from(`${rzpCreds.keyId}:${rzpCreds.keySecret}`).toString('base64')}`;
      const rzpOrderResp = await fetch(
        `https://api.razorpay.com/v1/orders/${ord100Res.json.razorpay_order_id}`,
        { headers: { Authorization: rzpAuth } }
      );
      const rzpOrder = await rzpOrderResp.json();
      r.check(
        rzpOrderResp.ok && rzpOrder.amount === 10000 && rzpOrder.currency === 'INR',
        'Razorpay Orders API confirms exact order amount = 10000 paise (INR)',
        `status=${rzpOrderResp.status} rzpAmount=${rzpOrder?.amount}`
      );
    }

    // -----------------------------------------------------------------------
    // 2. GST-inclusive (false) vs GST-exclusive (true) on 9999 paise
    // -----------------------------------------------------------------------
    const gstOffRes = await callEdgeFunction(url, anonKey, 'create-order', {
      origin: originStudent,
      token: studentJwt,
      body: {
        item_type: 'program',
        item_id: progOdd.id,
        idempotency_key: `amt_odd_no_gst_${suffix}`,
      },
    });
    if (gstOffRes.json?.order_id) createdOrderIds.push(gstOffRes.json.order_id);
    r.check(
      gstOffRes.status === 200 && gstOffRes.json?.gst_paise === 0 && gstOffRes.json?.amount_paise === 9999,
      'GST-inclusive (gst_enabled=false): ₹99.99 adds 0 GST -> 9999 paise',
      `gst=${gstOffRes.json?.gst_paise} amt=${gstOffRes.json?.amount_paise}`
    );

    await adminClient
      .from('site_settings')
      .update({ gst_enabled: true, gst_rate_percent: 18 })
      .eq('id', true);

    const gstOnRes = await callEdgeFunction(url, anonKey, 'create-order', {
      origin: originStudent,
      token: studentJwt,
      body: {
        item_type: 'program',
        item_id: progOdd.id,
        idempotency_key: `amt_odd_with_gst_${suffix}`,
      },
    });
    if (gstOnRes.json?.order_id) createdOrderIds.push(gstOnRes.json.order_id);
    // ROUND(9999 * 18 / 100) = 1800 -> 9999 + 1800 = 11799
    r.check(
      gstOnRes.status === 200 &&
        gstOnRes.json?.gst_paise === 1800 &&
        gstOnRes.json?.gst_rate_percent === 18 &&
        gstOnRes.json?.amount_paise === 11799,
      'GST-exclusive (gst_enabled=true, 18%): ₹99.99 -> gst=1800, total=11799 paise',
      `gst=${gstOnRes.json?.gst_paise} amt=${gstOnRes.json?.amount_paise}`
    );

    // -----------------------------------------------------------------------
    // 3. Percentage coupon + integer-paise rounding + GST-exclusive (18%)
    // -----------------------------------------------------------------------
    // 15% of 9999 = ROUND(1499.85) = 1500; taxable = 8499; GST 18% of 8499 = ROUND(1529.82) = 1530; payable = 10029
    const pctRes = await callEdgeFunction(url, anonKey, 'create-order', {
      origin: originStudent,
      token: studentJwt,
      body: {
        item_type: 'program',
        item_id: progOdd.id,
        coupon_code: `PCT15_${suffix.toUpperCase()}`,
        idempotency_key: `amt_pct_${suffix}`,
      },
    });
    if (pctRes.json?.order_id) createdOrderIds.push(pctRes.json.order_id);
    r.check(
      pctRes.status === 200 &&
        pctRes.json?.subtotal_paise === 9999 &&
        pctRes.json?.discount_paise === 1500 &&
        pctRes.json?.gst_paise === 1530 &&
        pctRes.json?.amount_paise === 10029,
      '15% coupon on ₹99.99 + 18% GST rounds deterministically: discount=1500, gst=1530, total=10029 paise',
      `body=${JSON.stringify(pctRes.json)}`
    );

    // -----------------------------------------------------------------------
    // 4. Fixed-value coupon + GST-exclusive (18%)
    // -----------------------------------------------------------------------
    // Fixed 2555 off 9999 = 7444; GST 18% of 7444 = ROUND(1339.92) = 1340; payable = 8784
    const fixRes = await callEdgeFunction(url, anonKey, 'create-order', {
      origin: originStudent,
      token: studentJwt,
      body: {
        item_type: 'program',
        item_id: progOdd.id,
        coupon_code: `FIX2555_${suffix.toUpperCase()}`,
        idempotency_key: `amt_fix_${suffix}`,
      },
    });
    if (fixRes.json?.order_id) createdOrderIds.push(fixRes.json.order_id);
    r.check(
      fixRes.status === 200 &&
        fixRes.json?.subtotal_paise === 9999 &&
        fixRes.json?.discount_paise === 2555 &&
        fixRes.json?.gst_paise === 1340 &&
        fixRes.json?.amount_paise === 8784,
      'Fixed ₹25.55 (2555p) coupon on ₹99.99 + 18% GST: discount=2555, gst=1340, total=8784 paise',
      `body=${JSON.stringify(fixRes.json)}`
    );

    // -----------------------------------------------------------------------
    // 5. Price edit AFTER order creation does NOT alter existing order snapshot/total
    // -----------------------------------------------------------------------
    const { data: ord100RowBefore } = await adminClient
      .from('orders')
      .select('amount_paise, item_snapshot')
      .eq('id', ord100Res.json.order_id)
      .single();

    await adminClient.from('programs').update({ price_paise: 499900 }).eq('id', prog100.id);

    const { data: ord100RowAfter } = await adminClient
      .from('orders')
      .select('amount_paise, item_snapshot')
      .eq('id', ord100Res.json.order_id)
      .single();

    const newPriceOrder = await callEdgeFunction(url, anonKey, 'create-order', {
      origin: originStudent,
      token: studentJwt,
      body: {
        item_type: 'program',
        item_id: prog100.id,
        idempotency_key: `amt_after_price_change_${suffix}`,
      },
    });
    if (newPriceOrder.json?.order_id) createdOrderIds.push(newPriceOrder.json.order_id);

    r.check(
      ord100RowBefore?.amount_paise === 10000 &&
        ord100RowAfter?.amount_paise === 10000 &&
        ord100RowAfter?.item_snapshot?.payable_paise === 10000 &&
        newPriceOrder.json?.order_id !== ord100Res.json?.order_id &&
        newPriceOrder.json?.subtotal_paise === 499900,
      'Program price edit preserves existing order snapshot (10000p) while new checkout uses updated price cleanly',
      `oldAmt=${ord100RowAfter?.amount_paise} snap=${ord100RowAfter?.item_snapshot?.payable_paise} newSubtotal=${newPriceOrder.json?.subtotal_paise}`
    );

    // -----------------------------------------------------------------------
    // 6. Invalid signature & mismatched gateway payment rejection on live verify-payment
    // -----------------------------------------------------------------------
    const badSigVerify = await callEdgeFunction(url, anonKey, 'verify-payment', {
      origin: originStudent,
      token: studentJwt,
      body: {
        order_id: ord100Res.json.order_id,
        razorpay_order_id: ord100Res.json.razorpay_order_id,
        razorpay_payment_id: 'pay_UBxrw6JBIHIzMN',
        razorpay_signature: '0'.repeat(64),
      },
    });
    r.check(
      badSigVerify.status === 400 && badSigVerify.json?.error === 'INVALID_SIGNATURE',
      'Live verify-payment rejects forged signature cleanly (400 INVALID_SIGNATURE)',
      `status=${badSigVerify.status} error=${badSigVerify.json?.error}`
    );

    if (rzpCreds && gstOnRes.json?.order_id && gstOnRes.json?.razorpay_order_id) {
      // Valid HMAC computed for mismatch test: captured payment pay_UBxrw6JBIHIzMN belongs to another order_id
      const sigForMismatch = crypto
        .createHmac('sha256', rzpCreds.keySecret)
        .update(`${gstOnRes.json.razorpay_order_id}|pay_UBxrw6JBIHIzMN`)
        .digest('hex');

      const mismatchVerify = await callEdgeFunction(url, anonKey, 'verify-payment', {
        origin: originStudent,
        token: studentJwt,
        body: {
          order_id: gstOnRes.json.order_id,
          razorpay_order_id: gstOnRes.json.razorpay_order_id,
          razorpay_payment_id: 'pay_UBxrw6JBIHIzMN',
          razorpay_signature: sigForMismatch,
        },
      });
      r.check(
        mismatchVerify.status === 400 && mismatchVerify.json?.error === 'ORDER_MISMATCH',
        'Live verify-payment rejects captured payment bound to a different Razorpay order (400 ORDER_MISMATCH)',
        `status=${mismatchVerify.status} error=${mismatchVerify.json?.error}`
      );
    }

    // -----------------------------------------------------------------------
    // 7. 100%-discounted zero-value order fulfills atomically & blocks double claim
    // -----------------------------------------------------------------------
    const freeRes = await callEdgeFunction(url, anonKey, 'create-order', {
      origin: originStudent,
      token: studentJwt,
      body: {
        item_type: 'program',
        item_id: progOdd.id,
        coupon_code: `FREE100_${suffix.toUpperCase()}`,
        idempotency_key: `amt_free_${suffix}`,
      },
    });
    if (freeRes.json?.order_id) createdOrderIds.push(freeRes.json.order_id);

    const repeatFreeRes = await callEdgeFunction(url, anonKey, 'create-order', {
      origin: originStudent,
      token: studentJwt,
      body: {
        item_type: 'program',
        item_id: progOdd.id,
        coupon_code: `FREE100_${suffix.toUpperCase()}`,
        idempotency_key: `amt_free_retry_${suffix}`,
      },
    });
    r.check(
      freeRes.status === 200 &&
        freeRes.json?.free_via_coupon === true &&
        freeRes.json?.enrolled === true &&
        freeRes.json?.amount_paise === 0 &&
        repeatFreeRes.status === 409 &&
        repeatFreeRes.json?.error === 'ALREADY_ENROLLED',
      '100% coupon zero-value order fulfills atomically (amount_paise=0) & prevents duplicate checkout',
      `freeStatus=${freeRes.status} amt=${freeRes.json?.amount_paise} repeatStatus=${repeatFreeRes.status}`
    );

    // -----------------------------------------------------------------------
    // 8. Recovered CFB ₹100 order idempotency (reconcile-orders + verify-payment)
    // -----------------------------------------------------------------------
    const { data: cfbOrder } = await adminClient
      .from('orders')
      .select('id, razorpay_order_id, amount_paise, status, fulfillment_status')
      .eq('razorpay_order_id', 'order_UBxrmssZFlKDCi')
      .maybeSingle();

    if (cfbOrder) {
      const arjunClient = makeAuthClient();
      const { data: arjunAuth } = await arjunClient.auth.signInWithPassword({
        email: 'arjun.enrolled@example.com',
        password: 'Password123!',
      });
      const arjunJwt = arjunAuth?.session?.access_token;

      if (arjunJwt) {
        const recDup = await callEdgeFunction(url, anonKey, 'reconcile-orders', {
          origin: originStudent,
          token: arjunJwt,
          body: { order_id: cfbOrder.id },
        });
        r.check(
          recDup.status === 200 &&
            recDup.json?.ok === true &&
            recDup.json?.results?.[0]?.outcome === 'already_paid' &&
            cfbOrder.amount_paise === 10000 &&
            cfbOrder.status === 'paid',
          'Recovered CFB ₹100 order (10000 order / 10236 captured) stays idempotent under reconcile-orders',
          `status=${recDup.status} outcome=${recDup.json?.results?.[0]?.outcome}`
        );

        if (rzpCreds) {
          const validSig = crypto
            .createHmac('sha256', rzpCreds.keySecret)
            .update('order_UBxrmssZFlKDCi|pay_UBxrw6JBIHIzMN')
            .digest('hex');
          const dupCallback = await callEdgeFunction(url, anonKey, 'verify-payment', {
            origin: originStudent,
            token: arjunJwt,
            body: {
              order_id: cfbOrder.id,
              razorpay_order_id: 'order_UBxrmssZFlKDCi',
              razorpay_payment_id: 'pay_UBxrw6JBIHIzMN',
              razorpay_signature: validSig,
            },
          });
          r.check(
            dupCallback.status === 200 &&
              dupCallback.json?.ok === true &&
              dupCallback.json?.verified === true &&
              dupCallback.json?.already_fulfilled === true &&
              dupCallback.json?.order_amount_paise === 10000,
            'Duplicate verify-payment callback on recovered CFB order returns idempotent 200 already_fulfilled',
            `status=${dupCallback.status} body=${JSON.stringify(dupCallback.json)}`
          );
        }
      }
    }

    console.log(`\n📊 Payment Amount Integration Summary: ${r.passed} passed, ${r.failed} failed`);
    if (r.failed > 0) process.exit(1);
  } finally {
    const safeRun = async (op) => {
      try {
        await op;
      } catch {
        // ignore cleanup failure
      }
    };

    await safeRun(
      adminClient
        .from('site_settings')
        .update({
          gst_enabled: origSettings.gst_enabled,
          gst_rate_percent: origSettings.gst_rate_percent,
          payments_enabled: origSettings.payments_enabled,
        })
        .eq('id', true)
    );

    if (createdUserIds.length > 0) {
      await safeRun(adminClient.from('notifications').delete().in('user_id', createdUserIds));
      await safeRun(adminClient.from('enrollments').delete().in('user_id', createdUserIds));
      await safeRun(adminClient.from('coupon_redemptions').delete().in('user_id', createdUserIds));
    }
    if (createdOrderIds.length > 0) {
      await safeRun(adminClient.from('audit_log').delete().in('entity_id', createdOrderIds));
      await safeRun(adminClient.from('orders').delete().in('id', createdOrderIds));
    }
    if (createdCouponIds.length > 0) {
      await safeRun(adminClient.from('coupons').delete().in('id', createdCouponIds));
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
  console.error('❌ Payment amount integration verification failed:', err?.message || err);
  process.exit(1);
});
