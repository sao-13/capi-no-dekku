import { describe, expect, it, vi } from 'vitest';
import { parseBackup, planImport } from '../importExport';
import { UUID_RE } from '../repo/uuid';
import { emptyData } from '../storage';
import { prepareSharedCopy, sharedDeckToBackup, shareTitle } from './share';
import type { SharedDeck } from './types';

const NOW = Date.parse('2026-11-19T10:00:00Z');
const TODAY = '2026-11-19';

const shared: SharedDeck = {
  deck: { name: 'Biology', description: 'Cells and more' },
  subDecks: [
    { key: 's1', name: 'Cells', description: '' },
    { key: 's2', name: 'Plants', description: 'Green' },
  ],
  cards: [
    { deckKey: null, type: 'basic', front: 'Q1', back: 'A1', wrong: null },
    { deckKey: 's1', type: 'mcq', front: 'Q2', back: 'Right', wrong: ['w1', 'w2', 'w3'] },
    { deckKey: 's2', type: 'cloze', front: '{{c1::Chlorophyll}} is green', back: '', wrong: null },
    { deckKey: 's1', type: 'mcq', front: 'Bad mcq', back: 'Right', wrong: ['w1', 'w2'] },
    { deckKey: 's9', type: 'basic', front: 'Lost', back: 'card', wrong: null },
    { deckKey: null, type: 'typein', front: 'Q6', back: 'A6', wrong: null },
  ],
};

describe('shareTitle', () => {
  it('trims, cuts at 40 code points and trims again', () => {
    expect(shareTitle('  Biology  ')).toBe('Biology');
    expect(shareTitle('x'.repeat(50))).toBe('x'.repeat(40));
    expect(shareTitle('😀'.repeat(45))).toBe('😀'.repeat(40));
    expect(shareTitle(`${'a'.repeat(39)} b`)).toBe('a'.repeat(39));
  });
});

describe('sharedDeckToBackup', () => {
  it('uses fresh UUIDs for everything, different on every run', () => {
    const a = sharedDeckToBackup(shared, { now: NOW });
    const b = sharedDeckToBackup(shared, { now: NOW });
    const idsA = [...a.decks.map((d) => d.id), ...a.cards.map((c) => c.id)];
    const idsB = new Set([...b.decks.map((d) => d.id), ...b.cards.map((c) => c.id)]);
    expect(idsA.every((id) => UUID_RE.test(id))).toBe(true);
    expect(new Set(idsA).size).toBe(idsA.length);
    expect(idsA.some((id) => idsB.has(id))).toBe(false);
  });

  it('makes the shared deck top-level and parents the sub decks to it', () => {
    const file = sharedDeckToBackup(shared, { now: NOW });
    const [top, ...subs] = file.decks;
    expect(top).toMatchObject({ name: 'Biology', description: 'Cells and more' });
    expect(top.parentId).toBeUndefined();
    expect(subs.map((s) => [s.name, s.parentId])).toEqual([
      ['Cells', top.id],
      ['Plants', top.id],
    ]);
    expect(file.images).toEqual({});
    expect(file.cards.every((c) => !('srs' in c) || c.srs === undefined)).toBe(true);
    // The card with an unknown deckKey is dropped here.
    expect(file.cards.map((c) => c.front)).toEqual(['Q1', 'Q2', '{{c1::Chlorophyll}} is green', 'Bad mcq', 'Q6']);
  });
});

describe('prepareSharedCopy and import', () => {
  it('checks the content like a backup and counts what was left out', () => {
    const copy = prepareSharedCopy(shared, { now: NOW });
    expect(copy.ok).toBe(true);
    if (!copy.ok) return;
    // The mcq with 2 wrong answers fails parseBackup; the unknown deckKey was dropped.
    expect(copy.skipped).toBe(2);
    expect(copy.backup.cards.map((c) => c.front)).toEqual(['Q1', 'Q2', '{{c1::Chlorophyll}} is green', 'Q6']);
    expect(copy.backup.cards.find((c) => c.type === 'mcq')?.wrong).toEqual(['w1', 'w2', 'w3']);
    expect(copy.backup.decks[0].id).toBe(copy.deckId);
  });

  it('plans new cards in order, in the right decks, with progress starting fresh', () => {
    const copy = prepareSharedCopy(shared, { now: NOW });
    if (!copy.ok) throw new Error('copy failed');
    const plan = planImport(emptyData(), { kind: 'backup', backup: copy.backup, keepProgress: false }, { today: TODAY, now: NOW });
    expect(plan.counts).toMatchObject({ decks: 3, cards: 4, unreadable: 2 });
    const top = plan.decks.find((d) => d.id === copy.deckId)!;
    expect(top.parentId).toBeUndefined();
    expect(plan.decks.filter((d) => d.parentId === copy.deckId)).toHaveLength(2);
    expect(plan.cards.map((c) => c.front)).toEqual(['Q1', 'Q2', '{{c1::Chlorophyll}} is green', 'Q6']);
    expect(plan.cards.every((c) => c.srs.reps === 0 && c.srs.box === 0 && !c.variantSrs)).toBe(true);
    const createdAt = plan.cards.map((c) => c.createdAt);
    expect([...createdAt].sort((a, b) => a - b)).toEqual(createdAt);
    expect(plan.cards[0].deckId).toBe(copy.deckId);
  });

  it('survives a malformed payload', () => {
    const odd = { deck: { name: 'Odd' }, subDecks: 'nope', cards: [null, { deckKey: null, type: 'basic', front: 1, back: 'x' }] } as unknown as SharedDeck;
    const copy = prepareSharedCopy(odd, { now: NOW });
    expect(copy.ok).toBe(true);
    if (copy.ok) {
      expect(copy.backup.cards).toHaveLength(0);
      expect(copy.skipped).toBe(2);
    }
    const file = sharedDeckToBackup(odd, { now: NOW });
    expect(parseBackup(JSON.stringify(file)).ok).toBe(true);
  });

  it('importData adds the copy to a fresh store and returns counts', async () => {
    vi.resetModules();
    const store = await import('../store');
    await store.hydrate();
    const copy = prepareSharedCopy(shared, { now: NOW });
    if (!copy.ok) throw new Error('copy failed');
    const result = store.importData(planImport(store.getSnapshot().data, { kind: 'backup', backup: copy.backup, keepProgress: false }, { today: TODAY, now: NOW }));
    expect(result).toMatchObject({ decks: 3, cards: 4, unreadable: 2 });
    const data = store.getSnapshot().data;
    expect(data.decks.find((d) => d.id === copy.deckId)?.name).toBe('Biology');
    expect(data.cards).toHaveLength(4);

    // A second copy gets its own ids.
    const again = prepareSharedCopy(shared, { now: NOW + 10 });
    if (!again.ok) throw new Error('copy failed');
    store.importData(planImport(store.getSnapshot().data, { kind: 'backup', backup: again.backup, keepProgress: false }, { today: TODAY, now: NOW + 10 }));
    expect(store.getSnapshot().data.decks.filter((d) => d.name === 'Biology')).toHaveLength(2);
    expect(store.getSnapshot().data.cards).toHaveLength(8);
    await store.whenSaved();
  });
});
