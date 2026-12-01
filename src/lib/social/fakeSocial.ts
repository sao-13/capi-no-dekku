import { isoToMicro } from '../sync/mapping';
import { microToIso, type FakeServer } from '../sync/fakeRemote';
import { nameProblem, usernameProblem } from '../nameFilter';
import { uid } from '../repo/uuid';
import type { SocialApi } from './api';
import { shareTitle } from './share';
import {
  ACCESSORIES,
  SocialError,
  toAccessory,
  type CircleBoard,
  type CircleDeck,
  CIRCLE_COLORS,
  CIRCLE_MASCOTS,
  toCircleColor,
  toCircleMascot,
  type CircleColor,
  type CircleMascot,
  type CircleStyle,
  type CircleDetail,
  type CircleSummary,
  type DeckShare,
  type FriendRow,
  type MyProfile,
  type MyStats,
  type ProfilePatch,
  type ReportInput,
  type ReportKind,
  type ReportReason,
  type SharedDeck,
  type SocialErrorKind,
  type Stats,
} from './types';

/**
 * An in-memory social server that mirrors the SQL bodies in 20261119000100 (profiles),
 * 20261119000400 (friends, circles) and 20261119000500 (shares, reports). Decks, cards and stats
 * come from the FakeServer that sync uses. Tests and `VITE_BACKEND=fake` in DEV.
 */

export type SocialMethod = keyof SocialApi;

const DAY_MICRO = 86_400_000_000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const TOKEN = /^[0-9a-f]{64}$/;
const REPORT_KINDS: ReportKind[] = ['friend', 'circle_member', 'circle', 'deck_share', 'circle_deck'];
const REPORT_REASONS: ReportReason[] = ['spam', 'harassment', 'inappropriate_name', 'inappropriate_content', 'other'];
const chars = (s: string) => [...s].length;
const utcDay = (micro: number) => microToIso(micro).slice(0, 10);
const addDay = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** Monday of the week holding `day`. */
const weekStart = (day: string) => addDay(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));

interface ProfileRow extends MyProfile {
  id: string;
}

interface FriendshipRow {
  id: string;
  requester: string;
  addressee: string;
  status: 'pending' | 'accepted' | 'blocked';
  blockedBy: string | null;
  createdAt: number;
}

interface CircleRow {
  id: string;
  ownerId: string;
  name: string;
  inviteToken: string;
  createdAt: number;
  /** Missing on circles saved before colours, like a null column. */
  color?: CircleColor | null;
  mascot?: CircleMascot;
}

interface MemberRow {
  id: string;
  circleId: string;
  userId: string;
  role: 'owner' | 'member';
  joinedAt: number;
}

interface ShareRow {
  id: string;
  ownerId: string;
  deckId: string;
  token: string;
  title: string;
  createdAt: number;
  revokedAt: number | null;
}

interface CircleDeckRow {
  id: string;
  circleId: string;
  sharerId: string;
  deckId: string;
  title: string;
  createdAt: number;
}

export interface ReportRow {
  id: string;
  reporterId: string;
  kind: ReportKind;
  ref: string;
  targetUserId: string | null;
  reason: ReportReason;
  details: string;
  createdAt: number;
}

interface State {
  profiles: Record<string, ProfileRow>;
  friendships: FriendshipRow[];
  circles: CircleRow[];
  members: MemberRow[];
  shares: ShareRow[];
  circleDecks: CircleDeckRow[];
  reports: ReportRow[];
}

const emptyState = (): State => ({ profiles: {}, friendships: [], circles: [], members: [], shares: [], circleDecks: [], reports: [] });

const invalid = (message: string, code = '22023') => new SocialError('invalid', message, code);
const notFound = (message: string) => new SocialError('not_found', message, 'P0002');
const limit = (message: string) => new SocialError('limit', message, '54000');

function randomCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (b) => CODE_ALPHABET[b % 32]).join('');
}

const newToken = () => (uid() + uid()).replace(/-/g, '');
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const samePair = (f: FriendshipRow, a: string, b: string) => (f.requester === a && f.addressee === b) || (f.requester === b && f.addressee === a);
const party = (f: FriendshipRow, user: string) => f.requester === user || f.addressee === user;

export class FakeSocialServer {
  private state: State = emptyState();
  private failures: Partial<Record<SocialMethod, SocialErrorKind[]>> = {};
  private isOffline = false;

