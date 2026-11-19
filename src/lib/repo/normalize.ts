import type { AppData, Card, Deck, QuizResult, Review } from '../types';

/** Records as stored before step 1, without the time and soft-delete fields. */
type Old<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;
export interface LegacyData {
  version: 1;
  decks: Old<Deck, 'deletedAt'>[];
  cards: Old<Card, 'updatedAt' | 'progressUpdatedAt' | 'deletedAt'>[];
  reviews: Old<Review, 'createdAt' | 'updatedAt' | 'deletedAt'>[];
  quizzes: Old<QuizResult, 'createdAt' | 'updatedAt' | 'deletedAt'>[];
}

function lastProgress(card: LegacyData['cards'][number]): number {
  let latest = Math.max(card.createdAt, card.srs.lastReviewed ?? 0);
  for (const srs of Object.values(card.variantSrs ?? {})) latest = Math.max(latest, srs.lastReviewed ?? 0);
  return latest;
}

/** Fill the step 1 fields on older records (plan 2.1). Records that already have them are kept as they are. */
export function normalize(data: LegacyData): AppData {
  return {
    version: 1,
    decks: data.decks.map((d) => ({ ...d, deletedAt: d.deletedAt ?? null })),
    cards: data.cards.map((c) => ({
      ...c,
      updatedAt: c.updatedAt ?? c.createdAt,
      progressUpdatedAt: c.progressUpdatedAt ?? lastProgress(c),
      deletedAt: c.deletedAt ?? null,
    })),
    reviews: data.reviews.map((r) => ({ ...r, createdAt: r.createdAt ?? r.ts, updatedAt: r.updatedAt ?? r.ts, deletedAt: r.deletedAt ?? null })),
    quizzes: data.quizzes.map((q) => ({ ...q, createdAt: q.createdAt ?? q.ts, updatedAt: q.updatedAt ?? q.ts, deletedAt: q.deletedAt ?? null })),
  };
}

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The order pages expect: newest deck first, cards oldest first, reviews and quizzes by time. */
export function sortForDisplay(data: AppData): AppData {
  return {
    version: 1,
    decks: [...data.decks].sort((a, b) => b.createdAt - a.createdAt || byId(a, b)),
    cards: [...data.cards].sort((a, b) => a.createdAt - b.createdAt || byId(a, b)),
    reviews: [...data.reviews].sort((a, b) => a.ts - b.ts || byId(a, b)),
    quizzes: [...data.quizzes].sort((a, b) => a.ts - b.ts || byId(a, b)),
  };
}

/** Structural equality for stored records. A property set to undefined counts as missing, as in JSON. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
  for (const key of keys) if (!deepEqual(x[key], y[key])) return false;
  return true;
}
