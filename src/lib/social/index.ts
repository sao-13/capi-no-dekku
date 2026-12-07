import { useEffect, useSyncExternalStore } from 'react';
import { BACKEND, getSupabase } from '../backend';
import { getAccount, getFakeServer, onAccountChange, useAccount, type Account } from '../auth';
import { addDays, dayKey, formatShortDate, plural, todayKey } from '../dates';
import { checkUsername } from '../nameFilter';
import { shownName } from '../profile';
import { showToast } from '../toast';
import type { SocialApi } from './api';
import { FakeSocialServer } from './fakeSocial';
import { SupabaseSocial } from './supabaseSocial';
import {
  isSocialError,
  toAccessory,
  type CircleDetail,
  type CircleStyle,
  type CircleSummary,
  type DeckShare,
  type FriendRow,
  type MyProfile,
  type MyStats,
  type ProfilePatch,
  type ReportInput,
  type SharedDeck,
  type SocialErrorKind,
} from './types';

export type { SocialApi } from './api';
export * from './types';

/* Gate */

export type SocialGate = { mode: 'unavailable' } | { mode: 'guest' } | { mode: 'offline'; userId: string } | { mode: 'online'; userId: string };

/** Signed in and offline is not blocked: the page shows the cached friends. */
export function socialGate(account: Account, online: boolean): SocialGate {
  if (account.status === 'unavailable') return { mode: 'unavailable' };
  if (account.status === 'guest') return { mode: 'guest' };
  return online ? { mode: 'online', userId: account.userId } : { mode: 'offline', userId: account.userId };
}

const isOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false;

function subscribeOnline(listener: () => void) {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener('online', listener);
  window.addEventListener('offline', listener);
  return () => {
    window.removeEventListener('online', listener);
    window.removeEventListener('offline', listener);
  };
}

export function useOnline(): boolean {
  return useSyncExternalStore(subscribeOnline, isOnline);
}

export function useSocialGate(): SocialGate {
  return socialGate(useAccount(), useOnline());
}

/* Which API */

export const FAKE_SOCIAL_KEY = 'margin:fake-social';
type ApiFactory = (userId: string) => SocialApi | null | Promise<SocialApi | null>;

let factory: ApiFactory | null = null;
let fakeSocialServer: FakeSocialServer | null = null;
let cachedApi: { userId: string; api: Promise<SocialApi | null> } | null = null;

async function defaultApi(userId: string): Promise<SocialApi | null> {
  if (BACKEND === 'supabase') {
    const client = await getSupabase();
    return client ? new SupabaseSocial(client, userId) : null;
  }
  if (!import.meta.env.DEV) return null;
  const remote = getFakeServer();
  if (!remote) return null;
  fakeSocialServer ??= new FakeSocialServer(remote, { persistKey: FAKE_SOCIAL_KEY });
  fakeSocialServer.ensureProfile(userId, shownName());
  return fakeSocialServer.as(userId);
}

function apiFor(userId: string): Promise<SocialApi | null> {
  if (cachedApi?.userId === userId) return cachedApi.api;
  const api = Promise.resolve()
    .then(() => (factory ? factory(userId) : defaultApi(userId)))
    .catch(() => null);
  const entry = { userId, api };
  cachedApi = entry;
  // Never keep a missing API: the next call tries again.
  void api.then((a) => {
    if (!a && cachedApi === entry) cachedApi = null;
  });
  return api;
}

/** Tests: use this factory instead of choosing from the environment; null goes back to the default. */
export function configureSocialApi(next: ApiFactory | null): void {
  factory = next;
  cachedApi = null;
}

/* Cache */

export const CACHE_KEY = 'margin:social:cache';

interface CacheFile {
  v: 1;
  userId: string;
  savedAt: number;
  profile: MyProfile;
  friends: FriendRow[];
}

