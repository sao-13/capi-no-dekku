import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SocialApi } from './api';
import { SupabaseSocial, toSocialError } from './supabaseSocial';

const ME = '00000000-0000-4000-8000-000000000001';
const ID = '00000000-0000-4000-8000-0000000000aa';
const TOKEN = 'ab'.repeat(32);

interface Response {
  data: unknown;
  error: unknown;
  status?: number;
}

type Call = { rpc: string; params: Record<string, unknown> | undefined } | { from: string; chain: [string, unknown[]][] };

/** Records every call; answers rpc by name and selects by table. */
function stubClient(answers: Record<string, Response> = {}) {
  const calls: Call[] = [];
  const answer = (key: string): Promise<Response> => Promise.resolve(answers[key] ?? { data: null, error: null, status: 200 });
  const client = {
    rpc(name: string, params?: Record<string, unknown>) {
      calls.push({ rpc: name, params });
      return answer(name);
    },
    from(table: string) {
      const entry = { from: table, chain: [] as [string, unknown[]][] };
      calls.push(entry);
      const builder: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'is', 'order', 'single', 'update', 'limit']) {
        builder[method] = (...args: unknown[]) => {
          entry.chain.push([method, args]);
          return builder;
        };
      }
      builder.then = (resolve: (r: Response) => unknown, reject: (e: unknown) => unknown) => answer(table).then(resolve, reject);
      return builder;
    },
  };
  return { client: client as unknown as SupabaseClient, calls };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('RPC names and parameters', () => {
  const cases: [string, (api: SocialApi) => Promise<unknown>, string, Record<string, unknown> | undefined][] = [
    ['getMyStats', (api) => api.getMyStats(), 'get_my_stats', undefined],
    ['listFriends', (api) => api.listFriends(), 'list_friends', undefined],
    ['sendFriendRequest code', (api) => api.sendFriendRequest({ code: 'ABCD2345' }), 'send_friend_request', { p_code: 'ABCD2345' }],
    ['sendFriendRequest username', (api) => api.sendFriendRequest({ username: 'bea' }), 'send_friend_request', { p_username: 'bea' }],
    ['respondFriendRequest', (api) => api.respondFriendRequest(ID, false), 'respond_friend_request', { p_friendship_id: ID, p_accept: false }],
    ['removeFriend', (api) => api.removeFriend(ID), 'remove_friend', { p_friendship_id: ID }],
    ['blockFriend', (api) => api.blockFriend(ID), 'block_friend', { p_friendship_id: ID }],
    ['searchProfiles', (api) => api.searchProfiles('bea'), 'search_profiles', { p_query: 'bea' }],
    ['createCircle', (api) => api.createCircle('Group'), 'create_circle', { p_name: 'Group' }],
    ['createCircle styled', (api) => api.createCircle('Group', { color: 'navy', mascot: 'sleepy' }), 'create_circle', { p_name: 'Group', p_color: 'navy', p_mascot: 'sleepy' }],
    ['updateCircle', (api) => api.updateCircle(ID, 'Group', { color: 'tan', mascot: 'heart' }), 'update_circle', { p_circle_id: ID, p_name: 'Group', p_color: 'tan', p_mascot: 'heart' }],
    ['getCircle', (api) => api.getCircle(ID), 'get_circle', { p_circle_id: ID }],
    ['getCircleBoard', (api) => api.getCircleBoard(ID, '2026-11-23'), 'get_circle_board', { p_circle_id: ID, p_today: '2026-11-23' }],
    ['listCircleDecks', (api) => api.listCircleDecks(ID), 'list_circle_decks', { p_circle_id: ID }],
    ['shareDeckToCircle', (api) => api.shareDeckToCircle(ID, 'd1'), 'share_deck_to_circle', { p_circle_id: ID, p_deck_id: 'd1' }],
    ['unshareCircleDeck', (api) => api.unshareCircleDeck(ID), 'unshare_circle_deck', { p_circle_deck_id: ID }],
    ['getCircleDeck', (api) => api.getCircleDeck(ID), 'get_circle_deck', { p_circle_deck_id: ID }],
    ['rotateCircleInvite', (api) => api.rotateCircleInvite(ID), 'rotate_circle_invite', { p_circle_id: ID }],
    ['joinCircle', (api) => api.joinCircle(TOKEN), 'join_circle', { p_token: TOKEN }],
    ['leaveCircle', (api) => api.leaveCircle(ID), 'leave_circle', { p_circle_id: ID }],
    ['removeCircleMember', (api) => api.removeCircleMember(ID), 'remove_circle_member', { p_member_id: ID }],
    ['createDeckShare', (api) => api.createDeckShare(ID), 'create_deck_share', { p_deck_id: ID }],
    ['revokeDeckShare', (api) => api.revokeDeckShare(ID), 'revoke_deck_share', { p_share_id: ID }],
    ['getSharedDeck', (api) => api.getSharedDeck(TOKEN), 'get_shared_deck', { p_token: TOKEN }],
    [
      'submitReport friend',
      (api) => api.submitReport({ kind: 'friend', ref: ID, reason: 'spam', details: 'x' }),
      'submit_report',
      { p_kind: 'friend', p_ref: ID, p_reason: 'spam', p_details: 'x', p_token: null },
    ],
    [
      'submitReport deck_share',
      (api) => api.submitReport({ kind: 'deck_share', ref: ID, reason: 'other', token: TOKEN }),
      'submit_report',
      { p_kind: 'deck_share', p_ref: null, p_reason: 'other', p_details: null, p_token: TOKEN },
    ],
  ];

  it.each(cases)('%s', async (_name, run, rpc, params) => {
    const { client, calls } = stubClient();
    await run(new SupabaseSocial(client, ME));
    expect(calls).toEqual([{ rpc, params }]);
  });

  it('never sends both a code and a username', async () => {
    const { client, calls } = stubClient();
    const api = new SupabaseSocial(client, ME);
    await api.sendFriendRequest({ code: 'ABCD2345' });
    await api.sendFriendRequest({ username: 'bea' });
    for (const call of calls) {
      const keys = Object.keys((call as { params: object }).params);
      expect(keys).toHaveLength(1);
    }
  });
});

