import { IDBObjectStore } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb, openTab } from '../test/fixtures';

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

beforeEach(() => {
  // Two tabs in one test process share a clock; keep every call distinct, as real clicks would be.
  let t = 1_800_000_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => (t += 1));
});

const quotaOnPut = () =>
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
    throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
  });

describe('uid', () => {
  it('returns a v4 UUID, also without crypto.randomUUID and never from Math.random', async () => {
    const { uid } = await import('./store');
    const random = vi.spyOn(Math, 'random');
    expect(uid()).toMatch(V4);
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: real.getRandomValues.bind(real) });
    try {
      const made = Array.from({ length: 50 }, () => uid());
      for (const id of made) expect(id).toMatch(V4);
      expect(new Set(made).size).toBe(50);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(random).not.toHaveBeenCalled();
  });
});

describe('store write-through', () => {
  it('a fresh tab loads exactly what was saved, in the same order', async () => {
    const store = await openTab();
    const gone = store.createDeck({ name: 'To delete' });
    store.addCards(gone.id, [{ front: 'x', back: 'y' }]);
    const parent = store.createDeck({ name: 'Parent', description: 'about' });
    const sub = store.createDeck({ name: 'Sub', parentId: parent.id });
    const batch = store.addCards(parent.id, [
      { front: 'Q1', back: 'A1' },
      { front: 'Q2', back: 'A2' },
      { front: 'Q3', back: 'A3' },
    ]);
    const mcq = store.addCard(sub.id, { type: 'mcq', front: 'Pick', back: 'Right', wrong: ['a', 'b', 'c'] });
    const rev = store.addCard(sub.id, { type: 'reversed', front: 'F', back: 'B' });
    store.updateCard(batch[0].id, { front: 'Q1 edited' });
    store.updateDeck(parent.id, { name: 'Parent renamed' });
    const removed = store.deleteCard(batch[1].id)!;
    store.restoreCard(removed);
    store.deleteCard(batch[2].id);
    store.answerStudy(batch[0].id, 'fwd', 1);
    store.answerStudy(rev.id, 'rev', 2);
    store.recordQuiz(parent.id, [
      { cardId: batch[0].id, correct: true },
      { cardId: mcq.id, correct: false },
    ]);
    const undo = store.resetCards([batch[0].id]);
    store.restoreSchedules(undo);
    store.resetCards([rev.id]);
    store.deleteDeck(gone.id);
    await store.whenSaved();

    const before = store.getSnapshot().data;
    expect(before.decks.map((d) => d.name)).toEqual(['Sub', 'Parent renamed']);
    expect(before.cards.map((c) => c.id)).toEqual([batch[0].id, batch[1].id, mcq.id, rev.id]);
    expect(before.reviews).toHaveLength(4);
    expect(before.quizzes).toHaveLength(1);

    const fresh = await openTab();
    const after = fresh.getSnapshot().data;
    expect(after).toEqual(before);
    for (const table of ['decks', 'cards', 'reviews', 'quizzes'] as const) {
      expect(after[table].map((r) => r.id)).toEqual(before[table].map((r) => r.id));
    }
    expect(store.getSnapshot().saveError).toBeNull();

    // Deletes are tombstones in IndexedDB.
    const db = await openDb();
    expect((await db.decks.get(gone.id))?.deletedAt).toEqual(expect.any(Number));
    expect((await db.cards.get(batch[2].id))?.deletedAt).toEqual(expect.any(Number));
    expect((await db.cards.get(batch[1].id))?.deletedAt).toBeNull();
    db.close();
  });

  it('stamps content edits and study answers apart', async () => {
    const store = await openTab();
    const deck = store.createDeck({ name: 'D' });
    const card = store.addCard(deck.id, { type: 'basic', front: 'q', back: 'a' });
    store.updateCard(card.id, { front: 'q2' });
    const edited = store.getSnapshot().data.cards[0];
    expect(edited.updatedAt).toBeGreaterThan(card.updatedAt);
    expect(edited.progressUpdatedAt).toBe(card.progressUpdatedAt);
    store.answerStudy(card.id, 'fwd', 1);
    const studied = store.getSnapshot().data.cards[0];
    expect(studied.updatedAt).toBe(edited.updatedAt);
    expect(studied.progressUpdatedAt).toBeGreaterThan(edited.progressUpdatedAt);
  });
});

