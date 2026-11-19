import { vi } from 'vitest';
import type { LegacyData } from '../lib/repo/normalize';

export const DATA_KEY = 'margin:data:v1';
export const FLAG_KEY = 'margin:storage';

export const uuidId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** The shape uid() produced without crypto.randomUUID (plain http on a LAN address). */
export const oldId = (n: number) => `lq2x9a-k3j4h${n}`;

const day = '2026-11-01';
const srs = (box: number, lastReviewed: number | null) => ({ box, due: day, reps: box, lapses: 0, lastReviewed });

/** `margin:data:v1` as saved before step 1: sub deck, three card types, an orphan review, a quiz. */
export function legacyFixture(id: (n: number) => string): LegacyData {
  return {
    version: 1,
    decks: [
      { id: id(2), name: 'Sub', description: '', parentId: id(1), createdAt: 2000, updatedAt: 2500 },
      { id: id(1), name: 'Parent', description: 'about', createdAt: 1000, updatedAt: 3000 },
    ],
    cards: [
      { id: id(10), deckId: id(1), front: 'Q1', back: 'A1', createdAt: 1100, srs: srs(2, 5000) },
      {
        id: id(11),
        deckId: id(2),
        type: 'reversed',
        front: 'Q2',
        back: 'A2',
        createdAt: 2100,
        srs: srs(0, null),
        variantSrs: { rev: srs(1, 7000) },
      },
      {
        id: id(12),
        deckId: id(2),
        type: 'occlusion',
        front: '',
        back: '',
        createdAt: 2200,
        occlusion: {
          imageId: 'img-abc',
          width: 10,
          height: 10,
          mode: 'hide-one',
          masks: [
            { id: 'mask-1', x: 0, y: 0, w: 0.5, h: 0.5 },
            { id: 'mask-2', x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
          ],
        },
        srs: srs(0, null),
        variantSrs: { 'mask-2': srs(1, 6000) },
      },
    ],
    reviews: [
      { id: id(20), cardId: id(10), variant: 'fwd', deckId: id(1), ts: 5000, day, mode: 'study', correct: true, grade: 1 },
      { id: id(21), cardId: id(11), variant: 'rev', deckId: id(2), ts: 7000, day, mode: 'study', correct: false, grade: 3 },
      // Its card and deck were deleted long ago; reviews outlive them.
      { id: id(22), cardId: id(99), deckId: id(98), ts: 7500, day, mode: 'quiz', correct: true },
    ],
    quizzes: [{ id: id(30), deckId: id(1), ts: 8000, day, total: 4, correct: 3 }],
  };
}

/** A fresh copy of the store, as if opened in a new tab, after its hydrate(). */
export async function openTab() {
  vi.resetModules();
  const store = await import('../lib/store');
  await store.hydrate();
  return store;
}

export async function openDb() {
  const { MarginDb } = await import('../lib/repo/db');
  const db = new MarginDb();
  await db.open();
  return db;
}

export function readFlag(): unknown {
  return JSON.parse(localStorage.getItem(FLAG_KEY) ?? 'null');
}

/** Keeps expected error logs (fallbacks under test) out of the output. */
export const quietErrors = () => vi.spyOn(console, 'error').mockImplementation(() => {});
