import Dexie from 'dexie';
import { IDBObjectStore } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fire, makeDevice, type Device } from '../../test/devices';
import { addDays, todayKey } from '../dates';
import type { IdbRepository } from '../repo/idbRepository';
import type { Review } from '../types';
import { dailyRows } from './dailyStats';
import { readCursors } from './engine';
import { FakeServer } from './fakeRemote';
import { isoToMicro } from './mapping';
import { enqueue } from './outbox';

const ME = '0a000000-0000-4000-8000-00000000000a';
const OTHER = '0b000000-0000-4000-8000-00000000000b';

beforeEach(() => {
  // Real time, but every call distinct, so two devices never stamp the same millisecond.
  let t = Date.now();
  vi.spyOn(Date, 'now').mockImplementation(() => (t += 1));
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

const outboxKeys = async (d: Device) => (await d.db.outbox.toArray()).map((e) => e.key).sort();
const live = <T extends { deletedAt: number | null }>(rows: T[]) => rows.filter((r) => r.deletedAt === null);

/** Sync each device in turn until a full round changes nothing. */
async function syncAll(devices: Device[], userId = ME) {
  for (let round = 0; round < 3; round++) for (const d of devices) await d.syncNow(userId);
}

describe('offline edits then reconnect', () => {
  it('queues everything while offline and pushes it all on the online event', async () => {
    const server = new FakeServer();
    const a = await makeDevice(server);
    await a.syncNow(ME);
    const pushesBefore = server.calls.push;

    a.goOffline();
    const deck = a.store.createDeck({ name: 'Biology' });
    const [kept, gone] = a.store.addCards(deck.id, [
      { front: 'Cell', back: 'Unit of life' },
      { front: 'Delete me', back: 'secret answer' },
    ]);
    a.store.answerStudy(kept.id, 'fwd', 1);
    a.store.deleteCard(gone.id);
    await a.settle();
    for (const timer of a.pendingTimers(2000)) fire(timer);
    await a.settle();

    expect(server.calls.push).toBe(pushesBefore);
    expect(server.rows('decks')).toEqual([]);
    expect(a.sync.getSyncStatus().state).toBe('offline');
    expect(await outboxKeys(a)).toEqual(
      [`decks:${deck.id}`, `cards:${kept.id}`, `card_progress:${kept.id}`, `cards:${gone.id}`, `card_progress:${gone.id}`, `daily_stats:${todayKey()}`].sort(),
    );

    a.goOnline();
    await a.settle();
    expect(server.rows('decks').map((d) => d.name)).toEqual(['Biology']);
    const cards = server.rows('cards');
    expect(cards.find((c) => c.id === kept.id)).toMatchObject({ front: 'Cell', deleted_at: null });
    expect(cards.find((c) => c.id === gone.id)).toMatchObject({ front: '', back: '', deleted_at: expect.any(String) });
    expect(server.rows('card_progress').find((p) => p.card_id === kept.id)?.srs.reps).toBe(1);
    const deviceId = (await a.db.meta.get('deviceId'))?.value;
    expect(server.dailyStats(ME)).toEqual([{ user_id: ME, device_id: deviceId, day: todayKey(), cards_reviewed: 1, correct: 1, quizzes: 0 }]);
    expect(await a.db.outbox.count()).toBe(0);
    expect(a.sync.getSyncStatus()).toMatchObject({ state: 'synced', pending: 0, held: 0 });
  });
});

describe('two devices, same card', () => {
  for (const order of ['A first', 'B first'] as const) {
    it(`keeps A's text and B's schedule, then the later edit wins (${order})`, async () => {
      const server = new FakeServer();
      const a = await makeDevice(server);
      const deck = a.store.createDeck({ name: 'Shared' });
      const card = a.store.addCard(deck.id, { type: 'basic', front: 'q', back: 'a' });
      await a.syncNow(ME);
      const b = await makeDevice(server);
      await b.syncNow(ME);
      expect(b.store.getSnapshot().data.cards.map((c) => c.front)).toEqual(['q']);

      a.store.updateCard(card.id, { front: 'q from A' });
      b.store.answerStudy(card.id, 'fwd', 1);
      await syncAll(order === 'A first' ? [a, b] : [b, a]);
      for (const d of [a, b]) {
        const [merged] = d.store.getSnapshot().data.cards;
        expect(merged.front).toBe('q from A');
        expect(merged.srs.reps).toBe(1);
      }
      expect(server.rows('cards')[0].front).toBe('q from A');
      expect(server.rows('card_progress')[0].srs.reps).toBe(1);

      a.store.updateCard(card.id, { front: 'earlier edit' });
      b.store.updateCard(card.id, { front: 'later edit' });
      await syncAll(order === 'A first' ? [a, b] : [b, a]);
      for (const d of [a, b]) expect(d.store.getSnapshot().data.cards[0].front).toBe('later edit');
      expect(server.rows('cards')[0].front).toBe('later edit');
    });
  }
});

describe('delete propagation', () => {
  async function deckFamily() {
    const server = new FakeServer();
    const a = await makeDevice(server);
    const parent = a.store.createDeck({ name: 'Parent', description: 'about' });
    const sub = a.store.createDeck({ name: 'Sub', parentId: parent.id });
    const cards = [
      ...a.store.addCards(parent.id, [{ front: 'P1', back: 'x' }]),
      ...a.store.addCards(sub.id, [{ front: 'S1', back: 'y' }]),
    ];
    await a.syncNow(ME);
    const b = await makeDevice(server);
    await b.syncNow(ME);
    expect(live(await b.db.cards.toArray())).toHaveLength(2);
    return { server, a, b, parent, sub, cards };
  }

  function expectGone(server: FakeServer, b: Device) {
    expect(b.store.getSnapshot().data.decks).toEqual([]);
    expect(b.store.getSnapshot().data.cards).toEqual([]);
    for (const deck of server.rows('decks')) expect(deck.deleted_at).not.toBeNull();
    for (const card of server.rows('cards')) expect(card).toMatchObject({ front: '', back: '', deleted_at: expect.any(String) });
  }

  it('a deleted deck, its sub deck and cards disappear everywhere, leaving stubs', async () => {
    const { server, a, b } = await deckFamily();
    a.store.deleteDeck(a.store.getSnapshot().data.decks.find((d) => d.name === 'Parent')!.id);
    await syncAll([a, b]);
    expectGone(server, b);
    const stored = await b.db.cards.toArray();
    expect(stored).toHaveLength(2);
    for (const card of stored) expect(card).toMatchObject({ front: '', back: '', deletedAt: expect.any(Number) });
    for (const deck of await b.db.decks.toArray()) expect(deck).toMatchObject({ description: '', deletedAt: expect.any(Number) });
  });

  it('a card edited offline after its deck was deleted elsewhere ends deleted too', async () => {
    const { server, a, b, cards } = await deckFamily();
    b.goOffline();
    a.store.deleteDeck(a.store.getSnapshot().data.decks.find((d) => d.name === 'Parent')!.id);
    await a.syncNow(ME);
    b.store.updateCard(cards[1].id, { front: 'edited offline, later' });
    await b.settle();
    b.goOnline();
    await b.settle();
    await syncAll([a, b]);
    expectGone(server, b);
    expect(a.store.getSnapshot().data.cards).toEqual([]);
    expect((await a.db.cards.get(cards[1].id))?.deletedAt).not.toBeNull();
  });
});

describe('interrupted sync resumes', () => {
  it('a lost acknowledgement is re-sent once, with no duplicates', async () => {
    const server = new FakeServer();
    const a = await makeDevice(server);
    const deck = a.store.createDeck({ name: 'D' });
    a.store.addCards(deck.id, [{ front: 'q', back: 'a' }]);
    server.loseAck('push');
    await a.syncNow(ME);
    expect(a.sync.getSyncStatus()).toMatchObject({ state: 'error', error: 'network' });
    expect(server.rows('decks')).toHaveLength(1);
    expect(await a.db.outbox.count()).toBeGreaterThan(0);

    const push = vi.spyOn(server, 'syncPush');
    const [retry] = a.pendingTimers().filter((t) => t.ms < 2000);
    fire(retry);
    await a.settle();
    expect(push.mock.results[0].value).toEqual({ decks: 0, cards: 0, progress: 0 });
    expect(await a.db.outbox.count()).toBe(0);
    expect(server.rows('decks')).toHaveLength(1);
    expect(server.rows('cards')).toHaveLength(1);
    expect(server.rows('card_progress')).toHaveLength(1);
  });

  it('a pull that fails on its second page keeps the first page and its cursor, and the next run finishes', async () => {
    const server = new FakeServer();
    const a = await makeDevice(server);
    const deck = a.store.createDeck({ name: 'Big' });
    a.store.addCards(deck.id, Array.from({ length: 1200 }, (_, i) => ({ front: `q${i}`, back: `a${i}` })));
    await a.syncNow(ME);
    expect(server.rows('cards')).toHaveLength(1200);

    const b = await makeDevice(server);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const repo = b.store.getRepository() as IdbRepository;
    const real = repo.applyRemote.bind(repo);
    let cardPages = 0;
    const apply = vi.spyOn(repo, 'applyRemote').mockImplementation((async (...args: Parameters<typeof repo.applyRemote>) => {
      if (args[0] === 'cards' && (args[1][0] as { deck_id?: string }).deck_id && ++cardPages === 2) throw new Error('disk hiccup');
      return real(...args);
    }) as typeof repo.applyRemote);
    await b.syncNow(ME);
    expect(b.sync.getSyncStatus()).toMatchObject({ state: 'error', error: 'other' });
    expect(await b.db.cards.count()).toBe(500);
    const cursor = (await readCursors(b.db)).cards!;
    const firstPage = server.rows('cards').sort((x, y) => isoToMicro(x.server_updated_at) - isoToMicro(y.server_updated_at) || (x.id < y.id ? -1 : 1))[499];
    expect(cursor).toEqual({ ts: firstPage.server_updated_at, id: firstPage.id });
    expect(b.store.getSnapshot().data.cards).toHaveLength(500);

    apply.mockRestore();
    b.sync.syncNow();
    await b.settle();
    expect(b.sync.getSyncStatus().state).toBe('synced');
    const cards = await b.db.cards.toArray();
    expect(cards).toHaveLength(1200);
    expect(new Set(cards.map((c) => c.id)).size).toBe(1200);
    expect(b.store.getSnapshot().data.cards).toHaveLength(1200);
    expect(cards.every((c) => c.srs.reps === 0 && c.progressUpdatedAt > 0)).toBe(true);
  });

  it('a row that commits late lands behind the cursor and is still pulled (30 s overlap)', async () => {
    const server = new FakeServer();
    const a = await makeDevice(server);
    a.store.createDeck({ name: 'first' });
    await a.syncNow(ME);
    const b = await makeDevice(server);
    await b.syncNow(ME);

    server.delayCommit('push', 10_000);
    a.store.createDeck({ name: 'late' });
    await a.syncNow(ME);
    a.store.createDeck({ name: 'on time' });
    await a.syncNow(ME);
    await b.syncNow(ME);
    expect(b.store.getSnapshot().data.decks.map((d) => d.name).sort()).toEqual(['first', 'on time']);

    server.clock.advance(11_000);
    const late = server.rows('decks').find((d) => d.name === 'late')!;
    const cursor = (await readCursors(b.db)).decks!;
    expect(isoToMicro(late.server_updated_at)).toBeLessThan(isoToMicro(cursor.ts));
    await b.syncNow(ME);
    expect(b.store.getSnapshot().data.decks.map((d) => d.name).sort()).toEqual(['first', 'late', 'on time']);
  });
});

describe('sign-in merge', () => {
  it('unions the account and the guest device by id, claims the guest history, and blocks another account', async () => {
    const server = new FakeServer();
    const a = await makeDevice(server);
    const x = a.store.createDeck({ name: 'X' });
    a.store.addCards(x.id, [{ front: 'x1', back: 'x' }]);
    await a.syncNow(ME);

    const b = await makeDevice(server);
    const y = b.store.createDeck({ name: 'Y' });
    const [y1] = b.store.addCards(y.id, [{ front: 'y1', back: 'y' }, { front: 'y2', back: 'y' }]);
    b.store.answerStudy(y1.id, 'fwd', 1);
    b.store.recordQuiz(y.id, [{ cardId: y1.id, correct: false }]);
    await b.settle();
    expect(await b.db.outbox.count()).toBe(0);

    await b.syncNow(ME);
    await a.syncNow(ME);
    for (const d of [a, b]) {
      const data = d.store.getSnapshot().data;
      expect(data.decks.map((deck) => deck.name).sort()).toEqual(['X', 'Y']);
      expect(data.cards.map((c) => c.front).sort()).toEqual(['x1', 'y1', 'y2']);
    }
    expect(server.rows('decks')).toHaveLength(2);
    expect(server.rows('cards')).toHaveLength(3);
    expect(server.rows('card_progress').find((p) => p.card_id === y1.id)?.srs.reps).toBe(1);
    expect((await b.db.meta.get('guestClaim'))?.value).toEqual({ userId: ME, status: 'done' });
    const deviceId = (await b.db.meta.get('deviceId'))?.value as string;
    const local = dailyRows(await b.db.reviews.toArray(), await b.db.quizzes.toArray());
    expect(server.dailyStats(ME).filter((r) => r.device_id === deviceId).map(({ user_id: _u, device_id: _d, ...row }) => row)).toEqual(local);
    expect(server.claims(ME)).toHaveLength(1);
    expect(server.userStats(ME)).toMatchObject({ total_exp: 10 + 3 + 20 + 15, current_streak: 1 });

    const pushes = server.calls.push;
    b.store.createDeck({ name: 'Not for them' });
    await b.store.whenSaved();
    b.sync.setSyncAccount({ userId: OTHER });
    await b.sync.whenSyncIdle();
    expect(b.sync.getSyncStatus().state).toBe('blocked');
    expect(server.calls.push).toBe(pushes);
    expect(server.rows('decks').filter((d) => d.user_id === OTHER)).toEqual([]);
  });
});

describe('retries', () => {
  it('backs off with growing, capped, jittered delays, resends without duplicates, and a finished sync is a no-op', async () => {
    const server = new FakeServer();
    const a = await makeDevice(server, { random: () => 0.999 });
    const announce = vi.fn(a.store.announceExternalChange);
    a.sync.configureSyncEnv({ announce });
    const deck = a.store.createDeck({ name: 'D' });
    a.store.addCards(deck.id, [{ front: 'q', back: 'a' }]);
    await a.store.whenSaved();

    server.failNext('push', 'network', 2);
    await a.syncNow(ME);
    const retries = () => a.pendingTimers().filter((t) => ![2000, 300_000].includes(t.ms));
    for (let i = 0; i < 2; i++) {
      const [retry] = retries();
      fire(retry);
      await a.settle();
    }
    expect(a.sync.getSyncStatus().state).toBe('synced');
    expect(server.rows('decks')).toHaveLength(1);
    expect(server.rows('cards')).toHaveLength(1);
    expect(await a.db.outbox.count()).toBe(0);

    // Many failures in a row: the delay grows, then stays at the 5 minute cap.
    server.failNext('pull', 'network', 12);
    a.sync.syncNow();
    await a.settle();
    for (let i = 0; i < 11; i++) {
      fire(retries()[0]);
      await a.settle();
    }
    fire(retries()[0]);
    await a.settle();
    expect(a.sync.getSyncStatus().state).toBe('synced');
    // One more failure after a success starts over at 1 second.
    server.failNext('pull', 'network');
    a.sync.syncNow();
    await a.settle();
    const delays = timersDelays(a);
    expect(delays).toEqual([999, 1998, 999, 1998, 3996, 7992, 15984, 31968, 63936, 127872, 255744, 299700, 299700, 299700, 999]);
    for (const d of delays) expect(d).toBeLessThanOrEqual(300_000);
    fire(retries()[0]);
    await a.settle();

    // Re-sending everything changes nothing on the server and stores nothing here.
    announce.mockClear();
    await a.db.transaction('rw', a.db.outbox, () =>
      enqueue(a.db, [
        { table: 'decks', recordId: deck.id },
        ...a.store.getSnapshot().data.cards.flatMap((c) => [
          { table: 'cards' as const, recordId: c.id },
          { table: 'card_progress' as const, recordId: c.id },
        ]),
      ]),
    );
    const push = vi.spyOn(server, 'syncPush');
    a.sync.syncNow();
    await a.settle();
    expect(push.mock.results.map((r) => r.value)).toEqual([
      { decks: 0, cards: 0, progress: 0 },
      { decks: 0, cards: 0, progress: 0 },
      { decks: 0, cards: 0, progress: 0 },
    ]);
    expect(announce).not.toHaveBeenCalled();
    expect(await a.db.outbox.count()).toBe(0);
  });
});

/** Retry delays chosen so far (the engine records each one it schedules). */
function timersDelays(d: Device) {
  return d.timers.map((t) => t.ms).filter((ms) => ms !== 2000 && ms !== 300_000);
}

describe('outbox', () => {
  it('guests enqueue nothing; after linking, records and entries are written together', async () => {
    const server = new FakeServer();
    const a = await makeDevice(server);
    a.store.createDeck({ name: 'guest' });
    await a.store.whenSaved();
    expect(await a.db.outbox.count()).toBe(0);

    await a.syncNow(ME);
    a.goOffline();
    const deck = a.store.createDeck({ name: 'after link' });
    await a.store.whenSaved();
    expect(await a.db.outbox.get(`decks:${deck.id}`)).toMatchObject({ table: 'decks', recordId: deck.id, rev: 1, attempts: 0, fkRetries: 0 });
    a.store.updateDeck(deck.id, { name: 'renamed' });
    await a.store.whenSaved();
    expect((await a.db.outbox.get(`decks:${deck.id}`))?.rev).toBe(2);

    // A failed write stores neither the record nor its entry.
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    });
    const failed = a.store.createDeck({ name: 'not saved' });
    await a.store.whenSaved();
    put.mockRestore();
    expect(a.store.getSnapshot().saveError).toBe('quota');
    expect(await a.db.decks.get(failed.id)).toBeUndefined();
    expect(await a.db.outbox.get(`decks:${failed.id}`)).toBeUndefined();
  });

  it('an edit made while its row is being pushed stays queued', async () => {
    const server = new FakeServer();
    const a = await makeDevice(server);
    await a.syncNow(ME);
    const deck = a.store.createDeck({ name: 'v1' });
    await a.store.whenSaved();
    server.latency(300);
    const pushes = server.calls.push;
    a.sync.syncNow();
    await vi.waitFor(() => expect(server.calls.push).toBe(pushes + 1), { interval: 2 });
    a.store.updateDeck(deck.id, { name: 'v2' });
    await a.store.whenSaved();
    await a.sync.whenSyncIdle();
    expect(server.rows('decks')[0].name).toBe('v1');
    expect((await a.db.outbox.get(`decks:${deck.id}`))?.rev).toBe(2);
    server.latency(0);
    await a.syncNow(ME);
    expect(server.rows('decks')[0].name).toBe('v2');
    expect(await a.db.outbox.count()).toBe(0);
  });

  it('rows over the limits are held, never sent, counted, and released by an edit', async () => {
    const server = new FakeServer();
    const a = await makeDevice(server);
    const long = a.store.createDeck({ name: 'x'.repeat(201) });
    const ok = a.store.createDeck({ name: 'fine' });
    const big = a.store.addCard(ok.id, { type: 'basic', front: 'y'.repeat(21_000), back: 'a' });
    await a.syncNow(ME);
    expect(server.rows('decks').map((d) => d.name)).toEqual(['fine']);
    expect(server.rows('cards')).toEqual([]);
    expect(server.rows('card_progress')).toEqual([]);
    expect(a.sync.getSyncStatus()).toMatchObject({ held: 3, pending: 0 });
    const held = await a.sync.getHeldItems();
    expect(held.map((h) => [h.table, h.reason]).sort()).toEqual([
      ['card_progress', 'parent_missing'],
      ['cards', 'too_large'],
      ['decks', 'too_large'],
    ]);
    expect(held.find((h) => h.table === 'decks')?.label).toBe('x'.repeat(201));
    expect(held.find((h) => h.table === 'cards')?.label).toBe('y'.repeat(40));

    a.store.updateDeck(long.id, { name: 'short now' });
    a.store.updateCard(big.id, { front: 'small' });
    await a.syncNow(ME);
    expect(server.rows('decks').map((d) => d.name).sort()).toEqual(['fine', 'short now']);
    expect(server.rows('cards').map((c) => c.front)).toEqual(['small']);
    expect(server.rows('card_progress')).toHaveLength(1);
    expect(a.sync.getSyncStatus()).toMatchObject({ held: 0, pending: 0, state: 'synced' });
  });

  it('a card whose deck id belongs to another account is held as foreign after bounded retries', async () => {
    const server = new FakeServer();
    const other = await makeDevice(server);
    const theirs = other.store.createDeck({ name: 'theirs' });
    await other.syncNow(OTHER);

    // An imported backup kept their ids.
    const a = await makeDevice(server);
    await a.db.decks.put({ ...theirs });
    await a.store.reloadFromRepo();
    a.store.addCard(theirs.id, { type: 'basic', front: 'mine', back: 'a' });
    await a.syncNow(ME);
    await a.syncNow(ME);
    expect(server.rows('decks').filter((d) => d.user_id === ME)).toEqual([]);
    expect(server.rows('cards')).toEqual([]);
    const held = await a.sync.getHeldItems();
    expect(held.find((h) => h.table === 'cards')?.reason).toBe('foreign');
    expect(held.find((h) => h.table === 'decks')).toMatchObject({ reason: 'foreign', label: 'theirs' });
    expect(a.sync.getSyncStatus().state).toBe('synced');
  });
});

