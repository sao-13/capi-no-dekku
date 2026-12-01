// Types only: supabase-js is loaded lazily by backend.ts, never by this file.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { SocialApi } from './api';
import {
  SocialError,
  toAccessory,
  type CircleBoard,
  type CircleDeck,
  toCircleColor,
  toCircleMascot,
  type CircleDetail,
  type CircleStyle,
  type CircleMember,
  type CircleSummary,
  type DeckShare,
  type FriendRow,
  type MyProfile,
  type MyStats,
  type ProfilePatch,
  type ReportInput,
  type SharedDeck,
  type SocialErrorKind,
  type Stats,
} from './types';

const KIND_BY_CODE: Record<string, SocialErrorKind> = {
  '42501': 'auth',
  PGRST301: 'auth',
  PGRST303: 'auth',
  '22023': 'invalid',
  '23514': 'invalid',
  '23505': 'invalid',
  P0002: 'not_found',
  '54000': 'limit',
};

/** Every Supabase failure as a SocialError. The UI picks its words by kind; server messages never reach it. */
export function toSocialError(error: unknown, status?: number): SocialError {
  const e = (error ?? {}) as { code?: unknown; name?: unknown };
  const code = typeof e.code === 'string' && e.code ? e.code : undefined;
  const offlineNow = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (offlineNow) return new SocialError('offline', 'offline', code);
  if (status === undefined && (e.name === 'TypeError' || e.name === 'AbortError')) return new SocialError('offline', 'fetch failed', code);
  // Codes first: PostgREST answers P0002 and 54000 with HTTP 500.
  const known = code ? KIND_BY_CODE[code] : undefined;
  if (known) return new SocialError(known, known, code);
  if (status === 0 || status === 408 || (status !== undefined && status >= 500)) return new SocialError('offline', 'server unreachable', code);
  if (status === 401) return new SocialError('auth', 'auth', code);
  if (status === 429) return new SocialError('limit', 'limit', code);
  return new SocialError('other', 'other', code);
}

interface Result<T> {
  data: T | null;
  error: unknown;
  status?: number;
}

async function call<T>(run: () => PromiseLike<Result<T>>): Promise<T> {
  let result: Result<T>;
  try {
    result = await run();
  } catch (error) {
    throw toSocialError(error);
  }
  if (result.error) throw toSocialError(result.error, result.status);
  return result.data as T;
}

export const PROFILE_COLUMNS = 'display_name, username, searchable, friend_code, show_streak, show_level, show_accuracy, show_weekly_cards, accessory';
export const CIRCLE_COLUMNS = 'id, name, color, mascot';
export const SHARE_COLUMNS = 'id, deck_id, title, token, created_at, revoked_at';

type Row = Record<string, unknown>;

/** numeric and bigint arrive as strings or numbers; null stays null. */
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const textOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);

const stats = (r: Row): Stats => ({
  currentStreak: num(r.current_streak),
  level: num(r.level),
  totalExp: num(r.total_exp),
  accuracy30d: num(r.accuracy_30d),
  cards7d: num(r.cards_7d),
});

export const toFriend = (r: Row): FriendRow => ({
  friendshipId: text(r.friendship_id),
  status: r.status === 'accepted' || r.status === 'blocked' ? r.status : 'pending',
  direction: r.direction === 'incoming' || r.direction === 'outgoing' ? r.direction : null,
  displayName: text(r.display_name),
  username: textOrNull(r.username),
  accessory: toAccessory(r.accessory),
  ...stats(r),
});

const toMember = (r: Row): CircleMember => ({
  memberId: text(r.member_id),
  displayName: text(r.display_name),
  username: textOrNull(r.username),
  accessory: toAccessory(r.accessory),
  role: r.role === 'owner' ? 'owner' : 'member',
  isMe: r.is_me === true,
  ...stats(r),
});

const toShare = (r: Row): DeckShare => ({
  id: text(r.id),
  deckId: text(r.deck_id),
  title: text(r.title),
  token: text(r.token),
  createdAt: text(r.created_at),
  revokedAt: textOrNull(r.revoked_at),
});

