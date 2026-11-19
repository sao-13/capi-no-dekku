import Dexie, { type Table } from 'dexie';
import type { Card, Deck, QuizResult, Review } from '../types';

export const DB_NAME = 'margin-data';

export interface MetaRow {
  key: string;
  value: unknown;
}

export class MarginDb extends Dexie {
  decks!: Table<Deck, string>;
  cards!: Table<Card, string>;
  reviews!: Table<Review, string>;
  quizzes!: Table<QuizResult, string>;
  meta!: Table<MetaRow, string>;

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
    // Another tab is upgrading the schema: let it, and come back on the new version.
    this.on('versionchange', () => {
      this.close();
      if (typeof location !== 'undefined') location.reload();
      return false;
    });
  }
}
