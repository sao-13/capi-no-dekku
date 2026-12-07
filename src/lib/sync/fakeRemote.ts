import { isoToMicro } from './mapping';
import type { PullPage, RemoteStore } from './remote';
import {
  RemoteError,
  type Cursor,
  type DailyStatRow,
  type PushBatch,
  type PushCounts,
  type RemoteCard,
  type RemoteDeck,
  type RemoteErrorKind,
  type RemoteProgress,
  type RemoteRow,
  type SyncTable,
} from './types';

/**
 * An in-memory server that mirrors the SQL in supabase/migrations (sync_push, the touch trigger,
 * caps, push_daily_stats, claim_guest_history, private.user_stats). Tests and `VITE_BACKEND=fake`.
 */

export type FakeOp = 'push' | 'pull' | 'pushDailyStats' | 'claimGuestHistory';

const MICRO_PER_MS = 1000;
const FIVE_MIN = 5 * 60 * 1000 * MICRO_PER_MS;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CARD_TYPES = ['basic', 'reversed', 'cloze', 'occlusion', 'mcq', 'typein'];

/** `2026-11-19T10:00:00.123456+00:00`, as PostgREST renders timestamptz. */
export function microToIso(micro: number): string {
  const iso = new Date(Math.floor(micro / MICRO_PER_MS)).toISOString();
  const fraction = String(((micro % 1_000_000) + 1_000_000) % 1_000_000).padStart(6, '0');
  return `${iso.slice(0, 19)}.${fraction}+00:00`;
}

const utcDay = (micro: number) => new Date(Math.floor(micro / MICRO_PER_MS)).toISOString().slice(0, 10);
const addUtcDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const chars = (s: string) => [...s].length;
const isObject = (v: unknown) => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Controllable server clock in microseconds. Every call takes its transaction start time and moves the clock on by `step`. */
export class FakeClock {
  micro: number;
  constructor(
    startMs = Date.now(),
    readonly stepMicro = MICRO_PER_MS,
  ) {
    this.micro = Math.floor(startMs) * MICRO_PER_MS;
  }
  now(): number {
    return Math.floor(this.micro / MICRO_PER_MS);
  }
  advance(ms: number) {
    this.micro += Math.round(ms * MICRO_PER_MS);
  }
  /** Transaction start time. */
  start(): number {
    const at = this.micro;
    this.micro += this.stepMicro;
    return at;
  }
}

interface Stored<T> {
  userId: string;
  row: T;
  updatedMicro: number;
  sut: number;
  visibleAt: number;
}

interface DailyRow extends DailyStatRow {
  userId: string;
  deviceId: string;
}

interface State {
  decks: Map<string, Stored<RemoteDeck>>;
  cards: Map<string, Stored<RemoteCard>>;
  progress: Map<string, Stored<RemoteProgress>>;
  daily: Map<string, DailyRow>;
  claims: Map<string, { userId: string; deviceId: string; days: number }>;
}

const emptyState = (): State => ({ decks: new Map(), cards: new Map(), progress: new Map(), daily: new Map(), claims: new Map() });
const cloneState = (s: State): State => ({
  decks: new Map(s.decks),
  cards: new Map(s.cards),
  progress: new Map(s.progress),
  daily: new Map(s.daily),
  claims: new Map(s.claims),
});

export interface FakeServerOptions {
  /** Start of the server clock (ms); default Date.now(). */
  startMs?: number;
  /** How a sync_push row whose id belongs to another account behaves: skipped (default) or 42501 from RLS. */
  foreignIds?: 'skip' | 'error';
  /** localStorage key to keep the server between reloads (step 6's DEV fake mode). */
  persistKey?: string;
}

export interface UserStats {
  current_streak: number;
  longest_streak: number;
  total_exp: number;
  level: number;
  accuracy_30d: number | null;
  cards_7d: number;
}

const invalid = (message: string) => new RemoteError('invalid', message, '22023');
const check = (message: string) => new RemoteError('invalid', message, '23514');
const limit = (message: string) => new RemoteError('limit', message, '54000');
const fk = (message: string) => new RemoteError('fk', message, '23503');

