import type { Cursor, DailyStatRow, PushBatch, PushCounts, RemoteRow, SyncTable } from './types';

export interface PullPage {
  rows: RemoteRow[];
  /** The last row's (server_updated_at, id), or null when the page is empty. */
  last: Cursor | null;
}

/** The server as sync sees it. Implemented by FakeRemote (tests, `VITE_BACKEND=fake`) and SupabaseRemote. Errors are RemoteError. */
export interface RemoteStore {
  /** sync_push. Counts are rows actually written; a stale row counts 0 but is acknowledged. */
  push(batch: PushBatch): Promise<PushCounts>;
  /** Rows with (server_updated_at, id) > after, or server_updated_at >= since when after is null; ordered by both. */
  pull(table: SyncTable, from: { since: string | null; after: Cursor | null }, limit: number): Promise<PullPage>;
  pushDailyStats(deviceId: string, rows: DailyStatRow[]): Promise<number>;
  claimGuestHistory(deviceId: string, rows: DailyStatRow[]): Promise<number>;
  /** Whether a session still exists: a 42501 from sync_push with a session is a row error (foreign ids), not a sign-out. */
  hasSession(): Promise<boolean>;
}
