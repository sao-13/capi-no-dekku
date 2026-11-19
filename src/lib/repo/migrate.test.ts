import { IDBObjectStore } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { DATA_KEY, legacyFixture, oldId, openDb, openTab, quietErrors, readFlag, uuidId } from '../../test/fixtures';
import { normalize } from './normalize';
import { UUID_RE } from './uuid';

const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

async function storedCounts() {
  const db = await openDb();
  const counts = {
    decks: await db.decks.count(),
    cards: await db.cards.count(),
    reviews: await db.reviews.count(),
    quizzes: await db.quizzes.count(),
  };
  const idMap = (await db.meta.get('idMap'))?.value as Record<string, string> | undefined;
  db.close();
  return { counts, idMap };
}

const legacyCounts = { decks: 2, cards: 3, reviews: 3, quizzes: 1 };

describe('migration from margin:data:v1', () => {
  it('with no legacy data, sets the flag and starts empty', async () => {
    const store = await openTab();
    expect(readFlag()).toMatchObject({ backend: 'idb', schema: 1 });
    expect(store.getSnapshot().data).toEqual({ version: 1, decks: [], cards: [], reviews: [], quizzes: [] });
    expect(store.getSnapshot().loadNotice).toBeNull();
    expect(localStorage.getItem(DATA_KEY)).toBeNull();
  });

  it('copies UUID data as it is, in the same order, and never touches the old key', async () => {
    const legacy = legacyFixture(uuidId);
    const raw = JSON.stringify(legacy);
    localStorage.setItem(DATA_KEY, raw);

    const store = await openTab();
    const { data } = store.getSnapshot();
    expect(readFlag()).toMatchObject({ backend: 'idb', schema: 1 });
    expect(data).toEqual(normalize(legacy));
    expect(ids(data.decks)).toEqual(ids(legacy.decks));
    expect(ids(data.cards)).toEqual(ids(legacy.cards));
    expect(ids(data.reviews)).toEqual(ids(legacy.reviews));
    expect(ids(data.quizzes)).toEqual(ids(legacy.quizzes));
    // Plan 2.1 normalization.
    expect(data.cards.map((c) => [c.updatedAt, c.progressUpdatedAt, c.deletedAt])).toEqual([
      [1100, 5000, null],
      [2100, 7000, null],
      [2200, 6000, null],
    ]);
    expect(data.reviews[0]).toMatchObject({ createdAt: 5000, updatedAt: 5000, deletedAt: null });
    expect(data.quizzes[0]).toMatchObject({ createdAt: 8000, updatedAt: 8000, deletedAt: null });
    expect((await storedCounts()).counts).toEqual(legacyCounts);

    // Edits after the migration go to IndexedDB only.
    store.updateDeck(uuidId(1), { name: 'Renamed' });
    store.answerStudy(uuidId(10), 'fwd', 1);
    await store.whenSaved();
    expect(localStorage.getItem(DATA_KEY)).toBe(raw);
  });

  it('remaps non-UUID ids and every reference, and copies note keys', async () => {
    const legacy = legacyFixture(oldId);
    localStorage.setItem(DATA_KEY, JSON.stringify(legacy));
    localStorage.setItem('margin:notes', JSON.stringify({ [oldId(10)]: 'card note' }));
    localStorage.setItem(`margin:notebook:${oldId(1)}`, 'deck note');

    const store = await openTab();
    const { data } = store.getSnapshot();
    const { idMap } = await storedCounts();
    const to = (n: number) => idMap![oldId(n)];

    expect(Object.keys(idMap!).sort()).toEqual([1, 2, 10, 11, 12, 20, 21, 22, 30, 98, 99].map(oldId).sort());
    for (const value of Object.values(idMap!)) expect(value).toMatch(UUID_RE);
    for (const row of [...data.decks, ...data.cards, ...data.reviews, ...data.quizzes]) expect(row.id).toMatch(UUID_RE);

    expect(ids(data.decks)).toEqual([to(2), to(1)]);
    expect(data.decks[0].parentId).toBe(to(1));
    expect(data.cards.map((c) => [c.id, c.deckId])).toEqual([
      [to(10), to(1)],
      [to(11), to(2)],
      [to(12), to(2)],
    ]);
    expect(data.reviews.map((r) => [r.id, r.cardId, r.deckId])).toEqual([
      [to(20), to(10), to(1)],
      [to(21), to(11), to(2)],
      [to(22), to(99), to(98)],
    ]);
    expect(data.quizzes.map((q) => [q.id, q.deckId])).toEqual([[to(30), to(1)]]);

    // Not record ids: left alone.
    expect(data.cards[2].occlusion?.imageId).toBe('img-abc');
    expect(data.cards[2].occlusion?.masks.map((m) => m.id)).toEqual(['mask-1', 'mask-2']);
    expect(Object.keys(data.cards[2].variantSrs!)).toEqual(['mask-2']);
    expect(Object.keys(data.cards[1].variantSrs!)).toEqual(['rev']);
    expect(data.reviews[1].variant).toBe('rev');

    const notes = JSON.parse(localStorage.getItem('margin:notes')!);
    expect(notes).toEqual({ [oldId(10)]: 'card note', [to(10)]: 'card note' });
    expect(localStorage.getItem(`margin:notebook:${oldId(1)}`)).toBe('deck note');
    expect(localStorage.getItem(`margin:notebook:${to(1)}`)).toBe('deck note');

    // A second boot keeps the same ids.
    const again = await openTab();
    expect(again.getSnapshot().data).toEqual(data);
  });

  it('an interrupted migration leaves no flag and no partial data, and the next boot finishes it', async () => {
    quietErrors();
    const legacy = legacyFixture(uuidId);
    const raw = JSON.stringify(legacy);
    localStorage.setItem(DATA_KEY, raw);
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {
      throw new Error('disk hiccup');
    });

    const first = await openTab();
    expect(put).toHaveBeenCalled();
    expect(readFlag()).toBeNull();
    expect(localStorage.getItem(DATA_KEY)).toBe(raw);
    expect(first.getSnapshot().data).toEqual(normalize(legacy));
    expect((await storedCounts()).counts).toEqual({ decks: 0, cards: 0, reviews: 0, quizzes: 0 });

    const second = await openTab();
    expect(readFlag()).toMatchObject({ backend: 'idb' });
    expect(second.getSnapshot().data).toEqual(normalize(legacy));
    expect((await storedCounts()).counts).toEqual(legacyCounts);
    expect(localStorage.getItem(DATA_KEY)).toBe(raw);
  });

  it('a copy that failed verification is not accepted on the next boot either', async () => {
    quietErrors();
    const raw = JSON.stringify(legacyFixture(uuidId));
    localStorage.setItem(DATA_KEY, raw);
    const realPut = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(function (this: IDBObjectStore, value: { name?: string }) {
      return realPut.call(this, { ...value, name: 'corrupted' });
    } as never);

    const first = await openTab();
    expect(readFlag()).toBeNull();
    expect(first.getSnapshot().data).toEqual(normalize(legacyFixture(uuidId)));

    const second = await openTab();
    expect(readFlag()).toBeNull();
    expect(second.getSnapshot().data).toEqual(normalize(legacyFixture(uuidId)));
    expect(localStorage.getItem(DATA_KEY)).toBe(raw);
  });

  it('two tabs migrating at once share one id map and write no duplicates', async () => {
    localStorage.setItem(DATA_KEY, JSON.stringify(legacyFixture(oldId)));
    vi.resetModules();
    const a = await import('../store');
    vi.resetModules();
    const b = await import('../store');
    await Promise.all([a.hydrate(), b.hydrate()]);

    const { counts, idMap } = await storedCounts();
    expect(counts).toEqual(legacyCounts);
    expect(Object.keys(idMap!)).toHaveLength(11);
    expect(a.getSnapshot().data).toEqual(b.getSnapshot().data);
    expect(a.getSnapshot().data.decks.map((d) => d.id).sort()).toEqual([idMap![oldId(1)], idMap![oldId(2)]].sort());
  });

  it('unreadable legacy data is backed up and the app starts empty on IndexedDB', async () => {
    localStorage.setItem(DATA_KEY, '{not json');
    const store = await openTab();
    const { loadNotice, data, saveError } = store.getSnapshot();
    expect(loadNotice?.kind).toBe('recovered');
    const backupKey = (loadNotice as { backupKey: string }).backupKey;
    expect(localStorage.getItem(backupKey)).toBe('{not json');
    expect(data.decks).toEqual([]);
    expect(saveError).toBeNull();
    expect(readFlag()).toMatchObject({ backend: 'idb' });

    const deck = store.createDeck({ name: 'Fresh' });
    await store.whenSaved();
    expect(localStorage.getItem(DATA_KEY)).toBe('{not json');
    const next = await openTab();
    expect(next.getSnapshot().data.decks.map((d) => d.id)).toEqual([deck.id]);
    expect(next.getSnapshot().loadNotice).toBeNull();
  });

  it('rolls back to margin:data:v1 and forward again without losing edits', async () => {
    const legacy = legacyFixture(uuidId);
    localStorage.setItem(DATA_KEY, JSON.stringify(legacy));
    const migrated = await openTab();
    migrated.updateDeck(uuidId(1), { name: 'Edited after migration' });
    migrated.deleteCard(uuidId(10));
    await migrated.whenSaved();

    const { setStorageBackend } = await import('./index');
    setStorageBackend('legacy');
    expect(readFlag()).toEqual({ backend: 'legacy' });
    const rolledBack = await openTab();
    const old = rolledBack.getSnapshot().data;
    // As documented: edits made after the migration aren't visible while rolled back.
    expect(old.decks.find((d) => d.id === uuidId(1))?.name).toBe('Parent');
    expect(old.cards.map((c) => c.id)).toContain(uuidId(10));
    // Work done while rolled back is saved to the old key and carried forward later.
    const added = rolledBack.addCard(uuidId(2), { type: 'basic', front: 'Rollback Q', back: 'Rollback A' });
    await rolledBack.whenSaved();
    expect(JSON.parse(localStorage.getItem(DATA_KEY)!).cards.map((c: { id: string }) => c.id)).toContain(added.id);

    setStorageBackend(null);
    const forward = await openTab();
    const now = forward.getSnapshot().data;
    expect(readFlag()).toMatchObject({ backend: 'idb' });
    expect(now.decks.find((d) => d.id === uuidId(1))?.name).toBe('Edited after migration');
    expect(now.cards.map((c) => c.id)).not.toContain(uuidId(10));
    expect(now.cards.map((c) => c.id)).toContain(added.id);
    expect((await storedCounts()).counts).toEqual({ ...legacyCounts, cards: 4 });
  });

  it('falls back to localStorage when IndexedDB is unavailable', async () => {
    quietErrors();
    const legacy = legacyFixture(uuidId);
    localStorage.setItem(DATA_KEY, JSON.stringify(legacy));
    vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new Error('IndexedDB is disabled');
    });

    const store = await openTab();
    expect(store.getSnapshot().data).toEqual(normalize(legacy));
    expect(store.getSnapshot().saveError).toBeNull();
    expect(readFlag()).toBeNull();

    const deck = store.createDeck({ name: 'Saved the old way' });
    await store.whenSaved();
    const saved = JSON.parse(localStorage.getItem(DATA_KEY)!);
    expect(saved.decks[0]).toEqual(deck);
    expect(store.getSnapshot().saveError).toBeNull();
  });

  it('once migrated, never writes the old key even if IndexedDB later fails to open', async () => {
    quietErrors();
    const raw = JSON.stringify(legacyFixture(uuidId));
    localStorage.setItem(DATA_KEY, raw);
    await openTab();
    vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new Error('IndexedDB is disabled');
    });

    const store = await openTab();
    expect(store.getSnapshot().saveError).toBe('unavailable');
    store.createDeck({ name: 'Not saved' });
    await store.whenSaved();
    expect(localStorage.getItem(DATA_KEY)).toBe(raw);
  });
});
