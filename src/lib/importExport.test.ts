import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { openTab } from '../test/fixtures';
import { todayKey } from './dates';
import type { AppData, Card, Deck } from './types';

/** A Map-backed localStorage, so "clearing" the browser doesn't depend on the setup file. */
class TestStorage implements Storage {
  private items = new Map<string, string>();
  get length() {
    return this.items.size;
  }
  clear() {
    this.items.clear();
  }
  getItem(key: string) {
    return this.items.get(key) ?? null;
  }
  key(index: number) {
    return [...this.items.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.items.delete(key);
  }
  setItem(key: string, value: string) {
    this.items.set(key, String(value));
  }
}

/** A fresh store, import module and image store on the current browser storage. */
async function load() {
  const store = await openTab();
  const io = await import('./importExport');
  const images = await import('./images');
  const text = await import('./textImport');
  return { store, io, images, text };
}

/** "Clear the browser": new IndexedDB and localStorage, then a fresh app. Not deleteDeck, which leaves tombstones. */
async function freshBrowser() {
  Object.defineProperty(globalThis, 'localStorage', { value: new TestStorage(), configurable: true, writable: true });
  Object.defineProperty(globalThis, 'indexedDB', { value: new IDBFactory(), configurable: true, writable: true });
  return load();
}

type World = Awaited<ReturnType<typeof load>>;

const clock = () => ({ today: '2026-11-19', now: Date.now() });
const withoutStamps = (data: AppData) => ({
  decks: data.decks.map(({ updatedAt: _u, ...d }) => d),
  cards: data.cards.map(({ updatedAt: _u, progressUpdatedAt: _p, ...c }) => c),
});

async function exportAll({ store, io }: World, deckId?: string) {
  await store.whenSaved();
  return io.exportBackup(store.getSnapshot().data, { ...clock(), deckId });
}

async function importBackup({ store, io }: World, text: string, keepProgress = true) {
  const parsed = io.parseBackup(text);
  if (!parsed.ok) throw new Error(parsed.message);
  const images = await io.writeBackupImages(parsed.backup);
  const plan = io.planBackupImport(store.getSnapshot().data, parsed.backup, { ...clock(), keepProgress });
  const result = store.importData(plan);
  await store.whenSaved();
  return { result, images, backup: parsed.backup };
}

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 250, 251, 252]);

/** A deck, a sub deck, all six card types (one occlusion card with a stored image), some studied. */
async function makeLibrary(world: World) {
  const { store, images } = world;
  const other = store.createDeck({ name: 'Other deck', description: 'second' });
  const parent = store.createDeck({ name: 'Biology', description: 'cells' });
  const sub = store.createDeck({ name: 'Mitosis', parentId: parent.id });
  store.addCard(other.id, { type: 'basic', front: 'Lone', back: 'card' });
  const basic = store.addCard(parent.id, { type: 'basic', front: '**Cell**', back: 'Smallest unit, costs \\$0' });
  const reversed = store.addCard(parent.id, { type: 'reversed', front: 'ATP', back: 'Energy' });
  const cloze = store.addCard(sub.id, { type: 'cloze', front: '{{c1::Prophase}} then {{c2::metaphase}}', back: '' });
  await images.putImage('img-1', new Blob([PNG_BYTES], { type: 'image/png' }));
  const occlusion = store.addCard(sub.id, {
    type: 'occlusion',
    front: 'Label it',
    back: '',
    occlusion: {
      imageId: 'img-1',
      width: 100,
      height: 50,
      mode: 'hide-all',
      masks: [
        { id: 'm-a', x: 0, y: 0, w: 0.5, h: 0.5 },
        { id: 'm-b', x: 0.5, y: 0.5, w: 0.25, h: 0.25, color: 'clay' },
      ],
    },
  });
  store.addCard(sub.id, { type: 'mcq', front: 'Pick', back: 'Right', wrong: ['W1', 'W2', 'W3'] });
  store.addCard(parent.id, { type: 'typein', front: 'Type H2O', back: 'water' });
  store.answerStudy(basic.id, 'fwd', 1);
  store.answerStudy(reversed.id, 'rev', 1);
  store.answerStudy(cloze.id, 'c2', 3);
  store.answerStudy(occlusion.id, 'm-b', 2);
  await store.whenSaved();
  return { parent, sub, other };
}