function readCache(userId: string): CacheFile | null {
  try {
    const raw = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as Partial<CacheFile> | null;
    if (!raw || raw.v !== 1 || raw.userId !== userId || typeof raw.savedAt !== 'number') return null;
    if (!raw.profile || typeof raw.profile.friendCode !== 'string' || !Array.isArray(raw.friends)) return null;
    // Caches from before accessories have none.
    return {
      ...(raw as CacheFile),
      profile: { ...raw.profile, accessory: toAccessory(raw.profile.accessory) },
      friends: raw.friends.map((f) => ({ ...f, accessory: toAccessory(f.accessory) })),
    };
  } catch {
    return null;
  }
}

function removeCache() {
  try {
    localStorage.removeItem(CACHE_KEY);
  } catch {
    // Nothing to remove.
  }
}

function writeCache(userId: string, savedAt: number, profile: MyProfile, friends: FriendRow[]) {
  // Accepted friends and pending requests only: no blocked rows, circles, shares or tokens.
  const kept = friends.filter((f) => f.status === 'accepted' || f.status === 'pending');
  const file: CacheFile = { v: 1, userId, savedAt, profile, friends: kept };
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(file));
  } catch {
    // Storage full: the list just isn't kept for offline.
  }
}

/* Store */

export interface SocialState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  /** Why the last load failed, when status is 'error'. */
  error: SocialErrorKind | null;
  profile: MyProfile | null;
  stats: MyStats | null;
  friends: FriendRow[];
  circles: CircleSummary[];
  shares: DeckShare[];
  /** Whether circles and shares were loaded in this visit (they are never cached), or their last load failed. */
  circlesLoaded: boolean;
  sharesLoaded: boolean;
  circlesFailed: boolean;
  sharesFailed: boolean;
  /** When the shown friends/profile were last fetched (cache or live). */
  savedAt: number | null;
  fromCache: boolean;
}

function freshState(cache: CacheFile | null): SocialState {
  return {
    status: 'idle',
    error: null,
    profile: cache?.profile ?? null,
    stats: null,
    friends: cache?.friends ?? [],
    circles: [],
    shares: [],
    circlesLoaded: false,
    sharesLoaded: false,
    circlesFailed: false,
    sharesFailed: false,
    savedAt: cache?.savedAt ?? null,
    fromCache: cache !== null,
  };
}

let userId: string | null = null;
let generation = 0;
let state: SocialState = freshState(null);
let lastRefreshAt = 0;
/** Both parts of the cache were fetched live in this visit. */
let live = { profile: false, friends: false };
const listeners = new Set<() => void>();

