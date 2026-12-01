import { describe, expect, it } from 'vitest';
import { FakeServer } from '../sync/fakeRemote';
import type { RemoteCard, RemoteDeck } from '../sync/types';
import type { SocialApi } from './api';
import { FakeSocialServer } from './fakeSocial';
import { isSocialError, type SocialErrorKind } from './types';

const START = Date.parse('2026-11-19T12:00:00Z');
const user = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const A = user(1);
const B = user(2);
const C = user(3);
const DEVICE = '11111111-1111-4111-8111-111111111111';

function setup() {
  const remote = new FakeServer({ startMs: START });
  const server = new FakeSocialServer(remote);
  server.ensureProfile(A, 'Ana');
  server.ensureProfile(B, 'Bea');
  server.ensureProfile(C, 'Cy');
  return { remote, server, a: server.as(A), b: server.as(B), c: server.as(C) };
}

async function failure(promise: Promise<unknown>): Promise<{ kind: SocialErrorKind; code?: string }> {
  try {
    await promise;
  } catch (error) {
    if (isSocialError(error)) return { kind: error.kind, ...(error.code && { code: error.code }) };
    throw error;
  }
  throw new Error('expected a failure');
}

const codeOf = async (api: SocialApi) => (await api.getMyProfile()).friendCode;

async function befriend(from: SocialApi, to: SocialApi) {
  expect(await from.sendFriendRequest({ code: await codeOf(to) })).toBe('sent');
  const incoming = (await to.listFriends()).find((f) => f.direction === 'incoming')!;
  await to.respondFriendRequest(incoming.friendshipId, true);
}

const iso = (ms: number) => new Date(ms).toISOString();

function deckRow(id: string, name: string, at: number, parent: string | null = null): RemoteDeck {
  return { id, parent_id: parent, name, description: '', created_at: iso(at), updated_at: iso(at), deleted_at: null };
}

function cardRow(id: string, deckId: string, front: string, at: number, extra: Partial<RemoteCard> = {}): RemoteCard {
  return { id, deck_id: deckId, type: 'basic', front, back: `${front} back`, occlusion: null, wrong: null, created_at: iso(at), updated_at: iso(at), deleted_at: null, ...extra };
}

describe('profiles', () => {
  it('gives each person a unique 8-character code and private defaults', async () => {
    const { a, b } = setup();
    const p = await a.getMyProfile();
    expect(p).toEqual({
      displayName: 'Ana',
      username: null,
      searchable: false,
      friendCode: expect.stringMatching(/^[A-HJ-NP-Z2-9]{8}$/),
      showStreak: true,
      showLevel: true,
      showAccuracy: true,
      showWeeklyCards: false,
      accessory: 'none',
    });
    expect(await codeOf(b)).not.toBe(p.friendCode);
  });

  it('keeps a known accessory and shows it to friends and circle members', async () => {
    const { a, b } = setup();
    expect(await failure(a.updateMyProfile({ accessory: 'cape' as never }))).toEqual({ kind: 'invalid', code: '23514' });
    await a.updateMyProfile({ accessory: 'tophat' });
    expect((await a.getMyProfile()).accessory).toBe('tophat');
    await befriend(b, a);
    expect((await b.listFriends())[0].accessory).toBe('tophat');
    const id = await a.createCircle('Hats');
    await b.joinCircle((await a.getCircle(id)).inviteToken!);
    expect((await b.getCircle(id)).members.map((m) => m.accessory)).toEqual(['tophat', 'none']);
  });

  it('defaults the name to Learner', async () => {
    const remote = new FakeServer({ startMs: START });
    const api = new FakeSocialServer(remote).as(A);
    expect((await api.getMyProfile()).displayName).toBe('Learner');
  });
});