export class FakeServer {
  readonly clock: FakeClock;
  private state: State = emptyState();
  private failures: Partial<Record<FakeOp, RemoteErrorKind[]>> = {};
  private lostAcks: Partial<Record<FakeOp, number>> = {};
  private commitDelays: Partial<Record<FakeOp, number[]>> = {};
  private latencyMs = 0;
  private signedOut = new Set<string>();
  /** Calls made per operation (failed ones included). */
  readonly calls: Record<FakeOp, number> = { push: 0, pull: 0, pushDailyStats: 0, claimGuestHistory: 0 };

  constructor(private readonly options: FakeServerOptions = {}) {
    this.clock = new FakeClock(options.startMs);
    this.load();
  }

  as(userId: string): RemoteStore {
    return new FakeRemote(this, userId);
  }

  /* Failure injection */

  failNext(op: FakeOp, kind: RemoteErrorKind, times = 1) {
    (this.failures[op] ??= []).push(...Array<RemoteErrorKind>(times).fill(kind));
  }
  latency(ms: number) {
    this.latencyMs = ms;
  }
  /** The server commits, then the call throws `network`. */
  loseAck(op: FakeOp, times = 1) {
    this.lostAcks[op] = (this.lostAcks[op] ?? 0) + times;
  }
  /** The next call's rows get server_updated_at = call start but become visible to pulls only `ms` later. */
  delayCommit(op: FakeOp, ms: number) {
    (this.commitDelays[op] ??= []).push(ms);
  }
  signOut(userId: string) {
    this.signedOut.add(userId);
  }
  signIn(userId: string) {
    this.signedOut.delete(userId);
  }
  hasSession(userId: string) {
    return !this.signedOut.has(userId);
  }

  /** Runs one operation like a request: latency, injected failures, a transaction, a lost ack. */
  async run<T>(op: FakeOp, userId: string, body: (state: State, start: number, visibleAt: number) => T): Promise<T> {
    this.calls[op]++;
    if (this.latencyMs > 0) await new Promise((resolve) => setTimeout(resolve, this.latencyMs));
    const failure = this.failures[op]?.shift();
    if (failure) throw new RemoteError(failure, `injected ${failure}`);
    if (this.signedOut.has(userId)) throw new RemoteError('auth', 'not signed in', '42501');
    const start = this.clock.start();
    const delay = this.commitDelays[op]?.shift() ?? 0;
    const draft = cloneState(this.state);
    const result = body(draft, start, start + delay * MICRO_PER_MS);
    if (op !== 'pull') {
      this.state = draft;
      this.save();
    }
    if (this.lostAcks[op]) {
      this.lostAcks[op]!--;
      throw new RemoteError('network', 'connection lost after commit');
    }
    return structuredClone(result);
  }

  /* sync_push */