  constructor(
    readonly remote: FakeServer,
    private readonly opts: { persistKey?: string } = {},
  ) {
    this.load();
  }

  as(userId: string): SocialApi {
    this.ensureProfile(userId);
    return new FakeSocial(this, userId);
  }

  /** Like handle_new_user: a profile with a unique friend code. A valid name replaces the current one. */
  ensureProfile(userId: string, displayName?: string): void {
    const name = displayName?.trim();
    const existing = this.state.profiles[userId];
    if (existing) {
      if (name && !nameProblem(name) && existing.displayName !== name) {
        existing.displayName = name;
        this.save();
      }
      return;
    }
    const codes = new Set(Object.values(this.state.profiles).map((p) => p.friendCode));
    let friendCode = randomCode();
    while (codes.has(friendCode)) friendCode = randomCode();
    this.state.profiles[userId] = {
      id: userId,
      displayName: name && !nameProblem(name) ? name : 'Learner',
      username: null,
      searchable: false,
      friendCode,
      showStreak: true,
      showLevel: true,
      showAccuracy: true,
      showWeeklyCards: false,
      accessory: 'none',
    };
    this.save();
  }

  /* Failure injection */

  failNext(method: SocialMethod, kind: SocialErrorKind, times = 1) {
    (this.failures[method] ??= []).push(...Array<SocialErrorKind>(times).fill(kind));
  }

  offline(on: boolean) {
    this.isOffline = on;
  }

  /** Stored reports (tests). */
  get reports(): ReportRow[] {
    return structuredClone(this.state.reports);
  }

  /** One request: offline, injected failures, the session, then a transaction on a copy. */
  async run<T>(method: SocialMethod, userId: string, body: (s: State, now: number) => T): Promise<T> {
    await Promise.resolve();
    if (this.isOffline) throw new SocialError('offline', 'offline');
    const failure = this.failures[method]?.shift();
    if (failure) throw new SocialError(failure, `injected ${failure}`);
    if (!this.remote.hasSession(userId)) throw new SocialError('auth', 'not signed in', '42501');
    const now = this.remote.clock.start();
    const draft = structuredClone(this.state);
    const result = body(draft, now);
    this.state = draft;
    this.save();
    return structuredClone(result);
  }

  /* Helpers shared by the RPC bodies */

  profile(s: State, userId: string): ProfileRow {
    const p = s.profiles[userId];
    if (!p) throw new SocialError('auth', 'no profile', '42501');
    return p;
  }

  /** private.shared_stats: what the user's show_* flags allow. */
  sharedStats(s: State, userId: string): Stats {
    const p = s.profiles[userId];
    const st = this.remote.userStats(userId);
    return {
      currentStreak: p?.showStreak ? st.current_streak : null,
      level: p?.showLevel ? st.level : null,
      totalExp: p?.showLevel ? st.total_exp : null,
      accuracy30d: p?.showAccuracy ? st.accuracy_30d : null,
      cards7d: p?.showWeeklyCards ? st.cards_7d : null,
    };
  }

  isMember(s: State, circleId: string, userId: string): boolean {
    return s.members.some((m) => m.circleId === circleId && m.userId === userId);
  }

  liveDecks(ownerId: string) {
    return this.remote.rows('decks').filter((d) => d.user_id === ownerId && d.deleted_at === null);
  }

  liveCards(ownerId: string) {
    return this.remote.rows('cards').filter((c) => c.user_id === ownerId && c.deleted_at === null);
  }

  /** private.deck_payload: the get_shared_deck body for one live deck, or null. */
  deckPayload(ownerId: string, deckId: string): SharedDeck | null {
    const decks = this.liveDecks(ownerId);
    const deck = decks.find((d) => d.id === deckId);
    if (!deck) return null;
    const byCreated = (a: { created_at: string; id: string }, b: { created_at: string; id: string }) =>
      isoToMicro(a.created_at) - isoToMicro(b.created_at) || byText(a.id, b.id);
    const subs = decks.filter((d) => d.parent_id === deck.id).sort(byCreated);
    const keys = new Map(subs.map((d, i) => [d.id, `s${i + 1}`]));
    const cards = this.liveCards(ownerId)
      .filter((c) => c.type !== 'occlusion' && (c.deck_id === deck.id || keys.has(c.deck_id)))
      .sort(byCreated);
    return {
      deck: { name: deck.name, description: deck.description },
      subDecks: subs.map((d) => ({ key: keys.get(d.id)!, name: d.name, description: d.description })),
      cards: cards.map((c) => ({ deckKey: keys.get(c.deck_id) ?? null, type: c.type, front: c.front, back: c.back, wrong: c.wrong ?? null })),
    };
  }

