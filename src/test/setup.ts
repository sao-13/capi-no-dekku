import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, vi } from 'vitest';

/** In-memory Web Storage (Node has no usable localStorage). */
export class MemoryStorage implements Storage {
  private items = new Map<string, string>();
  get length() {
    return this.items.size;
  }
  clear() {
    this.items.clear();
  }
  getItem(key: string) {
    return this.items.get(key) ?? null;
  }
  key(index: number) {
    return [...this.items.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.items.delete(key);
  }
  setItem(key: string, value: string) {
    this.items.set(key, String(value));
  }
}

/**
 * Same-process BroadcastChannel whose registry is cleared per test, so store instances from an
 * earlier test can't hear (and reload against) a later test's database.
 */
let channels = new Set<FakeBroadcastChannel>();
class FakeBroadcastChannel {
  onmessage: ((event: MessageEvent) => void) | null = null;
  private registry = channels;
  constructor(readonly name: string) {
    this.registry.add(this);
  }
  postMessage(data: unknown) {
    for (const other of this.registry) {
      if (other !== this && other.name === this.name) {
        const copy = structuredClone(data);
        setTimeout(() => other.onmessage?.({ data: copy } as MessageEvent), 0);
      }
    }
  }
  close() {
    this.registry.delete(this);
  }
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'localStorage', { value: new MemoryStorage(), configurable: true, writable: true });
  Object.defineProperty(globalThis, 'indexedDB', { value: new IDBFactory(), configurable: true, writable: true });
  Object.defineProperty(globalThis, 'IDBKeyRange', { value: IDBKeyRange, configurable: true, writable: true });
  channels = new Set();
  Object.defineProperty(globalThis, 'BroadcastChannel', { value: FakeBroadcastChannel, configurable: true, writable: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});