describe('friend requests', () => {
  it('code request -> incoming and outgoing -> accept -> both accepted', async () => {
    const { a, b } = setup();
    expect(await a.sendFriendRequest({ code: ` ${(await codeOf(b)).toLowerCase()} ` })).toBe('sent');
    const [outgoing] = await a.listFriends();
    expect(outgoing).toMatchObject({ status: 'pending', direction: 'outgoing', displayName: 'Bea', currentStreak: null, level: null });
    const [incoming] = await b.listFriends();
    expect(incoming).toMatchObject({ status: 'pending', direction: 'incoming', displayName: 'Ana' });
    expect(incoming.friendshipId).toBe(outgoing.friendshipId);
    // Only the addressee answers.
    expect(await failure(a.respondFriendRequest(outgoing.friendshipId, true))).toMatchObject({ kind: 'not_found' });
    await b.respondFriendRequest(incoming.friendshipId, true);
    expect(await a.listFriends()).toMatchObject([{ status: 'accepted', direction: null, displayName: 'Bea' }]);
    expect(await b.listFriends()).toMatchObject([{ status: 'accepted', direction: null, displayName: 'Ana' }]);
    expect(await a.sendFriendRequest({ code: await codeOf(b) })).toBe('already_friends');
  });

  it('a request back to someone who asked first accepts it', async () => {
    const { a, b } = setup();
    expect(await a.sendFriendRequest({ code: await codeOf(b) })).toBe('sent');
    expect(await a.sendFriendRequest({ code: await codeOf(b) })).toBe('sent');
    expect(await b.sendFriendRequest({ code: await codeOf(a) })).toBe('accepted');
    expect(await a.listFriends()).toMatchObject([{ status: 'accepted' }]);
  });

  it('rejects the own code, unknown codes and both or neither target', async () => {
    const { a } = setup();
    expect(await failure(a.sendFriendRequest({ code: await codeOf(a) }))).toEqual({ kind: 'invalid', code: '22023' });
    expect(await failure(a.sendFriendRequest({ code: 'ZZZZZZZZ' }))).toEqual({ kind: 'not_found', code: 'P0002' });
    expect(await failure(a.sendFriendRequest({ code: 'X'.repeat(41) }))).toMatchObject({ kind: 'not_found' });
    expect(await failure(a.sendFriendRequest({ code: '  ' }))).toMatchObject({ kind: 'invalid' });
    expect(await failure(a.sendFriendRequest({ code: 'AAAA', username: 'bea' } as unknown as { code: string }))).toMatchObject({ kind: 'invalid' });
  });

  it('allows 30 new requests a day, checked before the lookup', async () => {
    const { remote, server, a } = setup();
    for (let i = 10; i < 40; i++) {
      const other = server.as(user(i));
      expect(await a.sendFriendRequest({ code: await codeOf(other) })).toBe('sent');
    }
    const extra = server.as(user(99));
    expect(await failure(a.sendFriendRequest({ code: await codeOf(extra) }))).toEqual({ kind: 'limit', code: '54000' });
    // An unknown code hits the limit too, so the limit can't be used to probe codes.
    expect(await failure(a.sendFriendRequest({ code: 'ZZZZZZZZ' }))).toMatchObject({ kind: 'limit' });
    remote.clock.advance(24 * 60 * 60 * 1000 + 1000);
    expect(await a.sendFriendRequest({ code: await codeOf(extra) })).toBe('sent');
  });
});

describe('stats follow each person’s flags', () => {
  it('shows only what the friend allows', async () => {
    const { remote, a, b } = setup();
    const today = new Date(remote.clock.now()).toISOString().slice(0, 10);
    await remote.as(B).pushDailyStats(DEVICE, [{ day: today, cards_reviewed: 10, correct: 8, quizzes: 0 }]);
    await befriend(a, b);
    const [bea] = await a.listFriends();
    expect(bea).toMatchObject({ currentStreak: 1, level: 2, totalExp: 8 * 10 + 2 * 3 + 15, accuracy30d: 0.8, cards7d: null });

    await b.updateMyProfile({ showLevel: false });
    const [hidden] = await a.listFriends();
    expect(hidden).toMatchObject({ currentStreak: 1, level: null, totalExp: null, accuracy30d: 0.8, cards7d: null });

    await b.updateMyProfile({ showWeeklyCards: true, showStreak: false, showAccuracy: false });
    expect((await a.listFriends())[0]).toMatchObject({ currentStreak: null, accuracy30d: null, cards7d: 10 });
    expect(await b.getMyStats()).toMatchObject({ currentStreak: 1, cards7d: 10, level: 2 });
  });
});

