import { useSyncExternalStore } from 'react';
import { todayKey } from './dates';
import { deckFamilyIds, parentOf } from './deckStats';
import { planImport, type ImportCounts, type ImportPlan } from './importExport';
import { openRepository, type DataRepository } from './repo';
import { sortForDisplay } from './repo/normalize';
import { latestStamp, stampChanges } from './repo/stamp';
import { TABLES, emptyChanges, type ChangeSet, type TableName } from './repo/types';
import { uid } from './repo/uuid';
import { catchUpStart, planFor, planSchedule, rootDeck } from './plan';
import { itemsOf, newSrs, withVariantSrs } from './srs';
import { DATA_KEY, emptyData } from './storage';
import type { AppData, Card, CardType, Deck, Grade, Id, Occlusion, QuizResult, Review, Srs, StudyPlan } from './types';

export { uid };

export type SaveError = 'quota' | 'unavailable' | null;
export type LoadNotice = { kind: 'recovered'; backupKey: string } | { kind: 'unavailable' } | null;

export interface Snapshot {
  data: AppData;
  saveError: SaveError;
  loadNotice: LoadNotice;
}

let snapshot: Snapshot = { data: emptyData(), saveError: null, loadNotice: null };
let repo: DataRepository | null = null;

const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/* Time: strictly increasing within this tab, so an undo right after a delete still counts as newer. */

let lastTime = 0;
function tick(): number {
  lastTime = Math.max(Date.now(), lastTime + 1);
  return lastTime;
}

/* Saving: memory first, then a queued write per changed record. Pages never wait for it. */

type Row = ChangeSet[TableName][number];
interface Pending {
  table: TableName;
  record: Row;
}

/** Changes not yet saved, latest per record. Kept until a write succeeds. */
const pending = new Map<string, Pending>();
let queue: Promise<void> = Promise.resolve();
/** Counts commits, so a reload can tell whether memory changed while it was reading. */
let generation = 0;

const TAB_ID = uid();
const CHANNEL = 'margin:data';
let channel: BroadcastChannel | null = null;

const savedListeners = new Set<() => void>();

/** Called after each successful IndexedDB write that stored something (sync schedules a push). */
export function onSaved(listener: () => void): () => void {
  savedListeners.add(listener);
  return () => savedListeners.delete(listener);
}

/** The repository the store reads and writes (sync needs the same IndexedDB). null before hydrate(). */
export const getRepository = (): DataRepository | null => repo;

function setSaveError(saveError: SaveError) {
  if (snapshot.saveError === saveError) return;
  snapshot = { ...snapshot, saveError };
  emit();
}

function flush(force = false): Promise<void> {
  queue = queue
    .then(async () => {
      if (!repo) return setSaveError('unavailable');
      if (pending.size === 0 && !force) return;
      const batch = [...pending.entries()];
      const changes = emptyChanges();
      for (const [, { table, record }] of batch) (changes[table] as Row[]).push(record);
      let result;
      try {
        result = await repo.write(changes, snapshot.data);
      } catch {
        result = { ok: false as const, reason: 'unavailable' as const };
      }
      if (!result.ok) return setSaveError(result.reason);
      // Entries replaced by a newer commit during the write stay pending for the next one.
      for (const [key, entry] of batch) if (pending.get(key) === entry) pending.delete(key);
      const recovered = snapshot.saveError !== null;
      setSaveError(null);
      if (repo.kind !== 'idb' || !batch.length) return;
      channel?.postMessage({ type: 'changed', from: TAB_ID });
      if (result.stored !== 0) for (const listener of savedListeners) listener();
      // Late writes may have lost to newer records from another tab; show what was kept.
      if (recovered) void reloadFromRepo();
    })
    .catch((error) => console.error("Capi's Deck: saving failed.", error));
  return queue;
}

function enqueueWrite(changes: ChangeSet) {
  for (const table of TABLES) {
    for (const record of changes[table] as Row[]) pending.set(`${table}:${record.id}`, { table, record });
  }
  void flush();
}

/** Apply a change, notify subscribers, and queue the save. Changes stay in memory even if saving fails. */
function commit(update: (data: AppData) => AppData, now = tick()) {
  const prev = snapshot.data;
  const raw = update(prev);
  if (raw === prev) return;
  const { data, changes } = stampChanges(prev, raw, now);
  lastTime = Math.max(lastTime, latestStamp(changes));
  generation++;
  snapshot = { ...snapshot, data };
  emit();
  enqueueWrite(changes);
}

/** Resolves once every queued write has finished (saved or failed). */
export async function whenSaved(): Promise<void> {
  let current: Promise<void>;
  do {
    current = queue;
    await current;
  } while (current !== queue);
}

