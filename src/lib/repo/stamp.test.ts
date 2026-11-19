import { describe, expect, it } from 'vitest';
import type { AppData, Card, Deck } from '../types';
import { stampChanges } from './stamp';

const srs = { box: 0, due: '2026-01-01', reps: 0, lapses: 0, lastReviewed: null };
const deck = (id: string): Deck => ({ id, name: id, description: '', createdAt: 100, updatedAt: 100, deletedAt: null });
const card = (id: string): Card => ({
  id,
  deckId: 'd1',
  front: 'q',
  back: 'a',
  createdAt: 100,
  updatedAt: 100,
  progressUpdatedAt: 100,
  deletedAt: null,
  srs,
});
const data = (decks: Deck[], cards: Card[]): AppData => ({ version: 1, decks, cards, reviews: [], quizzes: [] });

describe('stampChanges', () => {
  const d1 = deck('d1');
  const c1 = card('c1');
  const c2 = card('c2');
  const prev = data([d1], [c1, c2]);

  it('stamps a created record and writes only it', () => {
    const fresh: Card = { ...card('c3'), updatedAt: 0, progressUpdatedAt: 50 };
    const { data: out, changes } = stampChanges(prev, { ...prev, cards: [c1, c2, fresh] }, 500);
    expect(changes.cards).toEqual([{ ...fresh, updatedAt: 500, progressUpdatedAt: 50, deletedAt: null }]);
    expect(changes.decks).toEqual([]);
    expect(out.cards[2]).toBe(changes.cards[0]);
    expect(out.cards[0]).toBe(c1);
    expect(out.decks).toBe(prev.decks);
  });

  it('a content edit moves updatedAt only', () => {
    const { changes } = stampChanges(prev, { ...prev, cards: [{ ...c1, front: 'new' }, c2] }, 500);
    expect(changes.cards).toHaveLength(1);
    expect(changes.cards[0]).toMatchObject({ id: 'c1', front: 'new', updatedAt: 500, progressUpdatedAt: 100 });
  });

  it('a study answer moves progressUpdatedAt only', () => {
    const studied = { ...c1, srs: { ...srs, box: 1, reps: 1, lastReviewed: 500 } };
    const { changes } = stampChanges(prev, { ...prev, cards: [studied, c2] }, 500);
    expect(changes.cards).toHaveLength(1);
    expect(changes.cards[0]).toMatchObject({ id: 'c1', updatedAt: 100, progressUpdatedAt: 500 });
  });

  it('a delete writes a stub tombstone that stays out of the data', () => {
    const { data: out, changes } = stampChanges(prev, { ...prev, cards: [c2] }, 500);
    expect(out.cards).toEqual([c2]);
    expect(changes.cards).toEqual([{ ...c1, front: '', back: '', deletedAt: 500, updatedAt: 500 }]);
  });

  it('card stubs drop masks and wrong choices but keep the schedule; deck stubs keep the name', () => {
    const rich: Card = {
      ...card('c9'),
      type: 'mcq',
      wrong: ['x', 'y', 'z'],
      occlusion: { imageId: 'i', width: 1, height: 1, masks: [], mode: 'hide-one' },
      variantSrs: { rev: srs },
    };
    const described = { ...d1, description: 'long text' };
    const before = data([described], [rich]);
    const { changes } = stampChanges(before, data([], []), 500);
    expect(changes.cards[0]).toEqual({
      id: 'c9', deckId: 'd1', type: 'mcq', front: '', back: '', createdAt: 100, updatedAt: 500,
      progressUpdatedAt: 100, deletedAt: 500, srs, variantSrs: { rev: srs },
    });
    expect(changes.decks[0]).toEqual({ ...d1, description: '', deletedAt: 500, updatedAt: 500 });
  });

  it('a restore brings the same id back live and newer than its tombstone', () => {
    const deleted = stampChanges(prev, { ...prev, cards: [c2] }, 500);
    const restored = stampChanges(deleted.data, { ...deleted.data, cards: [c1, c2] }, 501);
    expect(restored.changes.cards).toEqual([{ ...c1, updatedAt: 501, deletedAt: null }]);
    expect(restored.data.cards.map((c) => c.id)).toEqual(['c1', 'c2']);
  });

  it('a record recreated without changes is not written and keeps its identity', () => {
    const { data: out, changes } = stampChanges(prev, { ...prev, cards: [{ ...c1 }, c2] }, 500);
    expect(changes.cards).toEqual([]);
    expect(out.cards[0]).toBe(c1);
  });

  it('an edit in the same millisecond as the last one is still newer', () => {
    const { changes } = stampChanges(prev, { ...prev, decks: [{ ...d1, name: 'x' }] }, 100);
    expect(changes.decks[0].updatedAt).toBe(101);
  });
});
