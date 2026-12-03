import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from '../auth';
import { formatShortDate } from '../dates';
import { FakeServer } from '../sync/fakeRemote';
import type { SocialApi } from './api';
import { FakeSocialServer } from './fakeSocial';

const authMock = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const m = {
    account: { status: 'guest' } as Account,
    setAccount(next: Account) {
      m.account = next;
      for (const listener of listeners) listener();
    },
    reset(next: Account) {
      listeners.clear();
      m.account = next;
    },
    getAccount: () => m.account,
    useAccount: () => m.account,
    onAccountChange: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getFakeServer: () => null,
  };
  return m;
});
vi.mock('../auth', () => authMock);

const user = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const A = user(1);
const B = user(2);
const signedIn = (userId: string): Account => ({ status: 'signed-in', userId, email: `${userId}@example.com` });
const CACHE_KEY = 'margin:social:cache';

let remote: FakeServer;
let server: FakeSocialServer;
let made: string[];

beforeEach(() => {
  remote = new FakeServer({ startMs: Date.parse('2026-11-19T12:00:00Z') });
  server = new FakeSocialServer(remote);
  server.ensureProfile(A, 'Ana');
  server.ensureProfile(B, 'Bea');
  made = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A fresh copy of the social module for the given account, using the fake server. */
async function socialFor(account: Account) {
  authMock.reset(account);
  vi.resetModules();
  const social = await import('./index');
  social.configureSocialApi((userId): SocialApi => {
    made.push(userId);
    return server.as(userId);
  });
  return social;
}

const goOffline = () => vi.stubGlobal('navigator', { onLine: false });

describe('socialGate', () => {
  it('maps account and connection to a mode', async () => {
    const { socialGate } = await socialFor({ status: 'guest' });
    expect(socialGate({ status: 'unavailable' }, true)).toEqual({ mode: 'unavailable' });
    expect(socialGate({ status: 'unavailable' }, false)).toEqual({ mode: 'unavailable' });
    expect(socialGate({ status: 'guest' }, true)).toEqual({ mode: 'guest' });
    expect(socialGate({ status: 'guest' }, false)).toEqual({ mode: 'guest' });
    expect(socialGate(signedIn(A), false)).toEqual({ mode: 'offline', userId: A });
    expect(socialGate(signedIn(A), true)).toEqual({ mode: 'online', userId: A });
  });
});

describe('guests', () => {
  it('make no API call', async () => {
    const social = await socialFor({ status: 'guest' });
    await social.refreshSocial();
    expect(await social.sendFriendRequest({ code: 'ABCD2345' })).toMatchObject({ ok: false, kind: 'auth' });
    expect(await social.getSharedDeck('a'.repeat(64))).toMatchObject({ ok: false, kind: 'auth' });
    expect(made).toEqual([]);
    expect(social.getSocialState()).toMatchObject({ status: 'idle', profile: null, friends: [] });
  });
});

describe('refresh and cache', () => {
  async function befriendAll() {
    const a = server.as(A);
    const b = server.as(B);
    await a.sendFriendRequest({ code: (await b.getMyProfile()).friendCode });
    const [incoming] = await b.listFriends();
    await b.respondFriendRequest(incoming.friendshipId, true);
  }

  it('loads everything and saves profile and friends for the same user', async () => {
    await befriendAll();
    const social = await socialFor(signedIn(A));
    await social.refreshSocial();
    const state = social.getSocialState();
    expect(state).toMatchObject({ status: 'ready', fromCache: false, circlesLoaded: true, sharesLoaded: true });
    expect(state.profile?.displayName).toBe('Ana');
    expect(state.stats).toMatchObject({ level: 1 });
    expect(state.friends.map((f) => f.displayName)).toEqual(['Bea']);
    const cache = JSON.parse(localStorage.getItem(CACHE_KEY)!);
    expect(cache).toMatchObject({ v: 1, userId: A, profile: { displayName: 'Ana' }, friends: [{ displayName: 'Bea', status: 'accepted' }] });
    expect(typeof cache.savedAt).toBe('number');
    expect(made).toEqual([A]);

    // The next visit shows the cache at once.
    const again = await socialFor(signedIn(A));
    expect(again.getSocialState()).toMatchObject({ fromCache: true, savedAt: cache.savedAt, profile: { displayName: 'Ana' } });
    expect(again.getSocialState().friends).toHaveLength(1);
  });

  it('never caches blocked rows', async () => {
    await befriendAll();
    const [row] = await server.as(A).listFriends();
    await server.as(A).blockFriend(row.friendshipId);
    const social = await socialFor(signedIn(A));
    await social.refreshSocial();
    expect(social.getSocialState().friends).toMatchObject([{ status: 'blocked' }]);
    expect(JSON.parse(localStorage.getItem(CACHE_KEY)!).friends).toEqual([]);
  });

  it('ignores and removes another user’s cache', async () => {
    const social = await socialFor(signedIn(A));
    await social.refreshSocial();
    expect(localStorage.getItem(CACHE_KEY)).not.toBeNull();
    const other = await socialFor(signedIn(B));
    expect(other.getSocialState()).toMatchObject({ profile: null, friends: [], fromCache: false, savedAt: null });
    expect(localStorage.getItem(CACHE_KEY)).toBeNull();
  });

  it('removes the cache on sign-out and on a switch to another user', async () => {
    const social = await socialFor(signedIn(A));
    await social.refreshSocial();
    authMock.setAccount({ status: 'guest' });
    expect(localStorage.getItem(CACHE_KEY)).toBeNull();
    expect(social.getSocialState()).toMatchObject({ profile: null, friends: [] });

    authMock.setAccount(signedIn(A));
    await social.refreshSocial();
    expect(localStorage.getItem(CACHE_KEY)).not.toBeNull();
    authMock.setAccount(signedIn(B));
    expect(localStorage.getItem(CACHE_KEY)).toBeNull();
    await social.refreshSocial();
    expect(social.getSocialState().profile?.displayName).toBe('Bea');
    expect(made).toEqual([A, A, B]);
  });

  it('reads an older cache without accessories as none', async () => {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ v: 1, userId: A, savedAt: 1, profile: { displayName: 'Ana', friendCode: 'ABCD2345' }, friends: [{ displayName: 'Bea', status: 'accepted' }] }));
    const social = await socialFor(signedIn(A));
    expect(social.getSocialState().profile?.accessory).toBe('none');
    expect(social.getSocialState().friends[0].accessory).toBe('none');
  });

  it('tolerates a broken cache', async () => {
    localStorage.setItem(CACHE_KEY, '{not json');
    const social = await socialFor(signedIn(A));
    expect(social.getSocialState()).toMatchObject({ profile: null, fromCache: false });
    localStorage.setItem(CACHE_KEY, JSON.stringify({ v: 1, userId: A, savedAt: 5, profile: null, friends: 'x' }));
    const again = await socialFor(signedIn(A));
    expect(again.getSocialState().profile).toBeNull();
  });

  it('offline: keeps the cached friends, makes no call and marks them as cached', async () => {
    await befriendAll();
    const first = await socialFor(signedIn(A));
    await first.refreshSocial();
    made = [];
    goOffline();
    const social = await socialFor(signedIn(A));
    await social.refreshSocial();
    expect(made).toEqual([]);
    expect(social.getSocialState()).toMatchObject({ status: 'ready', fromCache: true });
    expect(social.getSocialState().friends.map((f) => f.displayName)).toEqual(['Bea']);
    expect(await social.removeFriend('x')).toMatchObject({ ok: false, kind: 'offline', message: 'You’re offline. Try again when you’re back online.' });
  });

  it('a call failing offline keeps what was shown', async () => {
    await befriendAll();
    const social = await socialFor(signedIn(A));
    await social.refreshSocial();
    server.offline(true);
    await social.refreshSocial();
    expect(social.getSocialState()).toMatchObject({ status: 'ready', fromCache: true });
    expect(social.getSocialState().friends).toHaveLength(1);
  });

  it('an unreachable server with no cache ends the loading state (the browser still says online)', async () => {
    const social = await socialFor(signedIn(A));
    server.offline(true);
    await social.refreshSocial();
    expect(social.getSocialState()).toMatchObject({ status: 'error', error: 'offline', savedAt: null, circlesLoaded: false, circlesFailed: true, sharesFailed: true });
    server.offline(false);
    await social.refreshSocial();
    expect(social.getSocialState()).toMatchObject({ status: 'ready', error: null, circlesLoaded: true, circlesFailed: false });
  });

  it('a load error is reported and the other parts still load', async () => {
    const social = await socialFor(signedIn(A));
    server.failNext('listFriends', 'other');
    await social.refreshSocial();
    expect(social.getSocialState()).toMatchObject({ status: 'error', error: 'other', profile: { displayName: 'Ana' }, circlesLoaded: true });
    server.failNext('getMyProfile', 'auth');
    await social.refreshSocial();
    expect(social.getSocialState()).toMatchObject({ status: 'error', error: 'auth' });
    await social.refreshSocial();
    expect(social.getSocialState()).toMatchObject({ status: 'ready', error: null });
  });
});

