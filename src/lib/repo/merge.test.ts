import { describe, expect, it } from 'vitest';
import type { Card, Deck, Srs } from '../types';
import { mergeRecord } from './merge';

const deck = (updatedAt: number, name = 'D', deletedAt: number | null = null): Deck => ({
  id: 'd1',
  name,
  description: '',
  createdAt: 1,
  updatedAt,
  deletedAt,
});
const srs = (box: number): Srs => ({ box, due: '2026-01-01', reps: box, lapses: 0, lastReviewed: box });
const card = (updatedAt: number, progressUpdatedAt: number, front: string, box: number): Card => ({
  id: 'c1',
  deckId: 'd1',
  front,
  back: 'a',
  createdAt: 1,
  updatedAt,
  progressUpdatedAt,
  deletedAt: null,
  srs: srs(box),
});

describe('mergeRecord', () => {
  it('takes the incoming record when nothing is stored', () => {
    const incoming = deck(5);
    expect(mergeRecord(undefined, incoming)).toBe(incoming);
  });

  it('newer wins, older loses, and a tie keeps the stored record', () => {
    const stored = deck(5, 'stored');
    expect(mergeRecord(stored, deck(6, 'new'))).toEqual(deck(6, 'new'));
    expect(mergeRecord(stored, deck(4, 'old'))).toBe(stored);
    expect(mergeRecord(stored, deck(5, 'same time'))).toBe(stored);
  });

  it('merges card content and progress independently', () => {
    const stored = { ...card(10, 20, 'stored text', 3), variantSrs: { rev: srs(2) } };
    const incoming = card(15, 12, 'edited text', 0);
    const merged = mergeRecord(stored, incoming);
    expect(merged).toEqual({ ...incoming, srs: srs(3), progressUpdatedAt: 20, variantSrs: { rev: srs(2) } });

    const answered = { ...card(8, 25, 'stale text', 4) };
    const merged2 = mergeRecord(stored, answered);
    expect(merged2.front).toBe('stored text');
    expect(merged2.updatedAt).toBe(10);
    expect(merged2.srs).toEqual(srs(4));
    expect(merged2.progressUpdatedAt).toBe(25);
    expect(merged2.variantSrs).toBeUndefined();
  });

  it('a later edit beats an earlier tombstone, and a later tombstone beats an earlier edit', () => {
    const tombstone = deck(5, 'D', 5);
    const edit = deck(6, 'edited');
    expect(mergeRecord(tombstone, edit)).toBe(edit);
    expect(mergeRecord(edit, tombstone)).toBe(edit);
    const laterTombstone = deck(7, 'D', 7);
    expect(mergeRecord(edit, laterTombstone)).toBe(laterTombstone);
  });

  it('a card tombstone travels with the content group', () => {
    const stored = card(10, 10, 'q', 1);
    const tombstone = { ...card(12, 10, 'q', 1), deletedAt: 12 };
    expect(mergeRecord(stored, tombstone).deletedAt).toBe(12);
    const studiedLater = card(10, 30, 'q', 2);
    const merged = mergeRecord(tombstone, studiedLater);
    expect(merged.deletedAt).toBe(12);
    expect(merged.srs).toEqual(srs(2));
  });
});