  /** Drops what a member shared into a circle (the circle_members delete trigger). */
  dropMemberDecks(s: State, circleId: string, userId: string) {
    s.circleDecks = s.circleDecks.filter((d) => !(d.circleId === circleId && d.sharerId === userId));
  }

  /* Persistence (DEV only) */

  private load() {
    const key = this.opts.persistKey;
    if (!key || typeof localStorage === 'undefined') return;
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<State> | null;
      if (saved) this.state = { ...emptyState(), ...saved };
    } catch {
      this.state = emptyState();
    }
  }

  private save() {
    const key = this.opts.persistKey;
    if (!key || typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(key, JSON.stringify(this.state));
    } catch {
      // A full localStorage only loses the fake server's copy.
    }
  }
}

/** One account's view of a FakeSocialServer. */
export class FakeSocial implements SocialApi {
  constructor(
    private readonly server: FakeSocialServer,
    readonly userId: string,
  ) {}

  private run<T>(method: SocialMethod, body: (s: State, now: number) => T): Promise<T> {
    return this.server.run(method, this.userId, body);
  }

  getMyProfile(): Promise<MyProfile> {
    return this.run('getMyProfile', (s) => {
      const { id: _id, ...profile } = this.server.profile(s, this.userId);
      return { ...profile, accessory: toAccessory(profile.accessory) };
    });
  }

  updateMyProfile(patch: ProfilePatch): Promise<void> {
    return this.run('updateMyProfile', (s) => {
      const p = this.server.profile(s, this.userId);
      if (patch.username !== undefined && patch.username !== null) {
        // The CHECK on profiles.username: shape and name_allowed.
        if (patch.username !== patch.username.toLowerCase() || usernameProblem(patch.username) || nameProblem(patch.username)) {
          throw invalid('username check', '23514');
        }
        if (Object.values(s.profiles).some((o) => o.id !== this.userId && o.username === patch.username)) {
          throw invalid('username taken', '23505');
        }
      }
      // The CHECK on profiles.accessory.
      if (patch.accessory !== undefined && !ACCESSORIES.includes(patch.accessory)) throw invalid('accessory check', '23514');
      for (const key of ['username', 'searchable', 'showStreak', 'showLevel', 'showAccuracy', 'showWeeklyCards', 'accessory'] as const) {
        if (patch[key] !== undefined) (p as unknown as Record<string, unknown>)[key] = patch[key];
      }
    });
  }

  getMyStats(): Promise<MyStats> {
    return this.run('getMyStats', () => {
      const st = this.server.remote.userStats(this.userId);
      return {
        currentStreak: st.current_streak,
        longestStreak: st.longest_streak,
        totalExp: st.total_exp,
        level: st.level,
        accuracy30d: st.accuracy_30d,
        cards7d: st.cards_7d,
      };
    });
  }

  listFriends(): Promise<FriendRow[]> {
    return this.run('listFriends', (s) => {
      const me = this.userId;
      return s.friendships
        .filter((f) => party(f, me) && (f.status !== 'blocked' || f.blockedBy === me))
        .map((f): FriendRow => {
          const other = s.profiles[f.requester === me ? f.addressee : f.requester];
          const stats: Stats =
            f.status === 'accepted'
              ? this.server.sharedStats(s, other.id)
              : { currentStreak: null, level: null, totalExp: null, accuracy30d: null, cards7d: null };
          return {
            friendshipId: f.id,
            status: f.status,
            direction: f.status === 'pending' ? (f.addressee === me ? 'incoming' : 'outgoing') : null,
            displayName: other.displayName,
            username: other.username,
            accessory: toAccessory(other.accessory),
            ...stats,
          };
        })
        .sort((a, b) => byText(a.status, b.status) || byText(a.displayName, b.displayName) || byText(a.friendshipId, b.friendshipId));
    });
  }

