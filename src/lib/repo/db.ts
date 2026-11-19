import Dexie, { type Table, type Transaction } from 'dexie';
import type { Card, Deck, QuizResult, Review } from '../types';
import { stubCard, stubDeck } from './stamp';

export const DB_NAME = 'margin-data';

export interface MetaRow {
  key: string;
  value: unknown;
}

export type OutboxTable = 'decks' | 'cards' | 'card_progress' | 'daily_stats';
export type HeldReason = 'too_large' | 'invalid' | 'parent_missing' | 'foreign' | 'limit';

/** One record waiting to be pushed (sync, step 5). The record itself is read at push time. */
export interface OutboxEntry {
  /** `${table}:${recordId}` */
  key: string;
  table: OutboxTable;
  /** Record id, or the DayKey for daily_stats. */
  recordId: string;
  /** +1 on every enqueue of the same key, so an ack only removes the version that was sent. */
  rev: number;
  /** Failed pushes of this row (reset on enqueue). */
  attempts: number;
  /** Times a missing parent was re-enqueued for it (reset on enqueue). */
  fkRetries: number;
  /** Skipped by push until the record changes again. */
  held?: HeldReason;
}

/** Version 2: tombstones kept whole records; keep only what a stub keeps, which frees space at once. */
async function stubExistingTombstones(tx: Transaction) {
  await tx.table<Deck, string>('decks').filter((d) => d.deletedAt !== null).modify((deck, ref) => {
    ref.value = stubDeck(deck);
  });
  await tx.table<Card, string>('cards').filter((c) => c.deletedAt !== null).modify((card, ref) => {
    ref.value = stubCard(card);
  });
}

export class MarginDb extends Dexie {
  decks!: Table<Deck, string>;
  cards!: Table<Card, string>;
  reviews!: Table<Review, string>;
  quizzes!: Table<QuizResult, string>;
  meta!: Table<MetaRow, string>;
  outbox!: Table<OutboxEntry, string>;

  constructor() {
    // Read the factory now rather than when Dexie loaded, so tests can swap in a fresh one.
    super(DB_NAME, { indexedDB: globalThis.indexedDB, IDBKeyRange: globalThis.IDBKeyRange });
    this.version(1).stores({
      decks: 'id, parentId, updatedAt',
      cards: 'id, deckId, updatedAt, progressUpdatedAt',
      reviews: 'id, cardId, deckId, day',
      quizzes: 'id, deckId, day',
      meta: 'key',
    });
    this.version(2).stores({ outbox: 'key, table' }).upgrade(stubExistingTombstones);
    // Another tab is upgrading the schema: let it, and come back on the new version.
    this.on('versionchange', () => {
      this.close();
      if (typeof location !== 'undefined') location.reload();
      return false;
    });
  }
}