/** Re-read after another tab (or, later, sync) changed the stored data. Unsaved local changes keep memory as it is. */
export async function reloadFromRepo(): Promise<void> {
  if (!repo) return;
  for (let attempt = 0; attempt < 5; attempt++) {
    await whenSaved();
    if (pending.size) return;
    const seen = generation;
    let data: AppData;
    try {
      data = await repo.loadLive();
    } catch (error) {
      console.error("Capi's Deck: couldn't reload your decks.", error);
      return;
    }
    if (seen !== generation) continue;
    snapshot = { ...snapshot, data };
    emit();
    return;
  }
}

/** Sync changed IndexedDB: reload this tab and tell the others. */
export async function announceExternalChange(): Promise<void> {
  await reloadFromRepo();
  channel?.postMessage({ type: 'changed', from: TAB_ID });
}

function listenToOtherTabs(kind: DataRepository['kind']) {
  if (kind === 'idb') {
    if (typeof BroadcastChannel === 'undefined' || channel) return;
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = (event: MessageEvent<{ type?: string; from?: string }>) => {
      if (event.data?.type === 'changed' && event.data.from !== TAB_ID) void reloadFromRepo();
    };
  } else if (typeof window !== 'undefined') {
    window.addEventListener('storage', (event) => {
      if (event.key === DATA_KEY) void reloadFromRepo();
    });
  }
}

/** Load the decks before the first render (main.tsx). Migrates `margin:data:v1` on the first visit. */
export async function hydrate(): Promise<void> {
  const opened = await openRepository();
  repo = opened.repo;
  snapshot = {
    data: opened.data,
    saveError: opened.loadNotice?.kind === 'unavailable' ? 'unavailable' : null,
    loadNotice: opened.loadNotice,
  };
  listenToOtherTabs(repo.kind);
  emit();
  // Once there is something to lose, ask the browser not to evict it under storage pressure.
  if (opened.data.decks.length > 0) void keepStorage();
}

