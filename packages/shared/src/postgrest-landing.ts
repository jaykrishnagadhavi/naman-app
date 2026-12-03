import { PostgrestClient } from '@supabase/postgrest-js';
import type { Database } from './database.types';

let cachedUrl = '';
let cachedKey = '';
let cachedClient: PostgrestClient<Database> | null = null;

/**
 * Lightweight PostgREST-only typed client for anonymous public landing requests
 * (avoids bundling GoTrue/Realtime/Storage on marketing routes).
 */
export function createLandingRestClient(config: {
  supabaseUrl: string;
  supabaseAnonKey: string;
}): PostgrestClient<Database> {
  const baseUrl = `${config.supabaseUrl.replace(/\/+$/, '')}/rest/v1`;
  if (cachedClient && cachedUrl === baseUrl && cachedKey === config.supabaseAnonKey) {
    return cachedClient;
  }
  cachedUrl = baseUrl;
  cachedKey = config.supabaseAnonKey;
  cachedClient = new PostgrestClient<Database>(baseUrl, {
    headers: {
      apikey: config.supabaseAnonKey,
      Authorization: `Bearer ${config.supabaseAnonKey}`,
    },
  });
  return cachedClient;
}
