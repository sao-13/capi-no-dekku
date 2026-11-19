import { IDBFactory } from 'fake-indexeddb';
import { vi } from 'vitest';
import type { MarginDb } from '../lib/repo/db';
import type { IdbRepository } from '../lib/repo/idbRepository';
import type { FakeServer } from '../lib/sync/fakeRemote';
import { MemoryStorage } from './setup';

/** BroadcastChannel whose registry belongs to one device, so two "browsers" never hear each other. */
function channelClass() {
  const registry = new Set<{ name: string; onmessage: ((event: MessageEvent) => void) | null }>();
  return class DeviceBroadcastChannel {
    onmessage: ((event: MessageEvent) => void) | null = null;
    constructor(readonly name: string) {
      registry.add(this);
    }
    postMessage(data: unknown) {
      for (const other of registry) {
        if (other !== this && other.name === this.name) {
          const copy = structuredClone(data);
          setTimeout(() => other.onmessage?.({ data: copy } as MessageEvent), 0);
        }
      }
    }
    close() {
      registry.delete(this);
    }
  };
}

export interface Timer {
  fn: () => void;
  ms: number;
  cleared: boolean;
}

export type Device = Awaited<ReturnType<typeof makeDevice>>;

/**
 * A separate browser: its own IndexedDB, localStorage and BroadcastChannel registry, and a fresh
 * copy of the store and sync modules, hydrated. Sync uses an injected environment: online flag,
 * an EventTarget for online/offline, recorded timers that only fire when a test fires them, no lock.
 */
export async function makeDevice(server: FakeServer, options: { random?: () => number } = {}) {
  const globals = {
    indexedDB: new IDBFactory(),
    localStorage: new MemoryStorage(),
    BroadcastChannel: channelClass(),
  };
  const activate = () => {
    for (const [key, value] of Object.entries(globals)) {
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    }
  };
  activate();
  vi.resetModules();
  const store = await import('../lib/store');
  const sync = await import('../lib/sync');
  await store.hydrate();

  const events = new EventTarget();
  const timers: Timer[] = [];
  const device = {
    store,
    sync,
    db: (store.getRepository() as IdbRepository).db as MarginDb,
    online: true,
    events,
    timers,
    activate,
    goOffline() {
      device.online = false;
      events.dispatchEvent(new Event('offline'));
    },
    goOnline() {
      device.online = true;
      events.dispatchEvent(new Event('online'));
    },
    /** Saves pending writes, then waits for the running sync (if any). */
    async settle() {
      await store.whenSaved();
      await sync.whenSyncIdle();
    },
    /** Sign in (first call) or run a sync now, and wait for it. */
    async syncNow(userId: string) {
      await store.whenSaved();
      if (sync.getSyncStatus().state === 'off') sync.setSyncAccount({ userId });
      else sync.syncNow();
      await sync.whenSyncIdle();
    },
    /** Timers the engine set and hasn't cleared, with the given delay. */
    pendingTimers(ms?: number) {
      return timers.filter((t) => !t.cleared && (ms === undefined || t.ms === ms));
    },
  };
  sync.configureFakeRemote(server);
  sync.configureSyncEnv({
    isOnline: () => device.online,
    isVisible: () => true,
    events,
    visibilityEvents: null,
    withLock: async (run) => {
      await run();
      return true;
    },
    random: options.random ?? (() => 0.5),
    setTimer: (fn, ms) => {
      const timer: Timer = { fn, ms, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (handle) => {
      if (handle) (handle as Timer).cleared = true;
    },
  });
  return device;
}

/** Fire one recorded timer, as if its delay passed. */
export function fire(timer: Timer) {
  timer.cleared = true;
  timer.fn();
}
