import { afterEach, describe, expect, it, vi } from 'vitest';
import { backendConfig } from './backend';

const mocked = vi.hoisted(() => ({ loaded: 0, createClient: vi.fn((..._args: unknown[]) => ({ fake: 'client' })) }));
const { createClient } = mocked;
vi.mock('@supabase/supabase-js', () => {
  mocked.loaded++;
  return { createClient: mocked.createClient };
});

afterEach(() => {
  createClient.mockClear();
});

describe('backendConfig', () => {
  it('is fake unless VITE_BACKEND is supabase, and supabase settings need both values', () => {
    expect(backendConfig({})).toEqual({ backend: 'fake', supabase: null, googleClientId: null });
    expect(backendConfig({ VITE_BACKEND: 'other', VITE_SUPABASE_URL: 'u', VITE_SUPABASE_ANON_KEY: 'k' })).toEqual({ backend: 'fake', supabase: null, googleClientId: null });
    expect(backendConfig({ VITE_BACKEND: 'supabase', VITE_SUPABASE_URL: 'u' }).supabase).toBeNull();
    expect(backendConfig({ VITE_BACKEND: 'supabase', VITE_SUPABASE_URL: 'u', VITE_SUPABASE_ANON_KEY: '  ' }).supabase).toBeNull();
    expect(backendConfig({ VITE_BACKEND: 'supabase', VITE_SUPABASE_URL: 'u', VITE_SUPABASE_ANON_KEY: 'k' })).toEqual({
      backend: 'supabase',
      supabase: { url: 'u', anonKey: 'k' },
      googleClientId: null,
    });
  });

  it('reads the Google client id only for supabase, trimmed, with empty meaning none', () => {
    const supabase = { VITE_BACKEND: 'supabase', VITE_SUPABASE_URL: 'u', VITE_SUPABASE_ANON_KEY: 'k' };
    expect(backendConfig({ ...supabase, VITE_GOOGLE_CLIENT_ID: ' id.apps.googleusercontent.com ' }).googleClientId).toBe('id.apps.googleusercontent.com');
    expect(backendConfig({ ...supabase, VITE_GOOGLE_CLIENT_ID: '   ' }).googleClientId).toBeNull();
    expect(backendConfig({ VITE_GOOGLE_CLIENT_ID: 'id.apps.googleusercontent.com' }).googleClientId).toBeNull();
  });
});

describe('getSupabase', () => {
  it('resolves null and never loads supabase-js without a supabase config', async () => {
    vi.resetModules();
    const { getSupabase } = await import('./backend');
    expect(await getSupabase(backendConfig({}))).toBeNull();
    expect(await getSupabase(backendConfig({ VITE_BACKEND: 'supabase', VITE_SUPABASE_URL: 'u' }))).toBeNull();
    expect(mocked.loaded).toBe(0);
    expect(createClient).not.toHaveBeenCalled();
  });

  it('creates one PKCE client when configured', async () => {
    vi.resetModules();
    const { getSupabase } = await import('./backend');
    const config = backendConfig({ VITE_BACKEND: 'supabase', VITE_SUPABASE_URL: 'https://example.invalid', VITE_SUPABASE_ANON_KEY: 'public' });
    const [a, b] = await Promise.all([getSupabase(config), getSupabase(config)]);
    expect(a).toBe(b);
    expect(createClient).toHaveBeenCalledTimes(1);
    expect(createClient).toHaveBeenCalledWith('https://example.invalid', 'public', {
      auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });
  });
});
