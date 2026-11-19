import type { MarginDb, OutboxEntry } from '../repo/db';
import type { IdbRepository } from '../repo/idbRepository';
import { tombstoneCard, tombstoneDeck } from '../repo/stamp';
import { emptyChanges } from '../repo/types';
import { uid } from '../repo/uuid';
import { todayKey } from '../dates';
import type { Card, Deck } from '../types';
import { allLocalDays, inPushWindow, readAllDailyRows, readDailyRows } from './dailyStats';
import {
  cardFromContent,
  cardFromProgress,
  cardToRemote,
  checkCard,
  checkDeck,
  checkProgress,
  compareCursor,
  deckFromRemote,
  deckToRemote,
  isoToMs,
  progressToRemote,
} from './mapping';
import { ack, countOutbox, enqueue, outboxKey, patchEntries, readOwner, readSendable, type OutboxItem, type Sent } from './outbox';
import type { PullPage, RemoteStore } from './remote';
import { RemoteError, isRemoteError, type Cursor, type PushBatch, type RemoteCard, type RemoteDeck, type RemoteProgress, type SyncTable } from './types';

export interface SyncStatus {
  state: 'off' | 'offline' | 'syncing' | 'synced' | 'error' | 'blocked';
  error?: 'network' | 'auth' | 'limit' | 'other';
  lastSyncedAt: number | null;
  /** Outbox entries not held. */
  pending: number;
  /** Entries that can't sync until the record changes. */
  held: number;
}

export const OFF_STATUS: SyncStatus = { state: 'off', lastSyncedAt: null, pending: 0, held: 0 };

export interface SyncEnv {
  now(): number;
  random(): number;
  isOnline(): boolean;
  isVisible(): boolean;
  /** Runs `run` while holding the cross-tab sync lock; resolves false when another tab holds it. */
  withLock(run: () => Promise<void>): Promise<boolean>;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  /** `online` and `offline` (window). */
  events: EventTarget | null;
  /** `visibilitychange` (document). */
  visibilityEvents: EventTarget | null;
  /** Reload this tab's store and tell other tabs (store.announceExternalChange). */
  announce(): Promise<void>;
  /** store.onSaved */
  onSaved(listener: () => void): () => void;
}

export interface SyncEngineOptions extends SyncEnv {
  repo: IdbRepository;
  remote: RemoteStore;
  userId: string;
  onStatus?(status: SyncStatus): void;
}

export const BATCH = 200;
export const PAGE = 500;
export const DAILY_BATCH = 10;
export const OVERLAP_MS = 30_000;
export const DEBOUNCE_MS = 2_000;
export const PERIOD_MS = 5 * 60_000;
export const STALE_MS = 60_000;
export const MAX_BACKOFF_MS = 300_000;
export const BISECT_BUDGET = 40;
const MAX_FK_RETRIES = 2;
const MAX_ATTEMPTS = 3;

type Cursors = Record<SyncTable, Cursor | null>;
type GuestClaim = { userId: string; status: 'pending' | 'done' };
type LinkResult = 'linked' | 'same' | 'other';

const NO_CURSORS: Cursors = { decks: null, cards: null, card_progress: null };

export async function readCursors(db: MarginDb): Promise<Cursors> {
  return { ...NO_CURSORS, ...((await db.meta.get('syncCursors'))?.value as Partial<Cursors> | undefined) };
}

/** Random per browser, not tied to the person. */
export async function ensureDeviceId(db: MarginDb): Promise<string> {
  return db.transaction('rw', db.meta, async () => {
    const existing = (await db.meta.get('deviceId'))?.value;
    if (typeof existing === 'string') return existing;
    const id = uid();
    await db.meta.put({ key: 'deviceId', value: id });
    return id;
  });
}

/**
 * Sign-in merge. One transaction is the compare-and-set on `syncOwner`, so two tabs get one owner.
 * First link: every deck and card (content and progress, tombstones too) and every local day is
 * enqueued, cursors start over, and the guest history claim is pending.
 */
