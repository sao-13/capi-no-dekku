import { isNewCard } from './srs';
import type { AppData, Card, Deck, Id } from './types';

export interface DeckSummary {
  total: number;
  /** Cards never studied. */
  fresh: number;
  /** Cards studied at least once. */
  studied: number;
  lastStudied: number | null;
}

/**
 * The deck's parent, if it is a real one: it exists, isn't the deck itself, and is top-level.
 * Anything else (a deleted parent, hand-edited data) makes the deck top-level, so it never goes missing.
 */
export function parentOf(data: AppData, deck: Deck): Deck | undefined {
  if (!deck.parentId || deck.parentId === deck.id) return undefined;
  const parent = data.decks.find((d) => d.id === deck.parentId);
  if (!parent) return undefined;
  const parentIsSub = !!parent.parentId && parent.parentId !== parent.id && data.decks.some((d) => d.id === parent.parentId);
  return parentIsSub ? undefined : parent;
}

export const topLevelDecks = (data: AppData): Deck[] => data.decks.filter((d) => !parentOf(data, d));

export const subDecksOf = (data: AppData, id: Id): Deck[] =>
  data.decks.filter((d) => d.parentId === id && parentOf(data, d)?.id === id);

/** The deck and its sub decks. */
export function deckFamilyIds(data: AppData, id: Id): Set<Id> {
  return new Set([id, ...subDecksOf(data, id).map((d) => d.id)]);
}

export function cardsInDeckTree(data: AppData, id: Id): Card[] {
  const family = deckFamilyIds(data, id);
  return data.cards.filter((c) => family.has(c.deckId));
}

/** "Parent › Sub deck" for sub decks, the plain name otherwise. */
export function deckPath(data: AppData, deck: Deck): string {
  const parent = parentOf(data, deck);
  return parent ? `${parent.name} › ${deck.name}` : deck.name;
}

/** Counts cover the deck and its sub decks. */
export function summarizeDeck(data: AppData, deckId: Id): DeckSummary {
  const family = deckFamilyIds(data, deckId);
  const cards = data.cards.filter((c) => family.has(c.deckId));
  let lastStudied: number | null = null;
  for (const r of data.reviews) {
    if (family.has(r.deckId) && (lastStudied === null || r.ts > lastStudied)) lastStudied = r.ts;
  }
  const fresh = cards.filter(isNewCard).length;
  return {
    total: cards.length,
    fresh,
    studied: cards.length - fresh,
    lastStudied,
  };
}

export const cardsInDeck = (data: AppData, deckId: Id): Card[] => data.cards.filter((c) => c.deckId === deckId);