describe('usernames and search', () => {
  it('only finds searchable usernames, by search or by request', async () => {
    const { a, b } = setup();
    await b.updateMyProfile({ username: 'bea_reads' });
    expect(await a.searchProfiles('bea')).toEqual([]);
    expect(await failure(a.sendFriendRequest({ username: 'bea_reads' }))).toMatchObject({ kind: 'not_found' });

    await b.updateMyProfile({ searchable: true });
    expect(await a.searchProfiles('  BEA ')).toEqual([{ username: 'bea_reads', displayName: 'Bea' }]);
    expect(await b.searchProfiles('bea')).toEqual([]);
    expect(await a.searchProfiles('be-a')).toEqual([]);
    expect(await failure(a.searchProfiles('be'))).toMatchObject({ kind: 'invalid' });
    expect(await a.sendFriendRequest({ username: 'Bea_Reads' })).toBe('sent');
  });

  it('rejects a taken or bad username', async () => {
    const { a, b } = setup();
    await a.updateMyProfile({ username: 'capi_fan' });
    expect(await failure(b.updateMyProfile({ username: 'capi_fan' }))).toEqual({ kind: 'invalid', code: '23505' });
    expect(await failure(b.updateMyProfile({ username: 'no' }))).toEqual({ kind: 'invalid', code: '23514' });
    expect(await failure(b.updateMyProfile({ username: 'porn_star' }))).toEqual({ kind: 'invalid', code: '23514' });
    await a.updateMyProfile({ username: null });
    await b.updateMyProfile({ username: 'capi_fan' });
    expect((await b.getMyProfile()).username).toBe('capi_fan');
  });
});

describe('block, decline and remove', () => {
  it('a block hides the row from the blocked person and changes nothing for them', async () => {
    const { a, b } = setup();
    await a.updateMyProfile({ username: 'ana_a', searchable: true });
    await b.updateMyProfile({ username: 'bea_b', searchable: true });
    await befriend(a, b);
    const [row] = await b.listFriends();
    await b.blockFriend(row.friendshipId);
    expect(await a.listFriends()).toEqual([]);
    expect(await b.listFriends()).toMatchObject([{ status: 'blocked', currentStreak: null }]);
    expect(await a.sendFriendRequest({ code: await codeOf(b) })).toBe('sent');
    expect(await b.listFriends()).toMatchObject([{ status: 'blocked' }]);
    expect(await a.searchProfiles('bea')).toEqual([]);
    expect(await b.searchProfiles('ana')).toEqual([]);
    // The blocked person can't block back or report the row.
    expect(await failure(a.blockFriend(row.friendshipId))).toMatchObject({ kind: 'not_found' });
    expect(await failure(a.submitReport({ kind: 'friend', ref: row.friendshipId, reason: 'spam' }))).toMatchObject({ kind: 'not_found' });
  });

  it('decline deletes the request; remove deletes the friendship and a new request works', async () => {
    const { a, b } = setup();
    await a.sendFriendRequest({ code: await codeOf(b) });
    const [incoming] = await b.listFriends();
    await b.respondFriendRequest(incoming.friendshipId, false);
    expect(await a.listFriends()).toEqual([]);
    expect(await b.listFriends()).toEqual([]);

    await befriend(a, b);
    const [row] = await a.listFriends();
    await a.removeFriend(row.friendshipId);
    expect(await b.listFriends()).toEqual([]);
    expect(await failure(a.removeFriend(row.friendshipId))).toMatchObject({ kind: 'not_found' });
    expect(await b.sendFriendRequest({ code: await codeOf(a) })).toBe('sent');
  });
});

