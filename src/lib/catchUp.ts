import type { DayKey } from './types';

/** Decks whose catch-up line Capi already said today, so Home says each one once a day. */
export const CATCH_UP_KEY = 'margin:plan:catchup';

function read(today: DayKey): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(CATCH_UP_KEY) ?? 'null') as { day?: unknown; decks?: unknown } | null;
    if (saved?.day !== today || !Array.isArray(saved.decks)) return [];
    return saved.decks.filter((d): d is string => typeof d === 'string');
  } catch {
    return [];
  }
}

export function catchUpSaid(today: DayKey, deckId: string): boolean {
  return read(today).includes(deckId);
}

export function markCatchUpSaid(today: DayKey, deckId: string): void {
  try {
    localStorage.setItem(CATCH_UP_KEY, JSON.stringify({ day: today, decks: [...read(today), deckId] }));
  } catch {
    // Storage blocked: Capi may say it again on the next visit.
  }
}
