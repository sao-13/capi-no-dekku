import type { Table } from 'dexie';
import { enqueue, itemsForWinners, readOwner } from '../sync/outbox';
import type { AppData } from '../types';
import type { MarginDb } from './db';
import { mergeRecord, type MergeableRecord } from './merge';
import { sortForDisplay } from './normalize';
import type { ChangeSet, DataRepository, WriteResult } from './types';

const live = <T extends { deletedAt: number | null }>(rows: T[]) => rows.filter((r) => r.deletedAt === null);

export interface Stored<T> {
  record: T;
  /** What was stored before, if anything. */
  previous: T | undefined;
}

/** Put each incoming record unless the stored one is newer (or the same age). Call inside a rw transaction. */
export async function putMerged<T extends MergeableRecord>(table: Table<T, string>, incoming: T[]): Promise<Stored<T>[]> {
  if (incoming.length === 0) return [];
  const existing = await table.bulkGet(incoming.map((r) => r.id));
  const winners: Stored<T>[] = [];
  incoming.forEach((rec, i) => {
    const merged = mergeRecord(existing[i], rec);
    if (merged !== existing[i]) winners.push({ record: merged, previous: existing[i] });
  });
  if (winners.length) await table.bulkPut(winners.map((w) => w.record));
  return winners;
}

export function writeFailure(error: unknown): 'quota' | 'unavailable' {
  const e = error as { name?: string; inner?: { name?: string } } | null;
  const names = [e?.name, e?.inner?.name];
  return names.includes('QuotaExceededError') ? 'quota' : 'unavailable';
}

export class IdbRepository implements DataRepository {
  readonly kind = 'idb';

  constructor(readonly db: MarginDb) {}

  async loadLive(): Promise<AppData> {
    const { db } = this;
    const [decks, cards, reviews, quizzes] = await db.transaction('r', [db.decks, db.cards, db.reviews, db.quizzes], () =>
      Promise.all([db.decks.toArray(), db.cards.toArray(), db.reviews.toArray(), db.quizzes.toArray()]),
    );
    return sortForDisplay({ version: 1, decks: live(decks), cards: live(cards), reviews: live(reviews), quizzes: live(quizzes) });
  }

  /** Records and their outbox entries are written in one transaction, so they never disagree. Guests (no sync owner) enqueue nothing. */
  async write(changes: ChangeSet): Promise<WriteResult> {
    const { db } = this;
    try {
      const stored = await db.transaction('rw', [db.decks, db.cards, db.reviews, db.quizzes, db.meta, db.outbox], async () => {
        const owner = await readOwner(db);
        const winners = {
          decks: await putMerged(db.decks, changes.decks),
          cards: await putMerged(db.cards, changes.cards),
          reviews: await putMerged(db.reviews, changes.reviews),
          quizzes: await putMerged(db.quizzes, changes.quizzes),
        };
        if (owner) await enqueue(db, itemsForWinners(winners));
        return winners.decks.length + winners.cards.length + winners.reviews.length + winners.quizzes.length;
      });
      return { ok: true, stored };
    } catch (error) {
      return { ok: false, reason: writeFailure(error) };
    }
  }

  /**
   * Store records made from pulled rows (sync). `build` gets the stored record for each row's id
   * and returns the record to merge, or null to skip it; `inside` runs in the same transaction
   * (the cursor). Never enqueues, so pulls don't echo. Returns how many records were stored.
   */
  async applyRemote<T extends MergeableRecord, R>(
    table: 'decks' | 'cards',
    rows: R[],
    idOf: (row: R) => string,
    build: (row: R, stored: T | undefined) => T | null,
    inside?: () => Promise<void>,
  ): Promise<number> {
    const { db } = this;
    const target = db.table<T, string>(table);
    return db.transaction('rw', [target, db.meta], async () => {
      const stored = await target.bulkGet(rows.map(idOf));
      const incoming: T[] = [];
      rows.forEach((row, i) => {
        const rec = build(row, stored[i]);
        if (rec) incoming.push(rec);
      });
      const winners = await putMerged(target, incoming);
      await inside?.();
      return winners.length;
    });
  }
}
