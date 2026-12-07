import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeDevice } from '../test/devices';
import type { AuthClient } from './authClients';
import type { SyncStatus } from './sync';
import { FakeServer } from './sync/fakeRemote';

const toast = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('./toast', () => toast);

const EMAIL = 'ana@example.com';
const OTHER_EMAIL = 'bea@example.com';
const ORIGIN = 'http://localhost:5173';

let history: { state: unknown; replaceState: ReturnType<typeof vi.fn> };

beforeEach(() => {
  // Real time, but every call distinct, so two devices never stamp the same millisecond.
  let t = Date.now();
  vi.spyOn(Date, 'now').mockImplementation(() => (t += 1));
  vi.spyOn(console, 'info').mockImplementation(() => {});
  toast.showToast.mockReset();
  history = { state: null, replaceState: vi.fn() };
  vi.stubGlobal('location', new URL(`${ORIGIN}/`));
  vi.stubGlobal('history', history);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const goOfflineBrowser = () => vi.stubGlobal('navigator', { onLine: false });

/** A device (own IndexedDB, localStorage, store and sync) plus its auth, profile and a FakeAuthClient. */
async function authDevice(server: FakeServer, before?: () => void) {
  const device = await makeDevice(server);
  before?.();
  const auth = await import('./auth');
  const profile = await import('./profile');
  const { FakeAuthClient, fakeUserId } = await import('./authClients');
  const client = new FakeAuthClient(server);
  return { device, auth, profile, client, fakeUserId };
}
type AuthDevice = Awaited<ReturnType<typeof authDevice>>;

async function signIn(d: AuthDevice, email = EMAIL) {
  d.device.activate();
  expect(await d.auth.sendSignInLink(email)).toEqual({ ok: true });
  await d.device.settle();
}

function seed(d: AuthDevice, name: string) {
  const deck = d.device.store.createDeck({ name });
  const cards = d.device.store.addCards(deck.id, [
    { front: `${name} 1`, back: 'a' },
    { front: `${name} 2`, back: 'b' },
  ]);
  d.device.store.answerStudy(cards[0].id, 'fwd', 1);
  return { deck, cards };
}

async function dump(d: AuthDevice) {
  const { db } = d.device;
  return {
    snapshot: structuredClone(d.device.store.getSnapshot().data),
    decks: await db.decks.toArray(),
    cards: await db.cards.toArray(),
    reviews: await db.reviews.toArray(),
  };
}

describe('guest', () => {
  it('works fully offline from the server: nothing is queued or sent', async () => {
    const server = new FakeServer();
    const d = await authDevice(server);
    await d.auth.initAuth({ client: d.client });
    expect(d.auth.getAccount()).toEqual({ status: 'guest' });
    expect(d.auth.requireAccount()).toEqual({ allowed: false, reason: 'guest' });

    seed(d, 'Biology');
    await d.device.settle();
    expect(await d.device.db.outbox.count()).toBe(0);
    expect(server.calls).toEqual({ push: 0, pull: 0, pushDailyStats: 0, claimGuestHistory: 0 });
    expect(server.rows('decks')).toEqual([]);
    expect(d.device.sync.getSyncStatus().state).toBe('off');
    expect(localStorage.getItem('margin:account')).toBeNull();
  });
});

describe('first sign-in', () => {
  it("claims the guest's decks, cards, reviews and days for the account", async () => {
    const server = new FakeServer();
    const d = await authDevice(server);
    d.profile.setDisplayName('Ana');
    await d.auth.initAuth({ client: d.client });
    const { deck, cards } = seed(d, 'Biology');
    await d.device.settle();

    await signIn(d);
    const userId = d.fakeUserId(EMAIL);
    expect(d.auth.getAccount()).toEqual({ status: 'signed-in', userId, email: EMAIL });
    expect(JSON.parse(localStorage.getItem('margin:account')!)).toEqual({ userId, email: EMAIL });
    expect(d.auth.requireAccount()).toEqual({ allowed: true });

    expect((await d.device.db.meta.get('syncOwner'))?.value).toMatchObject({ userId });
    expect((await d.device.db.meta.get('guestClaim'))?.value).toEqual({ userId, status: 'done' });
    expect(server.rows('decks').map((r) => [r.id, r.user_id])).toEqual([[deck.id, userId]]);
    expect(server.rows('cards').map((r) => r.id).sort()).toEqual(cards.map((c) => c.id).sort());
    expect(server.rows('card_progress').map((r) => r.card_id).sort()).toEqual(cards.map((c) => c.id).sort());
    expect(server.claims(userId)).toHaveLength(1);
    expect(server.dailyStats(userId).map((r) => r.cards_reviewed)).toEqual([1]);
    expect(d.device.sync.getSyncStatus()).toMatchObject({ state: 'synced', pending: 0 });

    // Signing up sent the guest's name as display_name.
    expect(d.client.nameOf(userId)).toBe('Ana');
    expect(d.profile.getProfile().displayName).toBe('Ana');
  });

  it("shows the account's own name after signing in", async () => {
    const server = new FakeServer();
    const a = await authDevice(server);
    a.profile.setDisplayName('Ana');
    await a.auth.initAuth({ client: a.client });
    await signIn(a);

    const b = await authDevice(server);
    b.profile.setDisplayName('Someone else');
    await b.auth.initAuth({ client: b.client });
    // Same "server" profile row: B's client shares A's names, as Supabase would.
    (b.client as unknown as { state: { names: Record<string, string> } }).state.names[b.fakeUserId(EMAIL)] = 'Ana';
    await signIn(b);
    await vi.waitFor(() => expect(b.profile.getProfile().displayName).toBe('Ana'));
  });

  it("Google sign-up carries no name, so the guest's name goes up after signing in", async () => {
    const server = new FakeServer();
    const d = await authDevice(server);
    d.profile.setDisplayName('Ana');
    await d.auth.initAuth({ client: d.client });
    d.device.activate();
    expect(await d.auth.signInWithGoogle()).toEqual({ ok: true });
    await d.device.settle();
    const { FAKE_GOOGLE_EMAIL } = await import('./authClients');
    const userId = d.fakeUserId(FAKE_GOOGLE_EMAIL);
    expect(d.auth.getAccount()).toEqual({ status: 'signed-in', userId, email: FAKE_GOOGLE_EMAIL });
    await vi.waitFor(() => expect(d.client.nameOf(userId)).toBe('Ana'));
    expect(d.profile.getProfile().displayName).toBe('Ana');
  });
});

describe('merge with the cloud', () => {
  it("unions both devices' decks by id, with no duplicates", async () => {
    const server = new FakeServer();
    const a = await authDevice(server);
    await a.auth.initAuth({ client: a.client });
    seed(a, 'From A');
    await signIn(a);

    const b = await authDevice(server);
    await b.auth.initAuth({ client: b.client });
    seed(b, 'From B');
    await b.device.settle();
    await signIn(b);
    const names = (d: AuthDevice) => d.device.store.getSnapshot().data.decks.map((x) => x.name).sort();
    expect(names(b)).toEqual(['From A', 'From B']);
    expect(b.device.store.getSnapshot().data.cards).toHaveLength(4);

    a.device.activate();
    a.device.sync.syncNow();
    await a.device.settle();
    expect(names(a)).toEqual(['From A', 'From B']);
    expect(a.device.store.getSnapshot().data.cards).toHaveLength(4);
    expect(server.rows('decks')).toHaveLength(2);
    expect(server.rows('cards')).toHaveLength(4);
  });
});

describe('sign-out', () => {
  it('keeps local data, stops sync, and pushes edits made meanwhile after signing back in', async () => {
    const server = new FakeServer();
    const d = await authDevice(server);
    await d.auth.initAuth({ client: d.client });
    seed(d, 'Biology');
    await signIn(d);
    const before = await dump(d);

    await d.auth.signOut();
    await d.device.settle();
    expect(d.auth.getAccount()).toEqual({ status: 'guest' });
    expect(localStorage.getItem('margin:account')).toBeNull();
    expect(d.device.sync.getSyncStatus().state).toBe('off');
    expect(await dump(d)).toEqual(before);
    expect(await d.client.getUser()).toBeNull();

    const pushes = server.calls.push;
    d.device.store.createDeck({ name: 'Made while signed out' });
    await d.device.settle();
    expect(server.calls.push).toBe(pushes);
    expect(server.rows('decks').map((r) => r.name)).not.toContain('Made while signed out');

    await signIn(d);
    expect(server.rows('decks').map((r) => r.name).sort()).toEqual(['Biology', 'Made while signed out']);
    expect(d.device.sync.getSyncStatus().state).toBe('synced');
  });
});

describe('a different account on the same browser', () => {
  it('is blocked, touching neither the local data nor the other account', async () => {
    const server = new FakeServer();
    const other = await authDevice(server);
    await other.auth.initAuth({ client: other.client });
    seed(other, 'Bea deck');
    await signIn(other, OTHER_EMAIL);
    const otherId = other.fakeUserId(OTHER_EMAIL);
    const serverBefore = server.rows('decks').filter((r) => r.user_id === otherId);

    const d = await authDevice(server);
    await d.auth.initAuth({ client: d.client });
    seed(d, 'Ana deck');
    await signIn(d);
    await d.auth.signOut();
    const localBefore = await dump(d);

    await signIn(d, OTHER_EMAIL);
    expect(d.auth.getAccount()).toMatchObject({ status: 'signed-in', userId: otherId });
    expect(d.device.sync.getSyncStatus().state).toBe('blocked');
    expect(server.rows('decks').filter((r) => r.user_id === otherId)).toEqual(serverBefore);
    expect(await dump(d)).toEqual(localBefore);
  });
});

describe('offline boot', () => {
  it('starts signed in from the cache, shows offline, and never signs out', async () => {
    const server = new FakeServer();
    const userId = '0a000000-0000-4000-8000-00000000000a';
    const d = await authDevice(server, () => {
      localStorage.setItem('margin:account', JSON.stringify({ userId, email: EMAIL }));
    });
    expect(d.auth.getAccount()).toEqual({ status: 'signed-in', userId, email: EMAIL });

    d.device.goOffline();
    goOfflineBrowser();
    // supabase-js offline: the refresh fails, INITIAL_SESSION comes with no session.
    const offlineClient: AuthClient = {
      getUser: () => Promise.reject(new Error('Failed to fetch')),
      onChange: (cb) => {
        setTimeout(() => cb(null, 'INITIAL_SESSION'), 0);
        return () => {};
      },
      sendMagicLink: async () => ({ ok: false, reason: 'offline' }),
      signInWithGoogle: async () => ({ ok: false, reason: 'offline' }),
      signInWithGoogleIdToken: async () => ({ ok: false, reason: 'offline' }),
      signOut: async () => {},
      getDisplayName: async () => null,
      updateDisplayName: async () => ({ ok: false, reason: 'offline' }),
    };
    const init = d.auth.initAuth({ client: offlineClient });
    expect(d.auth.getAccount().status).toBe('signed-in');
    await init;
    await new Promise((resolve) => setTimeout(resolve, 0));
    await d.device.sync.whenSyncIdle();

    expect(d.auth.getAccount()).toEqual({ status: 'signed-in', userId, email: EMAIL });
    expect(localStorage.getItem('margin:account')).not.toBeNull();
    expect(d.device.sync.getSyncStatus().state).toBe('offline');
    expect(d.auth.requireAccount()).toEqual({ allowed: false, reason: 'offline' });
    expect(server.calls.push).toBe(0);
  });
});

/** A stand-in for the supabase-js client: only what SupabaseAuthClient calls. */
function stubSupabase(otpError: unknown = null, idTokenError: unknown = null) {
  let listener: ((event: string, session: unknown) => void) | null = null;
  const auth = {
    getSession: vi.fn(async () => ({ data: { session: null }, error: null })),
    onAuthStateChange: vi.fn((cb: (event: string, session: unknown) => void) => {
      listener = cb;
      return { data: { subscription: { unsubscribe: () => {} } } };
    }),
    signInWithOtp: vi.fn(async (_args: unknown) => ({ data: {}, error: otpError })),
    signInWithOAuth: vi.fn(async (_args: unknown) => ({ data: {}, error: null })),
    signInWithIdToken: vi.fn(async (_args: unknown) => ({ data: {}, error: idTokenError })),
    signOut: vi.fn(async (_args: unknown) => ({ error: null })),
  };
  return { client: { auth } as unknown as SupabaseClient, auth, fire: (event: string, session: unknown) => listener?.(event, session) };
}

async function freshAuth() {
  vi.resetModules();
  const auth = await import('./auth');
  const profile = await import('./profile');
  const { SupabaseAuthClient } = await import('./authClients');
  return { auth, profile, SupabaseAuthClient };
}

describe('magic link (SupabaseAuthClient)', () => {
  it('asks for a link back to the site root, creating the user with the guest name', async () => {
    const { auth, profile, SupabaseAuthClient } = await freshAuth();
    profile.setDisplayName('Ana');
    const stub = stubSupabase();
    await auth.initAuth({ client: new SupabaseAuthClient(stub.client) });
    expect(await auth.sendSignInLink(`  ${EMAIL} `)).toEqual({ ok: true });
    expect(stub.auth.signInWithOtp).toHaveBeenCalledWith({
      email: EMAIL,
      options: { emailRedirectTo: ORIGIN, shouldCreateUser: true, data: { display_name: 'Ana' } },
    });
    expect(ORIGIN).toBe(location.origin);
  });

  it('leaves display_name out when the guest has no name', async () => {
    const { auth, SupabaseAuthClient } = await freshAuth();
    const stub = stubSupabase();
    await auth.initAuth({ client: new SupabaseAuthClient(stub.client) });
    await auth.sendSignInLink(EMAIL);
    expect(stub.auth.signInWithOtp.mock.calls[0][0]).toEqual({ email: EMAIL, options: { emailRedirectTo: ORIGIN, shouldCreateUser: true } });
  });

  it('maps errors: rate limit, bad email, offline, other', async () => {
    const cases: [unknown, string][] = [
      [{ name: 'AuthApiError', status: 429, code: 'over_email_send_rate_limit' }, 'rate_limited'],
      [{ name: 'AuthApiError', status: 400, code: 'over_email_send_rate_limit' }, 'rate_limited'],
      [{ name: 'AuthApiError', status: 400, code: 'validation_failed' }, 'invalid_email'],
      [{ name: 'AuthRetryableFetchError', status: 0 }, 'offline'],
      [{ name: 'AuthApiError', status: 500, code: 'unexpected_failure' }, 'other'],
    ];
    for (const [error, reason] of cases) {
      const { auth, SupabaseAuthClient } = await freshAuth();
      await auth.initAuth({ client: new SupabaseAuthClient(stubSupabase(error).client) });
      expect(await auth.sendSignInLink(EMAIL)).toEqual({ ok: false, reason });
    }
  });

  it('checks the email shape and the connection before asking', async () => {
    const { auth, SupabaseAuthClient } = await freshAuth();
    const stub = stubSupabase();
    await auth.initAuth({ client: new SupabaseAuthClient(stub.client) });
    expect(await auth.sendSignInLink('not an email')).toEqual({ ok: false, reason: 'invalid_email' });
    expect(await auth.sendSignInLink('a@b')).toEqual({ ok: false, reason: 'invalid_email' });
    goOfflineBrowser();
    expect(await auth.sendSignInLink(EMAIL)).toEqual({ ok: false, reason: 'offline' });
    expect(stub.auth.signInWithOtp).not.toHaveBeenCalled();
  });

  it('signs out of this browser only', async () => {
    const { auth, SupabaseAuthClient } = await freshAuth();
    const stub = stubSupabase();
    await auth.initAuth({ client: new SupabaseAuthClient(stub.client) });
    await auth.signOut();
    expect(stub.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(auth.getAccount()).toEqual({ status: 'guest' });
  });

  it("runs auth callbacks after supabase-js's own callback returns", async () => {
    const { SupabaseAuthClient } = await freshAuth();
    const stub = stubSupabase();
    const seen: [unknown, string][] = [];
    new SupabaseAuthClient(stub.client).onChange((user, event) => seen.push([user, event]));
    stub.fire('SIGNED_IN', { user: { id: 'u1', email: EMAIL } });
    expect(seen).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(seen).toEqual([[{ userId: 'u1', email: EMAIL }, 'SIGNED_IN']]);
  });

  it('a refresh failing offline (INITIAL_SESSION without a session) keeps the person signed in', async () => {
    localStorage.setItem('margin:account', JSON.stringify({ userId: 'u1', email: EMAIL }));
    const { auth, SupabaseAuthClient } = await freshAuth();
    const stub = stubSupabase();
    stub.auth.getSession.mockResolvedValue({ data: { session: null }, error: { name: 'AuthRetryableFetchError', status: 0 } } as never);
    await auth.initAuth({ client: new SupabaseAuthClient(stub.client) });
    stub.fire('INITIAL_SESSION', null);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(auth.getAccount()).toEqual({ status: 'signed-in', userId: 'u1', email: EMAIL });
    stub.fire('SIGNED_OUT', null);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(auth.getAccount()).toEqual({ status: 'guest' });
    expect(localStorage.getItem('margin:account')).toBeNull();
  });
});

describe('Google (SupabaseAuthClient)', () => {
  it('goes to Google and back to the site root, or to a path on this site', async () => {
    const { auth, SupabaseAuthClient } = await freshAuth();
    const stub = stubSupabase();
    await auth.initAuth({ client: new SupabaseAuthClient(stub.client) });
    expect(await auth.signInWithGoogle()).toEqual({ ok: true });
    expect(await auth.signInWithGoogle('/join/abc')).toEqual({ ok: true });
    expect(await auth.signInWithGoogle('//evil.example')).toEqual({ ok: true });
    expect(stub.auth.signInWithOAuth.mock.calls.map((c) => c[0])).toEqual([
      { provider: 'google', options: { redirectTo: ORIGIN } },
      { provider: 'google', options: { redirectTo: `${ORIGIN}/join/abc` } },
      { provider: 'google', options: { redirectTo: ORIGIN } },
    ]);
  });

  it("doesn't try offline", async () => {
    const { auth, SupabaseAuthClient } = await freshAuth();
    const stub = stubSupabase();
    await auth.initAuth({ client: new SupabaseAuthClient(stub.client) });
    goOfflineBrowser();
    expect(await auth.signInWithGoogle()).toEqual({ ok: false, reason: 'offline' });
    expect(stub.auth.signInWithOAuth).not.toHaveBeenCalled();
  });
});

describe("Google's own button (ID token)", () => {
  it('hands the token and the raw nonce to Supabase', async () => {
    const { auth, SupabaseAuthClient } = await freshAuth();
    const stub = stubSupabase();
    await auth.initAuth({ client: new SupabaseAuthClient(stub.client) });
    expect(await auth.signInWithGoogleIdToken('id-token', 'raw-nonce')).toEqual({ ok: true });
    expect(stub.auth.signInWithIdToken).toHaveBeenCalledWith({ provider: 'google', token: 'id-token', nonce: 'raw-nonce' });
    expect(stub.auth.signInWithOAuth).not.toHaveBeenCalled();
  });

  it('maps errors and refuses offline without asking', async () => {
    let { auth, SupabaseAuthClient } = await freshAuth();
    await auth.initAuth({ client: new SupabaseAuthClient(stubSupabase(null, { name: 'AuthApiError', status: 400, code: 'bad_jwt' }).client) });
    expect(await auth.signInWithGoogleIdToken('id-token', 'raw-nonce')).toEqual({ ok: false, reason: 'other' });

    ({ auth, SupabaseAuthClient } = await freshAuth());
    const stub = stubSupabase();
    await auth.initAuth({ client: new SupabaseAuthClient(stub.client) });
    goOfflineBrowser();
    expect(await auth.signInWithGoogleIdToken('id-token', 'raw-nonce')).toEqual({ ok: false, reason: 'offline' });
    expect(stub.auth.signInWithIdToken).not.toHaveBeenCalled();
  });

  it('fake mode signs in as the fake Google learner', async () => {
    const server = new FakeServer();
    const d = await authDevice(server);
    await d.auth.initAuth({ client: d.client });
    d.device.activate();
    expect(await d.auth.signInWithGoogleIdToken('id-token', 'raw-nonce')).toEqual({ ok: true });
    await d.device.settle();
    const { FAKE_GOOGLE_EMAIL } = await import('./authClients');
    expect(d.auth.getAccount()).toEqual({ status: 'signed-in', userId: d.fakeUserId(FAKE_GOOGLE_EMAIL), email: FAKE_GOOGLE_EMAIL });
  });
});

describe('magic link return', () => {
  it('removes the code and error from the address and says the link failed', async () => {
    vi.stubGlobal('location', new URL(`${ORIGIN}/decks?code=abc&keep=1&error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid`));
    const { auth } = await freshAuth();
    const { FakeAuthClient } = await import('./authClients');
    await auth.initAuth({ client: new FakeAuthClient(new FakeServer()) });
    expect(history.replaceState).toHaveBeenCalledWith(null, '', '/decks?keep=1');
    expect(toast.showToast).toHaveBeenCalledWith(
      "Sign-in didn't work. Try again. An email link may have expired or been opened in a different browser.",
      { tone: 'error' },
    );
  });

  it('also handles errors in the hash, and a plain code without a toast', async () => {
    vi.stubGlobal('location', new URL(`${ORIGIN}/#error=access_denied&error_code=otp_expired&error_description=expired`));
    let { auth } = await freshAuth();
    const { FakeAuthClient } = await import('./authClients');
    await auth.initAuth({ client: new FakeAuthClient(new FakeServer()) });
    expect(history.replaceState).toHaveBeenCalledWith(null, '', '/');
    expect(toast.showToast).toHaveBeenCalledTimes(1);

    toast.showToast.mockReset();
    history.replaceState.mockReset();
    vi.stubGlobal('location', new URL(`${ORIGIN}/?code=abc`));
    ({ auth } = await freshAuth());
    await auth.initAuth({ client: new FakeAuthClient(new FakeServer()) });
    expect(history.replaceState).toHaveBeenCalledWith(null, '', '/');
    expect(toast.showToast).not.toHaveBeenCalled();
  });

  it('leaves a clean address alone', async () => {
    const { auth } = await freshAuth();
    const { FakeAuthClient } = await import('./authClients');
    await auth.initAuth({ client: new FakeAuthClient(new FakeServer()) });
    expect(history.replaceState).not.toHaveBeenCalled();
  });
});

describe('builds without a backend', () => {
  it('fake backend outside DEV: unavailable, and supabase-js is never loaded', async () => {
    vi.stubEnv('DEV', false);
    localStorage.setItem('margin:account', JSON.stringify({ userId: 'u1', email: EMAIL }));
    let imported = false;
    vi.doMock('@supabase/supabase-js', () => {
      imported = true;
      return { createClient: () => null };
    });
    const { auth } = await freshAuth();
    expect(auth.getAccount()).toEqual({ status: 'unavailable' });
    await auth.initAuth();
    expect(auth.getAccount()).toEqual({ status: 'unavailable' });
    expect(auth.requireAccount()).toEqual({ allowed: false, reason: 'unavailable' });
    expect(await auth.sendSignInLink(EMAIL)).toEqual({ ok: false, reason: 'other' });
    expect(imported).toBe(false);
    expect(localStorage.getItem('margin:fake-remote')).toBeNull();
    expect(localStorage.getItem('margin:fake-session')).toBeNull();
    vi.doUnmock('@supabase/supabase-js');
  });
});

describe('display name', () => {
  it('signed in: saves to the account, and explains offline', async () => {
    const server = new FakeServer();
    const d = await authDevice(server);
    await d.auth.initAuth({ client: d.client });
    expect(await d.auth.saveDisplayName('  Guest Ana ')).toEqual({ ok: true });
    expect(d.profile.getProfile().displayName).toBe('Guest Ana');

    await signIn(d);
    expect(await d.auth.saveDisplayName('Ana C')).toEqual({ ok: true });
    expect(d.client.nameOf(d.fakeUserId(EMAIL))).toBe('Ana C');
    expect(d.profile.getProfile().displayName).toBe('Ana C');

    goOfflineBrowser();
    expect(await d.auth.saveDisplayName('Ana D')).toEqual({
      ok: false,
      message: "You're offline. Your name will stay as it is until you're back online.",
    });
    expect(d.profile.getProfile().displayName).toBe('Ana C');
    expect(await d.auth.saveDisplayName('')).toEqual({ ok: false, message: 'Use 1 to 40 characters.' });
  });
});

describe('sync indicator words', () => {
  it('maps every state', async () => {
    const { auth } = await freshAuth();
    const s = (state: SyncStatus['state'], error?: SyncStatus['error']): SyncStatus => ({ state, error, lastSyncedAt: null, pending: 0, held: 0 });
    expect(auth.statusText(s('off'))).toBeNull();
    expect(auth.statusText(s('synced'))).toBe('Synced');
    expect(auth.statusText(s('syncing'))).toBe('Syncing...');
    expect(auth.statusText(s('offline'))).toBe('Offline. Changes are saved here.');
    expect(auth.statusText(s('error', 'network'))).toBe('Sync problem');
    expect(auth.statusText(s('error', 'limit'))).toBe('Sync problem');
    expect(auth.statusText(s('error', 'auth'))).toBe('Sign in again to sync');
    expect(auth.statusText(s('blocked'))).toBe('Linked to another account');
  });
});