function toSharedDeck(r: Row): SharedDeck {
  const deck = (r.deck ?? {}) as Row;
  return {
    deck: { name: text(deck.name), description: text(deck.description) },
    subDecks: Array.isArray(r.subDecks) ? (r.subDecks as Row[]).map((s) => ({ key: text(s.key), name: text(s.name), description: text(s.description) })) : [],
    cards: Array.isArray(r.cards) ? (r.cards as SharedDeck['cards']) : [],
  };
}

const PATCH_COLUMNS: Record<keyof ProfilePatch, string> = {
  username: 'username',
  searchable: 'searchable',
  showStreak: 'show_streak',
  showLevel: 'show_level',
  showAccuracy: 'show_accuracy',
  showWeeklyCards: 'show_weekly_cards',
  accessory: 'accessory',
};

export class SupabaseSocial implements SocialApi {
  constructor(
    private readonly client: SupabaseClient,
    private readonly userId: string,
  ) {}

  private rpc<T>(name: string, params?: Record<string, unknown>): Promise<T> {
    return call<T>(() => (params ? this.client.rpc(name, params) : this.client.rpc(name)) as unknown as PromiseLike<Result<T>>);
  }

  async getMyProfile(): Promise<MyProfile> {
    const r = await call<Row>(() => this.client.from('profiles').select(PROFILE_COLUMNS).eq('id', this.userId).single() as unknown as PromiseLike<Result<Row>>);
    return {
      displayName: text(r?.display_name),
      username: textOrNull(r?.username),
      searchable: r?.searchable === true,
      friendCode: text(r?.friend_code),
      showStreak: r?.show_streak !== false,
      showLevel: r?.show_level !== false,
      showAccuracy: r?.show_accuracy !== false,
      showWeeklyCards: r?.show_weekly_cards === true,
      accessory: toAccessory(r?.accessory),
    };
  }

  async updateMyProfile(patch: ProfilePatch): Promise<void> {
    const row: Row = {};
    for (const [key, column] of Object.entries(PATCH_COLUMNS) as [keyof ProfilePatch, string][]) {
      if (patch[key] !== undefined) row[column] = patch[key];
    }
    if (Object.keys(row).length === 0) return;
    await call(() => this.client.from('profiles').update(row).eq('id', this.userId) as unknown as PromiseLike<Result<null>>);
  }

  async getMyStats(): Promise<MyStats> {
    const rows = await this.rpc<Row[] | Row>('get_my_stats');
    const r = (Array.isArray(rows) ? rows[0] : rows) ?? {};
    return {
      currentStreak: num(r.current_streak) ?? 0,
      longestStreak: num(r.longest_streak) ?? 0,
      totalExp: num(r.total_exp) ?? 0,
      level: num(r.level) ?? 1,
      accuracy30d: num(r.accuracy_30d),
      cards7d: num(r.cards_7d) ?? 0,
    };
  }

  async listFriends(): Promise<FriendRow[]> {
    const rows = await this.rpc<Row[]>('list_friends');
    return (rows ?? []).map(toFriend);
  }

  sendFriendRequest(by: { code: string } | { username: string }): Promise<'sent' | 'accepted' | 'already_friends'> {
    // Exactly one key: the server rejects both.
    const params = 'code' in by ? { p_code: by.code } : { p_username: by.username };
    return this.rpc('send_friend_request', params);
  }

  async respondFriendRequest(friendshipId: string, accept: boolean): Promise<void> {
    await this.rpc('respond_friend_request', { p_friendship_id: friendshipId, p_accept: accept });
  }

  async removeFriend(friendshipId: string): Promise<void> {
    await this.rpc('remove_friend', { p_friendship_id: friendshipId });
  }

  async blockFriend(friendshipId: string): Promise<void> {
    await this.rpc('block_friend', { p_friendship_id: friendshipId });
  }

  async searchProfiles(query: string): Promise<{ username: string; displayName: string }[]> {
    const rows = await this.rpc<Row[]>('search_profiles', { p_query: query });
    return (rows ?? []).map((r) => ({ username: text(r.username), displayName: text(r.display_name) }));
  }

  async listCircles(): Promise<CircleSummary[]> {
    const rows = await call<Row[]>(() => this.client.from('circles').select(CIRCLE_COLUMNS).order('name') as unknown as PromiseLike<Result<Row[]>>);
    return (rows ?? []).map((r) => ({ id: text(r.id), name: text(r.name), color: toCircleColor(r.color), mascot: toCircleMascot(r.mascot) }));
  }

