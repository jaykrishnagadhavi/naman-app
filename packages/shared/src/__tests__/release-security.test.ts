import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  EXPECTED_REF,
  hashRazorpayKeyId,
  scanTextForSecretLeaks,
  verifyHtaccessSecurity,
  scanBuiltDist,
  APPS,
} from '../../../../scripts/lib/release-security.mjs';

function makeJwt(payloadObj: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  const sig = Buffer.from('test-signature-segment-12345').toString('base64url');
  return `${header}.${payload}.${sig}`;
}

describe('Production Release Credential & Bundle Security Scanner', () => {
  it('permits harmless SDK prefix checks, domain field names, and legitimate publishable/anon keys', () => {
    const legitimateAnonJwt = makeJwt({
      iss: 'supabase',
      ref: EXPECTED_REF,
      role: 'anon',
      iat: 1700000000,
      exp: 2000000000,
    });

    const cleanJsBundle = `
      const isNewKey = (k) => k.startsWith("sb_publishable_") || k.startsWith("sb_secret_");
      const pubKey = "sb_publishable_TestPublicKeyAllowed12345";
      const anonJwt = "${legitimateAnonJwt}";
      const pricing = { compare_at_price_paise: 49900, require_password_change: true };
      const msg = "Only service_role on the server may bypass RLS policies.";
    `;

    expect(scanTextForSecretLeaks(cleanJsBundle, 'dist/assets/vendor-supabase.js')).toEqual([]);
  });

  it('rejects real secret credentials while never echoing raw secret values in error messages', () => {
    const fakeSupaSecret = ['sb_secret', 'MockSecretKey9876543210'].join('_');
    const fakeResendKey = ['re', '9a8b7c6d5e4f3g2h1i0jklmnop'].join('_');
    const fakeAwsKey = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
    const fakeGhToken = ['ghp', '1234567890abcdefghijklmnopqr'].join('_');
    const fakeGoogleSecret = ['GOCSPX', 'TestSecretValue12345678'].join('-');
    const fakeRazorpayLive = ['rzp_live', '1234567890abcdef'].join('_');
    const fakePemHeader = ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' ');
    const serviceRoleJwt = makeJwt({
      iss: 'supabase',
      ref: EXPECTED_REF,
      role: 'service_role',
    });
    const wrongRefJwt = makeJwt({
      iss: 'supabase',
      ref: 'otherprojectref12345',
      role: 'anon',
    });
    const demoJwt = makeJwt({
      iss: 'supabase-demo',
      role: 'anon',
    });
    const dbUri = ['postgresql://postgres:', 'SuperSecretPass99', '@db.internal:5432/postgres'].join('');
    const envLiteral = `SUPABASE_SERVICE_ROLE_KEY = "real-secret-token-value-123456"`;
    const cronSecretLiteral = `RECONCILE_CRON_SECRET = "cron-scheduler-secret-value-abcdef-123456"`;

    const cases = [
      { name: 'Supabase sb_secret_*', text: `const k="${fakeSupaSecret}"`, leak: fakeSupaSecret, cat: 'supabase_secret_key' },
      { name: 'service_role JWT', text: `const j="${serviceRoleJwt}"`, leak: serviceRoleJwt, cat: 'supabase_service_role_jwt' },
      { name: 'wrong project JWT', text: `const w="${wrongRefJwt}"`, leak: wrongRefJwt, cat: 'unexpected_supabase_ref_jwt' },
      { name: 'demo JWT', text: `const d="${demoJwt}"`, leak: demoJwt, cat: 'supabase_demo_jwt' },
      { name: 'AWS access key', text: `const a="${fakeAwsKey}"`, leak: fakeAwsKey, cat: 'aws_access_key_id' },
      { name: 'PEM private key', text: fakePemHeader, leak: fakePemHeader, cat: 'private_key_pem' },
      { name: 'Resend API key', text: `const r="${fakeResendKey}"`, leak: fakeResendKey, cat: 'resend_api_key' },
      { name: 'Razorpay live key', text: `const p="${fakeRazorpayLive}"`, leak: fakeRazorpayLive, cat: 'razorpay_live_key' },
      { name: 'GitHub PAT', text: `const g="${fakeGhToken}"`, leak: fakeGhToken, cat: 'github_token' },
      { name: 'Google OAuth secret', text: `const o="${fakeGoogleSecret}"`, leak: fakeGoogleSecret, cat: 'google_oauth_secret' },
      { name: 'DB URI password', text: `const u="${dbUri}"`, leak: 'SuperSecretPass99', cat: 'credential_uri' },
      { name: 'Secret literal assignment', text: envLiteral, leak: 'real-secret-token-value-123456', cat: 'server_secret_assignment' },
      { name: 'Cron secret assignment', text: cronSecretLiteral, leak: 'cron-scheduler-secret-value-abcdef-123456', cat: 'server_secret_assignment' },
    ];

    for (const c of cases) {
      const findings = scanTextForSecretLeaks(c.text, 'dist/assets/index.js');
      expect(findings.length, `Expected finding for ${c.name}`).toBeGreaterThan(0);
      expect(findings.some((f) => f.category === c.cat), `Expected category ${c.cat}`).toBe(true);
      expect(JSON.stringify(findings)).not.toContain(c.leak);
    }
  });

  it('enforces .htaccess HSTS, 404 ErrorDocument, dotfile denial, and no includeSubDomains', () => {
    const validHtaccess = `
      Options -Indexes -MultiViews
      ErrorDocument 404 /404.html
      <FilesMatch "(^\\.env|\\.map$)">
        Require all denied
      </FilesMatch>
      Header always set Strict-Transport-Security "max-age=31536000" env=IS_HTTPS
    `;
    expect(verifyHtaccessSecurity(validHtaccess, 'landing')).toEqual([]);

    const insecureHtaccess = `
      Header always set Strict-Transport-Security "max-age=31536000; includeSubDomains"
    `;
    const errors = verifyHtaccessSecurity(insecureHtaccess, 'landing');
    expect(errors.some((e) => e.includes('includeSubDomains'))).toBe(true);
    expect(errors.some((e) => e.includes('ErrorDocument 404'))).toBe(true);
    expect(errors.some((e) => e.includes('Options -Indexes'))).toBe(true);
  });

  it('scanBuiltDist rejects built bundles containing secrets or missing SEO/404 assets and allows clean dist', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'abraino-dist-scan-'));
    try {
      const distDir = path.join(tmpRoot, 'dist');
      fs.mkdirSync(path.join(distDir, 'assets'), { recursive: true });
      fs.mkdirSync(path.join(distDir, 'img'), { recursive: true });

      const landingApp = APPS.find((a) => a.id === 'landing')!;
      fs.writeFileSync(
        path.join(distDir, '.htaccess'),
        'Options -Indexes\nErrorDocument 404 /404.html\n<FilesMatch "^\\.env">\nRequire all denied\n</FilesMatch>\nHeader always set Strict-Transport-Security "max-age=31536000"\n'
      );
      fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><body>OK</body></html>');
      fs.writeFileSync(path.join(distDir, '404.html'), '<!doctype html><html><body>404</body></html>');
      fs.writeFileSync(
        path.join(distDir, 'version.json'),
        JSON.stringify({
          app: 'landing',
          featureFlags: { emailAuthEnabled: true, paymentsEnabled: false, videoCoursesEnabled: false },
        })
      );
      fs.writeFileSync(path.join(distDir, 'robots.txt'), 'Sitemap: https://abrainoconscious.com/sitemap.xml\n');
      fs.writeFileSync(path.join(distDir, 'sitemap.xml'), '<urlset><url><loc>https://abrainoconscious.com/</loc></url></urlset>');
      fs.writeFileSync(path.join(distDir, 'site.webmanifest'), '{}');
      fs.writeFileSync(path.join(distDir, 'favicon.ico'), 'ico');
      fs.writeFileSync(path.join(distDir, 'img', 'hero.webp'), 'img');
      fs.writeFileSync(path.join(distDir, 'assets', 'index.css'), 'body{}');
      fs.writeFileSync(
        path.join(distDir, 'assets', 'vendor-supabase.js'),
        'function check(r){return r.startsWith("sb_publishable_")||r.startsWith("sb_secret_")}'
      );

      expect(scanBuiltDist(landingApp, distDir).length).toBeGreaterThan(0);

      const razorpayLiveKey = ['rzp_live', '1234567890abcdef'].join('_');
      const razorpayTestKey = ['rzp_test', '1234567890abcdef'].join('_');
      expect(
        scanTextForSecretLeaks(`const tk="${razorpayTestKey}"`, 'dist/assets/index.js').some(
          (f) => f.category === 'razorpay_test_key'
        )
      ).toBe(true);
      expect(
        scanTextForSecretLeaks(`const lk="${razorpayLiveKey}"`, 'dist/assets/index.js', {
          allowLiveRazorpayKeyId: true,
        })
      ).toEqual([]);

      fs.writeFileSync(
        path.join(distDir, 'assets', 'leaked.js'),
        `const leaked="${['sb_secret', 'ActualSecretTokenValue99999'].join('_')}";`
      );
      expect(() => scanBuiltDist(landingApp, distDir)).toThrow(/supabase_secret_key/);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('allows configured public rzp_live_* exclusively in payments-enabled web JS bundles and rejects unexpected or non-web live keys', () => {
    const configuredLiveKey = ['rzp_live', 'ConfiguredPublic123'].join('_');
    const rogueLiveKey = ['rzp_live', 'RoguePublicKey9999'].join('_');
    const testKey = ['rzp_test', 'TestModeLeak123456'].join('_');
    const expectedSha = hashRazorpayKeyId(configuredLiveKey);

    expect(
      scanTextForSecretLeaks(`const k="${configuredLiveKey}";`, 'dist/assets/index.js', {
        allowLiveRazorpayKeyId: true,
        expectedRazorpayKeyIdSha256: expectedSha,
      })
    ).toEqual([]);

    const mismatchFindings = scanTextForSecretLeaks(`const k="${rogueLiveKey}";`, 'dist/assets/index.js', {
      allowLiveRazorpayKeyId: true,
      expectedRazorpayKeyIdSha256: expectedSha,
    });
    expect(mismatchFindings.some((f) => f.category === 'unexpected_razorpay_live_key')).toBe(true);
    expect(JSON.stringify(mismatchFindings)).not.toContain(rogueLiveKey);

    const dualKeyFindings = scanTextForSecretLeaks(
      `const k="${configuredLiveKey}"; const rogue="${rogueLiveKey}";`,
      'dist/assets/index.js',
      {
        allowLiveRazorpayKeyId: true,
        expectedRazorpayKeyId: configuredLiveKey,
      }
    );
    expect(dualKeyFindings.some((f) => f.category === 'unexpected_razorpay_live_key')).toBe(true);

    const testKeyWithLiveAllowed = scanTextForSecretLeaks(
      `const k="${configuredLiveKey}"; const t="${testKey}";`,
      'dist/assets/index.js',
      {
        allowLiveRazorpayKeyId: true,
        expectedRazorpayKeyId: configuredLiveKey,
      }
    );
    expect(testKeyWithLiveAllowed.some((f) => f.category === 'razorpay_test_key')).toBe(true);

    expect(() =>
      scanTextForSecretLeaks('const ok=1;', 'dist/assets/index.js', {
        allowLiveRazorpayKeyId: true,
        expectedRazorpayKeyId: testKey,
      })
    ).toThrow(/expectedRazorpayKeyId/);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'abraino-dist-rzp-'));
    try {
      const buildFixtureDist = (
        appId: 'web' | 'admin' | 'landing',
        paymentsEnabled: boolean,
        jsContent: string,
        extraHtml = '<!doctype html><html><body>OK</body></html>'
      ) => {
        const distDir = path.join(tmpRoot, `${appId}-${paymentsEnabled}-${Math.random().toString(36).slice(2, 7)}`);
        fs.mkdirSync(path.join(distDir, 'assets'), { recursive: true });
        fs.mkdirSync(path.join(distDir, 'img'), { recursive: true });
        const htaccess =
          appId === 'web'
            ? 'Options -Indexes\nErrorDocument 404 /404.html\n<FilesMatch "^\\.env">\nRequire all denied\n</FilesMatch>\nHeader always set Strict-Transport-Security "max-age=31536000"\n# https://checkout.razorpay.com https://api.razorpay.com\n'
            : 'Options -Indexes\nErrorDocument 404 /404.html\n<FilesMatch "^\\.env">\nRequire all denied\n</FilesMatch>\nHeader always set Strict-Transport-Security "max-age=31536000"\n';
        fs.writeFileSync(path.join(distDir, '.htaccess'), htaccess);
        fs.writeFileSync(path.join(distDir, 'index.html'), extraHtml);
        fs.writeFileSync(path.join(distDir, '404.html'), '<!doctype html><html><body>404</body></html>');
        fs.writeFileSync(
          path.join(distDir, 'version.json'),
          JSON.stringify({
            app: appId,
            featureFlags: { emailAuthEnabled: true, paymentsEnabled, videoCoursesEnabled: false },
          })
        );
        fs.writeFileSync(
          path.join(distDir, 'robots.txt'),
          appId === 'landing' ? 'Sitemap: https://abrainoconscious.com/sitemap.xml\n' : 'User-agent: *\nDisallow: /\n'
        );
        if (appId === 'landing') {
          fs.writeFileSync(path.join(distDir, 'sitemap.xml'), '<urlset><url><loc>https://abrainoconscious.com/</loc></url></urlset>');
        }
        fs.writeFileSync(path.join(distDir, 'site.webmanifest'), '{}');
        fs.writeFileSync(path.join(distDir, 'favicon.ico'), 'ico');
        fs.writeFileSync(path.join(distDir, 'img', 'hero.webp'), 'img');
        fs.writeFileSync(path.join(distDir, 'assets', 'index.css'), 'body{}');
        fs.writeFileSync(path.join(distDir, 'assets', 'index.js'), jsContent);
        return distDir;
      };

      const webApp = APPS.find((a) => a.id === 'web')!;
      const adminApp = APPS.find((a) => a.id === 'admin')!;
      const landingApp = APPS.find((a) => a.id === 'landing')!;

      // Student web with payments enabled allows matching live Key ID in JS
      const validWebDist = buildFixtureDist('web', true, `const rzpKey="${configuredLiveKey}";`);
      expect(scanBuiltDist(webApp, validWebDist, { expectedRazorpayKeyIdSha256: expectedSha }).length).toBeGreaterThan(0);

      // Student web with payments enabled rejects wrong live Key ID in JS
      const wrongKeyWebDist = buildFixtureDist('web', true, `const rzpKey="${rogueLiveKey}";`);
      expect(() =>
        scanBuiltDist(webApp, wrongKeyWebDist, { expectedRazorpayKeyIdSha256: expectedSha })
      ).toThrow(/unexpected_razorpay_live_key/);

      // Student web with payments enabled rejects live Key ID leaked into HTML
      const htmlKeyWebDist = buildFixtureDist(
        'web',
        true,
        `const rzpKey="${configuredLiveKey}";`,
        `<!doctype html><html><body>${configuredLiveKey}</body></html>`
      );
      expect(() =>
        scanBuiltDist(webApp, htmlKeyWebDist, { expectedRazorpayKeyIdSha256: expectedSha })
      ).toThrow(/razorpay_live_key/);

      // Student web with payments disabled rejects live Key ID in JS
      const disabledWebDist = buildFixtureDist('web', false, `const rzpKey="${configuredLiveKey}";`);
      expect(() => scanBuiltDist(webApp, disabledWebDist)).toThrow(/razorpay_live_key/);

      // Admin and Landing reject live Key ID even when paymentsEnabled=true
      const adminWithLive = buildFixtureDist('admin', true, `const rzpKey="${configuredLiveKey}";`);
      expect(() => scanBuiltDist(adminApp, adminWithLive)).toThrow(/razorpay_live_key/);

      const landingWithLive = buildFixtureDist('landing', true, `const rzpKey="${configuredLiveKey}";`);
      expect(() => scanBuiltDist(landingApp, landingWithLive)).toThrow(/razorpay_live_key/);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
