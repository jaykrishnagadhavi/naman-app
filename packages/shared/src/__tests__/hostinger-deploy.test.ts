import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '../../../..');

const HOSTINGER_DEPLOY_SH = path.join(REPO_ROOT, 'scripts/ci/hostinger-deploy.sh');
const LOCAL_INFRA_SH = path.join(REPO_ROOT, 'scripts/ci/local-infra.sh');
const TEST_HOSTINGER_DEPLOY_SH = path.join(REPO_ROOT, 'scripts/ci/test-hostinger-deploy.sh');
const DEPLOY_WORKFLOW_YML = path.join(REPO_ROOT, '.github/workflows/deploy-hostinger.yml');
const CI_WORKFLOW_YML = path.join(REPO_ROOT, '.github/workflows/ci.yml');

const DISALLOWED_DEV_FD_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'input process substitution <(...)', regex: /<\(/ },
  { label: 'output process substitution >(...)', regex: />\(/ },
  { label: 'explicit /dev/fd path', regex: /\/dev\/fd/ },
  { label: 'bash mapfile builtin', regex: /\bmapfile\b/ },
  { label: 'bash readarray builtin', regex: /\breadarray\b/ },
  { label: 'bash herestring <<<', regex: /<<</ },
];

function extractHeredoc(source: string, marker: string): string {
  const escaped = marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`<<'${escaped}'\\r?\\n([\\s\\S]*?)\\r?\\n${escaped}(?:\\r?\\n|$)`);
  const match = source.match(pattern);
  if (!match || !match[1]) {
    throw new Error(`Could not extract heredoc "${marker}"`);
  }
  return match[1];
}

