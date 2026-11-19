import { copyNoteKeys, reloadNotes } from '../notes';
import { emptyData, loadData, type LoadResult } from '../storage';
import type { LoadNotice } from '../store';
import type { AppData, Id } from '../types';
import type { MarginDb } from './db';
import { putMerged } from './idbRepository';
import { deepEqual, normalize, sortForDisplay } from './normalize';
import { TABLES, type ChangeSet, type TableName } from './types';
import { UUID_RE, uid } from './uuid';

export interface MigrationResult {
  ok: boolean;
  /** Counts only, never record contents. */
  problems: string[];
  loadNotice: LoadNotice;
  /** Old id -> new id, for every non-UUID id ever migrated in this browser. */
  idMap: Map<Id, Id>;
}

interface MigrationMeta {
  firstAt: number;
  lastAt: number;
  runs: number;
}

/** Give every non-UUID record id (and every reference to one) its mapped UUID. Mask ids, image ids and variant keys stay. */
function remap(data: AppData, mapId: (id: Id) => Id): AppData {
  return {
    version: 1,
    decks: data.decks.map((d) => ({ ...d, id: mapId(d.id), ...(d.parentId !== undefined && { parentId: mapId(d.parentId) }) })),
    cards: data.cards.map((c) => ({ ...c, id: mapId(c.id), deckId: mapId(c.deckId) })),
    reviews: data.reviews.map((r) => ({ ...r, id: mapId(r.id), cardId: mapId(r.cardId), deckId: mapId(r.deckId) })),
    quizzes: data.quizzes.map((q) => ({ ...q, id: mapId(q.id), deckId: mapId(q.deckId) })),
  };
}

const ids = (rows: { id: string }[]) => rows.map((r) => r.id).join();

type Fields = Record<string, unknown>;
const PROGRESS = ['srs', 'variantSrs', 'progressUpdatedAt'];
const pick = (rec: Fields, keys: string[], keep: boolean) =>
  Object.fromEntries(Object.entries(rec).filter(([key]) => keys.includes(key) === keep));

/**
 * The stored copy of a legacy record is right when it equals the legacy record or is newer
 * (edited or deleted in IndexedDB since). Cards are checked per group, as mergeRecord stores them.
 */
function storedMatches(table: TableName, stored: Fields, source: Fields): boolean {
  const newer = (key: string) => (stored[key] as number) > (source[key] as number);
  if (table !== 'cards') return newer('updatedAt') || deepEqual(stored, source);
  const content = newer('updatedAt') || deepEqual(pick(stored, PROGRESS, false), pick(source, PROGRESS, false));
  const progress = newer('progressUpdatedAt') || deepEqual(pick(stored, PROGRESS, true), pick(source, PROGRESS, true));
  return content && progress;
}

/**
 * Read back what the migration wrote. Every run: each legacy record is stored (a tombstone
 * counts) and equal to its legacy source or newer. First run only: the live data equals the
 * legacy data in display order (later runs follow a rollback, where IndexedDB rightly differs).
 */
export async function verifyMigration(db: MarginDb, legacy: AppData, firstRun: boolean): Promise<string[]> {
  const problems: string[] = [];
  const [decks, cards, reviews, quizzes] = await db.transaction('r', [db.decks, db.cards, db.reviews, db.quizzes], () =>
    Promise.all([db.decks.toArray(), db.cards.toArray(), db.reviews.toArray(), db.quizzes.toArray()]),
  );
  const isLive = (r: { deletedAt: number | null }) => r.deletedAt === null;
  const all: ChangeSet = { decks, cards, reviews, quizzes };
  const live: AppData = { version: 1, decks: decks.filter(isLive), cards: cards.filter(isLive), reviews: reviews.filter(isLive), quizzes: quizzes.filter(isLive) };
  for (const table of TABLES) {
    const rows: { id: string }[] = all[table];
    const byId = new Map(rows.map((r) => [r.id, r as unknown as Fields]));
    const sources = legacy[table] as unknown as (Fields & { id: string })[];
    const missing = sources.filter((r) => !byId.has(r.id)).length;
    const wrong = sources.filter((r) => byId.has(r.id) && !storedMatches(table, byId.get(r.id)!, r)).length;
    if (missing) problems.push(`${table}: ${missing} of ${sources.length} missing`);
    if (wrong) problems.push(`${table}: ${wrong} of ${sources.length} read back different`);
    if (rows.length < sources.length) problems.push(`${table}: ${rows.length} stored, ${sources.length} in legacy`);
    if (firstRun && live[table].length < sources.length) problems.push(`${table}: ${live[table].length} live, ${sources.length} in legacy`);
  }
  if (firstRun) {
    const hydrated = sortForDisplay(live);
    const expected = sortForDisplay(legacy);
    for (const table of TABLES) {
      if (!deepEqual(hydrated[table], expected[table])) problems.push(`${table}: loaded data differs from legacy`);
      // Equal timestamps sort by id, which may differ from the old array order. Harmless, so only noted.
      if (ids(legacy[table]) !== ids(expected[table])) console.info(`Capi's Deck: ${table} order changed by sorting (equal or unordered timestamps).`);
    }
  }
  return problems;
}

/**
 * Copy `margin:data:v1` into IndexedDB without touching it (plan section 3). Safe to run again and
 * from two tabs at once: one transaction reads the stored id map first and puts records through
 * mergeRecord, so re-runs are a union with no duplicates and no regressions.
 */
export async function migrateFromLegacy(db: MarginDb, loaded: LoadResult = loadData()): Promise<MigrationResult> {
  const loadNotice: LoadNotice = loaded.status === 'recovered' ? { kind: 'recovered', backupKey: loaded.backupKey } : null;
  const source = loaded.status === 'ok' ? loaded.data : emptyData();
  const now = Date.now();

  const run = await db.transaction('rw', [db.decks, db.cards, db.reviews, db.quizzes, db.meta], async () => {
    const mapRow = await db.meta.get('idMap');
    const metaRow = await db.meta.get('migration');
    const idMap = new Map(Object.entries((mapRow?.value ?? {}) as Record<Id, Id>));
    const known = idMap.size;
    const mapId = (id: Id): Id => {
      if (UUID_RE.test(id)) return id;
      let next = idMap.get(id);
      if (!next) {
        next = uid();
        idMap.set(id, next);
      }
      return next;
    };
    const legacy = remap(normalize(source), mapId);
    if (idMap.size !== known) await db.meta.put({ key: 'idMap', value: Object.fromEntries(idMap) });
    await putMerged(db.decks, legacy.decks);
    await putMerged(db.cards, legacy.cards);
    await putMerged(db.reviews, legacy.reviews);
    await putMerged(db.quizzes, legacy.quizzes);
    const prev = metaRow?.value as MigrationMeta | undefined;
    const meta: MigrationMeta = { firstAt: prev?.firstAt ?? now, lastAt: now, runs: (prev?.runs ?? 0) + 1 };
    await db.meta.put({ key: 'migration', value: meta });
    return { idMap, legacy, firstRun: !prev };
  });

  // The whole map, so a run that stopped between the transaction and here is completed next time.
  copyNoteKeys(run.idMap);
  reloadNotes();

  const problems = await verifyMigration(db, run.legacy, run.firstRun);
  return { ok: problems.length === 0, problems, loadNotice, idMap: run.idMap };
}