function set(patch: Partial<SocialState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

/** Follows the account: a different person or a sign-out drops the state, the API and the cache. */
function syncAccount() {
  const account = getAccount();
  const next = account.status === 'signed-in' ? account.userId : null;
  if (next === userId) return;
  userId = next;
  generation++;
  cachedApi = null;
  lastRefreshAt = 0;
  live = { profile: false, friends: false };
  const cache = next ? readCache(next) : null;
  if (!cache) removeCache();
  state = freshState(cache);
  for (const listener of listeners) listener();
}

syncAccount();
onAccountChange(syncAccount);

export const getSocialState = (): SocialState => state;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSocial(): SocialState {
  return useSyncExternalStore(subscribe, getSocialState);
}

type Section = 'profile' | 'stats' | 'friends' | 'circles' | 'shares';
const ALL: Section[] = ['profile', 'stats', 'friends', 'circles', 'shares'];
const seqs: Record<Section, number> = { profile: 0, stats: 0, friends: 0, circles: 0, shares: 0 };

const kindOf = (error: unknown): SocialErrorKind => (isSocialError(error) ? error.kind : 'other');

/** Loads the sections in parallel; one failure doesn't blank the others. A newer load of a section wins. */
async function load(sections: Section[]): Promise<void> {
  const user = userId;
  if (!user) return;
  const gen = generation;
  const main = sections.includes('profile') || sections.includes('friends');
  if (!isOnline()) {
    if (main) set({ fromCache: state.savedAt !== null, status: state.savedAt !== null ? 'ready' : 'idle' });
    return;
  }
  const mine = Object.fromEntries(sections.map((s) => [s, ++seqs[s]])) as Partial<Record<Section, number>>;
  if (main) {
    lastRefreshAt = Date.now();
    if (state.status !== 'ready' || state.fromCache) set({ status: 'loading' });
  }
  const api = await apiFor(user);
  if (gen !== generation) return;
  if (!api) {
    if (main) set({ status: 'error', error: 'other' });
    return;
  }
  const run: Record<Section, () => Promise<unknown>> = {
    profile: () => api.getMyProfile(),
    stats: () => api.getMyStats(),
    friends: () => api.listFriends(),
    circles: () => api.listCircles(),
    shares: () => api.listMyShares(),
  };
  const results = await Promise.allSettled(sections.map((s) => run[s]()));
  if (gen !== generation) return;

  const patch: Partial<SocialState> = {};
  let failure: SocialErrorKind | null = null;
  sections.forEach((section, i) => {
    if (mine[section] !== seqs[section]) return;
    const result = results[i];
    if (result.status === 'rejected') {
      if (section === 'profile' || section === 'friends') failure ??= kindOf(result.reason);
      else if (section === 'circles') patch.circlesFailed = true;
      else if (section === 'shares') patch.sharesFailed = true;
      return;
    }
    if (section === 'profile') {
      patch.profile = result.value as MyProfile;
      live.profile = true;
    } else if (section === 'stats') patch.stats = result.value as MyStats;
    else if (section === 'friends') {
      patch.friends = result.value as FriendRow[];
      live.friends = true;
    } else if (section === 'circles') {
      patch.circles = result.value as CircleSummary[];
      patch.circlesLoaded = true;
      patch.circlesFailed = false;
    } else {
      patch.shares = result.value as DeckShare[];
      patch.sharesLoaded = true;
      patch.sharesFailed = false;
    }
  });
  if (main) {
    const gotMain = patch.profile !== undefined || patch.friends !== undefined;
    if (gotMain) {
      patch.savedAt = Date.now();
      patch.fromCache = false;
    }
    if (failure === 'offline' && (state.savedAt !== null || gotMain)) {
      // The server couldn't be reached (the browser may still say online): keep showing what we have.
      patch.status = 'ready';
      patch.fromCache = true;
    } else if (failure) {
      patch.status = 'error';
      patch.error = failure;
    } else {
      patch.status = 'ready';
      patch.error = null;
    }
  }
  set(patch);
  if (live.profile && live.friends && state.profile && (patch.profile !== undefined || patch.friends !== undefined)) {
    writeCache(user, state.savedAt ?? Date.now(), state.profile, state.friends);
  }
}

/** Profile, stats, friends, circles and share links. */
export function refreshSocial(): Promise<void> {
  return load(ALL);
}

/**
 * The Friends page's refresh triggers: on mount, when the connection comes back, and on window
 * focus once the last refresh is over a minute old. No polling.
 */
export function useSocialAutoRefresh(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    void refreshSocial();
    const onOnline = () => void refreshSocial();
    const onFocus = () => {
      if (Date.now() - lastRefreshAt > 60_000) void refreshSocial();
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('focus', onFocus);
    };
  }, [enabled]);
}

