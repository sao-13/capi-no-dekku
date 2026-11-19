# Step 1 brief: IndexedDB data layer behind a repository

Builder: Opus. Read first: `CLAUDE.md`, `docs/BACKEND_PLAN.md` (sections 0-3 are the spec), `docs/CODE_STYLE.md`, `docs/SECURITY.md`, `docs/API.md`, and `src/lib/store.ts`, `storage.ts`, `types.ts`, `notes.ts`, `srs.ts`, `main.tsx`.

**Do not change the look, study behavior, scheduling rules (`srs.ts`), `xp.ts`, `stats.ts` or any page.** Pages keep calling the same synchronous store API. Do not start a dev server or browser. Run `npm run build` and `npm test` before handing back. Don't commit (the dispatcher does).

## Goal
Move `margin:data:v1` (decks, cards, reviews **and quizzes**) into IndexedDB (Dexie, DB `margin-data`) behind a `DataRepository`, with UUID ids, `createdAt`/`updatedAt`/`deletedAt` on every record, a non-destructive verified migration with rollback, and two-tab safety. Settings, notes, pomodoro and studio keys stay in localStorage.

## Files

### Change
- `src/lib/types.ts`
  - `Deck`: add `deletedAt: number | null`.
  - `Card`: add `updatedAt: number` (content), `progressUpdatedAt: number` (srs/variantSrs), `deletedAt: number | null`.
  - `Review`, `QuizResult`: add `createdAt: number`, `updatedAt: number`, `deletedAt: number | null`.
  - `AppData` keeps `version: 1` and its four arrays.
- `src/lib/store.ts`
  - Remove load-at-import. Start with an empty snapshot; export `hydrate(): Promise<void>` (calls `openRepository()`, sets data and `loadNotice`, starts cross-tab listening) and `reloadFromRepo(): Promise<void>`.
  - `uid()`: always an RFC 4122 v4 UUID. `crypto.randomUUID` when present, else build one from `crypto.getRandomValues` (set version and variant bits). No `Math.random` ids.
  - `commit(update)`: `prev = snapshot.data; raw = update(prev); { data, changes } = stampChanges(prev, raw, Date.now())`; set snapshot and `emit()` synchronously; then `enqueueWrite(changes, data)`. Return values of mutators stay synchronous and identical.
  - `stampChanges` (put it in `src/lib/repo/stamp.ts`, pure, tested): diff by id and object identity per table.
    - new id: fill `createdAt` if missing, `updatedAt = now` (cards also `progressUpdatedAt = now` if missing), `deletedAt = null`. A re-added id (restoreCard) is a change with `deletedAt = null`.
    - same id, different object: decks `updatedAt = now`; cards: if `srs` or `variantSrs` changed (reference) -> `progressUpdatedAt = now`; if any other field changed (shallow compare, ignoring the stamp fields) -> `updatedAt = now`. Reviews/quizzes are immutable (just pass through).
    - id gone: tombstone `{ ...prev, deletedAt: now, updatedAt: now }` (cards: also `progressUpdatedAt` unchanged). Tombstones go in `changes`, never in `data`.
    - unchanged objects are not written.
    - The stamped objects replace the raw ones in `data`, so memory equals what is stored.
  - Make every mutator produce new records for new or created cards with all the new fields set (tsc will point at them). `deleteDeck` keeps reviews (unchanged) and tombstones deck, sub decks and their cards via the diff. `restoreCard` keeps its splice-by-index behavior.
  - Write queue: serialized promise chain. Pending unsaved changes are kept merged by `(table,id)` (latest wins) until a write succeeds; a failed write sets `saveError` ('quota' | 'unavailable') and emits; a later successful write clears it. `retrySave()` retries the pending set. After a successful IDB write, post `{ type: 'changed', from: TAB_ID }` on `BroadcastChannel('margin:data')` (if `BroadcastChannel` exists).
  - Cross-tab: on a message from another tab, `reloadFromRepo()`: wait for the local write queue to drain, `repo.loadLive()`, and if a local commit happened during the load (generation counter), load again; then replace `snapshot.data` and emit. In legacy mode, listen to the `storage` event for `margin:data:v1` instead.
