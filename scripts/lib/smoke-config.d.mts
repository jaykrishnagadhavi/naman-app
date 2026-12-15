export interface ResolvedFeatureFlags {
  emailAuthEnabled: boolean;
  paymentsEnabled: boolean;
  videoCoursesEnabled: boolean;
}

export interface ResolveFeatureFlagsInput {
  activeTargets: string[];
  manifestPath?: string;
  versionJsonPath?: string;
  expectedEmailAuth?: string | boolean;
  expectedPayments?: string | boolean;
  expectedVideoCourses?: string | boolean;
  skipBrowser?: boolean;
  hasExpectedCommit?: boolean;
}

export const PRODUCTION_LANDING_DOMAIN: string;
export const TEMPORARY_LANDING_DOMAIN: string;
export const HOSTING_MODES: readonly ['production', 'temporary-hostinger'];
export const REQUIRED_FEATURE_FLAG_KEYS: readonly (keyof ResolvedFeatureFlags)[];

export function parseStrictBooleanFlag(rawValue: unknown, label: string): boolean;
export function extractFeatureFlagsObject(
  rawObj: unknown,
  contextLabel: string
): ResolvedFeatureFlags;
export function resolveExpectedFeatureFlags(
  input: ResolveFeatureFlagsInput
): Record<string, ResolvedFeatureFlags>;

export interface ResolvedRazorpayPolicy {
  allowLiveRazorpayKeyId: boolean;
  expectedRazorpayKeyIdSha256: string;
}

export function resolveExpectedRazorpayPolicy(input: {
  activeTargets: string[];
  expectedFlagsByTarget: Record<string, ResolvedFeatureFlags>;
  manifestPath?: string;
  versionJsonPath?: string;
  expectedRazorpayKeyId?: string;
  expectedRazorpayKeySha256?: string;
}): Record<string, ResolvedRazorpayPolicy>;

export function sanitizeResponseExcerpt(rawBody: unknown, maxChars?: number): string;
export function formatResponseDiagnostic(input: {
  status: number;
  headers?: Record<string, unknown>;
  body?: string;
  maxExcerptChars?: number;
}): string;
export function extractRobotsMetadataFromFiles(input: {
  manifestPath?: string;
  versionJsonPath?: string;
  target?: string;
}): string;

export interface LandingVerificationConfig {
  hostingMode: 'production' | 'temporary-hostinger';
  hostname: string;
  isTemporaryLanding: boolean;
  originRobotsSha256: string;
  originRobotsSha256Verified: boolean;
}

export function resolveLandingVerificationConfig(input: {
  activeTargets: string[];
  landingUrl?: string;
  hostingMode?: string;
  temporaryDomain?: string;
  originRobotsSha256?: string;
  expectedBuildRobotsSha256?: string;
}): LandingVerificationConfig;

export interface RobotsEvaluationResult {
  ok: boolean;
  warning: boolean;
  kind: string;
  message: string;
  detail: string;
}

export function evaluateLandingRobotsResponse(input: {
  url: string;
  status: number;
  headers?: Record<string, unknown>;
  body?: string;
  hostingMode?: string;
  originRobotsSha256Verified?: boolean;
}): RobotsEvaluationResult;

export function evaluateLandingCanonicalUrl(input: {
  canonicalHref: string | null | undefined;
  routePath?: string;
  hostingMode?: string;
  pageUrl?: string;
}): { ok: boolean; message: string; detail: string };

export function evaluateSitemapResponse(input: {
  status: number;
  headers?: Record<string, unknown>;
  body?: string;
}): { ok: boolean; message: string; detail: string };

export function evaluateRestrictedRobotsResponse(input: {
  appName: string;
  status: number;
  headers?: Record<string, unknown>;
  body?: string;
}): { ok: boolean; message: string; detail: string };