  syncPush(state: State, userId: string, batch: PushBatch, start: number, visibleAt: number): PushCounts {
    const decks = batch.decks ?? [];
    const cards = batch.cards ?? [];
    const progress = batch.progress ?? [];
    if (!Array.isArray(decks) || !Array.isArray(cards) || !Array.isArray(progress)) throw invalid('arrays expected');
    if (decks.length > 500 || cards.length > 500 || progress.length > 500) throw limit('at most 500 rows per array');
    decks.forEach(validateDeck);
    cards.forEach(validateCard);
    progress.forEach(validateProgress);

    const write = <T extends RemoteRow>(
      table: Map<string, Stored<T>>,
      rows: T[],
      idOf: (row: T) => string,
      parentOk: (row: T) => boolean,
      cap?: number,
    ): number => {
      let written = 0;
      let inserted = 0;
      const touched: T[] = [];
      for (const raw of newestPerId(rows, idOf)) {
        const updatedMicro = Math.min(isoToMicro(raw.updated_at), start + FIVE_MIN);
        const id = idOf(raw);
        const existing = table.get(id);
        const row = { ...raw, updated_at: microToIso(updatedMicro) } as T;
        delete (row as { server_updated_at?: string }).server_updated_at;
        if (existing) {
          if (existing.userId !== userId) {
            if (this.options.foreignIds === 'error') throw new RemoteError('auth', 'row-level security', '42501');
            continue;
          }
          if (!(existing.updatedMicro < updatedMicro)) continue;
          const kept = 'created_at' in existing.row ? { created_at: (existing.row as { created_at: string }).created_at } : {};
          table.set(id, { userId, row: { ...row, ...kept }, updatedMicro, sut: start, visibleAt });
        } else {
          table.set(id, { userId, row, updatedMicro, sut: start, visibleAt });
          inserted++;
        }
        touched.push(row);
        written++;
      }
      for (const row of touched) if (!parentOk(row)) throw fk('foreign key violation');
      if (cap !== undefined && inserted > 0 && [...table.values()].filter((r) => r.userId === userId).length > cap) {
        throw limit('cap reached');
      }
      return written;
    };

    const ownDeck = (id: string | null) => id === null || state.decks.get(id)?.userId === userId;
    let deckCount = 0;
    for (const sub of [false, true]) {
      // As sync_push: a row without a plan keeps the one stored (coalesce).
      const phase = decks
        .filter((d) => (d.parent_id != null) === sub)
        .map((d) => ({ ...d, description: d.description ?? '', plan: d.plan ?? (state.decks.get(d.id)?.userId === userId ? state.decks.get(d.id)?.row.plan : null) ?? null }));
      deckCount += write(state.decks, phase, (d) => d.id, (d) => ownDeck(d.parent_id ?? null), 2000);
    }
    const cardRows = cards.map((c) => ({ ...c, type: c.type ?? 'basic' }));
    const cardCount = write(state.cards, cardRows, (c) => c.id, (c) => ownDeck(c.deck_id), 20000);
    const progressRows = progress.map((p) => ({ ...p, variant_srs: p.variant_srs ?? {} }));
    const progressCount = write(state.progress, progressRows, (p) => p.card_id, (p) => state.cards.get(p.card_id)?.userId === userId);
    return { decks: deckCount, cards: cardCount, progress: progressCount };
  }

  pullRows(state: State, userId: string, table: SyncTable, from: { since: string | null; after: Cursor | null }, max: number, now: number): PullPage {
    const source: Map<string, Stored<RemoteRow>> =
      table === 'decks' ? state.decks : table === 'cards' ? state.cards : (state.progress as Map<string, Stored<RemoteRow>>);
    const idOf = (r: RemoteRow) => ('card_id' in r ? r.card_id : r.id);
    const after = from.after ? { micro: isoToMicro(from.after.ts), id: from.after.id } : null;
    const since = from.since === null ? null : isoToMicro(from.since);
    const rows = [...source.values()]
      .filter((r) => r.userId === userId && r.visibleAt <= now)
      .filter((r) => {
        if (after) return r.sut > after.micro || (r.sut === after.micro && idOf(r.row) > after.id);
        return since === null || r.sut >= since;
      })
      .sort((a, b) => a.sut - b.sut || (idOf(a.row) < idOf(b.row) ? -1 : 1))
      .slice(0, max)
      .map((r) => ({ ...r.row, server_updated_at: microToIso(r.sut) }));
    const last = rows[rows.length - 1];
    return { rows, last: last ? { ts: last.server_updated_at, id: idOf(last) } : null };
  }

  /* Daily totals */

