import type { Table } from 'dexie';
import type { AppData } from '../types';
import type { MarginDb } from './db';
import { mergeRecord, type MergeableRecord } from './merge';
import { sortForDisplay } from './normalize';
import type { ChangeSet, DataRepository, WriteResult } from './types';

const live = <T extends { deletedAt: number | null }>(rows: T[]) => rows.filter((r) => r.deletedAt === null);

/** Put each incoming record unless the stored one is newer (or the same age). Call inside a rw transaction. */
export async function putMerged<T extends MergeableRecord>(table: Table<T, string>, incoming: T[]): Promise<T[]> {
  if (incoming.length === 0) return [];
  const existing = await table.bulkGet(incoming.map((r) => r.id));
  const winners: T[] = [];
  incoming.forEach((rec, i) => {
    const merged = mergeRecord(existing[i], rec);
    if (merged !== existing[i]) winners.push(merged);
  });
  if (winners.length) await table.bulkPut(winners);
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

  async write(changes: ChangeSet): Promise<WriteResult> {
    const { db } = this;
    try {
      await db.transaction('rw', [db.decks, db.cards, db.reviews, db.quizzes], async () => {
        await putMerged(db.decks, changes.decks);
        await putMerged(db.cards, changes.cards);
        await putMerged(db.reviews, changes.reviews);
        await putMerged(db.quizzes, changes.quizzes);
      });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: writeFailure(error) };
    }
  }
}