  sendFriendRequest(by: { code: string } | { username: string }): Promise<'sent' | 'accepted' | 'already_friends'> {
    const raw = by as { code?: string; username?: string };
    return this.run('sendFriendRequest', (s, now) => {
      const me = this.userId;
      const code = raw.code?.trim().toUpperCase() || null;
      const name = raw.username?.trim().toLowerCase() || null;
      if ((code === null) === (name === null)) throw invalid('give exactly one of p_code or p_username');
      if (chars(code ?? name!) > 40) throw notFound('no learner found');
      // Rate limit first, so a block can't be told apart by hitting the limit.
      if (s.friendships.filter((f) => f.requester === me && f.createdAt > now - DAY_MICRO).length >= 30) {
        throw limit('too many friend requests today');
      }
      const target = Object.values(s.profiles).find((p) => (code ? p.friendCode === code : p.username === name && p.searchable));
      if (!target) throw notFound('no learner found');
      if (target.id === me) throw invalid('that is your own code');
      const row = s.friendships.find((f) => samePair(f, me, target.id));
      if (row) {
        if (row.status === 'blocked') return 'sent';
        if (row.status === 'accepted') return 'already_friends';
        if (row.requester === me) return 'sent';
        row.status = 'accepted';
        return 'accepted';
      }
      s.friendships.push({ id: uid(), requester: me, addressee: target.id, status: 'pending', blockedBy: null, createdAt: now });
      return 'sent';
    });
  }

  respondFriendRequest(friendshipId: string, accept: boolean): Promise<void> {
    return this.run('respondFriendRequest', (s) => {
      const row = s.friendships.find((f) => f.id === friendshipId && f.addressee === this.userId && f.status === 'pending');
      if (!row) throw notFound('request not found');
      if (accept) row.status = 'accepted';
      else s.friendships = s.friendships.filter((f) => f !== row);
    });
  }

  removeFriend(friendshipId: string): Promise<void> {
    return this.run('removeFriend', (s) => {
      const row = s.friendships.find((f) => f.id === friendshipId && party(f, this.userId) && f.status === 'accepted');
      if (!row) throw notFound('friend not found');
      s.friendships = s.friendships.filter((f) => f !== row);
    });
  }

  blockFriend(friendshipId: string): Promise<void> {
    return this.run('blockFriend', (s) => {
      const row = s.friendships.find((f) => f.id === friendshipId && party(f, this.userId));
      if (!row || (row.status === 'blocked' && row.blockedBy !== this.userId)) throw notFound('friend not found');
      if (row.status !== 'blocked') {
        row.status = 'blocked';
        row.blockedBy = this.userId;
      }
    });
  }

  searchProfiles(query: string): Promise<{ username: string; displayName: string }[]> {
    return this.run('searchProfiles', (s) => {
      const me = this.userId;
      const q = query.trim().toLowerCase();
      if (chars(q) < 3 || chars(q) > 20) throw invalid('search needs 3 to 20 characters');
      if (!/^[a-z0-9_]+$/.test(q)) return [];
      return Object.values(s.profiles)
        .filter((p) => p.searchable && p.username !== null && p.username.startsWith(q) && p.id !== me)
        .filter((p) => !s.friendships.some((f) => f.status === 'blocked' && samePair(f, me, p.id)))
        .sort((a, b) => byText(a.username!, b.username!))
        .slice(0, 10)
        .map((p) => ({ username: p.username!, displayName: p.displayName }));
    });
  }

  listCircles(): Promise<CircleSummary[]> {
    return this.run('listCircles', (s) =>
      s.circles
        .filter((c) => c.ownerId === this.userId || this.server.isMember(s, c.id, this.userId))
        .sort((a, b) => byText(a.name, b.name) || byText(a.id, b.id))
        .map((c) => ({ id: c.id, name: c.name, color: toCircleColor(c.color), mascot: toCircleMascot(c.mascot) })),
    );
  }

  createCircle(name: string, style?: CircleStyle): Promise<string> {
    return this.run('createCircle', (s, now) => {
      const v = name.trim();
      if (nameProblem(v)) throw invalid('circle name not allowed');
      const color = style?.color ?? 'rust';
      const mascot = style?.mascot ?? 'plain';
      if (!CIRCLE_COLORS.includes(color) || !CIRCLE_MASCOTS.includes(mascot)) throw invalid('unknown colour or look');
      if (s.circles.filter((c) => c.ownerId === this.userId).length >= 10) throw limit('you can own at most 10 circles');
      const id = uid();
      s.circles.push({ id, ownerId: this.userId, name: v, inviteToken: newToken(), createdAt: now, color, mascot });
      s.members.push({ id: uid(), circleId: id, userId: this.userId, role: 'owner', joinedAt: now });
      return id;
    });
  }