describe('actions', () => {
  it('send a request and pick the message by kind', async () => {
    const social = await socialFor(signedIn(A));
    const code = (await server.as(B).getMyProfile()).friendCode;
    expect(await social.sendFriendRequest({ code })).toEqual({ ok: true, value: 'sent' });
    expect(social.getSocialState().friends).toMatchObject([{ direction: 'outgoing', displayName: 'Bea' }]);
    const own = (await server.as(A).getMyProfile()).friendCode;
    expect(await social.sendFriendRequest({ code: own })).toMatchObject({ ok: false, kind: 'invalid', message: 'That’s your own code.' });
    expect(await social.sendFriendRequest({ code: 'ZZZZZZZZ' })).toMatchObject({ message: 'No one has that code. Check it and try again.' });
  });

  it('privacy changes show at once and go back on failure', async () => {
    const social = await socialFor(signedIn(A));
    await social.refreshSocial();
    server.failNext('updateMyProfile', 'other');
    const pending = social.setPrivacy({ showStreak: false });
    expect(social.getSocialState().profile?.showStreak).toBe(false);
    expect(await pending).toMatchObject({ ok: false, message: 'Couldn’t save that. Try again.' });
    expect(social.getSocialState().profile?.showStreak).toBe(true);
    expect(await social.setPrivacy({ showStreak: false })).toMatchObject({ ok: true });
    expect((await server.as(A).getMyProfile()).showStreak).toBe(false);
  });

  it('usernames: checked first, taken, and cleared with search off', async () => {
    await server.as(B).updateMyProfile({ username: 'taken_name' });
    const social = await socialFor(signedIn(A));
    expect(await social.saveUsername('no')).toMatchObject({ ok: false, message: 'Use 3 to 20 lowercase letters, numbers or underscores.' });
    expect(await social.saveUsername('Taken_Name')).toMatchObject({ ok: false, code: '23505', message: 'That username is taken.' });
    expect(await social.saveUsername(' Ana_C ')).toMatchObject({ ok: true });
    await social.setPrivacy({ searchable: true });
    expect(await social.saveUsername('  ')).toMatchObject({ ok: true });
    expect(await server.as(A).getMyProfile()).toMatchObject({ username: null, searchable: false });
  });

  it('join a circle and get its name', async () => {
    const id = await server.as(B).createCircle('Night owls');
    const token = (await server.as(B).getCircle(id)).inviteToken!;
    const social = await socialFor(signedIn(A));
    const joined = await social.joinCircle(token);
    expect(joined).toMatchObject({ ok: true, id, value: { name: 'Night owls' } });
    expect(social.getSocialState().circles).toEqual([{ id, name: 'Night owls', color: 'rust', mascot: 'plain' }]);
    expect(await social.joinCircle('f'.repeat(64))).toMatchObject({ ok: false, message: 'This invite link doesn’t work. Ask for a new one.' });
  });
});

