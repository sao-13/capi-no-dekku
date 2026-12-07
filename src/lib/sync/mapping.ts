import type { HeldReason } from '../repo/db';
import { stubCard, stubDeck } from '../repo/stamp';
import { readPlan } from '../plan';
import { newSrs } from '../srs';
import type { Card, CardType, DayKey, Deck } from '../types';
import type { Cursor, RemoteCard, RemoteDeck, RemoteProgress } from './types';

/* Time: epoch ms locally, ISO 8601 on the server. */

export const msToIso = (ms: number) => new Date(ms).toISOString();
export const optionalIso = (ms: number | null) => (ms === null ? null : msToIso(ms));

const ISO_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}(?::?\d{2})?)$/;

/** Microseconds since the epoch, as Postgres keeps them. NaN when the string isn't a timestamp. */
export function isoToMicro(iso: string): number {
  const m = ISO_RE.exec(iso.replace(' ', 'T'));
  if (!m) return NaN;
  const zone = m[3] === 'Z' ? 'Z' : m[3].length === 3 ? `${m[3]}:00` : m[3].replace(/^([+-]\d{2})(\d{2})$/, '$1:$2');
  const seconds = Date.parse(`${m[1]}${zone}`);
  const fraction = Number(((m[2] ?? '') + '000000').slice(0, 6));
  return seconds * 1000 + fraction;
}

/** Microseconds truncate to milliseconds (harmless: a tie keeps the local record). */
export const isoToMs = (iso: string) => Math.floor(isoToMicro(iso) / 1000);
export const optionalMs = (iso: string | null) => (iso === null ? null : isoToMs(iso));