  updateCircle(circleId: string, name: string, style: CircleStyle): Promise<void> {
    return this.run('updateCircle', (s) => {
      const v = name.trim();
      if (nameProblem(v)) throw invalid('circle name not allowed');
      if (!CIRCLE_COLORS.includes(style.color) || !CIRCLE_MASCOTS.includes(style.mascot)) throw invalid('unknown colour or look');
      const circle = s.circles.find((c) => c.id === circleId && c.ownerId === this.userId);
      if (!circle) throw notFound('circle not found');
      Object.assign(circle, { name: v, color: style.color, mascot: style.mascot });
    });
  }

  getCircle(circleId: string): Promise<CircleDetail> {
    return this.run('getCircle', (s) => {
      if (!this.server.isMember(s, circleId, this.userId)) throw notFound('circle not found');
      const circle = s.circles.find((c) => c.id === circleId);
      if (!circle) throw notFound('circle not found');
      const isOwner = circle.ownerId === this.userId;
      return {
        id: circle.id,
        name: circle.name,
        color: toCircleColor(circle.color),
        mascot: toCircleMascot(circle.mascot),
        isOwner,
        inviteToken: isOwner ? circle.inviteToken : null,
        members: s.members
          .filter((m) => m.circleId === circleId)
          .sort((a, b) => a.joinedAt - b.joinedAt || byText(a.id, b.id))
          .map((m) => {
            const p = s.profiles[m.userId];
            return {
              memberId: m.id,
              displayName: p?.displayName ?? 'Learner',
              username: p?.username ?? null,
              accessory: toAccessory(p?.accessory),
              role: m.role,
              isMe: m.userId === this.userId,
              ...this.server.sharedStats(s, m.userId),
            };
          }),
      };
    });
  }

  getCircleBoard(circleId: string, today: string): Promise<CircleBoard> {
    return this.run('getCircleBoard', (s, now) => {
      if (!this.server.isMember(s, circleId, this.userId)) throw notFound('circle not found');
      const circle = s.circles.find((c) => c.id === circleId);
      if (!circle) throw notFound('circle not found');
      const utc = utcDay(now);
      const day = /^\d{4}-\d{2}-\d{2}$/.test(today) && today >= addDay(utc, -1) && today <= addDay(utc, 1) ? today : utc;
      const week = weekStart(day);
      const since = addDay(utcDay(circle.createdAt), -1);
      const members = s.members.filter((m) => m.circleId === circleId).sort((a, b) => a.joinedAt - b.joinedAt || byText(a.id, b.id));
      const users = new Set(members.map((m) => m.userId));
      const rows = this.server.remote.dailyStats().filter((r) => users.has(r.user_id) && r.cards_reviewed > 0);
      const active = new Set(rows.filter((r) => r.day >= since && r.day <= day).map((r) => r.day));
      let streak = 0;
      let cursor: string | null = active.has(day) ? day : active.has(addDay(day, -1)) ? addDay(day, -1) : null;
      while (cursor && active.has(cursor)) {
        streak++;
        cursor = addDay(cursor, -1);
      }
      const weekCards: Record<string, number | null> = {};
      for (const m of members) {
        const shown = m.userId === this.userId || s.profiles[m.userId]?.showWeeklyCards === true;
        weekCards[m.id] = shown ? rows.filter((r) => r.user_id === m.userId && r.day >= week && r.day <= addDay(week, 6)).reduce((n, r) => n + r.cards_reviewed, 0) : null;
      }
      return { streak, studiedToday: new Set(rows.filter((r) => r.day === day).map((r) => r.user_id)).size, weekCards };
    });
  }

  listCircleDecks(circleId: string): Promise<CircleDeck[]> {
    return this.run('listCircleDecks', (s) => {
      if (!this.server.isMember(s, circleId, this.userId)) throw notFound('circle not found');
      const isOwner = s.circles.some((c) => c.id === circleId && c.ownerId === this.userId);
      return s.circleDecks
        .filter((d) => d.circleId === circleId)
        .sort((a, b) => b.createdAt - a.createdAt || byText(a.id, b.id))
        .flatMap((d): CircleDeck[] => {
          const payload = this.server.deckPayload(d.sharerId, d.deckId);
          if (!payload) return [];
          return [
            {
              id: d.id,
              title: d.title,
              cardCount: payload.cards.length,
              sharedBy: s.profiles[d.sharerId]?.displayName ?? 'Learner',
              isMine: d.sharerId === this.userId,
              canRemove: d.sharerId === this.userId || isOwner,
            },
          ];
        });
    });
  }