export async function linkAccount(db: MarginDb, userId: string, now: number): Promise<LinkResult> {
  return db.transaction('rw', [db.meta, db.outbox, db.decks, db.cards, db.reviews, db.quizzes], async () => {
    const owner = await readOwner(db);
    if (owner) return owner.userId === userId ? 'same' : 'other';
    await db.meta.bulkPut([
      { key: 'syncOwner', value: { userId, linkedAt: now } },
      { key: 'guestClaim', value: { userId, status: 'pending' } satisfies GuestClaim },
      { key: 'syncCursors', value: NO_CURSORS },
    ]);
    const [deckIds, cardIds, days] = await Promise.all([
      db.decks.toCollection().primaryKeys(),
      db.cards.toCollection().primaryKeys(),
      allLocalDays(db),
    ]);
    const items: OutboxItem[] = [
      ...deckIds.map((id) => ({ table: 'decks' as const, recordId: id })),
      ...cardIds.flatMap((id) => [
        { table: 'cards' as const, recordId: id },
        { table: 'card_progress' as const, recordId: id },
      ]),
      ...days.map((day) => ({ table: 'daily_stats' as const, recordId: day })),
    ];
    await enqueue(db, items);
    return 'linked';
  });
}

const asRemoteError = (error: unknown): RemoteError =>
  isRemoteError(error) ? error : new RemoteError('other', error instanceof Error ? error.message : String(error));

interface Item<R> {
  sent: Sent;
  row: R;
}

type PushPhase = 'decks' | 'cards' | 'card_progress';

function batchOf(table: PushPhase, rows: unknown[]): PushBatch {
  return {
    decks: table === 'decks' ? (rows as RemoteDeck[]) : [],
    cards: table === 'cards' ? (rows as RemoteCard[]) : [],
    progress: table === 'card_progress' ? (rows as RemoteProgress[]) : [],
  };
}

