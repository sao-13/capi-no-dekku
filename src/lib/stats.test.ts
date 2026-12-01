import { describe, expect, it } from 'vitest';
import { activityMonth, activityStart } from './stats';
import type { Card, Deck, Review } from './types';

const at = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12).getTime();

describe('activityStart', () => {
  it('is null with nothing made yet', () => {
    expect(activityStart({ decks: [], cards: [], reviews: [] })).toBeNull();
  });

  it('takes the earliest deck, card or answer', () => {
    const decks = [{ createdAt: at(2026, 11, 20) }] as Deck[];
    const cards = [{ createdAt: at(2026, 11, 18) }] as Card[];
    const reviews = [{ day: '2026-11-19' }] as Review[];
    expect(activityStart({ decks, cards, reviews })).toBe('2026-11-18');
  });
});

describe('activityMonth', () => {
  it('starts on the start day and runs one calendar month', () => {
    const m = activityMonth('2026-12-02', '2026-12-10');
    expect(m.month).toBe(1);
    expect(m.days[0]).toBe('2026-12-02');
    expect(m.days.at(-1)).toBe('2027-01-01');
    expect(m.days).toHaveLength(31);
  });

  it('moves on to the next month once the first is over', () => {
    const m = activityMonth('2026-12-02', '2027-01-02');
    expect(m.month).toBe(2);
    expect(m.days[0]).toBe('2027-01-02');
    expect(m.days.at(-1)).toBe('2027-02-01');
  });

  it('clamps a start on the 31st to shorter months', () => {
    const m = activityMonth('2027-01-31', '2027-03-01');
    expect(m.month).toBe(2);
    expect(m.days[0]).toBe('2027-02-28');
    expect(m.days.at(-1)).toBe('2027-03-30');
  });

  it('starts today when the start day is today', () => {
    const m = activityMonth('2026-12-02', '2026-12-02');
    expect(m.days[0]).toBe('2026-12-02');
  });
});