describe('Hostinger CI/CD deployment scripts and backup pruning', () => {
  const hostingerScript = fs.readFileSync(HOSTINGER_DEPLOY_SH, 'utf8');
  const localInfraScript = fs.readFileSync(LOCAL_INFRA_SH, 'utf8');
  const pruneRegressionScript = fs.readFileSync(TEST_HOSTINGER_DEPLOY_SH, 'utf8');
  const deployWorkflow = fs.readFileSync(DEPLOY_WORKFLOW_YML, 'utf8');
  const ciWorkflow = fs.readFileSync(CI_WORKFLOW_YML, 'utf8');

  it('contains zero /dev/fd, process substitution, mapfile, or herestring constructs in shell scripts', () => {
    const remoteMarkers = [
      'REMOTE_PREFLIGHT',
      'REMOTE_BACKUP',
      'REMOTE_CUTOVER',
      'REMOTE_PRUNE',
      'REMOTE_VERIFY_SEO',
      'REMOTE_ROLLBACK',
    ];

    for (const marker of remoteMarkers) {
      const body = extractHeredoc(hostingerScript, marker);
      for (const rule of DISALLOWED_DEV_FD_PATTERNS) {
        expect(body, `${marker} must not contain ${rule.label}`).not.toMatch(rule.regex);
      }
    }

    for (const [name, content] of [
      ['scripts/ci/hostinger-deploy.sh', hostingerScript],
      ['scripts/ci/local-infra.sh', localInfraScript],
    ] as const) {
      for (const rule of DISALLOWED_DEV_FD_PATTERNS) {
        expect(content, `${name} must not contain ${rule.label}`).not.toMatch(rule.regex);
      }
    }
  });

  it('implements POSIX-safe REMOTE_PRUNE with canonical path checks, symlink safety, and 5-backup retention', () => {
    expect(hostingerScript).toContain('ssh "${SSH_OPTS[@]}" "$SSH_DEST" sh -s --');
    expect(hostingerScript).toContain('prune_old_backups "$BACKUP_DIR_ARG"');
    expect(hostingerScript).toMatch(/BACKUP_RETENTION_COUNT=['"]?5['"]?/);

    const remotePrune = extractHeredoc(hostingerScript, 'REMOTE_PRUNE');
    expect(remotePrune).toContain('set -eu');
    expect(remotePrune).toContain('landing|student|admin');
    expect(remotePrune).toContain('pwd -P');
    expect(remotePrune).toContain('[ -L "$BACKUP_PARENT" ] || [ -L "$BACKUP_BASE" ]');
    expect(remotePrune).toContain('if [ -L "$candidate" ]; then');
    expect(remotePrune).toContain('*/domains/*|*/domains');
    expect(remotePrune).toContain('PROTECTED_REAL');
    expect(remotePrune).toContain('LC_ALL=C sort -t\'|\' -k1,1nr -k2,2r');
    expect(remotePrune).toContain('if [ "$kept" -lt "$KEEP" ]; then');

    const remoteVerifySeo = extractHeredoc(hostingerScript, 'REMOTE_VERIFY_SEO');
    expect(remoteVerifySeo).toContain('set -eu');
    expect(remoteVerifySeo).toContain('ACTUAL_ROBOTS_SHA="$(hash_file "$TARGET_REAL/robots.txt")"');
    expect(remoteVerifySeo).toContain('ORIGIN_ROBOTS_SHA256=');
    expect(hostingerScript).toContain('verify-seo)');
  });

  it('treats backup pruning failures after verified live deploy as explicit warnings while keeping deploy/smoke/rollback fatal', () => {
    expect(deployWorkflow).toContain('id: live_deploy');
    expect(deployWorkflow).toContain('id: smoke');
    expect(deployWorkflow).toContain('id: prune_backups');
    expect(deployWorkflow).not.toMatch(/id:\s*live_deploy[\s\S]{0,200}continue-on-error:\s*true/);
    expect(deployWorkflow).not.toMatch(/id:\s*smoke[\s\S]{0,200}continue-on-error:\s*true/);
    expect(deployWorkflow).toContain('--backup-dir "${{ steps.live_deploy.outputs.backup_dir }}"');
    expect(deployWorkflow).toContain('verify-seo');
    expect(deployWorkflow).toContain('--hosting-mode "$SMOKE_HOSTING_MODE"');
    expect(deployWorkflow).toContain('--origin-robots-sha256 "$ORIGIN_ROBOTS_SHA256"');
    expect(deployWorkflow).toContain('Staging SEO Override Active');
    expect(deployWorkflow).toContain('::warning title=Backup Pruning Failed::');
    expect(deployWorkflow).toContain('prune_status=warning');
    expect(deployWorkflow).toContain('Hostinger Live Deployment Succeeded with Backup Maintenance Warning');
    expect(deployWorkflow).toContain('bash scripts/ci/test-hostinger-deploy.sh');
    expect(ciWorkflow).toContain('bash scripts/ci/test-hostinger-deploy.sh');
    expect(pruneRegressionScript).toContain('run_case_suite_with_shell sh');
  });

  it('targets abrainoconscious.com with strict production SEO mode for landing while preserving student/admin targets and forbidden domain guard', () => {
    expect(hostingerScript).toContain('ALLOWED_DOMAIN="abrainoconscious.com"');
    expect(hostingerScript).toContain('SITE_URL="https://abrainoconscious.com"');
    expect(hostingerScript).toContain('ALLOWED_DOMAIN="app.abrainoconscious.com"');
    expect(hostingerScript).toContain('ALLOWED_DOMAIN="admin.abrainoconscious.com"');
    expect(hostingerScript).toContain('FORBIDDEN_DOMAIN="lightpink-capybara-371501.hostingersite.com"');
    expect(hostingerScript).not.toContain('winged-blue-lion-59.hostingersite.com');

    expect(deployWorkflow).toMatch(
      /landing:\s*\{[\s\S]*?siteUrl:\s*'https:\/\/abrainoconscious\.com'[\s\S]*?hostingMode:\s*'production'/
    );
    expect(deployWorkflow).toMatch(
      /student:\s*\{[\s\S]*?siteUrl:\s*'https:\/\/app\.abrainoconscious\.com'[\s\S]*?hostingMode:\s*'production'/
    );
    expect(deployWorkflow).toMatch(
      /admin:\s*\{[\s\S]*?siteUrl:\s*'https:\/\/admin\.abrainoconscious\.com'[\s\S]*?hostingMode:\s*'production'/
    );
    expect(deployWorkflow).not.toContain('winged-blue-lion-59.hostingersite.com');
    expect(deployWorkflow).not.toContain("hostingMode: 'temporary-hostinger'");

    expect(pruneRegressionScript).toContain('domains/abrainoconscious.com/public_html');
    expect(pruneRegressionScript).not.toContain('winged-blue-lion-59.hostingersite.com');
  });

  if (process.platform !== 'win32') {
    it('passes the POSIX shell REMOTE_PRUNE regression suite on Linux runners', () => {
      const output = execFileSync('sh', [TEST_HOSTINGER_DEPLOY_SH], { encoding: 'utf8' });
      expect(output).toContain('PASS: Hostinger backup pruning regression tests passed');
    });
  }
});