  pushDaily(state: State, userId: string, deviceId: string, rows: DailyStatRow[], start: number): number {
    if (!deviceId) throw invalid('p_device_id is required');
    if (!Array.isArray(rows)) throw invalid('p_rows must be a JSON array');
    if (rows.length > 10) throw limit('at most 10 rows per call');
    const today = utcDay(start);
    if (rows.some((r) => !validDay(r.day) || r.day < addUtcDays(today, -7) || r.day > addUtcDays(today, 1))) throw invalid('day outside the allowed window');
    if (rows.some((r) => !validNumbers(r))) throw invalid('daily numbers out of range');
    const grouped = groupByDay(rows);
    for (const row of grouped) {
      const key = `${userId}|${row.day}|${deviceId}`;
      const old = state.daily.get(key);
      state.daily.set(key, {
        userId,
        deviceId,
        day: row.day,
        cards_reviewed: Math.max(old?.cards_reviewed ?? 0, row.cards_reviewed),
        correct: Math.max(old?.correct ?? 0, row.correct),
        quizzes: Math.max(old?.quizzes ?? 0, row.quizzes),
      });
    }
    for (const row of grouped) {
      const all = [...state.daily.values()].filter((d) => d.userId === userId && d.day === row.day);
      const cards = all.reduce((n, d) => n + d.cards_reviewed, 0);
      const quizzes = all.reduce((n, d) => n + d.quizzes, 0);
      if (cards > 5000 || quizzes > 500) throw invalid('daily totals across devices out of range');
    }
    return grouped.length;
  }

  claim(state: State, userId: string, deviceId: string, rows: DailyStatRow[], start: number): number {
    if (!deviceId) throw invalid('p_device_id is required');
    if (!Array.isArray(rows)) throw invalid('p_rows must be a JSON array');
    if (rows.length > 3650) throw limit('at most 3650 rows');
    if (state.claims.has(`${userId}|${deviceId}`)) throw new RemoteError('claimed', 'already claimed', '23505');
    if ([...state.claims.values()].filter((c) => c.userId === userId).length >= 5) throw limit('at most 5 devices');
    const today = utcDay(start);
    if (rows.some((r) => !validDay(r.day) || r.day < '2020-01-01' || r.day > addUtcDays(today, 1))) throw invalid('day outside the allowed range');
    if (rows.some((r) => !validNumbers(r))) throw invalid('daily numbers out of range');
    let inserted = 0;
    for (const row of groupByDay(rows)) {
      const key = `${userId}|${row.day}|${deviceId}`;
      if (state.daily.has(key)) continue;
      state.daily.set(key, { userId, deviceId, ...row });
      inserted++;
    }
    state.claims.set(`${userId}|${deviceId}`, { userId, deviceId, days: inserted });
    return inserted;
  }

  /* Inspection for tests */

  rows(table: 'decks'): (RemoteDeck & { user_id: string; server_updated_at: string })[];
  rows(table: 'cards'): (RemoteCard & { user_id: string; server_updated_at: string })[];
  rows(table: 'card_progress'): (RemoteProgress & { user_id: string; server_updated_at: string })[];
  rows(table: SyncTable): (RemoteRow & { user_id: string; server_updated_at: string })[] {
    const source: Map<string, Stored<RemoteRow>> =
      table === 'decks' ? this.state.decks : table === 'cards' ? this.state.cards : (this.state.progress as Map<string, Stored<RemoteRow>>);
    return structuredClone([...source.values()].map((r) => ({ ...r.row, user_id: r.userId, server_updated_at: microToIso(r.sut) })));
  }

