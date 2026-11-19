import { useSyncExternalStore } from 'react';
import { BACKEND, getSupabase } from '../backend';
import type { HeldReason } from '../repo/db';
import type { IdbRepository } from '../repo/idbRepository';
import { announceExternalChange, getRepository, onSaved } from '../store';
import { OFF_STATUS, SyncEngine, type SyncEnv, type SyncStatus } from './engine';
import { FakeServer } from './fakeRemote';
import type { RemoteStore } from './remote';
import { SupabaseRemote } from './supabaseRemote';

export type { SyncStatus } from './engine';
export type { HeldReason } from '../repo/db';
export { FakeServer } from './fakeRemote';

export interface SyncAccount {
  userId: string;
}

const LOCK = 'margin:sync';
const CHANNEL = 'margin:sync';

function browserEnv(): SyncEnv {
  const locks = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
  return {
    now: () => Date.now(),
    random: () => Math.random(),
    isOnline: () => typeof navigator === 'undefined' || navigator.onLine !== false,
    isVisible: () => typeof document === 'undefined' || document.visibilityState === 'visible',
    // Without navigator.locks two tabs may sync at once; everything is idempotent.
    withLock: async (run) => {
      if (!locks) {
        await run();
        return true;
      }
      return locks.request(LOCK, { ifAvailable: true }, async (lock) => {
        if (!lock) return false;
        await run();
        return true;
      });
    },
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    events: typeof window !== 'undefined' ? window : null,
    visibilityEvents: typeof document !== 'undefined' ? document : null,
    announce: announceExternalChange,
    onSaved,
  };
}

let envOverrides: Partial<SyncEnv> = {};
let fakeServer: FakeServer | null = null;
let forceFake = false;
let engine: SyncEngine | null = null;
let account: SyncAccount | null = null;
let starting: Promise<void> = Promise.resolve();
let generation = 0;

let status: SyncStatus = OFF_STATUS;
const listeners = new Set<() => void>();
let channel: BroadcastChannel | null = null;

function setStatus(next: SyncStatus, broadcast = true) {
  status = next;
  for (const listener of listeners) listener();
  if (broadcast) channel?.postMessage({ type: 'status', status: next });
}

/** Tabs that don't hold the sync lock show the status of the one that does. */
function listen() {
  if (channel || typeof BroadcastChannel === 'undefined') return;
  channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (event: MessageEvent<{ type?: string; status?: SyncStatus }>) => {
    if (event.data?.type !== 'status' || !event.data.status || !engine || status.state === 'syncing') return;
    setStatus({ ...event.data.status, pending: status.pending, held: status.held }, false);
  };
}

/** Use this fake server for every account (step 6's DEV fake mode, and tests). Also selects the fake backend. */
export function configureFakeRemote(server: FakeServer) {
  fakeServer = server;
  forceFake = true;
}

/** Replace parts of the browser environment (tests). Applies to the next engine. */
export function configureSyncEnv(env: Partial<SyncEnv>) {
  envOverrides = { ...envOverrides, ...env };
}

async function createRemote(userId: string): Promise<RemoteStore | null> {
  if (forceFake || BACKEND === 'fake') {
    fakeServer ??= new FakeServer();
    return fakeServer.as(userId);
  }
  const client = await getSupabase();
  return client ? new SupabaseRemote(client) : null;
}

/**
 * Step 6 calls this on every auth change. A user starts (or resumes) background sync; null stops
 * it, keeping local data and the outbox. Without a call, nothing here runs.
 */
export function setSyncAccount(next: SyncAccount | null): void {
  if (next && engine && account?.userId === next.userId) {
    // Same person, refreshed session: clears an auth error and syncs now.
    engine.syncNow();
    return;
  }
  const mine = ++generation;
  account = next;
  engine?.stop();
  engine = null;
  if (!next) {
    setStatus({ ...OFF_STATUS, lastSyncedAt: status.lastSyncedAt });
    return;
  }
  listen();
  starting = (async () => {
    const repo = getRepository();
    // Sync needs IndexedDB; the localStorage fallback stays local only.
    if (!repo || repo.kind !== 'idb') return setStatus(OFF_STATUS);
    const remote = await createRemote(next.userId);
    if (mine !== generation) return;
    if (!remote) return setStatus(OFF_STATUS);
    engine = new SyncEngine({
      ...browserEnv(),
      ...envOverrides,
      repo: repo as IdbRepository,
      remote,
      userId: next.userId,
      onStatus: (s) => {
        if (mine === generation) setStatus(s);
      },
    });
    engine.start();
  })().catch((error) => {
    console.error("Capi's Deck: sync couldn't start.", error);
    setStatus({ ...OFF_STATUS, state: 'error', error: 'other' });
  });
}

/** The "Sync now" button. */
export function syncNow(): void {
  engine?.syncNow();
}

/** Resolves once the engine has started and no run is in progress (tests). */
export async function whenSyncIdle(): Promise<void> {
  await starting;
  await engine?.whenIdle();
}

export const getSyncStatus = (): SyncStatus => status;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(subscribe, getSyncStatus);
}

export interface HeldItem {
  table: 'decks' | 'cards' | 'card_progress' | 'daily_stats';
  recordId: string;
  reason: HeldReason;
  /** Deck name, or the first 40 characters of the card front (the day for daily totals). */
  label: string;
}

/** Records that can't sync until they change (too large, invalid, missing parent, foreign id, account limit). */
export async function getHeldItems(limit = 50): Promise<HeldItem[]> {
  const repo = getRepository();
  if (!repo || repo.kind !== 'idb') return [];
  const { db } = repo as IdbRepository;
  const held = (await db.outbox.toArray()).filter((e) => e.held).slice(0, limit);
  const decks = await db.decks.bulkGet(held.filter((e) => e.table === 'decks').map((e) => e.recordId));
  const cards = await db.cards.bulkGet(held.filter((e) => e.table === 'cards' || e.table === 'card_progress').map((e) => e.recordId));
  const names = new Map(decks.filter((d) => d).map((d) => [d!.id, d!.name]));
  const fronts = new Map(cards.filter((c) => c).map((c) => [c!.id, c!.front.slice(0, 40)]));
  return held.map((e) => ({
    table: e.table,
    recordId: e.recordId,
    reason: e.held!,
    label: (e.table === 'decks' ? names.get(e.recordId) : e.table === 'daily_stats' ? e.recordId : fronts.get(e.recordId)) ?? '',
  }));
}
