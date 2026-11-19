import type { Card } from '../types';

export interface MergeableRecord {
  id: string;
  updatedAt: number;
  deletedAt: number | null;
}

const isCard = (rec: MergeableRecord): rec is MergeableRecord & Card =>
  typeof (rec as Partial<Card>).progressUpdatedAt === 'number';

/**
 * Last write wins: the newer `updatedAt` wins and a tie keeps `existing`. Cards merge two groups
 * on their own: content (with `deletedAt`) by `updatedAt`, and schedule (`srs`, `variantSrs`) by
 * `progressUpdatedAt`. Returns `existing` itself when nothing of `incoming` should be stored.
 */
export function mergeRecord<T extends MergeableRecord>(existing: T | undefined, incoming: T): T {
  if (!existing) return incoming;
  const contentWins = incoming.updatedAt > existing.updatedAt;
  if (!isCard(existing) || !isCard(incoming)) return contentWins ? incoming : existing;

  const progressWins = incoming.progressUpdatedAt > existing.progressUpdatedAt;
  if (contentWins === progressWins) return contentWins ? incoming : existing;

  const content: Card = contentWins ? incoming : existing;
  const progress: Card = progressWins ? incoming : existing;
  const { variantSrs: _drop, ...rest } = content;
  const merged: Card = {
    ...rest,
    srs: progress.srs,
    progressUpdatedAt: progress.progressUpdatedAt,
    ...(progress.variantSrs !== undefined && { variantSrs: progress.variantSrs }),
  };
  return merged as unknown as T;
}
