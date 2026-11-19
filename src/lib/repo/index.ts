import { loadData, type LoadResult } from '../storage';
import type { LoadNotice } from '../store';
import type { AppData } from '../types';
import { MarginDb } from './db';
import { IdbRepository } from './idbRepository';
import { LocalStorageRepository } from './localStorageRepository';
import { migrateFromLegacy } from './migrate';
import { normalize } from './normalize';
import type { DataRepository } from './types';

export type { DataRepository } from './types';

/**
 * Which store holds the decks. `{"backend":"idb",...}`: IndexedDB, and `margin:data:v1` is a frozen
 * copy from the migration. `{"backend":"legacy"}`: rollback pin, back to `margin:data:v1`.
 * Missing: not migrated yet.
 */
export const STORAGE_FLAG_KEY = 'margin:storage';

type StorageFlag = { backend: 'idb'; schema: number; migratedAt: number } | { backend: 'legacy' };

function readFlag(): StorageFlag | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE_FLAG_KEY) ?? 'null');
    const backend = (value as { backend?: unknown } | null)?.backend;
    return backend === 'idb' || backend === 'legacy' ? (value as StorageFlag) : null;
  } catch {
    return null;
  }
}

function writeFlag(flag: StorageFlag | null) {
  try {
    if (flag) localStorage.setItem(STORAGE_FLAG_KEY, JSON.stringify(flag));
    else localStorage.removeItem(STORAGE_FLAG_KEY);
  } catch {
    // Without the flag the next visit migrates again, which is a harmless union.
  }
}

/**
 * Rollback: 'legacy' makes the next visit read `margin:data:v1` again (edits made since the
 * migration stay in IndexedDB and aren't shown). null undoes it: the next visit migrates again
 * and the newer copy of each record wins. DevTools: localStorage.setItem('margin:storage','{"backend":"legacy"}')
 */
export function setStorageBackend(backend: 'legacy' | null) {
  writeFlag(backend ? { backend } : null);
}

export interface OpenedRepository {
  repo: DataRepository;
  data: AppData;
  loadNotice: LoadNotice;
}

function localStorageBoot(loaded: LoadResult = loadData(), frozen = false): OpenedRepository {
  const loadNotice: LoadNotice =
    loaded.status === 'recovered'
      ? { kind: 'recovered', backupKey: loaded.backupKey }
      : loaded.status === 'unavailable' || frozen
        ? { kind: 'unavailable' }
        : null;
  return { repo: new LocalStorageRepository(frozen), data: normalize(loaded.data), loadNotice };
}

async function idbBoot(repo: IdbRepository, loadNotice: LoadNotice = null): Promise<OpenedRepository> {
  return { repo, data: await repo.loadLive(), loadNotice };
}

/** Boot order from plan section 3: pick the backend, migrating `margin:data:v1` on the first visit. */
export async function openRepository(): Promise<OpenedRepository> {
  const flag = readFlag();
  if (flag?.backend === 'legacy') return localStorageBoot();

  let repo: IdbRepository;
  try {
    const db = new MarginDb();
    await db.open();
    repo = new IdbRepository(db);
    if (flag?.backend === 'idb') return await idbBoot(repo);
  } catch (error) {
    console.error("Capi's Deck: IndexedDB could not be opened, so this visit uses localStorage.", error);
    // Once migrated, the old key is never written again: show it, but don't save into it.
    return localStorageBoot(loadData(), flag?.backend === 'idb');
  }

  const loaded = loadData();
  const fallback = async (): Promise<OpenedRepository> =>
    // Another tab may have finished the same migration meanwhile.
    readFlag()?.backend === 'idb' ? idbBoot(repo) : localStorageBoot(loaded);
  try {
    const result = await migrateFromLegacy(repo.db, loaded);
    if (!result.ok) {
      console.error(`Capi's Deck: moving your decks to IndexedDB didn't verify (${result.problems.join('; ')}). Using localStorage for this visit.`);
      return await fallback();
    }
    // Unreadable localStorage may still hold decks, so only a migration that read it may set the flag.
    if (loaded.status !== 'unavailable') writeFlag({ backend: 'idb', schema: 1, migratedAt: Date.now() });
    return await idbBoot(repo, result.loadNotice);
  } catch (error) {
    console.error("Capi's Deck: moving your decks to IndexedDB failed. Using localStorage for this visit.", error);
    return await fallback().catch(() => localStorageBoot(loaded));
  }
}
