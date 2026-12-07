import { describe, expect, it } from 'vitest';
import type { Card, Deck } from '../types';
import { microToIso } from './fakeRemote';
import {
  cardFromContent,
  cardFromProgress,
  cardToRemote,
  checkCard,
  checkDeck,
  checkProgress,
  compareCursor,
  deckFromRemote,
  deckToRemote,
  isoToMicro,
  isoToMs,
  progressToRemote,
} from './mapping';
import { keysetFilter, toRemoteError } from './supabaseRemote';

const srs = { box: 2, due: '2026-11-20', reps: 2, lapses: 0, lastReviewed: 1_763_000_000_000 };
const deck: Deck = { id: 'd1', name: 'Bio', description: 'cells', createdAt: 1_763_000_000_001, updatedAt: 1_763_000_000_002, deletedAt: null };
const card: Card = {
  id: 'c1',
  deckId: 'd1',
  front: 'Q',
  back: 'A',
  createdAt: 1_763_000_000_010,
  updatedAt: 1_763_000_000_020,
  progressUpdatedAt: 1_763_000_000_030,
  deletedAt: null,
  srs,
};

describe('mapping', () => {
  it('round-trips a deck, with parentId absent <-> parent_id null', () => {
    const row = deckToRemote(deck);
    expect(row).toEqual({
      id: 'd1',
      parent_id: null,
      name: 'Bio',
      description: 'cells',
      plan: null,
      created_at: new Date(deck.createdAt).toISOString(),
      updated_at: new Date(deck.updatedAt).toISOString(),
      deleted_at: null,
    });
    expect(deckFromRemote(row, undefined)).toEqual(deck);
    const sub = { ...deck, id: 'd2', parentId: 'd1' };
    expect(deckFromRemote(deckToRemote(sub), undefined)).toEqual(sub);
  });

  it('round-trips a study plan, and a pull of a row without a plan keeps the local plan', () => {
    const planned: Deck = { ...deck, plan: { style: 'exam', newPerDay: 20, examDate: '2027-03-20', sureness: 'super', tune: 1.15 } };
    const row = deckToRemote(planned);
    expect(row.plan).toEqual(planned.plan);
    expect(deckFromRemote(row, undefined)).toEqual(planned);
    // Older clients and servers send no plan, or null: the stored one stays.
    const { plan: _p, ...noPlan } = row;
    expect(deckFromRemote(noPlan, planned)?.plan).toEqual(planned.plan);
    expect(deckFromRemote({ ...row, plan: null }, planned)?.plan).toEqual(planned.plan);
    // A newer plan from the server replaces it.
    expect(deckFromRemote({ ...row, plan: { style: 'steady', newPerDay: 10 } }, planned)?.plan).toEqual({ style: 'steady', newPerDay: 10 });
    // Junk is dropped rather than stored.
    expect(deckFromRemote({ ...row, plan: { style: 'nope' } as never }, undefined)?.plan).toBeUndefined();
    expect(checkDeck({ ...row, plan: [] as never })).toBe('invalid');
  });

  it('reads the timestamps PostgREST returns (microseconds, +00:00) and truncates to ms', () => {
    const micro = 1_763_000_000_123_456;
    expect(isoToMicro(microToIso(micro))).toBe(micro);
    expect(isoToMs('2026-11-19T10:00:00.123456+00:00')).toBe(Date.parse('2026-11-19T10:00:00.123Z'));
    expect(isoToMs('2026-11-19T10:00:00+00:00')).toBe(Date.parse('2026-11-19T10:00:00Z'));
    expect(isoToMs('2026-11-19 12:00:00.5+02')).toBe(Date.parse('2026-11-19T10:00:00.500Z'));
    expect(compareCursor({ ts: '2026-11-19T10:00:00.000002+00:00', id: 'a' }, { ts: '2026-11-19T10:00:00.000001+00:00', id: 'b' })).toBeGreaterThan(0);
    expect(compareCursor({ ts: '2026-11-19T10:00:00+00:00', id: 'a' }, { ts: '2026-11-19T10:00:00.000Z', id: 'b' })).toBeLessThan(0);
  });

  it('round-trips card content and progress; type missing -> basic, variantSrs {} <-> absent', () => {
    const content = cardToRemote(card);
    expect(content).toMatchObject({ type: 'basic', occlusion: null, wrong: null, deck_id: 'd1' });
    const progress = progressToRemote(card);
    expect(progress).toEqual({
      card_id: 'c1',
      srs,
      variant_srs: {},
      updated_at: new Date(card.progressUpdatedAt).toISOString(),
      deleted_at: null,
    });
    const fresh = cardFromContent(content, undefined, '2026-11-19')!;
    expect(fresh).toMatchObject({ id: 'c1', type: 'basic', front: 'Q', progressUpdatedAt: 0, srs: { box: 0, reps: 0 } });
    expect('occlusion' in fresh || 'wrong' in fresh).toBe(false);
    const full = cardFromProgress(progress, fresh)!;
    expect(full).toEqual({ ...card, type: 'basic' });
    expect('variantSrs' in full).toBe(false);

    const mcq: Card = { ...card, type: 'mcq', wrong: ['x', 'y', 'z'], variantSrs: { rev: srs } };
    expect(progressToRemote(mcq).variant_srs).toEqual({ rev: srs });
    expect(cardFromContent(cardToRemote(mcq), undefined, '2026-11-19')).toMatchObject({ wrong: ['x', 'y', 'z'] });
    expect(cardFromProgress(progressToRemote(mcq), card)?.variantSrs).toEqual({ rev: srs });
  });

  it('a content row keeps the stored schedule and drops wrong/occlusion the server cleared', () => {
    const stored: Card = { ...card, type: 'mcq', wrong: ['1', '2', '3'], variantSrs: { rev: srs } };
    const row = { ...cardToRemote(stored), type: 'basic' as const, wrong: null, front: 'new' };
    const merged = cardFromContent(row, stored, '2026-11-19')!;
    expect(merged).toMatchObject({ front: 'new', type: 'basic', srs, variantSrs: { rev: srs }, progressUpdatedAt: card.progressUpdatedAt });
    expect('wrong' in merged).toBe(false);
  });

  it('remote tombstones are stubbed, and not stored at all when the id is unknown here', () => {
    const deadDeck = { ...deckToRemote(deck), deleted_at: new Date(deck.updatedAt).toISOString() };
    expect(deckFromRemote(deadDeck, undefined)).toBeNull();
    expect(deckFromRemote(deadDeck, deck)).toMatchObject({ name: 'Bio', description: '', deletedAt: deck.updatedAt });
    const deadCard = { ...cardToRemote({ ...card, wrong: ['a'] }), deleted_at: new Date(card.updatedAt).toISOString() };
    expect(cardFromContent(deadCard, undefined, '2026-11-19')).toBeNull();
    const stub = cardFromContent(deadCard, card, '2026-11-19')!;
    expect(stub).toMatchObject({ front: '', back: '', srs, deletedAt: card.updatedAt });
    expect('wrong' in stub).toBe(false);
  });

  it('checks the server limits before sending', () => {
    expect(checkDeck(deckToRemote({ ...deck, name: 'x'.repeat(200) }))).toBeNull();
    expect(checkDeck(deckToRemote({ ...deck, name: 'x'.repeat(201) }))).toBe('too_large');
    expect(checkDeck(deckToRemote({ ...deck, name: '' }))).toBe('invalid');
    expect(checkDeck(deckToRemote({ ...deck, description: 'x'.repeat(2001) }))).toBe('too_large');
    expect(checkCard(cardToRemote({ ...card, front: 'x'.repeat(20000) }))).toBeNull();
    expect(checkCard(cardToRemote({ ...card, back: 'x'.repeat(20001) }))).toBe('too_large');
    expect(checkCard(cardToRemote({ ...card, type: 'essay' as never }))).toBe('invalid');
    expect(checkCard(cardToRemote({ ...card, wrong: ['1', '2', '3', '4'] }))).toBe('invalid');
    expect(checkCard(cardToRemote({ ...card, wrong: ['x'.repeat(2001)] }))).toBe('too_large');
    const masks = Array.from({ length: 1000 }, (_, i) => ({ id: `mask-${i}`, x: 0.1, y: 0.1, w: 0.1, h: 0.1 }));
    expect(checkCard(cardToRemote({ ...card, occlusion: { imageId: 'i', width: 1, height: 1, mode: 'hide-one', masks } }))).toBe('too_large');
    expect(checkProgress(progressToRemote(card))).toBeNull();
    const many = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`mask-${i}`, srs]));
    expect(checkProgress(progressToRemote({ ...card, variantSrs: many }))).toBe('too_large');
  });
});

