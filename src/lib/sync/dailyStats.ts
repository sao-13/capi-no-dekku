import type { MarginDb } from '../repo/db';
import type { DayKey, QuizResult, Review } from '../types';
import type { DailyStatRow } from './types';

/** Server caps (daily_stats CHECKs). */
export const DAILY_CAPS = { cardsReviewed: 5000, quizzes: 500 } as const;

/** Keep a row within the server's CHECKs. A quiz with no answers would otherwise fail the whole call. */
export function clampRow(row: DailyStatRow): DailyStatRow {
  const cards = Math.min(row.cards_reviewed, DAILY_CAPS.cardsReviewed);
  return {
    day: row.day,
    cards_reviewed: cards,
    correct: Math.min(row.correct, cards),
    quizzes: Math.min(row.quizzes, DAILY_CAPS.quizzes, cards),
  };
}

/**
 * One row per local day key, counted as stats.ts and xp.ts count: every review (study and quiz),
 * the correct ones, and quiz results. `days` limits the output; rows are clamped and sorted by day.
 */
export function dailyRows(reviews: Review[], quizzes: QuizResult[], days?: Set<DayKey>): DailyStatRow[] {
  const byDay = new Map<DayKey, DailyStatRow>();
  const row = (day: DayKey) => {
    let r = byDay.get(day);
    if (!r) byDay.set(day, (r = { day, cards_reviewed: 0, correct: 0, quizzes: 0 }));
    return r;
  };
  for (const r of reviews) {
    if (r.deletedAt !== null || (days && !days.has(r.day))) continue;
    const d = row(r.day);
    d.cards_reviewed++;
    if (r.correct) d.correct++;
  }
  for (const q of quizzes) {
    if (q.deletedAt !== null || (days && !days.has(q.day))) continue;
    row(q.day).quizzes++;
  }
  return [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : 1)).map(clampRow);
}

/** UTC calendar day of an epoch ms time, shifted by `offset` days. */
export const utcDayKey = (ms: number, offset = 0): DayKey => new Date(ms + offset * 86_400_000).toISOString().slice(0, 10);

/**
 * Days push_daily_stats may take: the server allows [UTC today - 7, + 1]; one day tighter at the
 * start because local day keys are local time.
 */
export function inPushWindow(day: DayKey, nowMs: number): boolean {
  return day >= utcDayKey(nowMs, -6) && day <= utcDayKey(nowMs, 1);
}

/** Rows for the given days, read from this browser's reviews and quizzes. */
export async function readDailyRows(db: MarginDb, days: DayKey[]): Promise<DailyStatRow[]> {
  if (days.length === 0) return [];
  const [reviews, quizzes] = await db.transaction('r', [db.reviews, db.quizzes], () =>
    Promise.all([db.reviews.where('day').anyOf(days).toArray(), db.quizzes.where('day').anyOf(days).toArray()]),
  );
  return dailyRows(reviews, quizzes, new Set(days));
}

/** Every local day with activity, newest 3,650 (claim_guest_history's row limit). */
export async function readAllDailyRows(db: MarginDb): Promise<DailyStatRow[]> {
  const [reviews, quizzes] = await db.transaction('r', [db.reviews, db.quizzes], () =>
    Promise.all([db.reviews.toArray(), db.quizzes.toArray()]),
  );
  return dailyRows(reviews, quizzes).slice(-3650);
}

/** Local days that have any review or quiz (linking enqueues each one). */
export async function allLocalDays(db: MarginDb): Promise<DayKey[]> {
  const [reviewDays, quizDays] = await Promise.all([db.reviews.orderBy('day').uniqueKeys(), db.quizzes.orderBy('day').uniqueKeys()]);
  return [...new Set([...reviewDays, ...quizDays].map(String))];
}