describe('two tabs', () => {
  it('see each other’s changes and never regress a newer record', async () => {
    const a = await openTab();
    const b = await openTab();

    const deck = a.createDeck({ name: 'From A' });
    const card = a.addCard(deck.id, { type: 'basic', front: 'q', back: 'a' });
    await a.whenSaved();
    await vi.waitFor(() => expect(b.getSnapshot().data.decks.map((d) => d.name)).toEqual(['From A']));

    b.updateDeck(deck.id, { name: 'Edited in B' });
    await b.whenSaved();
    await vi.waitFor(() => expect(a.getSnapshot().data.decks[0].name).toBe('Edited in B'));

    // A studies while B edits the text of the same card: both survive.
    b.updateCard(card.id, { front: 'q from B' });
    a.answerStudy(card.id, 'fwd', 1);
    await Promise.all([a.whenSaved(), b.whenSaved()]);
    await Promise.all([a.reloadFromRepo(), b.reloadFromRepo()]);
    for (const tab of [a, b]) {
      const merged = tab.getSnapshot().data.cards[0];
      expect(merged.front).toBe('q from B');
      expect(merged.srs.reps).toBe(1);
    }

    // A's edit can't be saved for a while; B renames later. A's late save must not undo B's newer name.
    const put = quotaOnPut();
    a.updateDeck(deck.id, { name: 'Stale from A' });
    await a.whenSaved();
    expect(a.getSnapshot().saveError).toBe('quota');
    put.mockRestore();
    b.updateDeck(deck.id, { name: 'Newer from B' });
    await b.whenSaved();
    a.retrySave();
    await a.whenSaved();
    expect(a.getSnapshot().saveError).toBeNull();

    const fresh = await openTab();
    expect(fresh.getSnapshot().data.decks[0].name).toBe('Newer from B');
    await vi.waitFor(() => expect(a.getSnapshot().data.decks[0].name).toBe('Newer from B'));
  });
});

describe('save errors', () => {
  it('a full disk shows the quota notice, and Save again clears it once writes work', async () => {
    const store = await openTab();
    const put = quotaOnPut();
    const deck = store.createDeck({ name: 'Unsaved for now' });
    expect(store.getSnapshot().data.decks).toEqual([deck]);
    await store.whenSaved();
    expect(store.getSnapshot().saveError).toBe('quota');

    put.mockRestore();
    store.retrySave();
    await store.whenSaved();
    expect(store.getSnapshot().saveError).toBeNull();
    const fresh = await openTab();
    expect(fresh.getSnapshot().data.decks.map((d) => d.id)).toEqual([deck.id]);
  });
});

describe('study plans', () => {
  it('sets a plan on top-level decks only, schedules under it, notes the first-met day, and practice changes nothing', async () => {
    const store = await openTab();
    const { todayKey, addDays } = await import('./dates');
    const today = todayKey();
    const deck = store.createDeck({ name: 'Planned', plan: { style: 'steady', newPerDay: 10, sureness: 'super' } });
    const sub = store.createDeck({ name: 'Sub', parentId: deck.id, plan: { style: 'practice', newPerDay: 20 } });
    expect(sub.plan).toBeUndefined();
    store.setDeckPlan(sub.id, { style: 'practice', newPerDay: 20 });
    expect(store.getSnapshot().data.decks.find((d) => d.id === sub.id)?.plan).toBeUndefined();

    const card = store.addCard(sub.id, { type: 'basic', front: 'Q', back: 'A' });
    store.answerPractice(card.id, 'fwd', 1);
    let data = store.getSnapshot().data;
    expect(data.cards[0].srs).toEqual(card.srs);
    expect(data.reviews.at(-1)).toMatchObject({ mode: 'practice', grade: 1, correct: true });

    // Box 1 and 2 under Super sure: 1 day, then round(3 × 0.46) = 1 day.
    store.answerStudy(card.id, 'fwd', 1);
    data = store.getSnapshot().data;
    expect(data.cards[0].srs).toMatchObject({ box: 1, reps: 1, introduced: today, due: addDays(today, 1) });
    store.answerStudy(card.id, 'fwd', 1);
    expect(store.getSnapshot().data.cards[0].srs).toMatchObject({ box: 2, introduced: today, due: addDays(today, 1) });

    const before = store.getSnapshot().data.decks.find((d) => d.id === deck.id)!;
    store.setDeckPlan(deck.id, { ...before.plan!, newPerDay: 30 });
    const after = store.getSnapshot().data.decks.find((d) => d.id === deck.id)!;
    expect(after.plan?.newPerDay).toBe(30);
    expect(after.updatedAt).toBeGreaterThan(before.updatedAt);
    // Card progress is untouched by a plan change.
    expect(store.getSnapshot().data.cards[0].srs.box).toBe(2);

    store.bringBackCard(card.id);
    await store.whenSaved();
    const reloaded = await openTab();
    expect(reloaded.getSnapshot().data.decks.find((d) => d.id === deck.id)?.plan?.newPerDay).toBe(30);
  });

  it('stores a catch-up pile on the first answer of its first day, once', async () => {
    const store = await openTab();
    const { todayKey, addDays } = await import('./dates');
    const today = todayKey();
    const deck = store.createDeck({ name: 'Pile', plan: { style: 'steady', newPerDay: 0 } });
    const cards = store.addCards(deck.id, Array.from({ length: 40 }, (_, i) => ({ front: `Q${i}`, back: 'A' })));
    const late = { box: 2, due: addDays(today, -5), reps: 2, lapses: 0, lastReviewed: 1 };
    store.restoreSchedules(cards.map((c) => ({ id: c.id, srs: late, variantSrs: undefined })));
    store.answerStudy(cards[0].id, 'fwd', 1);
    const plan = () => store.getSnapshot().data.decks.find((d) => d.id === deck.id)?.plan;
    expect(plan()?.catchUpFrom).toEqual({ day: today, pile: 40 });
    store.answerStudy(cards[1].id, 'fwd', 1);
    expect(plan()?.catchUpFrom).toEqual({ day: today, pile: 40 });
  });
});