describe('backup round trip', () => {
  it('export, clear, import gives the same decks, cards, order and image bytes', async () => {
    const first = await load();
    await makeLibrary(first);
    const original = withoutStamps(first.store.getSnapshot().data);
    expect(original.cards.some((c) => c.variantSrs)).toBe(true);
    const exported = await exportAll(first);
    expect(exported.fileName).toMatch(/^capis-deck-\d{4}-\d{2}-\d{2}\.json$/);
    expect(exported).toMatchObject({ decks: 3, cards: 7 });
    const file = JSON.parse(exported.text);
    expect(file).toMatchObject({ format: 'capis-deck', version: 1, app: 'Capi’s Deck' });
    expect(Object.keys(file.images)).toEqual(['img-1']);
    expect(file.images['img-1']).toMatch(/^data:image\/png;base64,/);
    expect(file.reviews).toBeUndefined();
    expect(file.decks[0].updatedAt).toBeUndefined();

    const second = await freshBrowser();
    expect(second.store.getSnapshot().data.decks).toEqual([]);
    expect(await second.images.getImage('img-1')).toBeUndefined();
    const { result, images } = await importBackup(second, exported.text);
    expect(result).toMatchObject({ decks: 3, cards: 7, duplicates: 0, alreadyThere: 0, unreadable: 0 });
    expect(images).toEqual({ written: 1, failed: 0 });

    const imported = second.store.getSnapshot().data;
    expect(withoutStamps(imported)).toEqual(original);
    expect(imported.reviews).toEqual([]);
    for (const deck of imported.decks) expect(deck.deletedAt).toBeNull();
    const blob = await second.images.getImage('img-1');
    expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(PNG_BYTES);

    // What a reload shows is what memory showed.
    const reloaded = await openTab();
    expect(reloaded.getSnapshot().data.decks).toEqual(imported.decks);
    expect(reloaded.getSnapshot().data.cards).toEqual(imported.cards);
  });

  it('carries pictures shown in card text (from Anki imports) both ways', async () => {
    const first = await load();
    const deck = first.store.createDeck({ name: 'Anki' });
    await first.images.putImage('img-text', new Blob([PNG_BYTES], { type: 'image/png' }));
    first.store.addCard(deck.id, { type: 'basic', front: 'Which cell?', back: 'This one ![cell](img:img-text)' });
    const exported = await exportAll(first);
    expect(Object.keys(JSON.parse(exported.text).images)).toEqual(['img-text']);

    const second = await freshBrowser();
    const { images } = await importBackup(second, exported.text);
    expect(images).toEqual({ written: 1, failed: 0 });
    const blob = await second.images.getImage('img-text');
    expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(PNG_BYTES);
  });

  it('keeps a study plan and the day each item was first met', async () => {
    const first = await load();
    const deck = first.store.createDeck({ name: 'Planned', plan: { style: 'exam', newPerDay: 20, examDate: '2027-03-20', sureness: 'pretty' } });
    const card = first.store.addCard(deck.id, { type: 'reversed', front: 'Q', back: 'A' });
    first.store.answerStudy(card.id, 'fwd', 1);
    const met = first.store.getSnapshot().data.cards[0].srs.introduced;
    expect(met).toBe(todayKey());
    const exported = await exportAll(first);
    expect(JSON.parse(exported.text).decks[0].plan).toEqual(deck.plan);

    const second = await freshBrowser();
    await importBackup(second, exported.text);
    const data = second.store.getSnapshot().data;
    expect(data.decks[0].plan).toEqual(deck.plan);
    expect(data.cards[0].srs.introduced).toBe(met);
  });

  it('exports one deck with its sub decks and their own cards', async () => {
    const world = await load();
    const { parent, sub, other } = await makeLibrary(world);
    world.store.updateDeck(parent.id, { name: 'Biology: Cells & More!' });
    const exported = await exportAll(world, parent.id);
    expect(exported.fileName).toMatch(/^capis-deck-biology-cells-more-\d{4}-\d{2}-\d{2}\.json$/);
    const file = JSON.parse(exported.text);
    expect(file.decks.map((d: Deck) => d.id).sort()).toEqual([parent.id, sub.id].sort());
    expect(file.cards).toHaveLength(6);
    expect(file.cards.some((c: Card) => c.deckId === other.id)).toBe(false);
  });

  it('names an export with a Japanese deck name', async () => {
    const { io } = await load();
    expect(io.backupFileName('2026-11-19', '日本語 N5')).toBe('capis-deck-日本語-n5-2026-11-19.json');
    expect(io.backupFileName('2026-11-19', '!!!')).toBe('capis-deck-2026-11-19.json');
  });
});

