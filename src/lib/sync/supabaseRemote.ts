import type { SupabaseClient } from '@supabase/supabase-js';
import type { PullPage, RemoteStore } from './remote';
import { RemoteError, type Cursor, type DailyStatRow, type PushBatch, type PushCounts, type RemoteRow, type SyncTable } from './types';

/** Named columns: column grants make `select *` fail. */
export const PULL_COLUMNS: Record<SyncTable, string> = {
  decks: 'id, parent_id, name, description, plan, created_at, updated_at, deleted_at, server_updated_at',
  cards: 'id, deck_id, type, front, back, occlusion, wrong, created_at, updated_at, deleted_at, server_updated_at',
  card_progress: 'card_id, srs, variant_srs, updated_at, deleted_at, server_updated_at',
};

export const idColumn = (table: SyncTable) => (table === 'card_progress' ? 'card_id' : 'id');

/** PostgREST `or` filter for rows after the cursor. The timestamp is double-quoted: it contains `.`, `:` and `+`. */
export function keysetFilter(after: Cursor, idCol: string): string {
  return `server_updated_at.gt."${after.ts}",and(server_updated_at.eq."${after.ts}",${idCol}.gt.${after.id})`;
}

const SQLSTATE: Record<string, RemoteError['kind']> = {
  '42501': 'auth',
  '22023': 'invalid',
  '23514': 'invalid',
  '23502': 'invalid',
  '22P02': 'invalid',
  '23503': 'fk',
  '54000': 'limit',
  '23505': 'claimed',
  '57014': 'network',
  PGRST301: 'auth',
  PGRST303: 'auth',
};

/** Every Supabase failure becomes a RemoteError (thrown fetches and timeouts count as network). */
export function toRemoteError(error: unknown, status?: number): RemoteError {
  const e = (error ?? {}) as { code?: unknown; message?: unknown; name?: unknown };
  const code = typeof e.code === 'string' && e.code ? e.code : undefined;
  const message = typeof e.message === 'string' ? e.message : 'request failed';
  const known = code ? SQLSTATE[code] : undefined;
  if (known) return new RemoteError(known, message, code);
  if (status === 401) return new RemoteError('auth', message, code);
  if (status === undefined || status === 0 || status === 408 || status === 429 || status >= 500) {
    return new RemoteError('network', message, code);
  }
  if (e.name === 'AbortError' || e.name === 'TypeError') return new RemoteError('network', message, code);
  return new RemoteError('other', message, code);
}

interface Result<T> {
  data: T | null;
  error: unknown;
  status?: number;
}

async function call<T>(run: () => PromiseLike<Result<T>>): Promise<T> {
  let result: Result<T>;
  try {
    result = await run();
  } catch (error) {
    throw toRemoteError(error);
  }
  if (result.error) throw toRemoteError(result.error, result.status);
  return result.data as T;
}

export class SupabaseRemote implements RemoteStore {
  constructor(private readonly client: SupabaseClient) {}

  push(batch: PushBatch): Promise<PushCounts> {
    return call<PushCounts>(() => this.client.rpc('sync_push', { p_decks: batch.decks, p_cards: batch.cards, p_progress: batch.progress }));
  }

  async pull(table: SyncTable, from: { since: string | null; after: Cursor | null }, limit: number): Promise<PullPage> {
    const idCol = idColumn(table);
    const rows = await call<RemoteRow[]>(() => {
      let query = this.client.from(table).select(PULL_COLUMNS[table]).order('server_updated_at').order(idCol).limit(limit);
      if (from.after) query = query.or(keysetFilter(from.after, idCol));
      else if (from.since) query = query.gte('server_updated_at', from.since);
      return query as unknown as PromiseLike<Result<RemoteRow[]>>;
    });
    const list = rows ?? [];
    const lastRow = list[list.length - 1] as unknown as Record<string, string> | undefined;
    return { rows: list, last: lastRow ? { ts: lastRow.server_updated_at, id: lastRow[idCol] } : null };
  }

  pushDailyStats(deviceId: string, rows: DailyStatRow[]): Promise<number> {
    return call<number>(() => this.client.rpc('push_daily_stats', { p_device_id: deviceId, p_rows: rows }));
  }

  claimGuestHistory(deviceId: string, rows: DailyStatRow[]): Promise<number> {
    return call<number>(() => this.client.rpc('claim_guest_history', { p_device_id: deviceId, p_rows: rows }));
  }

  async hasSession(): Promise<boolean> {
    try {
      const { data } = await this.client.auth.getSession();
      return data.session !== null;
    } catch {
      return false;
    }
  }
}