describe('daily totals', () => {
  const reviewOn = (day: string, correct = true): Review => ({
    id: crypto.randomUUID(),
    cardId: crypto.randomUUID(),
    deckId: crypto.randomUUID(),
    ts: Date.now(),
    day,
    mode: 'study',
    correct,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    deletedAt: null,
  });

  it('days older than the window are dropped, and a day refused by the cross-device cap is dropped alone', async () => {
    const server = new FakeServer();
    const a = await makeDevice(server);
    await a.syncNow(ME);
    const today = todayKey();
    const yesterday = addDays(today, -1);
    const old = addDays(today, -10);
    await server.as(ME).pushDailyStats(crypto.randomUUID(), [{ day: today, cards_reviewed: 4999, correct: 0, quizzes: 0 }]);
    await a.db.reviews.bulkPut([reviewOn(today), reviewOn(today), reviewOn(yesterday), reviewOn(old)]);
    await a.db.transaction('rw', a.db.outbox, () =>
      enqueue(a.db, [today, yesterday, old].map((day) => ({ table: 'daily_stats' as const, recordId: day }))),
    );
    const before = server.calls.pushDailyStats;
    await a.syncNow(ME);
    expect(server.calls.pushDailyStats - before).toBe(3);
    const deviceId = (await a.db.meta.get('deviceId'))?.value;
    expect(server.dailyStats(ME).filter((r) => r.device_id === deviceId).map((r) => r.day)).toEqual([yesterday]);
    expect(await a.db.outbox.count()).toBe(0);
    expect(a.sync.getSyncStatus().state).toBe('synced');
  });

  it('a device already claimed counts as done; a device with no history makes no claim', async () => {
    const server = new FakeServer();
    const a = await makeDevice(server);
    const deviceId = crypto.randomUUID();
    await a.db.meta.put({ key: 'deviceId', value: deviceId });
    await a.db.reviews.put(reviewOn(todayKey()));
    await server.as(ME).claimGuestHistory(deviceId, []);
    await a.syncNow(ME);
    expect((await a.db.meta.get('guestClaim'))?.value).toEqual({ userId: ME, status: 'done' });
    expect(a.sync.getSyncStatus().state).toBe('synced');
    expect(server.calls.claimGuestHistory).toBe(2);

    const b = await makeDevice(server);
    await b.syncNow(ME);
    expect(server.calls.claimGuestHistory).toBe(2);
    expect((await b.db.meta.get('guestClaim'))?.value).toEqual({ userId: ME, status: 'done' });
  });
});