  shareDeckToCircle(circleId: string, deckId: string): Promise<string> {
    return this.run('shareDeckToCircle', (s, now) => {
      if (!this.server.isMember(s, circleId, this.userId)) throw notFound('circle not found');
      const deck = this.server.liveDecks(this.userId).find((d) => d.id === deckId && d.parent_id === null);
      if (!deck) throw notFound('deck not found');
      const title = shareTitle(deck.name);
      if (nameProblem(title)) throw invalid('this deck name can not be shared');
      const existing = s.circleDecks.find((d) => d.circleId === circleId && d.deckId === deckId);
      if (existing) return existing.id;
      if (s.circleDecks.filter((d) => d.circleId === circleId).length >= 30) throw limit('at most 30 shared decks per circle');
      const id = uid();
      s.circleDecks.push({ id, circleId, sharerId: this.userId, deckId, title, createdAt: now });
      return id;
    });
  }

  unshareCircleDeck(circleDeckId: string): Promise<void> {
    return this.run('unshareCircleDeck', (s) => {
      const row = s.circleDecks.find(
        (d) =>
          d.id === circleDeckId &&
          this.server.isMember(s, d.circleId, this.userId) &&
          (d.sharerId === this.userId || s.circles.some((c) => c.id === d.circleId && c.ownerId === this.userId)),
      );
      if (!row) throw notFound('shared deck not found');
      s.circleDecks = s.circleDecks.filter((d) => d !== row);
    });
  }

  getCircleDeck(circleDeckId: string): Promise<SharedDeck> {
    return this.run('getCircleDeck', (s) => {
      const row = s.circleDecks.find((d) => d.id === circleDeckId);
      if (!row || !this.server.isMember(s, row.circleId, this.userId)) throw notFound('shared deck not found');
      const payload = this.server.deckPayload(row.sharerId, row.deckId);
      if (!payload) throw notFound('shared deck not found');
      return payload;
    });
  }

  rotateCircleInvite(circleId: string): Promise<string> {
    return this.run('rotateCircleInvite', (s) => {
      const circle = s.circles.find((c) => c.id === circleId && c.ownerId === this.userId);
      if (!circle) throw notFound('circle not found');
      circle.inviteToken = newToken();
      return circle.inviteToken;
    });
  }

  joinCircle(token: string): Promise<string> {
    return this.run('joinCircle', (s, now) => {
      if (typeof token !== 'string' || !TOKEN.test(token)) throw notFound('invite link not valid');
      const circle = s.circles.find((c) => c.inviteToken === token);
      if (!circle) throw notFound('invite link not valid');
      if (this.server.isMember(s, circle.id, this.userId)) return circle.id;
      if (s.members.filter((m) => m.circleId === circle.id).length >= 30) throw limit('this circle is full (30 members)');
      s.members.push({ id: uid(), circleId: circle.id, userId: this.userId, role: 'member', joinedAt: now });
      return circle.id;
    });
  }

  leaveCircle(circleId: string): Promise<void> {
    return this.run('leaveCircle', (s) => {
      const mine = s.members.find((m) => m.circleId === circleId && m.userId === this.userId);
      if (!mine) throw notFound('circle not found');
      if (mine.role === 'owner') {
        const next = s.members
          .filter((m) => m.circleId === circleId && m.userId !== this.userId)
          .sort((a, b) => a.joinedAt - b.joinedAt || byText(a.id, b.id))[0];
        if (!next) {
          s.circles = s.circles.filter((c) => c.id !== circleId);
          s.members = s.members.filter((m) => m.circleId !== circleId);
          s.circleDecks = s.circleDecks.filter((d) => d.circleId !== circleId);
          return;
        }
        const circle = s.circles.find((c) => c.id === circleId)!;
        circle.ownerId = next.userId;
        next.role = 'owner';
      }
      s.members = s.members.filter((m) => m !== mine);
      this.server.dropMemberDecks(s, circleId, this.userId);
    });
  }