/** Order of pull cursors: server_updated_at, then id. */
export function compareCursor(a: Cursor, b: Cursor): number {
  const t = isoToMicro(a.ts) - isoToMicro(b.ts);
  if (t !== 0) return t;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/* Local -> remote */

export function deckToRemote(deck: Deck): RemoteDeck {
  return {
    id: deck.id,
    parent_id: deck.parentId ?? null,
    name: deck.name,
    description: deck.description ?? '',
    plan: deck.plan ?? null,
    created_at: msToIso(deck.createdAt),
    updated_at: msToIso(deck.updatedAt),
    deleted_at: optionalIso(deck.deletedAt),
  };
}

export function cardToRemote(card: Card): RemoteCard {
  return {
    id: card.id,
    deck_id: card.deckId,
    type: card.type ?? 'basic',
    front: card.front,
    back: card.back,
    occlusion: card.occlusion ?? null,
    wrong: card.wrong ?? null,
    created_at: msToIso(card.createdAt),
    updated_at: msToIso(card.updatedAt),
    deleted_at: optionalIso(card.deletedAt),
  };
}

export function progressToRemote(card: Card): RemoteProgress {
  return {
    card_id: card.id,
    srs: card.srs,
    variant_srs: card.variantSrs ?? {},
    updated_at: msToIso(card.progressUpdatedAt),
    deleted_at: optionalIso(card.deletedAt),
  };
}

/* Remote -> local. Each returns the full record to merge, or null when nothing should be stored. */

/** A remote tombstone for an id that isn't stored here is not stored. */
export function deckFromRemote(row: RemoteDeck, stored: Deck | undefined): Deck | null {
  const deletedAt = optionalMs(row.deleted_at);
  if (deletedAt !== null && !stored) return null;
  // A row without a plan (an older client, or a server before plans) keeps the plan stored here.
  const plan = readPlan(row.plan) ?? stored?.plan;
  const deck: Deck = {
    id: row.id,
    name: row.name,
    description: row.description ?? '',
    ...(row.parent_id && { parentId: row.parent_id }),
    ...(plan && { plan }),
    createdAt: isoToMs(row.created_at),
    updatedAt: isoToMs(row.updated_at),
    deletedAt,
  };
  return deletedAt === null ? deck : stubDeck(deck);
}

/** Content row: a stored card keeps its schedule; a new one starts new with progressUpdatedAt 0, so any real progress wins later. */
export function cardFromContent(row: RemoteCard, stored: Card | undefined, today: DayKey): Card | null {
  const deletedAt = optionalMs(row.deleted_at);
  if (deletedAt !== null && !stored) return null;
  const base: Omit<Card, 'occlusion' | 'wrong'> = stored
    ? (({ occlusion: _o, wrong: _w, ...rest }) => rest)(stored)
    : { id: row.id, deckId: row.deck_id, front: '', back: '', createdAt: 0, updatedAt: 0, progressUpdatedAt: 0, deletedAt: null, srs: newSrs(today) };
  const card: Card = {
    ...base,
    deckId: row.deck_id,
    type: row.type,
    front: row.front,
    back: row.back,
    ...(row.occlusion && { occlusion: row.occlusion }),
    ...(row.wrong && { wrong: row.wrong }),
    createdAt: isoToMs(row.created_at),
    updatedAt: isoToMs(row.updated_at),
    deletedAt,
  };
  return deletedAt === null ? card : stubCard(card);
}

/** Progress row: content untouched. null when the card isn't stored (an orphan for the engine). */
export function cardFromProgress(row: RemoteProgress, stored: Card | undefined): Card | null {
  if (!stored) return null;
  const { variantSrs: _v, ...rest } = stored;
  const variants = row.variant_srs ?? {};
  return {
    ...rest,
    srs: row.srs,
    ...(Object.keys(variants).length > 0 && { variantSrs: variants }),
    progressUpdatedAt: isoToMs(row.updated_at),
  };
}

/* Limits, mirroring the SQL CHECKs. A failing row is held, never sent. */

export const LIMITS = {
  deckName: 200,
  deckDescription: 2000,
  planJson: 4000,
  cardText: 20000,
  occlusionJson: 32000,
  wrongCount: 3,
  wrongText: 2000,
  srsJson: 2000,
  variantSrsJson: 16000,
} as const;

export const CARD_TYPES: readonly CardType[] = ['basic', 'reversed', 'cloze', 'occlusion', 'mcq', 'typein'];

type Problem = Extract<HeldReason, 'too_large' | 'invalid'> | null;

const isObject = (v: unknown) => typeof v === 'object' && v !== null && !Array.isArray(v);

// String length counts UTF-16 units, an upper bound for what Postgres counts, so this is conservative.
export function checkDeck(row: RemoteDeck): Problem {
  if (typeof row.name !== 'string' || row.name.length === 0 || row.parent_id === row.id) return 'invalid';
  if (row.plan != null && !isObject(row.plan)) return 'invalid';
  if (row.name.length > LIMITS.deckName || row.description.length > LIMITS.deckDescription) return 'too_large';
  if (row.plan != null && JSON.stringify(row.plan).length > LIMITS.planJson) return 'too_large';
  return null;
}

export function checkCard(row: RemoteCard): Problem {
  if (!CARD_TYPES.includes(row.type) || typeof row.front !== 'string' || typeof row.back !== 'string') return 'invalid';
  if (row.occlusion !== null && !isObject(row.occlusion)) return 'invalid';
  if (row.wrong !== null) {
    if (!Array.isArray(row.wrong) || row.wrong.length > LIMITS.wrongCount || row.wrong.some((w) => typeof w !== 'string')) return 'invalid';
  }
  if (row.front.length > LIMITS.cardText || row.back.length > LIMITS.cardText) return 'too_large';
  if (row.occlusion !== null && JSON.stringify(row.occlusion).length > LIMITS.occlusionJson) return 'too_large';
  if (row.wrong?.some((w) => w.length > LIMITS.wrongText)) return 'too_large';
  return null;
}

export function checkProgress(row: RemoteProgress): Problem {
  if (!isObject(row.srs) || !isObject(row.variant_srs)) return 'invalid';
  if (JSON.stringify(row.srs).length > LIMITS.srsJson || JSON.stringify(row.variant_srs).length > LIMITS.variantSrsJson) return 'too_large';
  return null;
}