async function keepStorage() {
  try {
    if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch {
    // Best effort only.
  }
}

export const getSnapshot = (): Snapshot => snapshot;

export function useStore(): Snapshot {
  // The third getter lets main.tsx hydrate the pre-rendered landing page (only the route title reads the store there).
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useData(): AppData {
  return useStore().data;
}

/* Decks */

/** A parentId that isn't a top-level deck is dropped, so sub decks stay one level deep. */
export function createDeck(input: { name: string; description?: string; parentId?: Id; plan?: StudyPlan }): Deck {
  const now = tick();
  const parent = input.parentId ? snapshot.data.decks.find((d) => d.id === input.parentId) : undefined;
  const sub = !!parent && !parentOf(snapshot.data, parent);
  const deck: Deck = {
    id: uid(),
    name: input.name.trim(),
    description: (input.description ?? '').trim(),
    ...(sub && { parentId: parent.id }),
    // Only top-level decks carry a plan; sub decks follow their parent's.
    ...(!sub && input.plan && { plan: input.plan }),
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
  commit((d) => ({ ...d, decks: [deck, ...d.decks] }), now);
  return deck;
}

export function updateDeck(id: Id, patch: Partial<Pick<Deck, 'name' | 'description'>>) {
  commit((d) => ({
    ...d,
    decks: d.decks.map((deck) =>
      deck.id === id
        ? {
            ...deck,
            ...(patch.name !== undefined && { name: patch.name.trim() }),
            ...(patch.description !== undefined && { description: patch.description.trim() }),
          }
        : deck,
    ),
  }));
}

/** Sets or replaces a top-level deck's study plan. Card progress is never touched. */
export function setDeckPlan(id: Id, plan: StudyPlan) {
  commit((d) => {
    const deck = d.decks.find((x) => x.id === id);
    if (!deck || parentOf(d, deck)) return d;
    return { ...d, decks: d.decks.map((x) => (x.id === id ? { ...x, plan } : x)) };
  });
}

/** Removes a deck, its sub decks and all their cards. Review history is kept so streaks and the activity grid stay true. */
export function deleteDeck(id: Id) {
  commit((d) => {
    const gone = deckFamilyIds(d, id);
    return {
      ...d,
      decks: d.decks.filter((deck) => !gone.has(deck.id)),
      cards: d.cards.filter((card) => !gone.has(card.deckId)),
    };
  });
}

/* Cards */

export function addCards(deckId: Id, cards: { front: string; back: string }[]): Card[] {
  const today = todayKey();
  const now = tick();
  const created = cards
    .map((c) => ({ front: c.front.trim(), back: c.back.trim() }))
    .filter((c) => c.front && c.back)
    .map<Card>((c, i) => ({
      id: uid(),
      deckId,
      ...c,
      createdAt: now + i,
      updatedAt: now,
      progressUpdatedAt: now,
      deletedAt: null,
      srs: newSrs(today),
    }));
  if (created.length === 0) return created;
  // Later cards must sort after these ones (by createdAt) when the data is loaded again.
  lastTime = Math.max(lastTime, now + created.length - 1);
  commit(
    (d) => ({
      ...d,
      cards: [...d.cards, ...created],
      decks: d.decks.map((deck) => (deck.id === deckId ? { ...deck, updatedAt: now } : deck)),
    }),
    now,
  );
  return created;
}

export interface CardInput {
  type: CardType;
  front: string;
  back: string;
  occlusion?: Occlusion;
  wrong?: string[];
}

export function addCard(deckId: Id, input: CardInput): Card {
  const now = tick();
  const card: Card = {
    id: uid(),
    deckId,
    type: input.type,
    front: input.front.trim(),
    back: input.back.trim(),
    ...(input.occlusion && { occlusion: input.occlusion }),
    ...(input.wrong && { wrong: input.wrong.map((w) => w.trim()) }),
    createdAt: now,
    updatedAt: now,
    progressUpdatedAt: now,
    deletedAt: null,
    srs: newSrs(todayKey()),
  };
  commit(
    (d) => ({
      ...d,
      cards: [...d.cards, card],
      decks: d.decks.map((deck) => (deck.id === deckId ? { ...deck, updatedAt: now } : deck)),
    }),
    now,
  );
  return card;
}

export function updateCard(id: Id, input: Partial<CardInput>) {
  commit((d) => ({
    ...d,
    cards: d.cards.map((card) =>
      card.id === id
        ? {
            ...card,
            ...(input.type !== undefined && { type: input.type }),
            ...(input.front !== undefined && { front: input.front.trim() }),
            ...(input.back !== undefined && { back: input.back.trim() }),
            ...(input.occlusion !== undefined && { occlusion: input.occlusion }),
            ...(input.wrong !== undefined && { wrong: input.wrong.map((w) => w.trim()) }),
          }
        : card,
    ),
  }));
}

export function deleteCard(id: Id): { card: Card; index: number } | null {
  const index = snapshot.data.cards.findIndex((c) => c.id === id);
  if (index === -1) return null;
  const card = snapshot.data.cards[index];
  commit((d) => ({ ...d, cards: d.cards.filter((c) => c.id !== id) }));
  return { card, index };
}

export function restoreCard(removed: { card: Card; index: number }) {
  commit((d) => {
    if (!d.decks.some((deck) => deck.id === removed.card.deckId)) return d;
    const cards = [...d.cards];
    cards.splice(Math.min(removed.index, cards.length), 0, removed.card);
    return { ...d, cards };
  });
}

export interface CardSchedule {
  id: Id;
  srs: Srs;
  variantSrs?: Record<string, Srs>;
}

/** Puts cards back to new. Reviews are kept so streaks, EXP and the activity grid don't change. */
export function resetCards(ids: Id[]): CardSchedule[] {
  const wanted = new Set(ids);
  const previous = snapshot.data.cards
    .filter((c) => wanted.has(c.id))
    .map<CardSchedule>((c) => ({ id: c.id, srs: c.srs, variantSrs: c.variantSrs }));
  if (previous.length === 0) return previous;
  const fresh = newSrs(todayKey());
  commit((d) => ({
    ...d,
    cards: d.cards.map((card) => (wanted.has(card.id) ? { ...card, srs: fresh, variantSrs: undefined } : card)),
  }));
  return previous;
}

/** Undo for resetCards. */
export function restoreSchedules(previous: CardSchedule[]) {
  const byId = new Map(previous.map((p) => [p.id, p]));
  commit((d) => ({
    ...d,
    cards: d.cards.map((card) => {
      const prev = byId.get(card.id);
      return prev ? { ...card, srs: prev.srs, variantSrs: prev.variantSrs } : card;
    }),
  }));
}

/** "Bring back" for a set-aside card: its slips start over, so it is in today's cards again. */
export function bringBackCard(id: Id) {
  commit((d) => ({
    ...d,
    cards: d.cards.map((card) => {
      if (card.id !== id) return card;
      let next = card;
      for (const item of itemsOf(card)) if (item.srs.lapses > 0) next = withVariantSrs(next, item.variant, { ...item.srs, lapses: 0 });
      return next;
    }),
  }));
}

/* Studying */

/** A study answer: schedules the item under its deck tree's plan, and notes the day it was first met. */
export function answerStudy(cardId: Id, variant: string, grade: Grade) {
  const today = todayKey();
  const now = tick();
  commit((d) => {
    const card = d.cards.find((c) => c.id === cardId);
    const item = card && itemsOf(card).find((i) => i.variant === variant);
    if (!card || !item) return d;
    const review: Review = {
      id: uid(),
      cardId,
      variant,
      deckId: card.deckId,
      ts: now,
      day: today,
      mode: 'study',
      correct: grade === 1,
      grade,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    const scheduled = planSchedule(item.srs, grade, today, now, planFor(d, card.deckId));
    const next = withVariantSrs(card, variant, item.srs.reps === 0 ? { ...scheduled, introduced: today } : scheduled);
    // The first answer on a catch-up's first day keeps the pile, so days 2 and 3 can still share it out.
    const root = rootDeck(d, card.deckId);
    const catchUpFrom = root && catchUpStart(d, root.id, today);
    return {
      ...d,
      ...(root && catchUpFrom && { decks: d.decks.map((x) => (x.id === root.id ? { ...x, plan: { ...x.plan!, catchUpFrom } } : x)) }),
      cards: d.cards.map((c) => (c.id === cardId ? next : c)),
      reviews: [...d.reviews, review],
    };
  }, now);
}

/** A practice answer: counts for EXP, streak and activity, and never changes a schedule. */
export function answerPractice(cardId: Id, variant: string, grade: Grade) {
  const today = todayKey();
  const now = tick();
  commit((d) => {
    const card = d.cards.find((c) => c.id === cardId);
    if (!card) return d;
    const review: Review = {
      id: uid(),
      cardId,
      variant,
      deckId: card.deckId,
      ts: now,
      day: today,
      mode: 'practice',
      correct: grade === 1,
      grade,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    return { ...d, reviews: [...d.reviews, review] };
  }, now);
}

export function recordQuiz(deckId: Id, answers: { cardId: Id; correct: boolean }[]): QuizResult {
  const today = todayKey();
  const now = tick();
  const result: QuizResult = {
    id: uid(),
    deckId,
    ts: now,
    day: today,
    total: answers.length,
    correct: answers.filter((a) => a.correct).length,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
  // A parent's quiz mixes in its sub decks' cards; each answer counts for the deck its card is in.
  const cardDeck = new Map(snapshot.data.cards.map((c) => [c.id, c.deckId]));
  const reviews: Review[] = answers.map((a, i) => ({
    id: uid(),
    cardId: a.cardId,
    deckId: cardDeck.get(a.cardId) ?? deckId,
    ts: now + i,
    day: today,
    mode: 'quiz',
    correct: a.correct,
    createdAt: now + i,
    updatedAt: now,
    deletedAt: null,
  }));
  lastTime = Math.max(lastTime, now + answers.length - 1);
  commit((d) => ({ ...d, reviews: [...d.reviews, ...reviews], quizzes: [...d.quizzes, result] }), now);
  return result;
}

/* Import */

export interface ImportResult extends ImportCounts {
  /** Text imports: the deck the cards went to. */
  deckId?: Id;
}

/**
 * Adds an import in one commit. The plan is made again against the current data, since decks may
 * have changed while the preview was open. Backup images must already be written (writeBackupImages).
 */
export function importData(plan: ImportPlan, options: { studyPlan?: StudyPlan } = {}): ImportResult {
  const today = todayKey();
  const now = tick();
  let final = plan;
  commit((d) => {
    final = planImport(d, plan.source, { today, now });
    if (final.decks.length === 0 && final.cards.length === 0) return d;
    // A text import's new deck is made here, so its plan goes on in the same commit.
    const made = options.studyPlan && plan.source.kind === 'text' && final.deckId;
    if (made) final = { ...final, decks: final.decks.map((deck) => (deck.id === made && !deck.parentId ? { ...deck, plan: options.studyPlan } : deck)) };
    const received = new Set(final.cards.map((c) => c.deckId));
    const decks = [...final.decks, ...d.decks.map((deck) => (received.has(deck.id) ? { ...deck, updatedAt: now } : deck))];
    // Backup records keep their createdAt, so put everything where a reload would show it.
    const sorted = sortForDisplay({ ...d, decks, cards: [...d.cards, ...final.cards] });
    return { ...d, decks: sorted.decks, cards: sorted.cards };
  }, now);
  // Text cards use createdAt now + i; later records must sort after them.
  lastTime = Math.max(lastTime, now + final.cards.length);
  return { ...final.counts, ...(final.deckId && final.cards.length > 0 && { deckId: final.deckId }) };
}

/* Notices */

export function dismissLoadNotice() {
  snapshot = { ...snapshot, loadNotice: null };
  emit();
}

/** Retry a save after the learner has freed space. */
export function retrySave() {
  void flush(true);
}
