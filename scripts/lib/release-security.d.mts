export interface AppSecurityTarget {
  id: string;
  pkg: string;
  dir: string;
  zipName: string;
  versionedPrefix: string;
  targetUrl: string;
  requiredFiles: string[];
  mustHaveRobotsDisallowAll: boolean;
}

export interface SecretLeakFinding {
  category: string;
  file: string;
  message: string;
}

export interface WalkedFileEntry {
  abs: string;
  rel: string;
}

export const ROOT_DIR: string;
export const RELEASE_DIR: string;
export const EXPECTED_REF: string;
export const EXPECTED_ROOT_DOMAIN: string;
export const RETIRED_REFS: readonly string[];
export const FORBIDDEN_DOMAIN_TYPO: string;
export const APPS: readonly AppSecurityTarget[];

export function walkFiles(dir: string, relBase?: string): WalkedFileEntry[];
export function hashRazorpayKeyId(keyId: string): string;
export function scanTextForSecretLeaks(
  text: string,
  relPath: string,
  options?: {
    expectedRef?: string;
    allowLiveRazorpayKeyId?: boolean;
    expectedRazorpayKeyId?: string;
    expectedRazorpayKeyIdSha256?: string;
  }
): SecretLeakFinding[];
export function verifyHtaccessSecurity(htaccessText: string, appId: string): string[];
export function readZipCentralEntries(zipPath: string): string[];
export function verifyZipArchive(app: AppSecurityTarget, zipPath: string): string[];
export function scanBuiltDist(
  app: AppSecurityTarget,
  overrideDistDir?: string,
  options?: { expectedRazorpayKeyId?: string; expectedRazorpayKeyIdSha256?: string }
): WalkedFileEntry[];