describe('formatSavedAt', () => {
  it('says how old the list is', async () => {
    const { formatSavedAt } = await socialFor({ status: 'guest' });
    const now = new Date(2026, 10, 19, 15, 30).getTime();
    expect(formatSavedAt(now - 30_000, now)).toBe('just now');
    expect(formatSavedAt(now - 60_000, now)).toBe('1 minute ago');
    expect(formatSavedAt(now - 59 * 60_000, now)).toBe('59 minutes ago');
    expect(formatSavedAt(new Date(2026, 10, 19, 9, 5).getTime(), now)).toBe('today at 9:05');
    expect(formatSavedAt(new Date(2026, 10, 18, 23, 0).getTime(), now)).toBe('yesterday');
    expect(formatSavedAt(new Date(2026, 10, 10, 8, 0).getTime(), now)).toBe(formatShortDate('2026-11-10'));
  });
});

describe('pending link', () => {
  it('is saved for guests only, expires after 24 hours and is cleared after use', async () => {
    const social = await socialFor({ status: 'guest' });
    const now = Date.now();
    expect(social.savePendingLink('circle', 'a'.repeat(64), now)).toBe(true);
    expect(social.getPendingLink(now + 1000)).toEqual({ kind: 'circle', value: 'a'.repeat(64), savedAt: now });
    expect(social.getPendingLink(now + 24 * 60 * 60 * 1000)).toBeNull();
    expect(localStorage.getItem('margin:social:pending')).toBeNull();

    social.savePendingLink('friend', 'ABCD2345', now);
    social.clearPendingLink();
    expect(social.getPendingLink(now)).toBeNull();

    const signed = await socialFor(signedIn(A));
    expect(signed.savePendingLink('share', 'b'.repeat(64), now)).toBe(false);
    expect(signed.getPendingLink(now)).toBeNull();
  });

  it('drops a broken entry', async () => {
    localStorage.setItem('margin:social:pending', JSON.stringify({ kind: 'other', value: 'x', savedAt: Date.now() }));
    const social = await socialFor({ status: 'guest' });
    expect(social.getPendingLink()).toBeNull();
    expect(localStorage.getItem('margin:social:pending')).toBeNull();
  });
});

describe('links', () => {
  it('finds the token in a pasted invite link and cleans friend codes', async () => {
    const { extractToken, cleanCode, isToken } = await socialFor({ status: 'guest' });
    const token = 'ab'.repeat(32);
    expect(extractToken(`https://example.com/friends?join=${token}`)).toBe(token);
    expect(extractToken(`https://example.com/join/${token}?s=k3x9q`)).toBe(token);
    expect(extractToken(`  ${token.toUpperCase()} `)).toBe(token);
    expect(extractToken('https://example.com/friends?join=abc')).toBeNull();
    expect(extractToken(`${token}0`)).toBeNull();
    expect(isToken(token)).toBe(true);
    expect(cleanCode(' abcd2345 ')).toBe('ABCD2345');
    expect(cleanCode('<script>')).toBeNull();
    expect(cleanCode(null)).toBeNull();
  });
});