/** "just now", "5 minutes ago", "today at 9:05", "yesterday", or a short date. */
export function formatSavedAt(savedAt: number, now: number): string {
  const minutes = Math.floor((now - savedAt) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${plural(minutes, 'minute')} ago`;
  const saved = new Date(savedAt);
  const day = dayKey(saved);
  const today = dayKey(new Date(now));
  if (day === today) return `today at ${saved.getHours()}:${String(saved.getMinutes()).padStart(2, '0')}`;
  if (day === addDays(today, -1)) return 'yesterday';
  return formatShortDate(day);
}

/* Actions */

export type Fail = { ok: false; kind: SocialErrorKind; code?: string; message: string };

export const OFFLINE_MESSAGE = 'You’re offline. Try again when you’re back online.';
export const AUTH_MESSAGE = 'Sign in again to use this.';

type Messages = Partial<Record<SocialErrorKind, string>> & { other: string };

function fail(kind: SocialErrorKind, messages: Messages, code?: string): Fail {
  const message = messages[kind] ?? (kind === 'offline' ? OFFLINE_MESSAGE : kind === 'auth' ? AUTH_MESSAGE : messages.other);
  return { ok: false, kind, ...(code && { code }), message };
}

/** Runs one call, then reloads what it changed. Never throws. */
async function act<T>(call: (api: SocialApi) => Promise<T>, messages: Messages, after: Section[] = []): Promise<{ ok: true; value: T } | Fail> {
  const user = userId;
  if (!user) return fail('auth', messages);
  if (!isOnline()) return fail('offline', messages);
  const gen = generation;
  const api = await apiFor(user);
  if (!api || gen !== generation) return fail('other', messages);
  let value: T;
  try {
    value = await call(api);
  } catch (error) {
    return fail(kindOf(error), messages, isSocialError(error) ? error.code : undefined);
  }
  if (after.length) await load(after);
  return { ok: true, value };
}

export type RequestOutcome = 'sent' | 'accepted' | 'already_friends';

export const REQUEST_RESULT: Record<RequestOutcome, string> = {
  sent: 'Request sent.',
  accepted: 'You’re now friends.',
  already_friends: 'You’re already friends.',
};

export function sendFriendRequest(by: { code: string } | { username: string }) {
  const byName = 'username' in by;
  return act((api) => api.sendFriendRequest(by), {
    not_found: byName ? 'No one has that username.' : 'No one has that code. Check it and try again.',
    invalid: byName ? 'That’s your own username.' : 'That’s your own code.',
    limit: 'You’ve sent a lot of requests today. Try again tomorrow.',
    other: 'Couldn’t send the request. Try again in a moment.',
  }, ['friends']);
}

export function respondFriendRequest(friendshipId: string, accept: boolean) {
  return act((api) => api.respondFriendRequest(friendshipId, accept), {
    not_found: 'This request isn’t there anymore.',
    other: 'Couldn’t answer the request. Try again in a moment.',
  }, ['friends']);
}

export function removeFriend(friendshipId: string) {
  return act((api) => api.removeFriend(friendshipId), { other: 'Couldn’t remove them. Try again in a moment.' }, ['friends']);
}

export function blockFriend(friendshipId: string) {
  return act((api) => api.blockFriend(friendshipId), { other: 'Couldn’t block them. Try again in a moment.' }, ['friends']);
}

export function searchUsernames(query: string) {
  return act((api) => api.searchProfiles(query), { other: 'Couldn’t search right now. Try again in a moment.' });
}

/** Saves at once and shows the change right away; a failure puts the old value back. */
export async function setPrivacy(patch: ProfilePatch) {
  const before = state.profile;
  if (before && isOnline()) set({ profile: { ...before, ...patch } });
  const result = await act((api) => api.updateMyProfile(patch), { other: 'Couldn’t save that. Try again.' }, ['profile']);
  if (!result.ok && before && state.profile) {
    const reverted = { ...state.profile };
    for (const key of Object.keys(patch) as (keyof ProfilePatch)[]) (reverted as unknown as Record<string, unknown>)[key] = before[key];
    set({ profile: reverted });
  }
  return result;
}

/** A blank username clears it and turns search off. */
export async function saveUsername(raw: string) {
  if (!raw.trim()) return setUsername({ username: null, searchable: false });
  const checked = checkUsername(raw);
  if (!checked.ok) return { ok: false as const, kind: 'invalid' as const, message: checked.message };
  return setUsername({ username: checked.value });
}

async function setUsername(patch: ProfilePatch) {
  const result = await act((api) => api.updateMyProfile(patch), {
    invalid: 'Try a different username.',
    other: 'Couldn’t save your username. Try again in a moment.',
  }, ['profile']);
  if (!result.ok && result.code === '23505') return { ...result, message: 'That username is taken.' };
  return result;
}

export function createCircle(name: string, style: CircleStyle) {
  return act((api) => api.createCircle(name, style), {
    invalid: 'Try a different name.',
    limit: 'You can own up to 10 circles.',
    other: 'Couldn’t make the circle. Try again in a moment.',
  }, ['circles']);
}

/** Owner only: rename and restyle. Reloads the circle list. */
export function updateCircle(circleId: string, name: string, style: CircleStyle) {
  return act((api) => api.updateCircle(circleId, name, style), {
    invalid: 'Try a different name.',
    not_found: 'Only the owner can change this circle.',
    other: 'Couldn’t save the circle. Try again in a moment.',
  }, ['circles']);
}

export function loadCircle(circleId: string) {
  return act((api) => api.getCircle(circleId), {
    not_found: 'This circle isn’t there anymore.',
    other: 'Couldn’t load this circle. Try again in a moment.',
  });
}

/** The circle streak, today's count and this week's cards, by the local date. */
export function loadCircleBoard(circleId: string) {
  return act((api) => api.getCircleBoard(circleId, todayKey()), { other: 'Couldn’t load the leaderboard. Try again in a moment.' });
}

export function loadCircleDecks(circleId: string) {
  return act((api) => api.listCircleDecks(circleId), { other: 'Couldn’t load the shared decks. Try again in a moment.' });
}

export function shareDeckToCircle(circleId: string, deckId: string) {
  return act((api) => api.shareDeckToCircle(circleId, deckId), {
    invalid: 'This deck’s name can’t be shared. Rename the deck, then try again.',
    not_found: 'This deck hasn’t synced yet. Wait until it says Synced, then try again.',
    limit: 'This circle has 30 shared decks. Take one off first.',
    other: 'Couldn’t share the deck. Try again in a moment.',
  });
}

export function unshareCircleDeck(circleDeckId: string) {
  return act((api) => api.unshareCircleDeck(circleDeckId), { other: 'Couldn’t take the deck off. Try again in a moment.' });
}

export function getCircleDeck(circleDeckId: string): Promise<{ ok: true; value: SharedDeck } | Fail> {
  return act((api) => api.getCircleDeck(circleDeckId), {
    not_found: 'This deck isn’t shared here anymore.',
    other: 'Couldn’t copy the deck. Try again in a moment.',
  });
}

export function rotateCircleInvite(circleId: string) {
  return act((api) => api.rotateCircleInvite(circleId), { other: 'Couldn’t make a new link. Try again in a moment.' });
}

/** Joins, then reads the circle's name for the toast. */
export async function joinCircle(token: string): Promise<{ ok: true; value: CircleDetail | null; id: string } | Fail> {
  const joined = await act((api) => api.joinCircle(token), {
    not_found: 'This invite link doesn’t work. Ask for a new one.',
    limit: 'This circle is full (30 people).',
    other: 'Couldn’t join the circle. Try again in a moment.',
  }, ['circles']);
  if (!joined.ok) return joined;
  const detail = await loadCircle(joined.value);
  return { ok: true, value: detail.ok ? detail.value : null, id: joined.value };
}

export function leaveCircle(circleId: string) {
  return act((api) => api.leaveCircle(circleId), { other: 'Couldn’t leave the circle. Try again in a moment.' }, ['circles']);
}

export function removeCircleMember(memberId: string) {
  return act((api) => api.removeCircleMember(memberId), { other: 'Couldn’t remove them. Try again in a moment.' });
}

export const SHARE_NAME_MESSAGE = 'This deck’s name can’t be used for a share link. Rename the deck, then try again.';

export function refreshShares(): Promise<void> {
  return load(['shares']);
}

export function createDeckShare(deckId: string) {
  return act((api) => api.createDeckShare(deckId), {
    invalid: SHARE_NAME_MESSAGE,
    not_found: 'This deck hasn’t synced yet. Wait until it says Synced, then try again.',
    limit: 'You have 50 share links. Stop sharing one first.',
    other: 'Couldn’t make the link. Try again in a moment.',
  }, ['shares']);
}

export function revokeDeckShare(shareId: string) {
  return act((api) => api.revokeDeckShare(shareId), { other: 'Couldn’t stop sharing. Try again in a moment.' }, ['shares']);
}

export function getSharedDeck(token: string): Promise<{ ok: true; value: SharedDeck } | Fail> {
  return act((api) => api.getSharedDeck(token), { other: 'Couldn’t open this link. Try again in a moment.' });
}

export function submitReport(report: ReportInput) {
  return act((api) => api.submitReport(report), {
    limit: 'You’ve sent a lot of reports today. Try again tomorrow.',
    not_found: 'This can’t be reported anymore.',
    other: 'Couldn’t send the report. Try again in a moment.',
  });
}

/* Links */

const TOKEN_RE = /^[0-9a-f]{64}$/;
export const isToken = (value: string): boolean => TOKEN_RE.test(value);

/** The 64-hex token in a pasted invite link (or a bare token), or null. */
export function extractToken(text: string): string | null {
  const m = /(?:^|[^0-9a-f])([0-9a-f]{64})(?![0-9a-f])/.exec(text.trim().toLowerCase());
  return m ? m[1] : null;
}

/** A friend code from a link: letters and digits only, upper-cased. */
export function cleanCode(raw: string | null): string | null {
  const v = raw?.trim() ?? '';
  return /^[A-Za-z0-9]{1,40}$/.test(v) ? v.toUpperCase() : null;
}

const origin = () => (typeof location === 'undefined' ? '' : location.origin);
export const friendInviteLink = (code: string) => `${origin()}/friends?add=${encodeURIComponent(code)}`;
// Links shared before /join existed (`/friends?join=`) still work on the Friends page.
export const circleInviteLink = (token: string) => `${origin()}/join/${token}`;
/** `title` rides along as `?d=` so link previews and signed-out visitors can show the deck's name. */
export const shareLink = (token: string, title?: string) => `${origin()}/share/${token}${title ? `?d=${encodeURIComponent(title)}` : ''}`;

/** A random `s` on this site's links, so each copy can show a different share picture (middleware.ts). */
export function freshLink(text: string, base = origin()): string {
  if (!base || !text.startsWith(`${base}/`)) return text;
  return `${text}${text.includes('?') ? '&' : '?'}s=${Math.random().toString(36).slice(2, 8)}`;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(freshLink(text));
    showToast('Copied.');
    return true;
  } catch {
    showToast('Couldn’t copy. Select the text and copy it yourself.', { tone: 'error' });
    return false;
  }
}

/* Pending link (a guest opened an invite or share link before signing in) */

export const PENDING_KEY = 'margin:social:pending';
const PENDING_TTL = 24 * 60 * 60 * 1000;

export interface PendingLink {
  kind: 'friend' | 'circle' | 'share';
  value: string;
  savedAt: number;
}

/** Guests only. Returns whether it was saved. */
export function savePendingLink(kind: PendingLink['kind'], value: string, now = Date.now()): boolean {
  if (getAccount().status !== 'guest') return false;
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify({ kind, value, savedAt: now } satisfies PendingLink));
    return true;
  } catch {
    return false;
  }
}

export function getPendingLink(now = Date.now()): PendingLink | null {
  try {
    const raw = JSON.parse(localStorage.getItem(PENDING_KEY) ?? 'null') as Partial<PendingLink> | null;
    if (!raw) return null;
    const valid =
      (raw.kind === 'friend' || raw.kind === 'circle' || raw.kind === 'share') &&
      typeof raw.value === 'string' &&
      typeof raw.savedAt === 'number' &&
      now - raw.savedAt < PENDING_TTL;
    if (!valid) {
      clearPendingLink();
      return null;
    }
    return raw as PendingLink;
  } catch {
    clearPendingLink();
    return null;
  }
}

export function clearPendingLink(): void {
  try {
    localStorage.removeItem(PENDING_KEY);
  } catch {
    // Nothing to remove.
  }
}
