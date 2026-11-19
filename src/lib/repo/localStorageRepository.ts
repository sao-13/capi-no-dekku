import { loadData, saveData } from '../storage';
import type { AppData } from '../types';
import { normalize } from './normalize';
import type { ChangeSet, DataRepository, WriteResult } from './types';

/**
 * `margin:data:v1`, read and written whole as before step 1. Used when the learner pinned the
 * legacy backend, when IndexedDB can't be opened, and when a migration didn't verify.
 * `frozen`: the data was migrated (the idb flag is set), so the old key is read but never written.
 */
export class LocalStorageRepository implements DataRepository {
  readonly kind = 'localStorage';

  constructor(readonly frozen = false) {}

  async loadLive(): Promise<AppData> {
    const loaded = loadData();
    // Only reached on reloads; a key that turned unreadable keeps what is on screen.
    if (loaded.status !== 'ok') throw new Error(`stored data is ${loaded.status}`);
    return normalize(loaded.data);
  }

  async write(_changes: ChangeSet, live: AppData): Promise<WriteResult> {
    if (this.frozen) return { ok: false, reason: 'unavailable' };
    return saveData(live);
  }
}