- `src/lib/storage.ts`: keep `DATA_KEY`, `emptyData`, `loadData`, `saveData` behavior (used by the legacy repository and the migration). Add `normalize(data)` filling the new fields (rules in plan 2.1) here or in `repo/normalize.ts`.
- `src/lib/notes.ts`: add `reloadNotes()` (re-read `margin:notes`, clear the deck-note cache, emit) and `copyNoteKeys(idMap: Map<string,string>)` (for each remapped card id with a note, add the note under the new id if absent; for each remapped deck id, copy `margin:notebook:<old>` to `margin:notebook:<new>` if absent; never delete or change old keys).
- `src/main.tsx`: `hydrate().catch(console.error).finally(() => createRoot(...).render(...))`. No top-level await. Keep the imports and `./lib/settings` side effect as they are.
- `CLAUDE.md`: in "Storage keys" add `margin:storage` (backend flag) and IndexedDB `margin-data`, and note `margin:data:v1` is frozen after migration (one or two lines; keep the file's style).
- `docs/DATABASE.md`, `docs/API.md`: correct anything that differs from what you built.

### Create
- `src/lib/repo/types.ts`: `ChangeSet`, `WriteResult`, `DataRepository` exactly as in `docs/API.md`.
- `src/lib/repo/db.ts`: Dexie class, DB `margin-data`, `version(1)` stores exactly as plan 2.2 (`decks`, `cards`, `reviews`, `quizzes`, `meta`). On `versionchange`: close the db and `location.reload()` (guard `typeof location`).
- `src/lib/repo/idbRepository.ts`: `loadLive()` reads all four tables, drops tombstones, sorts with `sortForDisplay` (decks `createdAt` desc then id; cards `createdAt` asc then id; reviews and quizzes `ts` asc then id). `write(changes)` runs one rw transaction: `bulkGet` existing, keep each incoming record only where `mergeRecord(existing, incoming)` picks it, `bulkPut`. Map errors: Dexie/DOM `QuotaExceededError` (check `error.name` and `error.inner?.name`) -> 'quota', else 'unavailable'.
- `src/lib/repo/localStorageRepository.ts`: wraps `loadData`/`saveData`; `write(_, live)` saves `live`. Used for the rollback pin, when IndexedDB is unavailable, and when verification fails.
- `src/lib/repo/merge.ts`: `mergeRecord(existing, incoming)` LWW: newer `updatedAt` wins; tie keeps existing. For cards merge two groups independently: content fields by `updatedAt`, `srs`/`variantSrs` by `progressUpdatedAt`; `deletedAt` travels with the content group. Step 5 reuses this for remote rows, so keep it pure and generic over the four tables.
- `src/lib/repo/migrate.ts`: the migration (plan section 3), exported `migrateFromLegacy(db): Promise<MigrationResult>` and `verifyMigration(...)`.
- `src/lib/repo/index.ts`: `openRepository(): Promise<{ repo: DataRepository; data: AppData; loadNotice: LoadNotice }>` implementing the boot order in plan section 3, and `setStorageBackend(backend: 'legacy' | null)`. Flag key `margin:storage`. Read and write the flag in try/catch.
- `vitest.config.ts`: `defineConfig` from `vitest/config`, `test: { environment: 'node', setupFiles: ['src/test/setup.ts'], include: ['src/**/*.test.ts'] }`. Do **not** put `test` in `vite.config.ts` (step 2 edits that file in parallel, and `tsc` type-checks it). If `tsc` needs it, add `vitest.config.ts` to `tsconfig.json` `include`.
- `src/test/setup.ts`: `import 'fake-indexeddb/auto'`; install a fresh in-memory `Storage` shim as `globalThis.localStorage` before each test (Node 24 has no usable one); helper to reset IndexedDB between tests (`indexedDB = new IDBFactory()` from `fake-indexeddb` or `Dexie.delete`).

## Migration details (spec: plan section 3)
- UUID check: `/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i`.
- Remap exactly the fields in plan 0a: `Deck.id/parentId`, `Card.id/deckId`, `Review.id/cardId/deckId`, `QuizResult.id/deckId`. **Do not** remap `Mask.id`, `Occlusion.imageId`, `variantSrs` keys or `Review.variant`.
- Everything that writes records and the id map happens in **one** Dexie rw transaction over `decks, cards, reviews, quizzes, meta`, which first reads `meta.idMap` (existing mappings win) and `meta.migration`. Don't await non-Dexie promises inside it. Use `mergeRecord` so re-running is a union with no duplicates and no regressions.
- After the transaction: `copyNoteKeys(idMap)` then `reloadNotes()`. Then verify (plan 3.4d). Only then write the flag `{"backend":"idb","schema":1,"migratedAt":<ms>}`.
- Never write, remove or rewrite `margin:data:v1` in idb mode. The unreadable-data backup path stays as it is.
- On verification failure: `console.error` with counts (no record contents), use the localStorage repository for this session, leave the flag unset.

## Two-tab safety (acceptance)
- Two store instances (tabs) on the same DB: a deck created in tab A appears in tab B after B's reload; B then edits it and A sees B's edit; neither tab's later write regresses the other's newer record.
- Two tabs migrating at once produce one id map and no duplicates.

## Tests required (`npm test`, vitest + fake-indexeddb, node env)
Put them in `src/lib/repo/*.test.ts` and `src/lib/store.test.ts`. Never import `lib/settings.ts`. Use `vi.resetModules()` + dynamic `import()` for fresh store instances ("tabs"). Cover at least:
1. `uid()` returns a v4 UUID, including with `crypto.randomUUID` stubbed away.
2. `stampChanges`: create, content edit (`updatedAt` only), study answer (`progressUpdatedAt` only), delete (tombstone, not in data), restore (live again, same id), unchanged records not written.
3. `mergeRecord`: newer wins, tie keeps existing, card content and progress merge independently, tombstone vs later edit.
4. Migration, empty legacy: flag set, empty data.
5. Migration, UUID ids: same ids, same counts, all fields equal after normalization, quizzes included, order equals the legacy arrays, and `localStorage.getItem('margin:data:v1')` is byte-identical before and after.
6. Migration, non-UUID ids (e.g. `'lq2x9a-k3j4h5'`): all ids and references remapped consistently (parentId, deckId, review cardId/deckId, quiz deckId), mask ids/imageId/variant keys untouched, `idMap` stored, `margin:notes` and `margin:notebook:<id>` copied to new keys with old keys still present.
7. Interrupted migration (make a put throw once): flag not set, legacy key untouched, next boot succeeds with no duplicates.
8. Concurrent migration from two module instances: one id map, counts equal legacy.
9. Unreadable legacy JSON: backup key written, `loadNotice.kind === 'recovered'`, app starts empty in idb mode.
10. Rollback: after migration and an edit, `setStorageBackend('legacy')` -> next boot reads `margin:data:v1` (edit not present, as documented); `setStorageBackend(null)` -> next boot back in idb, the post-migration edit is still there.
11. IndexedDB unavailable (stub `indexedDB.open` to throw): falls back to localStorage, app works.
12. Store write-through: create deck/card, update, delete + restore, answerStudy, recordQuiz, resetCards: after the queue drains, a fresh instance's `hydrate()` gives the same `AppData` (deep equal) and the same order.
13. Two tabs as in "Two-tab safety".
14. Write failure maps to `saveError` (`'quota'` for a QuotaExceededError) and `retrySave()` clears it once writes work.
15. `srs.ts` scheduling untouched: a quick regression that `schedule()` outputs for grades 1/2/3 match the current values (copy them from the current code before editing anything).

## Acceptance criteria
- `npm run build` and `npm test` pass, no new TypeScript errors, no new dependencies.
- No page or component file changes (except `main.tsx`). Grep shows no `localStorage` writes outside `src/lib`.
- After migration the app's in-memory `AppData` is deep-equal to the old one apart from the added fields (and remapped ids if any).
- `margin:data:v1` is never written in idb mode.
- Mutators stay synchronous; no `await` in any page path; study never waits.
- Update `docs/DATABASE.md`/`docs/API.md` where your implementation differs. Don't edit `docs/OVERNIGHT_LOG.md` (the dispatcher appends to it); put files changed, decisions and anything left open in your handback report.

## Out of scope
Sync, outbox, auth, PWA, import/export, Supabase. Don't add the `outbox` table yet (step 5 adds Dexie `version(2)`).
