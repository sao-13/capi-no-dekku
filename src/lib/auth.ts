import { useSyncExternalStore } from 'react';
import { BACKEND, backendConfig, getSupabase } from './backend';
import { FakeAuthClient, isOffline, SupabaseAuthClient, type AuthClient, type AuthUser, type LinkFailure } from './authClients';
import { checkDisplayName, getProfile, SERVER_DEFAULT_NAME, setDisplayName } from './profile';
import { configureFakeRemote, FakeServer, getSyncStatus, setSyncAccount, type SyncStatus } from './sync';
import { showToast } from './toast';

export type Account =
  | { status: 'unavailable' }
  | { status: 'guest' }
  | { status: 'signed-in'; userId: string; email: string };

/** `{ userId, email }` of the signed-in person, so the first render knows without waiting for auth. */
export const ACCOUNT_KEY = 'margin:account';
const FAKE_REMOTE_KEY = 'margin:fake-remote';
const FAKE_SESSION_KEY = 'margin:fake-session';

const UNAVAILABLE: Account = { status: 'unavailable' };
const GUEST: Account = { status: 'guest' };

const SUPABASE_READY = BACKEND === 'supabase' && backendConfig(import.meta.env).supabase !== null;
// Read at call time so tests can stub it; a production build replaces it with false.
const devFake = () => BACKEND === 'fake' && import.meta.env.DEV === true;

function readCache(): AuthUser | null {
  try {
    const raw = JSON.parse(localStorage.getItem(ACCOUNT_KEY) ?? 'null') as Partial<AuthUser> | null;
    return typeof raw?.userId === 'string' && raw.userId && typeof raw.email === 'string' ? { userId: raw.userId, email: raw.email } : null;
  } catch {
    return null;
  }
}

function fromCache(): Account {
  const cached = readCache();
  return cached ? { status: 'signed-in', ...cached } : GUEST;
}

let account: Account = SUPABASE_READY || devFake() ? fromCache() : UNAVAILABLE;
let client: AuthClient | null = null;
let started: Promise<void> | null = null;
let syncUser: string | null = null;
let namedFor: string | null = null;
const listeners = new Set<() => void>();

function setAccount(next: Account) {
  const same =
    next.status === account.status &&
    (next.status !== 'signed-in' || (account.status === 'signed-in' && next.userId === account.userId && next.email === account.email));
  if (same) return;
  account = next;
  for (const listener of listeners) listener();
}

function startSync(userId: string) {
  // The same person again only matters after a sync error (e.g. an expired session that was refreshed).
  if (syncUser === userId && getSyncStatus().state !== 'error') return;
  syncUser = userId;
  setSyncAccount({ userId });
}

function stopSync() {
  syncUser = null;
  setSyncAccount(null);
}

function signedIn(user: AuthUser) {
  try {
    localStorage.setItem(ACCOUNT_KEY, JSON.stringify({ userId: user.userId, email: user.email }));
  } catch {
    // Without the cache the next visit starts as a guest until auth answers.
  }
  setAccount({ status: 'signed-in', userId: user.userId, email: user.email });
  startSync(user.userId);
  if (namedFor !== user.userId) {
    namedFor = user.userId;
    void loadAccountName();
  }
}

function signedOut() {
  try {
    localStorage.removeItem(ACCOUNT_KEY);
  } catch {
    // Nothing to remove.
  }
  namedFor = null;
  setAccount(GUEST);
  stopSync();
}

/** Show the account's own name here (online only; failures are ignored). */
async function loadAccountName() {
  if (!client || isOffline()) return;
  try {
    const name = await client.getDisplayName();
    if (name && name !== SERVER_DEFAULT_NAME) setDisplayName(name);
    else if (name === SERVER_DEFAULT_NAME) {
      // Google sign-up can't carry the guest's name the way the email link does, so it goes up now.
      const local = checkDisplayName(getProfile().displayName);
      if (local.ok && local.name !== SERVER_DEFAULT_NAME) await client.updateDisplayName(local.name);
    }
  } catch {
    // Keep the local name.
  }
}

let fakeServer: FakeServer | null = null;

/** DEV fake mode: the one FakeServer behind fake auth, sync and social, made on first use. null otherwise. */
export function getFakeServer(): FakeServer | null {
  if (!devFake()) return null;
  if (!fakeServer) {
    fakeServer = new FakeServer({ persistKey: FAKE_REMOTE_KEY });
    configureFakeRemote(fakeServer);
  }
  return fakeServer;
}

function pickClient(): Promise<AuthClient | null> {
  if (BACKEND === 'supabase') return getSupabase().then((supabase) => (supabase ? new SupabaseAuthClient(supabase) : null));
  const server = getFakeServer();
  if (server) return Promise.resolve(new FakeAuthClient(server, { persistKey: FAKE_SESSION_KEY }));
  return Promise.resolve(null);
}

const LINK_PARAMS = ['code', 'error', 'error_code', 'error_description'];

/** Removes the magic link's (or Google's) leftovers from the address; an error there means the link didn't work. */
function cleanUrl() {
  if (typeof location === 'undefined' || typeof history === 'undefined') return;
  const url = new URL(location.href);
  const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
  const failed = url.searchParams.has('error_description') || hash.has('error_description');
  let changed = false;
  for (const key of LINK_PARAMS) {
    if (url.searchParams.has(key)) {
      url.searchParams.delete(key);
      changed = true;
    }
  }
  if (hash.has('error_description')) {
    url.hash = '';
    changed = true;
  }
  if (changed) history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  if (failed) {
    showToast("Sign-in didn't work. Try again. An email link may have expired or been opened in a different browser.", { tone: 'error' });
  }
}

