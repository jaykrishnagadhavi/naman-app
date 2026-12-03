import { createLandingRestClient, type TypedRestClient } from '@abrainoconscious/shared/landing-public';
import { getLandingEnv } from './env';

let cachedRestClient: TypedRestClient | null = null;

/**
 * Lightweight PostgREST-only typed client for anonymous public landing requests.
 */
export async function getLandingSupabase(): Promise<TypedRestClient> {
  if (!cachedRestClient) {
    const env = getLandingEnv();
    cachedRestClient = createLandingRestClient({
      supabaseUrl: env.VITE_SUPABASE_URL,
      supabaseAnonKey: env.VITE_SUPABASE_ANON_KEY,
    }) as unknown as TypedRestClient;
  }
  return cachedRestClient;
}
