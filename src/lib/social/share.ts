import { BACKUP_FORMAT, BACKUP_VERSION, parseBackup, type Backup, type BackupCard, type BackupDeck, type BackupFile } from '../importExport';
import { uid } from '../repo/uuid';
import { NAME_MAX } from '../nameFilter';
import type { CardType } from '../types';
import type { SharedDeck } from './types';

/** The share link's title, as `create_deck_share` makes it: trim, first 40 characters, trim. */
export function shareTitle(deckName: string): string {
  return [...deckName.trim()].slice(0, NAME_MAX).join('').trim();
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * A step 3 backup of a shared deck with fresh ids everywhere, so a copy never reuses anyone's ids.
 * The shared deck comes first, top-level. Cards start new (no `srs`). Cards whose `deckKey` names
 * no sub deck are dropped. Field checks are left to parseBackup.
 */
export function sharedDeckToBackup(shared: SharedDeck, options: { now: number }): BackupFile {
  const { now } = options;
  const deckId = uid();
  const decks: BackupDeck[] = [{ id: deckId, name: str(shared.deck?.name), description: str(shared.deck?.description), createdAt: now }];
  const keys = new Map<string, string>();
  const subDecks = Array.isArray(shared.subDecks) ? shared.subDecks : [];
  subDecks.forEach((sub, i) => {
    if (!isObj(sub) || typeof sub.key !== 'string' || keys.has(sub.key)) return;
    const id = uid();
    keys.set(sub.key, id);
    decks.push({ id, name: str(sub.name), description: str(sub.description), parentId: deckId, createdAt: now + i + 1 });
  });

  const cards: BackupCard[] = [];
  const list = Array.isArray(shared.cards) ? shared.cards : [];
  list.forEach((card, i) => {
    if (!isObj(card)) return;
    const target = card.deckKey === null || card.deckKey === undefined ? deckId : keys.get(String(card.deckKey));
    if (!target) return;
    // Wrong shapes are written as they came; parseBackup rejects and counts them.
    cards.push({
      id: uid(),
      deckId: target,
      type: card.type as CardType,
      front: card.front as string,
      back: card.back as string,
      ...(card.wrong !== null && card.wrong !== undefined && { wrong: card.wrong as string[] }),
      createdAt: now + i,
    } as BackupCard);
  });

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date(now).toISOString(),
    app: 'Capi’s Deck',
    decks,
    cards,
    images: {},
  };
}

export type SharedCopy = { ok: true; backup: Backup; deckId: string; skipped: number } | { ok: false };

/** The checked backup to import, its new top-level deck id, and how many records were left out. */
export function prepareSharedCopy(shared: SharedDeck, options: { now: number }): SharedCopy {
  const file = sharedDeckToBackup(shared, options);
  const parsed = parseBackup(JSON.stringify(file));
  if (!parsed.ok) return { ok: false };
  const deckId = file.decks[0].id;
  if (!parsed.backup.decks.some((d) => d.id === deckId)) return { ok: false };
  const total = Array.isArray(shared.cards) ? shared.cards.length : 0;
  const dropped = total - file.cards.length;
  const skipped = parsed.backup.skipped.records + dropped;
  const backup: Backup = { ...parsed.backup, skipped: { ...parsed.backup.skipped, records: skipped } };
  return { ok: true, backup, deckId, skipped };
}