async function start(options: { client?: AuthClient | null }) {
  const pending = 'client' in options ? Promise.resolve(options.client ?? null) : pickClient();
  // Offline boot: sync (and its status) starts from the cached account, without waiting for auth.
  if (account.status === 'signed-in') startSync(account.userId);
  try {
    client = await pending;
  } catch (error) {
    // supabase-js couldn't load (e.g. offline before it was cached): keep the cached state.
    console.error("Capi's Deck: sign-in couldn't start.", error);
    return;
  }
  if (!client) {
    setAccount(UNAVAILABLE);
    return;
  }
  if (account.status === 'unavailable') setAccount(fromCache());
  client.onChange((user, event) => {
    if (user) signedIn(user);
    // Only an explicit sign-out ends the session; a refresh failing offline doesn't.
    else if (event === 'SIGNED_OUT') signedOut();
  });
  try {
    const user = await client.getUser();
    if (user) signedIn(user);
    else signedOut();
  } catch {
    // The session couldn't be read (offline refresh): keep what the cache says.
  } finally {
    cleanUrl();
  }
}

/**
 * Called once by main.tsx after the first render; nothing awaits it. Tests pass `client`
 * (null = no backend) to skip choosing one from the environment.
 */
export function initAuth(options: { client?: AuthClient | null } = {}): Promise<void> {
  started ??= start(options);
  return started;
}

export type SignInResult = { ok: true } | { ok: false; reason: LinkFailure };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** `returnTo` is a path on this site (e.g. a circle invite); sign-in comes back to the site root without one. */
function returnUrl(returnTo?: string): string {
  // The site root: no callback route needed, and the service worker's fallback serves it offline.
  return location.origin + (returnTo && /^\/[^/\\]/.test(returnTo) ? returnTo : '');
}

export async function sendSignInLink(email: string, returnTo?: string): Promise<SignInResult> {
  const trimmed = email.trim();
  if (trimmed.length > 254 || !EMAIL.test(trimmed)) return { ok: false, reason: 'invalid_email' };
  if (!client) return { ok: false, reason: 'other' };
  if (isOffline()) return { ok: false, reason: 'offline' };
  // Sent once, as sign-up metadata; the server ignores it for an existing account.
  const name = getProfile().displayName.trim();
  try {
    return await client.sendMagicLink(trimmed, { redirectTo: returnUrl(returnTo), ...(name ? { displayName: name } : {}) });
  } catch {
    return { ok: false, reason: 'other' };
  }
}

/** Opens Google's sign-in page; only comes back with a result when that couldn't happen. */
export async function signInWithGoogle(returnTo?: string): Promise<SignInResult> {
  if (!client) return { ok: false, reason: 'other' };
  if (isOffline()) return { ok: false, reason: 'offline' };
  try {
    return await client.signInWithGoogle({ redirectTo: returnUrl(returnTo) });
  } catch {
    return { ok: false, reason: 'other' };
  }
}

/** Google's own button handed over an ID token; signs in right here, so nothing navigates. */
export async function signInWithGoogleIdToken(token: string, nonce: string): Promise<SignInResult> {
  if (!client) return { ok: false, reason: 'other' };
  if (isOffline()) return { ok: false, reason: 'offline' };
  try {
    return await client.signInWithGoogleIdToken(token, nonce);
  } catch {
    return { ok: false, reason: 'other' };
  }
}

/** Signs out of this browser only. Local decks, the outbox and the account link stay. */
export async function signOut(): Promise<void> {
  try {
    await client?.signOut();
  } catch {
    // Signed out here regardless.
  } finally {
    signedOut();
  }
}

/** Guests and builds without accounts keep the name here; signed-in people save it to their profile too. */
export async function saveDisplayName(name: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const checked = checkDisplayName(name);
  if (!checked.ok) return checked;
  if (account.status === 'signed-in' && client) {
    const result = await client.updateDisplayName(checked.name).catch(() => ({ ok: false, reason: 'other' }) as const);
    if (!result.ok) {
      if (result.reason === 'offline') return { ok: false, message: "You're offline. Your name will stay as it is until you're back online." };
      if (result.reason === 'rejected') return { ok: false, message: 'Try a different name.' };
      return { ok: false, message: "Couldn't save your name. Try again in a moment." };
    }
  }
  return setDisplayName(checked.name);
}

export function requireAccount(): { allowed: true } | { allowed: false; reason: 'guest' | 'unavailable' | 'offline' } {
  if (account.status === 'unavailable') return { allowed: false, reason: 'unavailable' };
  if (account.status === 'guest') return { allowed: false, reason: 'guest' };
  if (isOffline()) return { allowed: false, reason: 'offline' };
  return { allowed: true };
}

/** The sync indicator's words; null when there's nothing to show. */
export function statusText(status: SyncStatus): string | null {
  switch (status.state) {
    case 'synced':
      return 'Synced';
    case 'syncing':
      return 'Syncing...';
    case 'offline':
      return 'Offline. Changes are saved here.';
    case 'error':
      return status.error === 'auth' ? 'Sign in again to sync' : 'Sync problem';
    case 'blocked':
      return 'Linked to another account';
    default:
      return null;
  }
}

export const getAccount = (): Account => account;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Runs on every account change (social clears its cache on sign-out). */
export const onAccountChange = (listener: () => void): (() => void) => subscribe(listener);

export function useAccount(): Account {
  return useSyncExternalStore(subscribe, getAccount);
}
