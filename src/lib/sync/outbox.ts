import type { MarginDb, OutboxEntry, OutboxTable } from '../repo/db';
import type { Card, Deck, DayKey, QuizResult, Review } from '../types';

export const outboxKey = (table: OutboxTable, recordId: string) => `${table}:${recordId}`;

export interface OutboxItem {
  table: OutboxTable;
  recordId: string;
}

export interface SyncOwner {
  userId: string;
  linkedAt: number;
}

export async function readOwner(db: MarginDb): Promise<SyncOwner | null> {
  return ((await db.meta.get('syncOwner'))?.value as SyncOwner | undefined) ?? null;
}

/** Upsert outbox entries. Call inside a rw transaction that includes `outbox`. */
export async function enqueue(db: MarginDb, items: OutboxItem[]): Promise<void> {
  const wanted = new Map<string, OutboxItem>();
  for (const item of items) wanted.set(outboxKey(item.table, item.recordId), item);
  if (wanted.size === 0) return;
  const keys = [...wanted.keys()];
  const existing = await db.outbox.bulkGet(keys);
  const rows = keys.map<OutboxEntry>((key, i) => {
    const { table, recordId } = wanted.get(key)!;
    return { key, table, recordId, rev: (existing[i]?.rev ?? 0) + 1, attempts: 0, fkRetries: 0 };
  });
  await db.outbox.bulkPut(rows);
}

/** Outbox items for records `write` stored, given what was stored before each one. */
export function itemsForWinners(stored: {
  decks: { record: Deck; previous: Deck | undefined }[];
  cards: { record: Card; previous: Card | undefined }[];
  reviews: { record: Review }[];
  quizzes: { record: QuizResult }[];
}): OutboxItem[] {
  const items: OutboxItem[] = [];
  for (const { record } of stored.decks) items.push({ table: 'decks', recordId: record.id });
  for (const { record, previous } of stored.cards) {
    if (!previous || record.updatedAt !== previous.updatedAt) items.push({ table: 'cards', recordId: record.id });
    if (!previous || record.progressUpdatedAt !== previous.progressUpdatedAt) items.push({ table: 'card_progress', recordId: record.id });
  }
  const days = new Set<DayKey>();
  for (const { record } of [...stored.reviews, ...stored.quizzes]) days.add(record.day);
  for (const day of days) items.push({ table: 'daily_stats', recordId: day });
  return items;
}

/** Entries of one table that push may send (not held). */
export async function readSendable(db: MarginDb, table: OutboxTable): Promise<OutboxEntry[]> {
  const rows = await db.outbox.where('table').equals(table).toArray();
  return rows.filter((e) => !e.held);
}

export interface Sent {
  key: string;
  rev: number;
}

/** Remove sent entries, unless the record changed (and was enqueued again) while it was being sent. */
export async function ack(db: MarginDb, sent: Sent[]): Promise<void> {
  if (sent.length === 0) return;
  await db.transaction('rw', db.outbox, async () => {
    const current = await db.outbox.bulkGet(sent.map((s) => s.key));
    const gone = sent.filter((s, i) => current[i]?.rev === s.rev).map((s) => s.key);
    await db.outbox.bulkDelete(gone);
  });
}

/** Change entries that are still the version that was sent (hold, attempts, fkRetries). */
export async function patchEntries(
  db: MarginDb,
  updates: { sent: Sent; patch: (entry: OutboxEntry) => Partial<OutboxEntry> }[],
): Promise<void> {
  if (updates.length === 0) return;
  await db.transaction('rw', db.outbox, async () => {
    const current = await db.outbox.bulkGet(updates.map((u) => u.sent.key));
    const rows: OutboxEntry[] = [];
    updates.forEach((u, i) => {
      const entry = current[i];
      if (entry && entry.rev === u.sent.rev) rows.push({ ...entry, ...u.patch(entry) });
    });
    await db.outbox.bulkPut(rows);
  });
}

export async function countOutbox(db: MarginDb): Promise<{ pending: number; held: number }> {
  const all = await db.outbox.toArray();
  const held = all.filter((e) => e.held).length;
  return { pending: all.length - held, held };
}