function chunk<T>(rows: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

const sentOf = (e: OutboxEntry): Sent => ({ key: e.key, rev: e.rev });

/**
 * Background sync of decks, cards, card progress and daily totals with a RemoteStore. Never awaited
 * by pages or the store; every failure ends up in the status, never in a thrown error.
 */
export class SyncEngine {
  private readonly db: MarginDb;
  private status: SyncStatus = { ...OFF_STATUS, state: 'synced' };
  private running: Promise<void> | null = null;
  private again = false;
  private stopped = true;
  private authFailed = false;
  private failures = 0;
  private bisectLeft = BISECT_BUDGET;
  private limitHit = false;
  /** Records stored locally by this run (pulls and child tombstones); echoes of our own pushes tie and store nothing. */
  private changed = 0;
  private retryTimer: unknown = null;
  private debounceTimer: unknown = null;
  private periodTimer: unknown = null;
  private unsubscribe: (() => void) | null = null;
  private logged = new Set<string>();
  /** Delays chosen for retries after network errors (tests read it). */
  readonly retryDelays: number[] = [];

  constructor(private readonly options: SyncEngineOptions) {
    this.db = options.repo.db;
  }

  getStatus(): SyncStatus {
    return this.status;
  }

  /* Lifecycle and triggers */

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    const { events, visibilityEvents } = this.options;
    events?.addEventListener('online', this.handleOnline);
    events?.addEventListener('offline', this.handleOffline);
    visibilityEvents?.addEventListener('visibilitychange', this.handleVisible);
    this.unsubscribe = this.options.onSaved(this.handleSaved);
    void this.loadStatus();
    this.schedulePeriodic();
    this.request();
  }

  stop() {
    this.stopped = true;
    const { events, visibilityEvents } = this.options;
    events?.removeEventListener('online', this.handleOnline);
    events?.removeEventListener('offline', this.handleOffline);
    visibilityEvents?.removeEventListener('visibilitychange', this.handleVisible);
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.clearTimers(true);
  }

  /** "Sync now", or a refreshed session after an auth error. */
  syncNow() {
    this.authFailed = false;
    this.failures = 0;
    this.clearRetry();
    this.request();
  }

  /** Resolves when no run is in progress. */
  async whenIdle(): Promise<void> {
    while (this.running) await this.running;
  }

  private handleOnline = () => {
    this.guard('online', () => {
      this.failures = 0;
      this.clearRetry();
      this.schedulePeriodic();
      this.request();
    });
  };

  private handleOffline = () => {
    this.guard('offline', () => {
      this.clearTimers(true);
      this.setStatus({ state: 'offline', error: undefined });
    });
  };

  private handleVisible = () => {
    this.guard('visible', () => {
      if (!this.options.isVisible()) return;
      const last = this.status.lastSyncedAt;
      if (last === null || this.options.now() - last > STALE_MS) this.request();
    });
  };

  private handleSaved = () => {
    this.guard('saved', () => {
      if (this.debounceTimer !== null) this.options.clearTimer(this.debounceTimer);
      this.debounceTimer = this.options.setTimer(() => {
        this.debounceTimer = null;
        // Counted here, not per save: reading the whole outbox on every study answer would slow the store's writes.
        void this.refreshCounts();
        this.request();
      }, DEBOUNCE_MS);
    });
  };

  private schedulePeriodic() {
    if (this.periodTimer !== null) this.options.clearTimer(this.periodTimer);
    this.periodTimer = this.options.setTimer(() => {
      this.periodTimer = null;
      if (this.stopped) return;
      if (this.options.isVisible()) this.request();
      this.schedulePeriodic();
    }, PERIOD_MS);
  }

  private clearRetry() {
    if (this.retryTimer !== null) this.options.clearTimer(this.retryTimer);
    this.retryTimer = null;
  }

  private clearTimers(all: boolean) {
    this.clearRetry();
    if (this.debounceTimer !== null) this.options.clearTimer(this.debounceTimer);
    this.debounceTimer = null;
    if (all && this.periodTimer !== null) this.options.clearTimer(this.periodTimer);
    if (all) this.periodTimer = null;
  }

  /** Event handlers and timers never throw: log once per kind, show it in the status. */
  private guard(what: string, fn: () => void) {
    try {
      fn();
    } catch (error) {
      this.logOnce(what, error);
      this.setStatus({ state: 'error', error: 'other' });
    }
  }

  private logOnce(what: string, error: unknown) {
    if (this.logged.has(what)) return;
    this.logged.add(what);
    console.error(`Capi's Deck: sync (${what}) failed.`, error);
  }

  private setStatus(patch: Partial<SyncStatus>) {
    const next = { ...this.status, ...patch };
    if (next.state !== 'error') delete next.error;
    this.status = next;
    this.options.onStatus?.(next);
  }

  private async loadStatus() {
    try {
      const state = (await this.db.meta.get('syncState'))?.value as { lastSyncedAt: number | null } | undefined;
      const counts = await countOutbox(this.db);
      this.setStatus({ lastSyncedAt: state?.lastSyncedAt ?? this.status.lastSyncedAt, ...counts });
    } catch (error) {
      this.logOnce('status', error);
    }
  }

  private async refreshCounts() {
    try {
      this.setStatus(await countOutbox(this.db));
    } catch (error) {
      this.logOnce('status', error);
    }
  }

  /* Runs: never two at once in a tab; a request during a run runs again afterwards. */

  private request() {
    if (this.stopped || this.authFailed) return;
    if (!this.options.isOnline()) {
      this.setStatus({ state: 'offline' });
      return;
    }
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = this.loop().finally(() => {
      this.running = null;
    });
  }

  private async loop() {
    for (let i = 0; i < 5; i++) {
      this.again = false;
      if (this.stopped || this.authFailed || !this.options.isOnline()) return;
      let ok = false;
      try {
        const ran = await this.options.withLock(async () => {
          ok = await this.runOnce();
        });
        if (!ran) return;
      } catch (error) {
        this.logOnce('run', error);
        this.setStatus({ state: 'error', error: 'other' });
        return;
      }
      if (!ok || !this.again) return;
    }
  }

  /** One sync run. Returns whether it finished (so a queued request may run straight away). */
  private async runOnce(): Promise<boolean> {
    const { db } = this;
    this.bisectLeft = BISECT_BUDGET;
    this.limitHit = false;
    this.changed = 0;
    this.setStatus({ state: 'syncing' });
    try {
      const link = await linkAccount(db, this.options.userId, this.options.now());
      if (link === 'other') {
        this.setStatus({ state: 'blocked' });
        return false;
      }
      const deviceId = await ensureDeviceId(db);
      await this.claimGuestHistory(deviceId);
      await this.push();
      await this.pushDailyStats(deviceId);
      await this.pull();
      await this.tombstoneOrphanedChildren();
      await this.announceChanges();
      const lastSyncedAt = this.options.now();
      await db.meta.put({ key: 'syncState', value: { lastSyncedAt } });
      this.failures = 0;
      const counts = await countOutbox(db);
      this.setStatus({ ...counts, lastSyncedAt, ...(this.limitHit ? { state: 'error', error: 'limit' } : { state: 'synced' }) });
      return true;
    } catch (error) {
      const err = asRemoteError(error);
      await this.announceChanges();
      await this.refreshCounts();
      if (err.kind === 'auth') {
        this.authFailed = true;
        this.setStatus({ state: 'error', error: 'auth' });
        return false;
      }
      if (err.kind !== 'network') this.logOnce(`run:${err.kind}`, err);
      this.setStatus({ state: 'error', error: err.kind === 'network' ? 'network' : 'other' });
      this.scheduleRetry();
      return false;
    }
  }

  /** Pages applied before a failure count too, so the store never shows less than IndexedDB holds. */
  private async announceChanges() {
    if (this.changed === 0) return;
    this.changed = 0;
    try {
      await this.options.announce();
    } catch (error) {
      this.logOnce('reload', error);
    }
  }

  /** Full jitter: random(0, min(5 min, 1 s * 2^n)), n = failures before this one. */
  private scheduleRetry() {
    if (this.stopped) return;
    const cap = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** this.failures);
    this.failures++;
    const delay = Math.floor(this.options.random() * cap);
    this.retryDelays.push(delay);
    this.clearRetry();
    this.retryTimer = this.options.setTimer(() => {
      this.retryTimer = null;
      this.request();
    }, delay);
  }

  /* Guest history */

  private async claimGuestHistory(deviceId: string) {
    const { db } = this;
    const claim = (await db.meta.get('guestClaim'))?.value as GuestClaim | undefined;
    if (!claim || claim.status !== 'pending' || claim.userId !== this.options.userId) return;
    const done = () => db.meta.put({ key: 'guestClaim', value: { ...claim, status: 'done' } satisfies GuestClaim });
    const rows = await readAllDailyRows(db);
    // No history: don't use up one of the account's 5 device claims.
    if (rows.length === 0) return void (await done());
    try {
      await this.options.remote.claimGuestHistory(deviceId, rows);
    } catch (error) {
      const err = asRemoteError(error);
      if (err.kind === 'network' || err.kind === 'auth' || err.kind === 'other') throw err;
      if (err.kind !== 'claimed') {
        console.info(`Capi's Deck: past study history wasn't added to the account (${err.kind}); this week's still is.`);
        const now = this.options.now();
        const recent = rows.filter((r) => inPushWindow(r.day, now)).map((r) => ({ table: 'daily_stats' as const, recordId: r.day }));
        await db.transaction('rw', db.outbox, () => enqueue(db, recent));
      }
    }
    await done();
  }

  /* Push */

  private async push() {
    const { db } = this;
    await this.releaseHeldChildren();
    const deckEntries = await readSendable(db, 'decks');
    const decks = await db.decks.bulkGet(deckEntries.map((e) => e.recordId));
    const top: [OutboxEntry, Deck | undefined][] = [];
    const sub: [OutboxEntry, Deck | undefined][] = [];
    deckEntries.forEach((e, i) => (decks[i]?.parentId ? sub : top).push([e, decks[i]]));
    await this.pushPhase('decks', top, deckToRemote, checkDeck);
    await this.pushPhase('decks', sub, deckToRemote, checkDeck);

    for (const table of ['cards', 'card_progress'] as const) {
      const entries = await readSendable(db, table);
      const cards = await db.cards.bulkGet(entries.map((e) => e.recordId));
      const pairs = entries.map((e, i) => [e, cards[i]] as [OutboxEntry, Card | undefined]);
      if (table === 'cards') await this.pushPhase(table, pairs, cardToRemote, checkCard);
      else await this.pushPhase(table, pairs, progressToRemote, checkProgress);
    }
  }

  private async pushPhase<T, R>(
    table: PushPhase,
    pairs: [OutboxEntry, T | undefined][],
    toRemote: (record: T) => R,
    checkRow: (row: R) => 'too_large' | 'invalid' | null,
  ) {
    const { db } = this;
    const missing: Sent[] = [];
    const tooBig: { sent: Sent; reason: 'too_large' | 'invalid' }[] = [];
    const items: Item<R>[] = [];
    for (const [entry, record] of pairs) {
      if (!record) {
        missing.push(sentOf(entry));
        continue;
      }
      const row = toRemote(record);
      const problem = checkRow(row);
      if (problem) tooBig.push({ sent: sentOf(entry), reason: problem });
      else items.push({ sent: sentOf(entry), row });
    }
    await ack(db, missing);
    await patchEntries(db, tooBig.map(({ sent, reason }) => ({ sent, patch: () => ({ held: reason }) })));
    for (const batch of chunk(items, BATCH)) await this.send(table, batch);
  }

  /** Push a batch; on a row error, bisect to find the bad rows and ack the good halves. */
  private async send<R>(table: PushPhase, items: Item<R>[]): Promise<void> {
    if (items.length === 0) return;
    try {
      await this.options.remote.push(batchOf(table, items.map((i) => i.row)));
      await ack(this.db, items.map((i) => i.sent));
      return;
    } catch (error) {
      const err = asRemoteError(error);
      if (err.kind === 'limit') {
        this.limitHit = true;
        await patchEntries(this.db, items.map((i) => ({ sent: i.sent, patch: () => ({ held: 'limit' as const }) })));
        return;
      }
      // Foreign ids: RLS may refuse a row with 42501 while the session is fine.
      const rowError = err.kind === 'fk' || err.kind === 'invalid' || (err.kind === 'auth' && (await this.options.remote.hasSession()));
      if (!rowError) throw err;
      if (items.length === 1) return this.rowFailed(table, items[0], err.kind);
      if (this.bisectLeft < 2) return; // Left in the outbox for the next run.
      this.bisectLeft -= 2;
      const mid = Math.ceil(items.length / 2);
      await this.send(table, items.slice(0, mid));
      await this.send(table, items.slice(mid));
    }
  }

  private async rowFailed<R>(table: PushPhase, item: Item<R>, kind: RemoteError['kind']) {
    const { db } = this;
    const { sent } = item;
    if (kind === 'invalid') {
      await patchEntries(db, [
        { sent, patch: (e) => ({ attempts: e.attempts + 1, ...(e.attempts + 1 >= MAX_ATTEMPTS && { held: 'invalid' as const }) }) },
      ]);
      return;
    }
    if (kind !== 'fk') {
      await patchEntries(db, [{ sent, patch: () => ({ held: 'foreign' as const }) }]);
      return;
    }
    const parent = await this.parentOf(table, item.row);
    const parentEntry = parent ? await db.outbox.get(outboxKey(parent.table, parent.id)) : undefined;
    const parentStored = parent ? (parent.table === 'decks' ? await db.decks.get(parent.id) : await db.cards.get(parent.id)) : undefined;
    await db.transaction('rw', db.outbox, async () => {
      const entry = await db.outbox.get(sent.key);
      if (!entry || entry.rev !== sent.rev) return;
      if (parent && parentStored && !parentEntry?.held && entry.fkRetries < MAX_FK_RETRIES) {
        // A parent already queued goes up anyway; enqueueing it again would reset its own fkRetries.
        if (!parentEntry) await enqueue(db, [{ table: parent.table, recordId: parent.id }]);
        await db.outbox.put({ ...entry, fkRetries: entry.fkRetries + 1 });
        this.again = true;
      } else if (parent && parentStored && (!parentEntry?.held || parentEntry.held === 'foreign')) {
        await db.outbox.put({ ...entry, held: 'foreign' });
        // The server skips a foreign parent silently and it was acked; hold it too so it is listed.
        if (!parentEntry?.held) {
          const key = outboxKey(parent.table, parent.id);
          await db.outbox.put({ key, table: parent.table, recordId: parent.id, rev: (parentEntry?.rev ?? 0) + 1, attempts: 0, fkRetries: 0, held: 'foreign' });
        }
      } else {
        await db.outbox.put({ ...entry, held: 'parent_missing' });
      }
    });
  }

  /**
   * A row held because its parent couldn't be sent tries again once the parent is stored here and
   * no longer held (edited, or pushed). fkRetries is kept, so a parent the server refuses still ends it.
   */
  private async releaseHeldChildren() {
    const { db } = this;
    const waiting = (await db.outbox.toArray()).filter((e) => e.held === 'parent_missing');
    if (waiting.length === 0) return;
    const release: Sent[] = [];
    for (const entry of waiting) {
      const card = entry.table === 'card_progress' ? null : entry.table === 'cards' ? await db.cards.get(entry.recordId) : null;
      const deck = entry.table === 'decks' ? await db.decks.get(entry.recordId) : null;
      const parent =
        entry.table === 'card_progress'
          ? { table: 'cards' as const, id: entry.recordId }
          : card
            ? { table: 'decks' as const, id: card.deckId }
            : deck?.parentId
              ? { table: 'decks' as const, id: deck.parentId }
              : null;
      if (!parent) continue;
      const stored = parent.table === 'decks' ? await db.decks.get(parent.id) : await db.cards.get(parent.id);
      const parentEntry = await db.outbox.get(outboxKey(parent.table, parent.id));
      if (stored && !parentEntry?.held) release.push(sentOf(entry));
    }
    await patchEntries(db, release.map((sent) => ({ sent, patch: () => ({ held: undefined }) })));
  }

  private async parentOf(table: PushPhase, row: unknown): Promise<{ table: 'decks' | 'cards'; id: string } | null> {
    if (table === 'decks') {
      const id = (row as RemoteDeck).parent_id;
      return id ? { table: 'decks', id } : null;
    }
    if (table === 'cards') return { table: 'decks', id: (row as RemoteCard).deck_id };
    return { table: 'cards', id: (row as RemoteProgress).card_id };
  }

  /* Daily totals */

  private async pushDailyStats(deviceId: string) {
    const { db } = this;
    const now = this.options.now();
    const entries = await readSendable(db, 'daily_stats');
    const old = entries.filter((e) => !inPushWindow(e.recordId, now));
    if (old.length) {
      console.info(`Capi's Deck: ${old.length} day(s) of study totals are older than a week and weren't uploaded.`);
      await ack(db, old.map(sentOf));
    }
    const recent = entries.filter((e) => inPushWindow(e.recordId, now));
    for (const batch of chunk(recent, DAILY_BATCH)) {
      const rows = await readDailyRows(db, batch.map((e) => e.recordId));
      const byDay = new Map(rows.map((r) => [r.day, r]));
      const withRows = batch.filter((e) => byDay.has(e.recordId));
      await ack(db, batch.filter((e) => !byDay.has(e.recordId)).map(sentOf));
      if (withRows.length === 0) continue;
      try {
        await this.options.remote.pushDailyStats(deviceId, withRows.map((e) => byDay.get(e.recordId)!));
        await ack(db, withRows.map(sentOf));
      } catch (error) {
        const err = asRemoteError(error);
        if (err.kind !== 'invalid' && err.kind !== 'limit') throw err;
        // Usually the day cap across devices: send each row alone and drop the ones still refused.
        for (const entry of withRows) {
          try {
            await this.options.remote.pushDailyStats(deviceId, [byDay.get(entry.recordId)!]);
          } catch (single) {
            const e = asRemoteError(single);
            if (e.kind !== 'invalid' && e.kind !== 'limit') throw e;
            console.info(`Capi's Deck: the study totals for ${entry.recordId} were refused (${e.kind}) and won't be retried.`);
          }
          await ack(db, [sentOf(entry)]);
        }
      }
    }
  }

  /* Pull */

  /** Pulls decks, cards and progress to the end. */
  private async pull() {
    await this.pullTable('decks');
    await this.pullTable('cards');
    const orphans: RemoteProgress[] = [];
    await this.pullTable('card_progress', orphans);
    if (orphans.length === 0) return;
    // The FK means each card committed no later than its progress, so it is on the server by now.
    await this.pullTable('cards');
    const left: RemoteProgress[] = [];
    this.changed += await this.options.repo.applyRemote<Card, RemoteProgress>('cards', orphans, (r) => r.card_id, (row, local) => {
      const card = cardFromProgress(row, local);
      if (!card) left.push(row);
      return card;
    });
    if (left.length) console.info(`Capi's Deck: sync skipped ${left.length} schedule(s) for cards that aren't on this device.`);
  }

  private async pullTable(table: SyncTable, orphans: RemoteProgress[] = []) {
    const saved = (await readCursors(this.db))[table];
    // Overlap once per table per run: a transaction that commits late lands behind the cursor.
    let from: { since: string | null; after: Cursor | null } = {
      since: saved ? new Date(isoToMs(saved.ts) - OVERLAP_MS).toISOString() : null,
      after: null,
    };
    for (;;) {
      const page = await this.options.remote.pull(table, from, PAGE);
      if (page.rows.length) this.changed += await this.applyPage(table, page, orphans);
      if (page.rows.length < PAGE || !page.last) return;
      from = { since: null, after: page.last };
    }
  }

  /** One page in one transaction, together with the cursor (which only moves forward). */
  private applyPage(table: SyncTable, page: PullPage, orphans: RemoteProgress[]): Promise<number> {
    const { db } = this;
    const { repo } = this.options;
    const saveCursor = async () => {
      if (!page.last) return;
      const cursors = await readCursors(db);
      const current = cursors[table];
      if (current && compareCursor(current, page.last) >= 0) return;
      await db.meta.put({ key: 'syncCursors', value: { ...cursors, [table]: page.last } });
    };
    if (table === 'decks') {
      return repo.applyRemote<Deck, RemoteDeck>('decks', page.rows as RemoteDeck[], (r) => r.id, deckFromRemote, saveCursor);
    }
    if (table === 'cards') {
      const today = todayKey();
      return repo.applyRemote<Card, RemoteCard>('cards', page.rows as RemoteCard[], (r) => r.id, (row, local) => cardFromContent(row, local, today), saveCursor);
    }
    const pageOrphans: RemoteProgress[] = [];
    return repo
      .applyRemote<Card, RemoteProgress>(
        'cards',
        page.rows as RemoteProgress[],
        (r) => r.card_id,
        (row, local) => {
          const card = cardFromProgress(row, local);
          if (!card) pageOrphans.push(row);
          return card;
        },
        saveCursor,
      )
      .then((n) => {
        orphans.push(...pageOrphans);
        return n;
      });
  }

  /**
   * Deck deletion wins over a later child edit made elsewhere, as deleteDeck does: live cards in a
   * deleted deck and live sub decks of a deleted parent are deleted here too (and enqueued).
   */
  private async tombstoneOrphanedChildren() {
    const { db } = this;
    const [decks, cards] = await db.transaction('r', [db.decks, db.cards], () => Promise.all([db.decks.toArray(), db.cards.toArray()]));
    const byId = new Map(decks.map((d) => [d.id, d]));
    const dead = new Set(decks.filter((d) => d.deletedAt !== null).map((d) => d.id));
    const subs = decks.filter((d) => d.deletedAt === null && d.parentId !== undefined && byId.get(d.parentId)?.deletedAt != null);
    for (const d of subs) dead.add(d.id);
    const children = cards.filter((c) => c.deletedAt === null && dead.has(c.deckId));
    if (subs.length === 0 && children.length === 0) return;
    const now = this.options.now();
    const changes = emptyChanges();
    changes.decks = subs.map((d) => tombstoneDeck(d, now));
    changes.cards = children.map((c) => tombstoneCard(c, now));
    const result = await this.options.repo.write(changes);
    if (!result.ok) throw new RemoteError('other', `local write failed (${result.reason})`);
    this.again = true;
    this.changed += result.stored ?? changes.decks.length + changes.cards.length;
  }
}