describe('backup import rules', () => {
  it('adds nothing when the same backup is imported again', async () => {
    const world = await load();
    await makeLibrary(world);
    const exported = await exportAll(world);
    const before = world.store.getSnapshot().data;
    const { result } = await importBackup(world, exported.text);
    expect(result).toMatchObject({ decks: 0, cards: 0, alreadyThere: 7 });
    expect(world.store.getSnapshot().data).toBe(before);
  });

  it('starts every card as new when study progress is not kept', async () => {
    const first = await load();
    await makeLibrary(first);
    const exported = await exportAll(first);
    const second = await freshBrowser();
    await importBackup(second, exported.text, false);
    for (const card of second.store.getSnapshot().data.cards) {
      expect(card.srs).toEqual({ box: 0, due: todayKey(), reps: 0, lapses: 0, lastReviewed: null });
      expect(card.variantSrs).toBeUndefined();
    }
  });

  const srs = { box: 2, due: '2026-11-01', reps: 2, lapses: 0, lastReviewed: 5 };
  const backupText = (decks: unknown[], cards: unknown[], extra: Record<string, unknown> = {}) =>
    JSON.stringify({ format: 'capis-deck', version: 1, exportedAt: '', app: 'Capi’s Deck', decks, cards, images: {}, ...extra });

  it('gives non-UUID ids new ones and keeps references pointing at the right records', async () => {
    const world = await load();
    const text = backupText(
      [
        { id: 'old-sub', name: 'Sub', description: '', parentId: 'old-parent', createdAt: 20 },
        { id: 'old-parent', name: 'Parent', description: '', createdAt: 10 },
      ],
      [
        { id: 'old-card-1', deckId: 'old-sub', type: 'basic', front: 'a', back: 'b', createdAt: 30, srs },
        { id: 'old-card-2', deckId: 'old-parent', front: 'c', back: 'd', createdAt: 40, srs },
      ],
    );
    const { result } = await importBackup(world, text);
    expect(result).toMatchObject({ decks: 2, cards: 2 });
    const data = world.store.getSnapshot().data;
    const parent = data.decks.find((d) => d.name === 'Parent')!;
    const sub = data.decks.find((d) => d.name === 'Sub')!;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    for (const record of [parent, sub, ...data.cards]) expect(record.id).toMatch(uuid);
    expect(sub.parentId).toBe(parent.id);
    expect(data.cards.find((c) => c.front === 'a')!.deckId).toBe(sub.id);
    expect(data.cards.find((c) => c.front === 'c')).toMatchObject({ deckId: parent.id, type: 'basic' });
  });

  it('restores two identical cards with their own ids in one deck', async () => {
    const world = await load();
    const deckId = '00000000-0000-4000-8000-0000000000d1';
    const text = backupText(
      [{ id: deckId, name: 'Twins', description: '', createdAt: 1 }],
      [
        { id: '00000000-0000-4000-8000-0000000000c1', deckId, type: 'basic', front: 'same', back: 'card', createdAt: 1, srs },
        { id: '00000000-0000-4000-8000-0000000000c2', deckId, type: 'basic', front: 'same', back: 'card', createdAt: 2, srs },
      ],
    );
    const { result } = await importBackup(world, text);
    expect(result).toMatchObject({ decks: 1, cards: 2, duplicates: 0 });
    const again = await importBackup(world, text);
    expect(again.result).toMatchObject({ cards: 0, alreadyThere: 2 });
  });

  it('merges into a live deck with the same id and keeps its name', async () => {
    const world = await load();
    const deck = world.store.createDeck({ name: 'Mine', description: 'kept' });
    world.store.addCard(deck.id, { type: 'basic', front: 'same', back: 'card' });
    const text = backupText(
      [{ id: deck.id, name: 'Theirs', description: 'other', createdAt: 1 }],
      [
        { id: '00000000-0000-4000-8000-000000000001', deckId: deck.id, type: 'basic', front: 'new', back: 'card', createdAt: 1, srs },
        { id: '00000000-0000-4000-8000-000000000002', deckId: deck.id, type: 'basic', front: ' same ', back: 'card', createdAt: 2, srs },
      ],
    );
    const { result } = await importBackup(world, text);
    expect(result).toMatchObject({ decks: 0, cards: 1, duplicates: 1 });
    const data = world.store.getSnapshot().data;
    expect(data.decks).toHaveLength(1);
    expect(data.decks[0]).toMatchObject({ name: 'Mine', description: 'kept' });
    expect(data.decks[0].updatedAt).toBeGreaterThan(deck.updatedAt);
    expect(data.cards.map((c) => c.front)).toEqual(['new', 'same']);
  });

  it('makes a deck top-level when its parent is missing or is itself a sub deck', async () => {
    const world = await load();
    const text = backupText(
      [
        { id: '00000000-0000-4000-8000-00000000000a', name: 'Orphan', description: '', parentId: '00000000-0000-4000-8000-0000000000ff', createdAt: 1 },
        { id: '00000000-0000-4000-8000-00000000000b', name: 'Top', description: '', createdAt: 2 },
        { id: '00000000-0000-4000-8000-00000000000c', name: 'Sub', description: '', parentId: '00000000-0000-4000-8000-00000000000b', createdAt: 3 },
        { id: '00000000-0000-4000-8000-00000000000d', name: 'Too deep', description: '', parentId: '00000000-0000-4000-8000-00000000000c', createdAt: 4 },
      ],
      [],
    );
    await importBackup(world, text);
    const byName = new Map(world.store.getSnapshot().data.decks.map((d) => [d.name, d]));
    expect(byName.get('Orphan')!.parentId).toBeUndefined();
    expect(byName.get('Sub')!.parentId).toBe('00000000-0000-4000-8000-00000000000b');
    expect(byName.get('Too deep')!.parentId).toBeUndefined();
  });

  it('counts bad records and bad images without failing the import', async () => {
    const world = await load();
    const deckId = '00000000-0000-4000-8000-00000000000a';
    const text = backupText(
      [
        { id: deckId, name: 'Good', description: '', createdAt: 1, surprise: 'dropped' },
        { id: '00000000-0000-4000-8000-00000000000b', name: '   ', createdAt: 2 },
        'not a deck',
      ],
      [
        { id: '00000000-0000-4000-8000-000000000001', deckId, type: 'basic', front: 'ok', back: 'fine', createdAt: 1, srs, extra: 1 },
        { id: '00000000-0000-4000-8000-000000000002', deckId, type: 'mcq', front: 'q', back: 'a', wrong: ['x'], createdAt: 2, srs },
        { id: '00000000-0000-4000-8000-000000000003', deckId, type: 'nope', front: 'q', back: 'a', createdAt: 3, srs },
        { id: '00000000-0000-4000-8000-000000000004', deckId: '00000000-0000-4000-8000-0000000000ff', front: 'q', back: 'a', createdAt: 4, srs },
        { id: '00000000-0000-4000-8000-000000000005', deckId, type: 'basic', front: 'bad srs', back: 'a', createdAt: 5, srs: { box: 'x' } },
      ],
      { images: { a: 'data:text/html;base64,PGI+', b: 'data:image/png;base64,***', c: 42 } },
    );
    const parsed = (await load()).io.parseBackup(text);
    expect(parsed.ok && parsed.backup.skipped).toEqual({ records: 4, images: 3 });
    const { result } = await importBackup(world, text);
    expect(result).toMatchObject({ decks: 1, cards: 2, unreadable: 5 });
    const data = world.store.getSnapshot().data;
    expect(Object.keys(data.decks[0]).sort()).toEqual(['createdAt', 'deletedAt', 'description', 'id', 'name', 'updatedAt']);
    expect(data.cards.find((c) => c.front === 'ok')).not.toHaveProperty('extra');
    expect(data.cards.find((c) => c.front === 'bad srs')!.srs.reps).toBe(0);
  });

  it('keeps box colours and drops an unknown one without losing the card', async () => {
    const world = await load();
    const deckId = '00000000-0000-4000-8000-00000000000a';
    const box = { x: 0, y: 0, w: 0.5, h: 0.5 };
    const text = backupText(
      [{ id: deckId, name: 'Map', description: '', createdAt: 1 }],
      [
        {
          id: '00000000-0000-4000-8000-000000000001',
          deckId,
          type: 'occlusion',
          front: 'Label it',
          back: '',
          createdAt: 1,
          srs,
          occlusion: {
            imageId: 'img-1',
            width: 100,
            height: 50,
            mode: 'hide-one',
            masks: [
              { id: 'm-a', ...box, color: 'plum' },
              { id: 'm-b', ...box, color: 'neon' },
              { id: 'm-c', ...box },
            ],
          },
        },
      ],
    );
    const { result } = await importBackup(world, text);
    expect(result).toMatchObject({ cards: 1, unreadable: 0 });
    const masks = world.store.getSnapshot().data.cards[0].occlusion!.masks;
    expect(masks.map((m) => m.color)).toEqual(['plum', undefined, undefined]);
    expect(masks[1]).not.toHaveProperty('color');
  });

  it('refuses other files and newer versions with a plain message', async () => {
    const { io } = await load();
    expect(io.parseBackup('{oops')).toEqual({ ok: false, message: io.NOT_A_BACKUP });
    expect(io.parseBackup('{"format":"anki","version":1,"decks":[],"cards":[]}')).toEqual({ ok: false, message: io.NOT_A_BACKUP });
    expect(io.parseBackup('{"format":"capis-deck","version":2,"decks":[],"cards":[]}')).toEqual({ ok: false, message: io.NEWER_BACKUP });
  });

  it('brings back a card that was deleted here', async () => {
    const world = await load();
    const deck = world.store.createDeck({ name: 'D' });
    const card = world.store.addCard(deck.id, { type: 'basic', front: 'q', back: 'a' });
    const exported = await exportAll(world);
    world.store.deleteCard(card.id);
    const { result } = await importBackup(world, exported.text);
    expect(result.cards).toBe(1);
    const reloaded = await openTab();
    expect(reloaded.getSnapshot().data.cards.map((c) => c.id)).toEqual([card.id]);
  });
});