describe('SupabaseRemote helpers', () => {
  it('builds the keyset filter with a quoted timestamp', () => {
    expect(keysetFilter({ ts: '2026-11-19T10:00:00.123456+00:00', id: 'abc' }, 'card_id')).toBe(
      'server_updated_at.gt."2026-11-19T10:00:00.123456+00:00",and(server_updated_at.eq."2026-11-19T10:00:00.123456+00:00",card_id.gt.abc)',
    );
  });

  it('maps SQLSTATEs, PostgREST codes and HTTP failures to error kinds', () => {
    const kind = (error: unknown, status?: number) => toRemoteError(error, status).kind;
    expect(kind({ code: '42501', message: 'not signed in' }, 403)).toBe('auth');
    expect(kind({ code: '22023' }, 400)).toBe('invalid');
    expect(kind({ code: '23514' }, 400)).toBe('invalid');
    expect(kind({ code: '23503' }, 409)).toBe('fk');
    expect(kind({ code: '54000' }, 400)).toBe('limit');
    expect(kind({ code: '23505' }, 409)).toBe('claimed');
    expect(kind({ code: 'PGRST301' }, 401)).toBe('auth');
    expect(kind({ code: 'PGRST303' }, 401)).toBe('auth');
    expect(kind({ code: '', message: 'jwt expired' }, 401)).toBe('auth');
    expect(kind({ code: '', message: 'TypeError: fetch failed' }, 0)).toBe('network');
    expect(kind({ message: 'Bad gateway' }, 502)).toBe('network');
    expect(kind({ message: 'slow down' }, 429)).toBe('network');
    expect(kind({ message: 'timeout' }, 408)).toBe('network');
    expect(kind(new TypeError('Failed to fetch'))).toBe('network');
    expect(kind({ code: 'P0001' }, 400)).toBe('other');
    expect(toRemoteError({ code: '23503', message: 'fk' }, 409).code).toBe('23503');
  });
});