describe('circles', () => {
  it('create, join by token, members see allowed stats, only the owner gets the token', async () => {
    const { remote, a, b, c } = setup();
    const today = new Date(remote.clock.now()).toISOString().slice(0, 10);
    await remote.as(B).pushDailyStats(DEVICE, [{ day: today, cards_reviewed: 4, correct: 4, quizzes: 0 }]);
    expect(await failure(a.createCircle('  '))).toMatchObject({ kind: 'invalid' });
    expect(await failure(a.createCircle('Shit club'))).toMatchObject({ kind: 'invalid' });
    const id = await a.createCircle('  Study group 3 ');
    const mine = await a.getCircle(id);
    expect(mine).toMatchObject({ name: 'Study group 3', isOwner: true, inviteToken: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(mine.members).toMatchObject([{ role: 'owner', isMe: true, displayName: 'Ana' }]);

    expect(await b.joinCircle(mine.inviteToken!)).toBe(id);
    expect(await b.joinCircle(mine.inviteToken!)).toBe(id);
    expect(await failure(c.getCircle(id))).toMatchObject({ kind: 'not_found' });
    expect(await failure(c.joinCircle('nope'))).toMatchObject({ kind: 'not_found' });
    expect(await failure(c.joinCircle('a'.repeat(64)))).toMatchObject({ kind: 'not_found' });

    const seen = await b.getCircle(id);
    expect(seen.isOwner).toBe(false);
    expect(seen.inviteToken).toBeNull();
    expect(seen.members.map((m) => [m.displayName, m.role, m.isMe])).toEqual([
      ['Ana', 'owner', false],
      ['Bea', 'member', true],
    ]);
    const bea = (await a.getCircle(id)).members[1];
    expect(bea).toMatchObject({ currentStreak: 1, accuracy30d: 1, cards7d: null });
    expect(await a.listCircles()).toEqual([{ id, name: 'Study group 3', color: 'rust', mascot: 'plain' }]);
    expect(await b.listCircles()).toEqual([{ id, name: 'Study group 3', color: 'rust', mascot: 'plain' }]);
    expect(await c.listCircles()).toEqual([]);
  });

  it('caps owned circles at 10 and members at 30', async () => {
    const { server, a } = setup();
    let last = '';
    for (let i = 0; i < 10; i++) last = await a.createCircle(`Group ${i}`);
    expect(await failure(a.createCircle('Group 11'))).toEqual({ kind: 'limit', code: '54000' });
    const token = (await a.getCircle(last)).inviteToken!;
    for (let i = 10; i < 39; i++) await server.as(user(i)).joinCircle(token);
    expect((await a.getCircle(last)).members).toHaveLength(30);
    expect(await failure(server.as(user(99)).joinCircle(token))).toMatchObject({ kind: 'limit' });
  });

  it('rotating the invite kills the old token', async () => {
    const { a, b, c } = setup();
    const id = await a.createCircle('Group');
    const old = (await a.getCircle(id)).inviteToken!;
    expect(await failure(b.rotateCircleInvite(id))).toMatchObject({ kind: 'not_found' });
    const next = await a.rotateCircleInvite(id);
    expect(next).not.toBe(old);
    expect(await failure(b.joinCircle(old))).toMatchObject({ kind: 'not_found' });
    expect(await c.joinCircle(next)).toBe(id);
  });

  it('the owner removes members but not themselves', async () => {
    const { a, b, c } = setup();
    const id = await a.createCircle('Group');
    const token = (await a.getCircle(id)).inviteToken!;
    await b.joinCircle(token);
    await c.joinCircle(token);
    const [owner, bea] = (await a.getCircle(id)).members;
    expect(await failure(c.removeCircleMember(bea.memberId))).toMatchObject({ kind: 'not_found' });
    expect(await failure(a.removeCircleMember(owner.memberId))).toMatchObject({ kind: 'invalid' });
    await a.removeCircleMember(bea.memberId);
    expect(await failure(b.getCircle(id))).toMatchObject({ kind: 'not_found' });
    expect((await a.getCircle(id)).members.map((m) => m.displayName)).toEqual(['Ana', 'Cy']);
  });

  it('an owner who leaves hands over to the earliest member; the last one out deletes it', async () => {
    const { a, b, c } = setup();
    const id = await a.createCircle('Group');
    const token = (await a.getCircle(id)).inviteToken!;
    await b.joinCircle(token);
    await c.joinCircle(token);
    await a.leaveCircle(id);
    const now = await b.getCircle(id);
    expect(now.isOwner).toBe(true);
    expect(now.members.map((m) => [m.displayName, m.role])).toEqual([
      ['Bea', 'owner'],
      ['Cy', 'member'],
    ]);
    expect(await failure(a.leaveCircle(id))).toMatchObject({ kind: 'not_found' });
    await c.leaveCircle(id);
    await b.leaveCircle(id);
    expect(await b.listCircles()).toEqual([]);
    expect(await failure(b.getCircle(id))).toMatchObject({ kind: 'not_found' });
  });
});

describe('circle colour and look', () => {
  it('stores them on create, checks them, and lets only the owner edit', async () => {
    const { a, b, c } = setup();
    const id = await a.createCircle('Owls', { color: 'navy', mascot: 'sleepy' });
    expect(await failure(a.createCircle('Bad', { color: 'purple' as never, mascot: 'plain' }))).toMatchObject({ kind: 'invalid' });
    expect(await failure(a.createCircle('Bad', { color: 'tan', mascot: 'party' as never }))).toMatchObject({ kind: 'invalid' });
    await b.joinCircle((await a.getCircle(id)).inviteToken!);
    expect(await b.getCircle(id)).toMatchObject({ color: 'navy', mascot: 'sleepy' });
    expect(await failure(b.updateCircle(id, 'Mine now', { color: 'tan', mascot: 'plain' }))).toMatchObject({ kind: 'not_found' });
    expect(await failure(c.updateCircle(id, 'Mine now', { color: 'tan', mascot: 'plain' }))).toMatchObject({ kind: 'not_found' });
    expect(await failure(a.updateCircle(id, 'Shit club', { color: 'tan', mascot: 'plain' }))).toMatchObject({ kind: 'invalid' });
    await a.updateCircle(id, '  Early birds ', { color: 'peach', mascot: 'flower' });
    expect(await b.listCircles()).toEqual([{ id, name: 'Early birds', color: 'peach', mascot: 'flower' }]);
  });

  it('reads circles saved before colours as no colour and the plain look', async () => {
    const { server, a } = setup();
    const id = await a.createCircle('Old');
    const state = (server as unknown as { state: { circles: Record<string, unknown>[] } }).state;
    for (const circle of state.circles) {
      delete circle.color;
      delete circle.mascot;
    }
    expect(await a.listCircles()).toEqual([{ id, name: 'Old', color: null, mascot: 'plain' }]);
  });
});

describe('circle board', () => {
  it('counts a day when anyone studied, keeps hidden numbers null and still counts them', async () => {
    const { remote, a, b, c } = setup();
    const day = (n: number) => new Date(remote.clock.now() - n * 86_400_000).toISOString().slice(0, 10);
    const today = day(0);
    const id = await a.createCircle('Board');
    await b.joinCircle((await a.getCircle(id)).inviteToken!);
    // Days before the circle was made (beyond one day of slack) don't count.
    await remote.as(A).claimGuestHistory(DEVICE, [
      { day: day(5), cards_reviewed: 3, correct: 3, quizzes: 0 },
      { day: day(1), cards_reviewed: 4, correct: 4, quizzes: 0 },
    ]);
    await remote.as(B).pushDailyStats(DEVICE, [{ day: today, cards_reviewed: 6, correct: 5, quizzes: 0 }]);

    const board = await a.getCircleBoard(id, today);
    const [ana, bea] = (await a.getCircle(id)).members;
    expect(board.streak).toBe(2);
    expect(board.studiedToday).toBe(1);
    expect(board.weekCards[bea.memberId]).toBeNull();
    expect(typeof board.weekCards[ana.memberId]).toBe('number');

    await b.updateMyProfile({ showWeeklyCards: true });
    expect((await a.getCircleBoard(id, today)).weekCards[bea.memberId]).toBe(6);
    // A far-off date falls back to the server's day; non-members can't read the board.
    expect((await a.getCircleBoard(id, '2000-01-01')).studiedToday).toBe(1);
    expect(await failure(c.getCircleBoard(id, today))).toMatchObject({ kind: 'not_found' });

    // Today not studied yet doesn't break it; a missed day does.
    remote.clock.advance(86_400_000);
    expect((await a.getCircleBoard(id, day(0))).streak).toBe(2);
    remote.clock.advance(86_400_000);
    expect((await a.getCircleBoard(id, day(0))).streak).toBe(0);
  });

  it('resets the week on Monday', async () => {
    // 2026-11-19 is a Thursday; the next Monday is 2026-11-23.
    const { remote, a } = setup();
    const id = await a.createCircle('Week');
    await remote.as(A).pushDailyStats(DEVICE, [
      { day: '2026-11-16', cards_reviewed: 5, correct: 5, quizzes: 0 },
      { day: '2026-11-19', cards_reviewed: 2, correct: 2, quizzes: 0 },
    ]);
    const me = (await a.getCircle(id)).members[0].memberId;
    expect((await a.getCircleBoard(id, '2026-11-19')).weekCards[me]).toBe(7);
    remote.clock.advance(4 * 86_400_000);
    expect((await a.getCircleBoard(id, '2026-11-23')).weekCards[me]).toBe(0);
  });
});

describe('circle decks', () => {
  const DECK = 'aaaaaaaa-0000-4000-8000-000000000101';
  const SUB = 'aaaaaaaa-0000-4000-8000-000000000102';

  async function circleWithDeck() {
    const t = setup();
    const at = t.remote.clock.now();
    await t.remote.as(B).push({
      decks: [deckRow(DECK, 'Bio', at), deckRow(SUB, 'Cells', at + 1, DECK)],
      cards: [
        cardRow('cccccccc-0000-4000-8000-000000000001', DECK, 'Q1', at),
        cardRow('cccccccc-0000-4000-8000-000000000002', SUB, 'Q2', at + 1),
        cardRow('cccccccc-0000-4000-8000-000000000003', DECK, 'Img', at + 2, { type: 'occlusion' }),
      ],
      progress: [],
    });
    const id = await t.a.createCircle('Group');
    const token = (await t.a.getCircle(id)).inviteToken!;
    await t.b.joinCircle(token);
    return { ...t, id, token };
  }

  it('any member shares a top-level deck once; others see it and get the share payload', async () => {
    const { a, b, c, id } = await circleWithDeck();
    expect(await failure(b.shareDeckToCircle(id, SUB))).toMatchObject({ kind: 'not_found' });
    expect(await failure(a.shareDeckToCircle(id, DECK))).toMatchObject({ kind: 'not_found' });
    const cd = await b.shareDeckToCircle(id, DECK);
    expect(await b.shareDeckToCircle(id, DECK)).toBe(cd);
    expect(await a.listCircleDecks(id)).toEqual([{ id: cd, title: 'Bio', cardCount: 2, sharedBy: 'Bea', isMine: false, canRemove: true }]);
    expect(await b.listCircleDecks(id)).toEqual([{ id: cd, title: 'Bio', cardCount: 2, sharedBy: 'Bea', isMine: true, canRemove: true }]);
    const payload = await a.getCircleDeck(cd);
    expect(payload.deck.name).toBe('Bio');
    expect(payload.subDecks).toEqual([{ key: 's1', name: 'Cells', description: '' }]);
    expect(payload.cards.map((x) => x.front)).toEqual(['Q1', 'Q2']);
    expect(await failure(c.getCircleDeck(cd))).toMatchObject({ kind: 'not_found' });
    expect(await failure(c.listCircleDecks(id))).toMatchObject({ kind: 'not_found' });
    expect(await failure(c.unshareCircleDeck(cd))).toMatchObject({ kind: 'not_found' });
  });

  it('only the sharer or the owner takes a deck off, and leaving takes it along', async () => {
    const { server, a, b, id, token } = await circleWithDeck();
    const d = server.as(user(9));
    await d.joinCircle(token);
    const cd = await b.shareDeckToCircle(id, DECK);
    expect((await d.listCircleDecks(id))[0].canRemove).toBe(false);
    expect(await failure(d.unshareCircleDeck(cd))).toMatchObject({ kind: 'not_found' });
    await a.unshareCircleDeck(cd);
    expect(await a.listCircleDecks(id)).toEqual([]);
    await b.shareDeckToCircle(id, DECK);
    await b.leaveCircle(id);
    expect(await a.listCircleDecks(id)).toEqual([]);
  });

  it('reports a deck someone else shared', async () => {
    const { server, a, b, id } = await circleWithDeck();
    const cd = await b.shareDeckToCircle(id, DECK);
    expect(await failure(b.submitReport({ kind: 'circle_deck', ref: cd, reason: 'spam' }))).toMatchObject({ kind: 'not_found' });
    await a.submitReport({ kind: 'circle_deck', ref: cd, reason: 'spam' });
    expect(server.reports.map((r) => [r.kind, r.ref, r.targetUserId])).toEqual([['circle_deck', cd, B]]);
  });
});

describe('shares', () => {
  const DECK = 'aaaaaaaa-0000-4000-8000-000000000001';
  const SUB1 = 'aaaaaaaa-0000-4000-8000-000000000002';
  const SUB2 = 'aaaaaaaa-0000-4000-8000-000000000003';

  async function seedDeck(remote: FakeServer, name = 'Biology') {
    const t = START - 60_000;
    await remote.as(A).push({
      decks: [deckRow(DECK, name, t), deckRow(SUB2, 'Plants', t + 2, DECK), deckRow(SUB1, 'Cells', t + 1, DECK)],
      cards: [
        cardRow('cccccccc-0000-4000-8000-000000000003', SUB1, 'Third', t + 30),
        cardRow('cccccccc-0000-4000-8000-000000000001', DECK, 'First', t + 10),
        cardRow('cccccccc-0000-4000-8000-000000000002', SUB2, 'Second', t + 20, { type: 'mcq', back: 'Right', wrong: ['a', 'b', 'c'] }),
        cardRow('cccccccc-0000-4000-8000-000000000004', DECK, 'Image', t + 40, { type: 'occlusion', occlusion: { imageId: 'x', width: 1, height: 1, masks: [], mode: 'hide-one' } }),
      ],
      progress: [],
    });
  }

  it('shares a synced deck with sub decks keyed and cards in order, without occlusion cards or ids', async () => {
    const { remote, a, b } = setup();
    await seedDeck(remote);
    const token = await a.createDeckShare(DECK);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    const shared = await b.getSharedDeck(token);
    expect(shared).toEqual({
      deck: { name: 'Biology', description: '' },
      subDecks: [
        { key: 's1', name: 'Cells', description: '' },
        { key: 's2', name: 'Plants', description: '' },
      ],
      cards: [
        { deckKey: null, type: 'basic', front: 'First', back: 'First back', wrong: null },
        { deckKey: 's2', type: 'mcq', front: 'Second', back: 'Right', wrong: ['a', 'b', 'c'] },
        { deckKey: 's1', type: 'basic', front: 'Third', back: 'Third back', wrong: null },
      ],
    });
    expect(JSON.stringify(shared)).not.toContain(A);
    const [share] = await a.listMyShares();
    expect(share).toMatchObject({ deckId: DECK, title: 'Biology', token, revokedAt: null });
    expect(await b.listMyShares()).toEqual([]);
  });

  it('needs a live deck of the caller on the server', async () => {
    const { remote, a, b } = setup();
    expect(await failure(a.createDeckShare(DECK))).toMatchObject({ kind: 'not_found' });
    await seedDeck(remote);
    expect(await failure(b.createDeckShare(DECK))).toMatchObject({ kind: 'not_found' });
    const token = await a.createDeckShare(DECK);
    await remote.as(A).push({ decks: [{ ...deckRow(DECK, 'Biology', START), deleted_at: iso(START), updated_at: iso(START + 1) }], cards: [], progress: [] });
    expect(await failure(a.createDeckShare(DECK))).toMatchObject({ kind: 'not_found' });
    expect(await failure(b.getSharedDeck(token))).toMatchObject({ kind: 'not_found' });
  });

  it('revoking stops the link and is idempotent', async () => {
    const { remote, a, b } = setup();
    await seedDeck(remote);
    const token = await a.createDeckShare(DECK);
    const [share] = await a.listMyShares();
    expect(await failure(b.revokeDeckShare(share.id))).toMatchObject({ kind: 'not_found' });
    await a.revokeDeckShare(share.id);
    await a.revokeDeckShare(share.id);
    expect(await failure(b.getSharedDeck(token))).toMatchObject({ kind: 'not_found' });
    expect(await a.listMyShares()).toEqual([]);
  });

  it('allows 50 active links and cuts long titles at 40 characters', async () => {
    const { remote, a } = setup();
    await seedDeck(remote, `${'Long name '.repeat(5)}end`);
    for (let i = 0; i < 50; i++) await a.createDeckShare(DECK);
    expect(await failure(a.createDeckShare(DECK))).toEqual({ kind: 'limit', code: '54000' });
    const shares = await a.listMyShares();
    expect(shares).toHaveLength(50);
    expect(shares[0].title).toBe('Long name Long name Long name Long name');
    await a.revokeDeckShare(shares[0].id);
    await a.createDeckShare(DECK);
  });

  it('rejects a deck name that fails the filter', async () => {
    const { remote, a } = setup();
    await seedDeck(remote, 'Hentai art');
    expect(await failure(a.createDeckShare(DECK))).toEqual({ kind: 'invalid', code: '22023' });
  });
});

describe('reports', () => {
  it('needs a relation to the target for every kind', async () => {
    const { remote, server, a, b, c } = setup();
    await befriend(a, b);
    const [friend] = await a.listFriends();
    expect(await failure(c.submitReport({ kind: 'friend', ref: friend.friendshipId, reason: 'spam' }))).toMatchObject({ kind: 'not_found' });
    await a.submitReport({ kind: 'friend', ref: friend.friendshipId, reason: 'harassment', details: '  mean  ' });

    const circle = await b.createCircle('Group');
    const token = (await b.getCircle(circle)).inviteToken!;
    await a.joinCircle(token);
    const [owner, me] = (await a.getCircle(circle)).members;
    expect(await failure(a.submitReport({ kind: 'circle_member', ref: me.memberId, reason: 'spam' }))).toMatchObject({ kind: 'not_found' });
    expect(await failure(c.submitReport({ kind: 'circle_member', ref: owner.memberId, reason: 'spam' }))).toMatchObject({ kind: 'not_found' });
    await a.submitReport({ kind: 'circle_member', ref: owner.memberId, reason: 'inappropriate_name' });
    expect(await failure(b.submitReport({ kind: 'circle', ref: circle, reason: 'spam' }))).toMatchObject({ kind: 'not_found' });
    expect(await failure(c.submitReport({ kind: 'circle', ref: circle, reason: 'spam' }))).toMatchObject({ kind: 'not_found' });
    await a.submitReport({ kind: 'circle', ref: circle, reason: 'other' });

    const t = START - 1000;
    await remote.as(B).push({ decks: [deckRow('dddddddd-0000-4000-8000-000000000001', 'Words', t)], cards: [], progress: [] });
    const share = await b.createDeckShare('dddddddd-0000-4000-8000-000000000001');
    expect(await failure(b.submitReport({ kind: 'deck_share', ref: null, reason: 'spam', token: share }))).toMatchObject({ kind: 'not_found' });
    expect(await failure(c.submitReport({ kind: 'deck_share', ref: null, reason: 'spam', token: 'f'.repeat(64) }))).toMatchObject({ kind: 'not_found' });
    await c.submitReport({ kind: 'deck_share', ref: null, reason: 'inappropriate_content', token: share });

    expect(server.reports.map((r) => [r.kind, r.reason, r.details])).toEqual([
      ['friend', 'harassment', 'mean'],
      ['circle_member', 'inappropriate_name', ''],
      ['circle', 'other', ''],
      ['deck_share', 'inappropriate_content', ''],
    ]);
    expect(server.reports.every((r) => r.targetUserId === B)).toBe(true);
  });

  it('checks kind, reason and details length, and allows 20 a day', async () => {
    const { a, b } = setup();
    await befriend(a, b);
    const [friend] = await a.listFriends();
    const ref = friend.friendshipId;
    expect(await failure(a.submitReport({ kind: 'user' as never, ref, reason: 'spam' }))).toMatchObject({ kind: 'invalid' });
    expect(await failure(a.submitReport({ kind: 'friend', ref, reason: 'rude' as never }))).toMatchObject({ kind: 'invalid' });
    expect(await failure(a.submitReport({ kind: 'friend', ref, reason: 'spam', details: 'x'.repeat(501) }))).toMatchObject({ kind: 'invalid' });
    await a.submitReport({ kind: 'friend', ref, reason: 'spam', details: ` ${'x'.repeat(500)} ` });
    for (let i = 1; i < 20; i++) await a.submitReport({ kind: 'friend', ref, reason: 'spam' });
    expect(await failure(a.submitReport({ kind: 'friend', ref, reason: 'spam' }))).toEqual({ kind: 'limit', code: '54000' });
  });
});

describe('failure injection', () => {
  it('fails the next call of a method, or every call while offline', async () => {
    const { server, a } = setup();
    server.failNext('listFriends', 'other');
    expect(await failure(a.listFriends())).toMatchObject({ kind: 'other' });
    expect(await a.listFriends()).toEqual([]);
    server.offline(true);
    expect(await failure(a.getMyProfile())).toMatchObject({ kind: 'offline' });
    server.offline(false);
    expect((await a.getMyProfile()).displayName).toBe('Ana');
  });

  it('answers auth without a session', async () => {
    const { remote, a } = setup();
    remote.signOut(A);
    expect(await failure(a.listFriends())).toEqual({ kind: 'auth', code: '42501' });
  });
});
