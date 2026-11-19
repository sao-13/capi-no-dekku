import type { AppData, Card, Deck, QuizResult, Review } from '../types';

/** Full records to store, tombstones included. */
export interface ChangeSet {
  decks: Deck[];
  cards: Card[];
  reviews: Review[];
  quizzes: QuizResult[];
}

/** `stored`: records that won the merge (IndexedDB only). */
export type WriteResult = { ok: true; stored?: number } | { ok: false; reason: 'quota' | 'unavailable' };

export interface DataRepository {
  readonly kind: 'idb' | 'localStorage';
  /** Live records (no tombstones) in display order. */
  loadLive(): Promise<AppData>;
  /** IndexedDB writes `changes`, each guarded by mergeRecord; localStorage writes all of `live`. */
  write(changes: ChangeSet, live: AppData): Promise<WriteResult>;
}

export type TableName = keyof ChangeSet;
export const TABLES: TableName[] = ['decks', 'cards', 'reviews', 'quizzes'];

export const emptyChanges = (): ChangeSet => ({ decks: [], cards: [], reviews: [], quizzes: [] });
