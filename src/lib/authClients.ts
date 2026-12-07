// Types only: supabase-js is loaded lazily by backend.ts, never by this file.
import type { Session, SupabaseClient } from '@supabase/supabase-js';
import type { FakeServer } from './sync';

export interface AuthUser {
  userId: string;
  email: string;
}

export type LinkFailure = 'offline' | 'rate_limited' | 'invalid_email' | 'other';
export type LinkResult = { ok: true } | { ok: false; reason: LinkFailure };
export type NameResult = { ok: true } | { ok: false; reason: 'offline' | 'rejected' | 'other' };

export interface AuthClient {
  /** From the stored session; no network needed. Throws when the session can't be read (e.g. a refresh failed offline). */
  getUser(): Promise<AuthUser | null>;
  onChange(cb: (user: AuthUser | null, event: string) => void): () => void;
  sendMagicLink(email: string, opts: { redirectTo: string; displayName?: string }): Promise<LinkResult>;
  /** Leaves the page for Google's sign-in, which comes back to `redirectTo`; resolves only when that couldn't start. */
  signInWithGoogle(opts: { redirectTo: string }): Promise<LinkResult>;
  /** Signs in on this page with the ID token from Google's own button; `nonce` is the raw nonce whose SHA-256 Google got. */
  signInWithGoogleIdToken(token: string, nonce: string): Promise<LinkResult>;
  /** This browser only. */
  signOut(): Promise<void>;
  /** The account's own profiles row. */
  getDisplayName(): Promise<string | null>;
  updateDisplayName(name: string): Promise<NameResult>;
}

export const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

interface ErrorLike {
  name?: string;
  status?: number;
  code?: string;
}

const toUser = (session: Session | null): AuthUser | null =>
  session?.user ? { userId: session.user.id, email: session.user.email ?? '' } : null;

function linkFailure(error: ErrorLike): LinkFailure {
  if (isOffline() || error.name === 'AuthRetryableFetchError' || error.status === 0) return 'offline';
  if (error.status === 429 || error.code === 'over_email_send_rate_limit' || error.code === 'over_request_rate_limit') return 'rate_limited';
  if (error.code === 'validation_failed' || error.code === 'email_address_invalid') return 'invalid_email';
  return 'other';
}

export class SupabaseAuthClient implements AuthClient {
  constructor(private readonly client: SupabaseClient) {}

  async getUser(): Promise<AuthUser | null> {
    const { data, error } = await this.client.auth.getSession();
    if (error) throw error;
    return toUser(data.session);
  }

  onChange(cb: (user: AuthUser | null, event: string) => void): () => void {
    const { data } = this.client.auth.onAuthStateChange((event, session) => {
      const user = toUser(session);
      // supabase-js deadlocks if its own calls are awaited inside this callback, so run after it returns.
      setTimeout(() => cb(user, event), 0);
    });
    return () => data.subscription.unsubscribe();
  }

  async sendMagicLink(email: string, opts: { redirectTo: string; displayName?: string }): Promise<LinkResult> {
    try {
      const { error } = await this.client.auth.signInWithOtp({
        email,
        options: {
          emailRedirectTo: opts.redirectTo,
          shouldCreateUser: true,
          ...(opts.displayName ? { data: { display_name: opts.displayName } } : {}),
        },
      });
      return error ? { ok: false, reason: linkFailure(error) } : { ok: true };
    } catch {
      return { ok: false, reason: isOffline() ? 'offline' : 'other' };
    }
  }

  async signInWithGoogle(opts: { redirectTo: string }): Promise<LinkResult> {
    try {
      const { error } = await this.client.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: opts.redirectTo } });
      return error ? { ok: false, reason: linkFailure(error) } : { ok: true };
    } catch {
      return { ok: false, reason: isOffline() ? 'offline' : 'other' };
    }
  }

  async signInWithGoogleIdToken(token: string, nonce: string): Promise<LinkResult> {
    try {
      const { error } = await this.client.auth.signInWithIdToken({ provider: 'google', token, nonce });
      return error ? { ok: false, reason: linkFailure(error) } : { ok: true };
    } catch {
      return { ok: false, reason: isOffline() ? 'offline' : 'other' };
    }
  }

  async signOut(): Promise<void> {
    // `local` removes this browser's session before the request, so it works offline.
    await this.client.auth.signOut({ scope: 'local' });
  }

  private async userId(): Promise<string | null> {
    try {
      return (await this.getUser())?.userId ?? null;
    } catch {
      return null;
    }
  }

  async getDisplayName(): Promise<string | null> {
    const id = await this.userId();
    if (!id) return null;
    const { data, error } = await this.client.from('profiles').select('display_name').eq('id', id).single();
    if (error || !data) return null;
    const name = (data as { display_name?: unknown }).display_name;
    return typeof name === 'string' ? name : null;
  }

  async updateDisplayName(name: string): Promise<NameResult> {
    if (isOffline()) return { ok: false, reason: 'offline' };
    const id = await this.userId();
    if (!id) return { ok: false, reason: 'other' };
    try {
      const { error, status } = await this.client.from('profiles').update({ display_name: name }).eq('id', id);
      if (!error) return { ok: true };
      if (error.code === '23514') return { ok: false, reason: 'rejected' };
      return { ok: false, reason: status === 0 ? 'offline' : 'other' };
    } catch {
      return { ok: false, reason: isOffline() ? 'offline' : 'other' };
    }
  }
}