describe('IndexedDB version 2', () => {
  it('turns existing tombstones into stubs on upgrade', async () => {
    const old = new Dexie('margin-data', { indexedDB: globalThis.indexedDB, IDBKeyRange: globalThis.IDBKeyRange });
    old.version(1).stores({ decks: 'id, parentId, updatedAt', cards: 'id, deckId, updatedAt, progressUpdatedAt', reviews: 'id, cardId, deckId, day', quizzes: 'id, deckId, day', meta: 'key' });
    const srs = { box: 1, due: '2026-11-20', reps: 1, lapses: 0, lastReviewed: 5 };
    await old.table('decks').bulkPut([
      { id: 'd1', name: 'Gone', description: 'long', createdAt: 1, updatedAt: 9, deletedAt: 9 },
      { id: 'd2', name: 'Live', description: 'kept', createdAt: 1, updatedAt: 1, deletedAt: null },
    ]);
    await old.table('cards').bulkPut([
      { id: 'c1', deckId: 'd1', type: 'mcq', front: 'q', back: 'a', wrong: ['1', '2', '3'], createdAt: 1, updatedAt: 9, progressUpdatedAt: 5, deletedAt: 9, srs },
      { id: 'c2', deckId: 'd2', front: 'q2', back: 'a2', createdAt: 1, updatedAt: 1, progressUpdatedAt: 1, deletedAt: null, srs },
    ]);
    old.close();

    const { MarginDb } = await import('../repo/db');
    const db = new MarginDb();
    await db.open();
    expect(await db.decks.get('d1')).toEqual({ id: 'd1', name: 'Gone', description: '', createdAt: 1, updatedAt: 9, deletedAt: 9 });
    expect(await db.decks.get('d2')).toMatchObject({ description: 'kept' });
    expect(await db.cards.get('c1')).toEqual({ id: 'c1', deckId: 'd1', type: 'mcq', front: '', back: '', createdAt: 1, updatedAt: 9, progressUpdatedAt: 5, deletedAt: 9, srs });
    expect(await db.cards.get('c2')).toMatchObject({ front: 'q2' });
    expect(await db.outbox.count()).toBe(0);
    db.close();
  });
});
