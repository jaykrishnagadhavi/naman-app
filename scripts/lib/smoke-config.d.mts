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

export const REQUIRED_FEATURE_FLAG_KEYS: readonly (keyof ResolvedFeatureFlags)[];

export function parseStrictBooleanFlag(rawValue: unknown, label: string): boolean;
export function extractFeatureFlagsObject(
  rawObj: unknown,
  contextLabel: string
): ResolvedFeatureFlags;
export function resolveExpectedFeatureFlags(
  input: ResolveFeatureFlagsInput
): Record<string, ResolvedFeatureFlags>;