  dailyStats(userId?: string): (DailyStatRow & { user_id: string; device_id: string })[] {
    return [...this.state.daily.values()]
      .filter((d) => !userId || d.userId === userId)
      .map((d) => ({ user_id: d.userId, device_id: d.deviceId, day: d.day, cards_reviewed: d.cards_reviewed, correct: d.correct, quizzes: d.quizzes }))
      .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.device_id < b.device_id ? -1 : 1));
  }

  claims(userId?: string) {
    return [...this.state.claims.values()].filter((c) => !userId || c.userId === userId);
  }

  /** private.user_stats: days summed across devices (UTC), EXP with one day bonus per active day, streaks. */
  userStats(userId: string): UserStats {
    const today = utcDay(this.clock.micro);
    const byDay = new Map<string, { cr: number; c: number; q: number }>();
    for (const d of this.state.daily.values()) {
      if (d.userId !== userId) continue;
      const day = byDay.get(d.day) ?? { cr: 0, c: 0, q: 0 };
      day.cr += d.cards_reviewed;
      day.c += d.correct;
      day.q += d.quizzes;
      byDay.set(d.day, day);
    }
    const active = [...byDay.entries()].filter(([, v]) => v.cr > 0).sort(([a], [b]) => (a < b ? -1 : 1));
    const runs: { len: number; last: string }[] = [];
    for (const [day] of active) {
      const run = runs[runs.length - 1];
      if (run && addUtcDays(run.last, 1) === day) {
        run.len++;
        run.last = day;
      } else runs.push({ len: 1, last: day });
    }
    const latest = runs[runs.length - 1];
    const exp = active.reduce((n, [, v]) => n + v.c * 10 + (v.cr - v.c) * 3 + v.q * 20 + 15, 0);
    let level = 1;
    while (50 * (level + 1) * level <= exp) level++;
    const last30 = active.filter(([day]) => day >= addUtcDays(today, -29));
    const reviewed30 = last30.reduce((n, [, v]) => n + v.cr, 0);
    const correct30 = last30.reduce((n, [, v]) => n + v.c, 0);
    return {
      current_streak: !latest || latest.last < addUtcDays(today, -2) ? 0 : latest.len,
      longest_streak: runs.reduce((n, r) => Math.max(n, r.len), 0),
      total_exp: exp,
      level,
      accuracy_30d: reviewed30 > 0 ? Math.round((correct30 / reviewed30) * 1000) / 1000 : null,
      cards_7d: active.filter(([day]) => day >= addUtcDays(today, -6)).reduce((n, [, v]) => n + v.cr, 0),
    };
  }

  /* Persistence (optional) */

  private load() {
    const key = this.options.persistKey;
    if (!key || typeof localStorage === 'undefined') return;
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as Record<keyof State, [string, never][]> | null;
      if (!saved) return;
      this.state = {
        decks: new Map(saved.decks),
        cards: new Map(saved.cards),
        progress: new Map(saved.progress),
        daily: new Map(saved.daily),
        claims: new Map(saved.claims),
      };
    } catch {
      this.state = emptyState();
    }
  }

  private save() {
    const key = this.options.persistKey;
    if (!key || typeof localStorage === 'undefined') return;
    try {
      const s = this.state;
      localStorage.setItem(key, JSON.stringify({ decks: [...s.decks], cards: [...s.cards], progress: [...s.progress], daily: [...s.daily], claims: [...s.claims] }));
    } catch {
      // A full localStorage only loses the fake server's copy.
    }
  }
}

function newestPerId<T extends { updated_at: string }>(rows: T[], idOf: (row: T) => string): T[] {
  const best = new Map<string, T>();
  for (const row of rows) {
    const old = best.get(idOf(row));
    if (!old || isoToMicro(row.updated_at) > isoToMicro(old.updated_at)) best.set(idOf(row), row);
  }
  return [...best.values()];
}

const validTime = (iso: unknown) => typeof iso === 'string' && !Number.isNaN(isoToMicro(iso));
const optionalTime = (iso: unknown) => iso === null || iso === undefined || validTime(iso);

function validateDeck(d: RemoteDeck) {
  if (typeof d.id !== 'string' || !UUID_RE.test(d.id) || (d.parent_id != null && !UUID_RE.test(d.parent_id))) throw invalid('bad uuid');
  if (!validTime(d.created_at) || !validTime(d.updated_at) || !optionalTime(d.deleted_at)) throw invalid('bad timestamp');
  if (typeof d.name !== 'string' || chars(d.name) < 1 || chars(d.name) > 200) throw check('deck name');
  if (d.description != null && (typeof d.description !== 'string' || chars(d.description) > 2000)) throw check('deck description');
  if (d.parent_id != null && d.parent_id === d.id) throw check('parent is self');
  if (d.plan != null && (typeof d.plan !== 'object' || Array.isArray(d.plan) || JSON.stringify(d.plan).length > 4096)) throw check('deck plan');
}