/** A stable, UUID-shaped id per email, so every fake device signs in as the same user. */
export function fakeUserId(email: string): string {
  const text = email.trim().toLowerCase();
  let hex = '';
  for (let seed = 1; hex.length < 32; seed++) {
    let h = Math.imul(0x811c9dc5, seed) >>> 0;
    for (const ch of text) {
      h ^= ch.codePointAt(0)!;
      h = Math.imul(h, 0x01000193);
    }
    hex += (h >>> 0).toString(16).padStart(8, '0');
  }
  const variant = '89ab'[parseInt(hex[16], 16) & 3];
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export const FAKE_GOOGLE_EMAIL = 'google.learner@example.com';

interface FakeState {
  user: AuthUser | null;
  /** The fake `profiles` rows: user id -> display name. */
  names: Record<string, string>;
}

/** Fake auth over a FakeServer (DEV fake mode and tests). A "magic link" or Google signs in at once. No network. */
export class FakeAuthClient implements AuthClient {
  private state: FakeState = { user: null, names: {} };
  private listeners = new Set<(user: AuthUser | null, event: string) => void>();

  constructor(
    private readonly server: FakeServer,
    private readonly opts: { persistKey?: string } = {},
  ) {
    this.load();
  }

  /** Sign-up metadata as the server's profiles row got it (tests). */
  nameOf(userId: string): string | undefined {
    return this.state.names[userId];
  }

  async getUser(): Promise<AuthUser | null> {
    return this.state.user;
  }

  onChange(cb: (user: AuthUser | null, event: string) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  async sendMagicLink(email: string, opts: { redirectTo: string; displayName?: string }): Promise<LinkResult> {
    if (isOffline()) return { ok: false, reason: 'offline' };
    const user = { userId: fakeUserId(email), email: email.trim() };
    // Like handle_new_user: the name is only used when the account is created.
    this.state.names[user.userId] ??= opts.displayName?.trim() || 'Learner';
    this.state.user = user;
    this.server.signIn(user.userId);
    this.save();
    this.emit(user, 'SIGNED_IN');
    return { ok: true };
  }

  /** Like Google sign-up, no name goes along. */
  async signInWithGoogle(): Promise<LinkResult> {
    return this.sendMagicLink(FAKE_GOOGLE_EMAIL, { redirectTo: '' });
  }

  async signInWithGoogleIdToken(): Promise<LinkResult> {
    return this.signInWithGoogle();
  }

  async signOut(): Promise<void> {
    this.state.user = null;
    this.save();
    this.emit(null, 'SIGNED_OUT');
  }

  async getDisplayName(): Promise<string | null> {
    const user = this.state.user;
    return user && !isOffline() ? (this.state.names[user.userId] ?? null) : null;
  }

  async updateDisplayName(name: string): Promise<NameResult> {
    const user = this.state.user;
    if (!user) return { ok: false, reason: 'other' };
    if (isOffline()) return { ok: false, reason: 'offline' };
    this.state.names[user.userId] = name;
    this.save();
    return { ok: true };
  }

  private emit(user: AuthUser | null, event: string) {
    for (const listener of this.listeners) listener(user, event);
  }

  private load() {
    const key = this.opts.persistKey;
    if (!key) return;
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<FakeState> | null;
      if (saved) this.state = { user: saved.user ?? null, names: saved.names ?? {} };
    } catch {
      // Unreadable: start signed out.
    }
  }

  private save() {
    const key = this.opts.persistKey;
    if (!key) return;
    try {
      localStorage.setItem(key, JSON.stringify(this.state));
    } catch {
      // Storage full: the fake session lasts for this visit.
    }
  }
}
