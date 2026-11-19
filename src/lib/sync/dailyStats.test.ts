import { describe, expect, it } from 'vitest';
import type { QuizResult, Review } from '../types';
import { clampRow, dailyRows, inPushWindow, utcDayKey } from './dailyStats';

const review = (day: string, correct: boolean): Review => ({
  id: `${day}-${Math.random()}`,
  cardId: 'c',
  deckId: 'd',
  ts: 1,
  day,
  mode: 'study',
  correct,
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null,
});
const quiz = (day: string): QuizResult => ({ id: `q-${day}-${Math.random()}`, deckId: 'd', ts: 1, day, total: 0, correct: 0, createdAt: 1, updatedAt: 1, deletedAt: null });

describe('daily totals', () => {
  it('count reviews, correct answers and quizzes per local day, as stats.ts and xp.ts do', () => {
    const rows = dailyRows(
      [review('2026-11-18', true), review('2026-11-18', false), review('2026-11-19', true)],
      [quiz('2026-11-18')],
    );
    expect(rows).toEqual([
      { day: '2026-11-18', cards_reviewed: 2, correct: 1, quizzes: 1 },
      { day: '2026-11-19', cards_reviewed: 1, correct: 1, quizzes: 0 },
    ]);
  });

  it('clamp to the server caps; a quiz without answers sends 0 quizzes', () => {
    expect(dailyRows([], [quiz('2026-11-19')])).toEqual([{ day: '2026-11-19', cards_reviewed: 0, correct: 0, quizzes: 0 }]);
    expect(clampRow({ day: 'd', cards_reviewed: 6000, correct: 5500, quizzes: 900 })).toEqual({ day: 'd', cards_reviewed: 5000, correct: 5000, quizzes: 500 });
    expect(clampRow({ day: 'd', cards_reviewed: 2, correct: 2, quizzes: 3 })).toEqual({ day: 'd', cards_reviewed: 2, correct: 2, quizzes: 2 });
  });

  it('push only days within [UTC today - 6, UTC today + 1]', () => {
    const now = Date.parse('2026-11-19T12:00:00Z');
    expect(utcDayKey(now)).toBe('2026-11-19');
    expect(inPushWindow('2026-11-13', now)).toBe(true);
    expect(inPushWindow('2026-11-12', now)).toBe(false);
    expect(inPushWindow('2026-11-20', now)).toBe(true);
    expect(inPushWindow('2026-11-21', now)).toBe(false);
  });
});
