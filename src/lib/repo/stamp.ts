import type { AppData, Card, Deck, QuizResult, Review } from '../types';
import { emptyChanges, type ChangeSet } from './types';

interface Stamped {
  id: string;
  updatedAt: number;
  deletedAt: number | null;
}

/** Newer than `prev` even when the clock hasn't moved (two edits in one millisecond, or a clock behind another tab's). */
const after = (now: number, prev: number) => Math.max(now, prev + 1);

/** The same object when every field already has the wanted value, so unchanged records keep their identity. */
function withFields<T extends object>(rec: T, patch: Partial<T>): T {
  for (const key of Object.keys(patch) as (keyof T)[]) {
    if (rec[key] !== patch[key]) return { ...rec, ...patch };
  }
  return rec;
}

const NOT_CONTENT = new Set(['updatedAt', 'progressUpdatedAt', 'deletedAt', 'srs', 'variantSrs']);

function contentChanged(a: Card, b: Card): boolean {
  const x = a as unknown as Record<string, unknown>;
  const y = b as unknown as Record<string, unknown>;
  for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) {
    if (!NOT_CONTENT.has(key) && x[key] !== y[key]) return true;
  }
  return false;
}

interface TableRules<T extends Stamped> {
  created(rec: T, now: number): T;
  /** null: nothing that is stored changed. */
  changed(old: T, rec: T, now: number): T | null;
  removed(old: T, now: number): T;
}

function stampTable<T extends Stamped>(rules: TableRules<T>, prev: T[], next: T[], now: number, out: T[]): T[] {
  if (prev === next) return next;
  const before = new Map(prev.map((r) => [r.id, r]));
  const present = new Set<string>();
  let replaced = false;
  const data = next.map((rec) => {
    present.add(rec.id);
    const old = before.get(rec.id);
    if (old === rec) return rec;
    const stamped = old ? rules.changed(old, rec, now) : rules.created(rec, now);
    if (stamped === null) {
      replaced = true;
      return old!;
    }
    out.push(stamped);
    if (stamped !== rec) replaced = true;
    return stamped;
  });
  for (const old of prev) if (!present.has(old.id)) out.push(rules.removed(old, now));
  return replaced ? data : next;
}

/**
 * What a tombstone keeps: cards lose their text, masks and wrong choices (schedule and deck stay);
 * decks keep the name (the server needs one) and lose the description. Remote tombstones and the
 * version 2 upgrade use the same rules, so deleting frees space.
 */
export function stubCard(card: Card): Card {
  const { occlusion: _o, wrong: _w, ...rest } = card;
  return { ...rest, front: '', back: '' };
}

export function stubDeck(deck: Deck): Deck {
  return { ...deck, description: '' };
}

const tombstone =
  <T extends Stamped>(stub: (rec: T) => T = (rec) => rec) =>
  (old: T, now: number): T => {
    const at = after(now, old.updatedAt);
    return { ...stub(old), deletedAt: at, updatedAt: at };
  };

/** Tombstone a stored record now (sync: cards and sub decks of a deleted deck). */
export const tombstoneDeck = tombstone<Deck>(stubDeck);
export const tombstoneCard = tombstone<Card>(stubCard);

const deckRules: TableRules<Deck> = {
  created: (rec, now) => withFields(rec, { createdAt: rec.createdAt ?? now, updatedAt: now, deletedAt: null }),
  changed: (old, rec, now) => withFields(rec, { updatedAt: after(now, old.updatedAt), deletedAt: null }),
  removed: tombstoneDeck,
};

const cardRules: TableRules<Card> = {
  created: (rec, now) =>
    withFields(rec, {
      createdAt: rec.createdAt ?? now,
      updatedAt: now,
      progressUpdatedAt: rec.progressUpdatedAt ?? now,
      deletedAt: null,
    }),
  changed: (old, rec, now) => {
    const progress = rec.srs !== old.srs || rec.variantSrs !== old.variantSrs;
    const content = contentChanged(old, rec);
    if (!progress && !content) return null;
    return withFields(rec, {
      updatedAt: content ? after(now, old.updatedAt) : old.updatedAt,
      progressUpdatedAt: progress ? after(now, old.progressUpdatedAt) : old.progressUpdatedAt,
      deletedAt: null,
    });
  },
  removed: tombstoneCard,
};

/** Reviews and quiz results never change after they are made. */
function immutableRules<T extends Review | QuizResult>(): TableRules<T> {
  return {
    created: (rec, now) => withFields(rec, { createdAt: rec.createdAt ?? now, updatedAt: now, deletedAt: null } as Partial<T>),
    changed: () => null,
    removed: tombstone<T>(),
  };
}
const reviewRules = immutableRules<Review>();
const quizRules = immutableRules<QuizResult>();

/**
 * Diff two snapshots by id and object identity and stamp what changed. `data` holds the stamped
 * records (live only), `changes` the records to store, tombstones for removed ids included.
 */
export function stampChanges(prev: AppData, next: AppData, now: number): { data: AppData; changes: ChangeSet } {
  const changes = emptyChanges();
  const data: AppData = {
    ...next,
    decks: stampTable(deckRules, prev.decks, next.decks, now, changes.decks),
    cards: stampTable(cardRules, prev.cards, next.cards, now, changes.cards),
    reviews: stampTable(reviewRules, prev.reviews, next.reviews, now, changes.reviews),
    quizzes: stampTable(quizRules, prev.quizzes, next.quizzes, now, changes.quizzes),
  };
  return { data, changes };
}

/** The newest time stamped into a change set, so the store's clock can move past it. */
export function latestStamp(changes: ChangeSet): number {
  let latest = 0;
  for (const rec of [...changes.decks, ...changes.reviews, ...changes.quizzes]) latest = Math.max(latest, rec.updatedAt);
  for (const card of changes.cards) latest = Math.max(latest, card.updatedAt, card.progressUpdatedAt);
  return latest;
}
