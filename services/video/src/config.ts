import dotenv from 'dotenv';
import path from 'path';
import { z } from 'zod';

// Load .env file
dotenv.config();

const envSchema = z.object({
  PORT: z.coerce.number().default(3000),
  DATA_DIR: z.string().default('/data'),
  REDIS_URL: z.string().default('redis://127.0.0.1:6379'),

  VIDEO_TOKEN_SECRET: z.string().min(16, 'VIDEO_TOKEN_SECRET must be at least 16 characters long'),
  VIDEO_MASTER_KEY: z.string().min(32, 'VIDEO_MASTER_KEY must be a 32-byte key (at least 32 characters or 64 hex chars)'),
  SERVICE_ROLE_TOKEN: z.string().optional().default(''),

  SUPABASE_URL: z.string().url('SUPABASE_URL must be a valid URL'),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(20, 'SUPABASE_SERVICE_ROLE_KEY is required'),

  ALLOWED_ORIGINS: z
    .string()
    .default('http://localhost:5173,http://localhost:5174,http://127.0.0.1:5173,http://127.0.0.1:5174')
    .transform((val) =>
      val
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    ),

  // Self-referencing public base URL (no trailing slash). Used to build absolute URIs
  // in HLS playlists so that HLS.js resolves key/segment URLs against the video service,
  // not against the admin or student app origin.
  VIDEO_PUBLIC_URL: z.string().url().default('http://localhost:8090'),
  ROOT_DOMAIN: z.string().default('abrainoconscious.com'),

  MAX_UPLOAD_BYTES: z.coerce.number().default(10 * 1024 * 1024 * 1024), // 10 GB
  TRANSCODE_CONCURRENCY: z.coerce.number().default(1),
  DISK_ALERT_PERCENT: z.coerce.number().min(1).max(100).default(80),
});

export type VideoServiceConfig = z.infer<typeof envSchema>;

let parsedConfig: VideoServiceConfig | null = null;

export function getConfig(): VideoServiceConfig {
  if (parsedConfig) return parsedConfig;

  const result = envSchema.safeParse(process.env);
  if (!result.success) {
    const errorDetails = result.error.issues
      .map((issue) => ` - [${issue.path.join('.')}]: ${issue.message}`)
      .join('\n');
    console.error(`\n❌ Video Service Environment Configuration Error:\n${errorDetails}\n`);
    throw new Error(`Video Service Environment Configuration Error:\n${errorDetails}`);
  }

  if (
    process.env.NODE_ENV === 'production' &&
    (!result.data.SERVICE_ROLE_TOKEN ||
      result.data.SERVICE_ROLE_TOKEN === 'internal-dev-service-token' ||
      result.data.SERVICE_ROLE_TOKEN.length < 32)
  ) {
    throw new Error(
      'Video Service Environment Configuration Error: SERVICE_ROLE_TOKEN must be at least 32 non-default characters in production'
    );
  }

  parsedConfig = result.data;
  return parsedConfig;
}

export function getDataPaths(baseDir: string = getConfig().DATA_DIR) {
  return {
    base: baseDir,
    incoming: path.join(baseDir, 'incoming'),
    originals: path.join(baseDir, 'originals'),
    hls: path.join(baseDir, 'hls'),
    thumbnails: path.join(baseDir, 'thumbnails'),
  };
}