describe('text import', () => {
  it('skips duplicates in the deck and in the file (spacing and NFC count, case does not)', async () => {
    const { store, io, text } = await load();
    const deck = store.createDeck({ name: 'Words' });
    store.addCard(deck.id, { type: 'basic', front: 'café', back: 'coffee  shop' });
    const sub = store.createDeck({ name: 'Sub', parentId: deck.id });
    store.addCard(sub.id, { type: 'basic', front: 'in sub', back: 'only' });
    const decomposed = 'café';
    const parsed = text.parseText(
      `${decomposed}\tcoffee shop\nCafé\tcoffee shop\n  new \t one\nnew\tone\nin sub\tonly\n`,
      { termSep: 'tab', cardSep: 'newline' },
    );
    const plan = io.planTextImport(store.getSnapshot().data, parsed.rows, { deckId: deck.id }, clock());
    expect(plan.counts).toMatchObject({ cards: 3, duplicates: 2 });
    const result = store.importData(plan);
    expect(result).toMatchObject({ cards: 3, duplicates: 2, deckId: deck.id });
    expect(store.getSnapshot().data.cards.filter((c) => c.deckId === deck.id).map((c) => c.front)).toEqual(['café', 'Café', 'new', 'in sub']);

    // The same text again adds nothing.
    const again = store.importData(io.planTextImport(store.getSnapshot().data, parsed.rows, { deckId: deck.id }, clock()));
    expect(again).toMatchObject({ cards: 0, duplicates: 5 });
  });

  it('creates a new deck (under a parent) and skips it when nothing is new', async () => {
    const { store, io, text } = await load();
    const parent = store.createDeck({ name: 'Parent' });
    const rows = text.parseText('a\tb\n{{c1::x}} y\t', { termSep: 'tab', cardSep: 'newline' }).rows;
    const result = store.importData(io.planTextImport(store.getSnapshot().data, rows, { newDeck: { name: ' Imported ', parentId: parent.id } }, clock()));
    expect(result).toMatchObject({ decks: 1, cards: 2 });
    const data = store.getSnapshot().data;
    const made = data.decks.find((d) => d.id === result.deckId)!;
    expect(made).toMatchObject({ name: 'Imported', parentId: parent.id });
    expect(data.cards.map((c) => [c.type, c.deckId])).toEqual([
      ['basic', made.id],
      ['cloze', made.id],
    ]);

    // Later cards still sort after the imported ones after a reload.
    const later = store.addCard(made.id, { type: 'basic', front: 'later', back: 'card' });
    await store.whenSaved();
    const reloaded = await openTab();
    expect(reloaded.getSnapshot().data.cards.map((c) => c.front)).toEqual(['a', '{{c1::x}} y', later.front]);
    expect(reloaded.getSnapshot().data.decks.map((d) => d.id)).toEqual(data.decks.map((d) => d.id));

    const none = reloaded.importData(io.planTextImport(reloaded.getSnapshot().data, [rows[0]], { deckId: made.id }, clock()));
    expect(none).toMatchObject({ decks: 0, cards: 0, duplicates: 1 });
  });

  it('plans again against the data at import time', async () => {
    const { store, io, text } = await load();
    const deck = store.createDeck({ name: 'D' });
    const rows = text.parseText('q1\ta1\nq2\ta2', { termSep: 'tab', cardSep: 'newline' }).rows;
    const plan = io.planTextImport(store.getSnapshot().data, rows, { deckId: deck.id }, clock());
    expect(plan.counts.cards).toBe(2);
    // Added while the preview was open.
    store.addCard(deck.id, { type: 'basic', front: 'q1', back: 'a1' });
    expect(store.importData(plan)).toMatchObject({ cards: 1, duplicates: 1 });
    expect(store.getSnapshot().data.cards.map((c) => c.front)).toEqual(['q1', 'q2']);

    // The deck was deleted while the preview was open: nothing is added.
    store.deleteDeck(deck.id);
    expect(store.importData(plan)).toMatchObject({ cards: 0, unreadable: 2 });
    expect(store.getSnapshot().data.cards).toEqual([]);
  });
});