  removeCircleMember(memberId: string): Promise<void> {
    return this.run('removeCircleMember', (s) => {
      const member = s.members.find((m) => m.id === memberId && s.circles.some((c) => c.id === m.circleId && c.ownerId === this.userId));
      if (!member) throw notFound('member not found');
      if (member.userId === this.userId) throw invalid('use leave_circle to leave your own circle');
      s.members = s.members.filter((m) => m !== member);
      this.server.dropMemberDecks(s, member.circleId, member.userId);
    });
  }

  listMyShares(): Promise<DeckShare[]> {
    return this.run('listMyShares', (s) =>
      s.shares
        .filter((sh) => sh.ownerId === this.userId && sh.revokedAt === null)
        .sort((a, b) => b.createdAt - a.createdAt)
        .map((sh) => ({ id: sh.id, deckId: sh.deckId, title: sh.title, token: sh.token, createdAt: microToIso(sh.createdAt), revokedAt: null })),
    );
  }

  createDeckShare(deckId: string): Promise<string> {
    return this.run('createDeckShare', (s, now) => {
      const deck = this.server.liveDecks(this.userId).find((d) => d.id === deckId);
      if (!deck) throw notFound('deck not found');
      const title = shareTitle(deck.name);
      if (nameProblem(title)) throw invalid('this deck name can’t be used for a share link');
      if (s.shares.filter((sh) => sh.ownerId === this.userId && sh.revokedAt === null).length >= 50) throw limit('at most 50 active share links');
      const token = newToken();
      s.shares.push({ id: uid(), ownerId: this.userId, deckId, token, title, createdAt: now, revokedAt: null });
      return token;
    });
  }

  revokeDeckShare(shareId: string): Promise<void> {
    return this.run('revokeDeckShare', (s, now) => {
      const share = s.shares.find((sh) => sh.id === shareId && sh.ownerId === this.userId);
      if (!share) throw notFound('share not found');
      share.revokedAt ??= now;
    });
  }

  getSharedDeck(token: string): Promise<SharedDeck> {
    return this.run('getSharedDeck', (s) => {
      if (typeof token !== 'string' || !TOKEN.test(token)) throw notFound('share link not valid');
      const share = s.shares.find((sh) => sh.token === token && sh.revokedAt === null);
      if (!share) throw notFound('share link not valid');
      const payload = this.server.deckPayload(share.ownerId, share.deckId);
      if (!payload) throw notFound('share link not valid');
      return payload;
    });
  }

  submitReport(report: ReportInput): Promise<void> {
    return this.run('submitReport', (s, now) => {
      const me = this.userId;
      if (!REPORT_KINDS.includes(report.kind)) throw invalid('unknown report kind');
      if (!REPORT_REASONS.includes(report.reason)) throw invalid('unknown report reason');
      const details = (report.details ?? '').trim();
      if (chars(details) > 500) throw invalid('details can be at most 500 characters');
      if (s.reports.filter((r) => r.reporterId === me && r.createdAt > now - DAY_MICRO).length >= 20) throw limit('too many reports today');

      let target: { ref: string; user: string } | null = null;
      if (report.kind === 'friend') {
        const f = s.friendships.find((x) => x.id === report.ref && party(x, me) && (x.status !== 'blocked' || x.blockedBy === me));
        if (f) target = { ref: f.id, user: f.requester === me ? f.addressee : f.requester };
      } else if (report.kind === 'circle_member') {
        const m = s.members.find((x) => x.id === report.ref && x.userId !== me && this.server.isMember(s, x.circleId, me));
        if (m) target = { ref: m.id, user: m.userId };
      } else if (report.kind === 'circle') {
        const c = s.circles.find((x) => x.id === report.ref && x.ownerId !== me && this.server.isMember(s, x.id, me));
        if (c) target = { ref: c.id, user: c.ownerId };
      } else if (report.kind === 'circle_deck') {
        const d = s.circleDecks.find((x) => x.id === report.ref && x.sharerId !== me && this.server.isMember(s, x.circleId, me));
        if (d) target = { ref: d.id, user: d.sharerId };
      } else if (report.token && TOKEN.test(report.token)) {
        const sh = s.shares.find((x) => x.token === report.token && x.revokedAt === null && x.ownerId !== me);
        if (sh) target = { ref: sh.id, user: sh.ownerId };
      }
      if (!target) throw notFound('nothing to report');
      s.reports.push({ id: uid(), reporterId: me, kind: report.kind, ref: target.ref, targetUserId: target.user, reason: report.reason, details, createdAt: now });
    });
  }
}
