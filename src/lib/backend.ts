import type { SupabaseClient } from '@supabase/supabase-js';

export type BackendKind = 'fake' | 'supabase';

export interface BackendConfig {
  backend: BackendKind;
  /** Both set only when the backend is supabase and both values are non-empty. */
  supabase: { url: string; anonKey: string } | null;
  /** Google's OAuth client id for its sign-in button; set only when the backend is supabase. Public, not a secret. */
  googleClientId: string | null;
}

interface EnvLike {
  VITE_BACKEND?: string;
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_ANON_KEY?: string;
  VITE_GOOGLE_CLIENT_ID?: string;
}

/** Pure, so tests can check it without a real environment. Values are never logged. */
export function backendConfig(env: EnvLike): BackendConfig {
  const backend: BackendKind = env.VITE_BACKEND === 'supabase' ? 'supabase' : 'fake';
  const url = env.VITE_SUPABASE_URL?.trim() ?? '';
  const anonKey = env.VITE_SUPABASE_ANON_KEY?.trim() ?? '';
  const googleClientId = env.VITE_GOOGLE_CLIENT_ID?.trim() ?? '';
  return {
    backend,
    supabase: backend === 'supabase' && url && anonKey ? { url, anonKey } : null,
    googleClientId: backend === 'supabase' && googleClientId ? googleClientId : null,
  };
}

const CONFIG = backendConfig(import.meta.env);
export const BACKEND: BackendKind = CONFIG.backend;
export const GOOGLE_CLIENT_ID: string | null = CONFIG.googleClientId;

let client: Promise<SupabaseClient | null> | null = null;

/**
 * The one Supabase client, created on first use. Resolves null (and never loads supabase-js) unless
 * the backend is supabase and both env values are set.
 */
export function getSupabase(config: BackendConfig = CONFIG): Promise<SupabaseClient | null> {
  const settings = config.supabase;
  if (!settings) return Promise.resolve(null);
  client ??= import('@supabase/supabase-js').then(({ createClient }) =>
    createClient(settings.url, settings.anonKey, {
      auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    }),
  );
  return client;
}