describe('table reads and writes', () => {
  it('reads the own profile with named columns', async () => {
    const { client, calls } = stubClient({
      profiles: {
        data: {
          display_name: 'Ana',
          username: null,
          searchable: false,
          friend_code: 'ABCD2345',
          show_streak: true,
          show_level: false,
          show_accuracy: true,
          show_weekly_cards: false,
          accessory: 'tophat',
        },
        error: null,
      },
    });
    const profile = await new SupabaseSocial(client, ME).getMyProfile();
    expect(profile).toEqual({
      displayName: 'Ana',
      username: null,
      searchable: false,
      friendCode: 'ABCD2345',
      showStreak: true,
      showLevel: false,
      showAccuracy: true,
      showWeeklyCards: false,
      accessory: 'tophat',
    });
    expect(calls).toEqual([
      {
        from: 'profiles',
        chain: [
          ['select', ['display_name, username, searchable, friend_code, show_streak, show_level, show_accuracy, show_weekly_cards, accessory']],
          ['eq', ['id', ME]],
          ['single', []],
        ],
      },
    ]);
  });

  it('updates only granted columns, in snake_case', async () => {
    const { client, calls } = stubClient();
    await new SupabaseSocial(client, ME).updateMyProfile({ username: null, searchable: false, showWeeklyCards: true, accessory: 'bow' });
    expect(calls).toEqual([
      { from: 'profiles', chain: [['update', [{ username: null, searchable: false, show_weekly_cards: true, accessory: 'bow' }]], ['eq', ['id', ME]]] },
    ]);
  });

  it('lists circles and active shares with named columns', async () => {
    const { client, calls } = stubClient({
      circles: { data: [{ id: ID, name: 'Group', color: 'peach', mascot: 'heart' }, { id: 'x', name: 'Old', color: null, mascot: 'plain' }], error: null },
      deck_shares: { data: [{ id: ID, deck_id: ID, title: 'Bio', token: TOKEN, created_at: '2026-11-19T10:00:00+00:00', revoked_at: null }], error: null },
    });
    const api = new SupabaseSocial(client, ME);
    expect(await api.listCircles()).toEqual([
      { id: ID, name: 'Group', color: 'peach', mascot: 'heart' },
      { id: 'x', name: 'Old', color: null, mascot: 'plain' },
    ]);
    expect(await api.listMyShares()).toEqual([{ id: ID, deckId: ID, title: 'Bio', token: TOKEN, createdAt: '2026-11-19T10:00:00+00:00', revokedAt: null }]);
    expect(calls).toEqual([
      { from: 'circles', chain: [['select', ['id, name, color, mascot']], ['order', ['name']]] },
      {
        from: 'deck_shares',
        chain: [
          ['select', ['id, deck_id, title, token, created_at, revoked_at']],
          ['is', ['revoked_at', null]],
          ['order', ['created_at', { ascending: false }]],
        ],
      },
    ]);
  });
});