function validateCard(c: RemoteCard) {
  if (typeof c.id !== 'string' || !UUID_RE.test(c.id) || typeof c.deck_id !== 'string' || !UUID_RE.test(c.deck_id)) throw invalid('bad uuid');
  if (!validTime(c.created_at) || !validTime(c.updated_at) || !optionalTime(c.deleted_at)) throw invalid('bad timestamp');
  if (!CARD_TYPES.includes(c.type ?? 'basic')) throw check('card type');
  if (typeof c.front !== 'string' || typeof c.back !== 'string' || chars(c.front) > 20000 || chars(c.back) > 20000) throw check('card text');
  if (c.occlusion != null && (!isObject(c.occlusion) || JSON.stringify(c.occlusion).length > 32768)) throw check('occlusion');
  if (c.wrong != null) {
    const ok = Array.isArray(c.wrong) && c.wrong.length <= 3 && c.wrong.every((w) => typeof w === 'string' && chars(w) <= 2000);
    if (!ok) throw check('wrong');
  }
}

function validateProgress(p: RemoteProgress) {
  if (typeof p.card_id !== 'string' || !UUID_RE.test(p.card_id)) throw invalid('bad uuid');
  if (!validTime(p.updated_at) || !optionalTime(p.deleted_at)) throw invalid('bad timestamp');
  if (!isObject(p.srs) || JSON.stringify(p.srs).length > 2048) throw check('srs');
  if (p.variant_srs != null && (!isObject(p.variant_srs) || JSON.stringify(p.variant_srs).length > 16384)) throw check('variant_srs');
}

const validDay = (day: unknown) => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(`${day}T00:00:00Z`));

function validNumbers(r: DailyStatRow): boolean {
  const q = r.quizzes ?? 0;
  return (
    Number.isInteger(r.cards_reviewed) &&
    Number.isInteger(r.correct) &&
    r.correct >= 0 &&
    r.correct <= r.cards_reviewed &&
    r.cards_reviewed <= 5000 &&
    q >= 0 &&
    q <= 500 &&
    q <= r.cards_reviewed
  );
}

function groupByDay(rows: DailyStatRow[]): DailyStatRow[] {
  const days = new Map<string, DailyStatRow>();
  for (const r of rows) {
    const old = days.get(r.day);
    days.set(r.day, {
      day: r.day,
      cards_reviewed: Math.max(old?.cards_reviewed ?? 0, r.cards_reviewed),
      correct: Math.max(old?.correct ?? 0, r.correct),
      quizzes: Math.max(old?.quizzes ?? 0, r.quizzes ?? 0),
    });
  }
  return [...days.values()];
}

/** One account's view of a FakeServer. */
export class FakeRemote implements RemoteStore {
  constructor(
    private readonly server: FakeServer,
    readonly userId: string,
  ) {}

  push(batch: PushBatch): Promise<PushCounts> {
    const input = structuredClone(batch);
    return this.server.run('push', this.userId, (state, start, visibleAt) => this.server.syncPush(state, this.userId, input, start, visibleAt));
  }

  pull(table: SyncTable, from: { since: string | null; after: Cursor | null }, max: number): Promise<PullPage> {
    return this.server.run('pull', this.userId, (state, start) => this.server.pullRows(state, this.userId, table, from, max, start));
  }

  pushDailyStats(deviceId: string, rows: DailyStatRow[]): Promise<number> {
    const input = structuredClone(rows);
    return this.server.run('pushDailyStats', this.userId, (state, start) => this.server.pushDaily(state, this.userId, deviceId, input, start));
  }

  claimGuestHistory(deviceId: string, rows: DailyStatRow[]): Promise<number> {
    const input = structuredClone(rows);
    return this.server.run('claimGuestHistory', this.userId, (state, start) => this.server.claim(state, this.userId, deviceId, input, start));
  }

  async hasSession(): Promise<boolean> {
    return this.server.hasSession(this.userId);
  }
}