  createCircle(name: string, style?: CircleStyle): Promise<string> {
    return this.rpc<string>('create_circle', style ? { p_name: name, p_color: style.color, p_mascot: style.mascot } : { p_name: name });
  }

  async updateCircle(circleId: string, name: string, style: CircleStyle): Promise<void> {
    await this.rpc('update_circle', { p_circle_id: circleId, p_name: name, p_color: style.color, p_mascot: style.mascot });
  }

  async getCircle(circleId: string): Promise<CircleDetail> {
    const r = (await this.rpc<Row>('get_circle', { p_circle_id: circleId })) ?? {};
    return {
      id: text(r.id),
      name: text(r.name),
      color: toCircleColor(r.color),
      mascot: toCircleMascot(r.mascot),
      isOwner: r.is_owner === true,
      inviteToken: textOrNull(r.invite_token),
      members: Array.isArray(r.members) ? (r.members as Row[]).map(toMember) : [],
    };
  }

  async getCircleBoard(circleId: string, today: string): Promise<CircleBoard> {
    const r = (await this.rpc<Row>('get_circle_board', { p_circle_id: circleId, p_today: today })) ?? {};
    const weekCards: Record<string, number | null> = {};
    for (const w of Array.isArray(r.weeks) ? (r.weeks as Row[]) : []) weekCards[text(w.member_id)] = num(w.week_cards);
    return { streak: num(r.streak) ?? 0, studiedToday: num(r.studied_today) ?? 0, weekCards };
  }

  async listCircleDecks(circleId: string): Promise<CircleDeck[]> {
    const rows = await this.rpc<Row[]>('list_circle_decks', { p_circle_id: circleId });
    return (Array.isArray(rows) ? rows : []).map((r) => ({
      id: text(r.id),
      title: text(r.title),
      cardCount: num(r.card_count) ?? 0,
      sharedBy: text(r.shared_by),
      isMine: r.is_mine === true,
      canRemove: r.can_remove === true,
    }));
  }

  shareDeckToCircle(circleId: string, deckId: string): Promise<string> {
    return this.rpc<string>('share_deck_to_circle', { p_circle_id: circleId, p_deck_id: deckId });
  }

  async unshareCircleDeck(circleDeckId: string): Promise<void> {
    await this.rpc('unshare_circle_deck', { p_circle_deck_id: circleDeckId });
  }

  async getCircleDeck(circleDeckId: string): Promise<SharedDeck> {
    return toSharedDeck((await this.rpc<Row>('get_circle_deck', { p_circle_deck_id: circleDeckId })) ?? {});
  }

  rotateCircleInvite(circleId: string): Promise<string> {
    return this.rpc<string>('rotate_circle_invite', { p_circle_id: circleId });
  }

  joinCircle(token: string): Promise<string> {
    return this.rpc<string>('join_circle', { p_token: token });
  }

  async leaveCircle(circleId: string): Promise<void> {
    await this.rpc('leave_circle', { p_circle_id: circleId });
  }

  async removeCircleMember(memberId: string): Promise<void> {
    await this.rpc('remove_circle_member', { p_member_id: memberId });
  }

  async listMyShares(): Promise<DeckShare[]> {
    const rows = await call<Row[]>(
      () =>
        this.client
          .from('deck_shares')
          .select(SHARE_COLUMNS)
          .is('revoked_at', null)
          .order('created_at', { ascending: false }) as unknown as PromiseLike<Result<Row[]>>,
    );
    return (rows ?? []).map(toShare);
  }

  createDeckShare(deckId: string): Promise<string> {
    return this.rpc<string>('create_deck_share', { p_deck_id: deckId });
  }

  async revokeDeckShare(shareId: string): Promise<void> {
    await this.rpc('revoke_deck_share', { p_share_id: shareId });
  }

  async getSharedDeck(token: string): Promise<SharedDeck> {
    return toSharedDeck((await this.rpc<Row>('get_shared_deck', { p_token: token })) ?? {});
  }

  async submitReport(report: ReportInput): Promise<void> {
    await this.rpc('submit_report', {
      p_kind: report.kind,
      p_ref: report.kind === 'deck_share' ? null : report.ref,
      p_reason: report.reason,
      p_details: report.details ?? null,
      p_token: report.token ?? null,
    });
  }
}