describe('mapping', () => {
  it('converts numeric and bigint strings and keeps nulls', async () => {
    const { client } = stubClient({
      list_friends: {
        data: [
          { friendship_id: ID, status: 'accepted', direction: null, display_name: 'Bea', username: 'bea', accessory: 'crown', current_streak: 3, level: 2, total_exp: '150', accuracy_30d: '0.825', cards_7d: null },
          { friendship_id: 'x', status: 'pending', direction: 'incoming', display_name: 'Cy', username: null, current_streak: null, level: null, total_exp: null, accuracy_30d: null, cards_7d: null },
        ],
        error: null,
      },
      get_my_stats: { data: [{ current_streak: 1, longest_streak: 4, total_exp: '9000', level: 13, accuracy_30d: null, cards_7d: '12' }], error: null },
    });
    const api = new SupabaseSocial(client, ME);
    expect(await api.listFriends()).toEqual([
      { friendshipId: ID, status: 'accepted', direction: null, displayName: 'Bea', username: 'bea', accessory: 'crown', currentStreak: 3, level: 2, totalExp: 150, accuracy30d: 0.825, cards7d: null },
      { friendshipId: 'x', status: 'pending', direction: 'incoming', displayName: 'Cy', username: null, accessory: 'none', currentStreak: null, level: null, totalExp: null, accuracy30d: null, cards7d: null },
    ]);
    expect(await api.getMyStats()).toEqual({ currentStreak: 1, longestStreak: 4, totalExp: 9000, level: 13, accuracy30d: null, cards7d: 12 });
  });

  it('maps a circle', async () => {
    const { client } = stubClient({
      get_circle: {
        data: {
          id: ID,
          name: 'Group',
          color: 'navy',
          mascot: 'sleepy',
          is_owner: true,
          invite_token: TOKEN,
          members: [{ member_id: 'm1', display_name: 'Ana', username: null, accessory: 'cape', role: 'owner', is_me: true, current_streak: null, level: 1, total_exp: '0', accuracy_30d: '1.000', cards_7d: null }],
        },
        error: null,
      },
    });
    expect(await new SupabaseSocial(client, ME).getCircle(ID)).toEqual({
      id: ID,
      name: 'Group',
      color: 'navy',
      mascot: 'sleepy',
      isOwner: true,
      inviteToken: TOKEN,
      members: [{ memberId: 'm1', displayName: 'Ana', username: null, accessory: 'none', role: 'owner', isMe: true, currentStreak: null, level: 1, totalExp: 0, accuracy30d: 1, cards7d: null }],
    });
  });

  it('maps a circle board and its shared decks', async () => {
    const { client } = stubClient({
      get_circle_board: { data: { streak: 5, studied_today: '3', week_start: '2026-11-23', weeks: [{ member_id: 'm1', week_cards: '96' }, { member_id: 'm2', week_cards: null }] }, error: null },
      list_circle_decks: { data: [{ id: 'cd1', title: 'Bio', card_count: '42', shared_by: 'Mika', is_mine: false, can_remove: true }], error: null },
      get_circle_deck: { data: { deck: { name: 'Bio', description: '' }, subDecks: [], cards: [{ deckKey: null, type: 'basic', front: 'Q', back: 'A', wrong: null }] }, error: null },
    });
    const api = new SupabaseSocial(client, ME);
    expect(await api.getCircleBoard(ID, '2026-11-23')).toEqual({ streak: 5, studiedToday: 3, weekCards: { m1: 96, m2: null } });
    expect(await api.listCircleDecks(ID)).toEqual([{ id: 'cd1', title: 'Bio', cardCount: 42, sharedBy: 'Mika', isMine: false, canRemove: true }]);
    expect(await api.getCircleDeck('cd1')).toEqual({ deck: { name: 'Bio', description: '' }, subDecks: [], cards: [{ deckKey: null, type: 'basic', front: 'Q', back: 'A', wrong: null }] });
  });

  it('turns an error response into a SocialError', async () => {
    const { client } = stubClient({ join_circle: { data: null, error: { code: 'P0002', message: 'invite link not valid' }, status: 500 } });
    await expect(new SupabaseSocial(client, ME).joinCircle(TOKEN)).rejects.toMatchObject({ name: 'SocialError', kind: 'not_found', code: 'P0002' });
  });

  it('turns a thrown fetch into offline', async () => {
    const client = { rpc: () => Promise.reject(new TypeError('Failed to fetch')) } as unknown as SupabaseClient;
    await expect(new SupabaseSocial(client, ME).listFriends()).rejects.toMatchObject({ kind: 'offline' });
  });
});

describe('toSocialError', () => {
  it.each([
    [{ code: '42501' }, 403, 'auth'],
    [{ code: 'PGRST301' }, 401, 'auth'],
    [{ code: 'PGRST303' }, 401, 'auth'],
    [{}, 401, 'auth'],
    [{ code: '22023' }, 400, 'invalid'],
    [{ code: '23514' }, 400, 'invalid'],
    [{ code: '23505' }, 409, 'invalid'],
    [{ code: 'P0002' }, 500, 'not_found'],
    [{ code: '54000' }, 500, 'limit'],
    [{}, 429, 'limit'],
    [{ code: '' }, 0, 'offline'],
    [{}, 408, 'offline'],
    [{}, 503, 'offline'],
    [{ name: 'TypeError' }, undefined, 'offline'],
    [{ name: 'AbortError' }, undefined, 'offline'],
    [{ code: '42883' }, 404, 'other'],
    [{}, 400, 'other'],
  ] as const)('%o with HTTP %s -> %s', (error, status, kind) => {
    expect(toSocialError(error, status).kind).toBe(kind);
  });

  it('keeps the code', () => {
    expect(toSocialError({ code: '23505' }, 409)).toMatchObject({ kind: 'invalid', code: '23505' });
  });

  it('is offline whenever the browser says so', () => {
    vi.stubGlobal('navigator', { onLine: false });
    expect(toSocialError({ code: 'P0002' }, 500).kind).toBe('offline');
  });
});
