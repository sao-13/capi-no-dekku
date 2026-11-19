# Step 5 brief: sync engine

Builder: Opus. Starts only after step 3 is committed (it is: f192722). Read first: `CLAUDE.md`, `docs/BACKEND_PLAN.md` section 5, `docs/CODE_STYLE.md`, `docs/SECURITY.md`, `docs/DATABASE.md`, `docs/API.md`, and the **actual code**, which wins over the plan: `src/lib/store.ts`, `src/lib/repo/*` (`db.ts`, `idbRepository.ts` `putMerged`, `merge.ts`, `stamp.ts`, `normalize.ts`), `src/lib/types.ts`, `src/lib/xp.ts`, `src/lib/stats.ts`, `src/test/setup.ts`, and the SQL `supabase/migrations/20261119000200_content.sql` (`sync_push`, triggers, limits) and `20261119000300_daily_stats.sql` (`push_daily_stats`, `claim_guest_history`), plus `supabase/tests/rls_policies.sql` section 2.

**This brief overrides the plan** where they differ (outbox key, cursor overlap, tombstone stubs). Update `BACKEND_PLAN.md` section 5, `DATABASE.md` and `API.md` to match what you build.

**Do not change the look, study behavior, scheduling (`srs.ts`), `xp.ts`, `stats.ts`, or any page/component.** Pages stay synchronous; nothing in a page or in `commit()` awaits sync or network. Don't start a dev server or browser. Run `npm run build` and `npm test` (from PowerShell: vitest under Git Bash's `/c/` path fails to find suites) before handing back. Don't commit. Don't edit `docs/OVERNIGHT_LOG.md`, `CLAUDE.md` (propose lines in your report), `supabase/**`, package files, `vite.config.ts`.

## Goal
Background, offline-first sync of decks, card content, card progress and daily totals between the local Dexie database and a `RemoteStore` (FakeRemote in memory, or SupabaseRemote), for signed-in users only. Step 6 supplies the account; this step defines the seam and works fully with FakeRemote.

## File ownership
Create:
- `src/lib/backend.ts`: reads env once. `BACKEND: 'fake' | 'supabase'` (`import.meta.env.VITE_BACKEND === 'supabase'` else `'fake'`); `backendConfig(env)` pure (for tests); `getSupabase(): Promise<SupabaseClient | null>` that does a **dynamic** `import('@supabase/supabase-js')` and creates the client once, only when `BACKEND === 'supabase'` and both `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are non-empty; otherwise resolves `null` and never imports supabase-js. Client options: `auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }`. Never read or mention any other key; never log env values.
- `src/env.d.ts`: `ImportMetaEnv` with the three optional `VITE_` strings.
- `src/lib/sync/types.ts`: remote row types, `Cursor`, `DailyStatRow`, `RemoteError`.
- `src/lib/sync/mapping.ts`: local <-> remote mapping and client-side limit checks (pure).
- `src/lib/sync/remote.ts`: `RemoteStore` interface.
- `src/lib/sync/fakeRemote.ts`: `FakeServer` + `FakeRemote`.
- `src/lib/sync/supabaseRemote.ts`: `SupabaseRemote`.
- `src/lib/sync/outbox.ts`: outbox helpers (enqueue inside a transaction, read batches, ack, hold).
- `src/lib/sync/dailyStats.ts`: per-day aggregation from local reviews and quizzes (pure + Dexie reader).
- `src/lib/sync/engine.ts`: `SyncEngine` (push, pull, apply, scheduling, backoff, status).
- `src/lib/sync/index.ts`: the public API in "Seam for step 6".
- Tests: `src/lib/sync/*.test.ts`, and a helper `src/test/devices.ts` (per-device IndexedDB factory and BroadcastChannel registry).

Change:
- `src/lib/repo/db.ts`: Dexie `version(2)` adds `outbox`; its `upgrade()` turns existing tombstones into stubs (below).
- `src/lib/repo/idbRepository.ts`: outbox entries written in the same transaction as record writes; `applyRemote()`; `getAll()` / helpers the engine needs.
- `src/lib/repo/stamp.ts` (+ `stamp.test.ts`): tombstones become stubs.
- `src/lib/repo/merge.ts` only if needed (keep it pure and generic).
- `src/lib/store.ts`: two small additions only: `onSaved(listener): () => void` (called after each successful IndexedDB write that stored something) and `announceExternalChange(): Promise<void>` (= `reloadFromRepo()` then post `{ type: 'changed', from: TAB_ID }` on the `margin:data` channel). Nothing else changes.
- `src/test/setup.ts`: only if a helper truly can't live in `src/test/devices.ts`.
- Docs: `docs/API.md` (RemoteStore, sync API, outbox), `docs/DATABASE.md` (outbox, meta keys, stubs), `docs/BACKEND_PLAN.md` section 5.

Step 6 owns `main.tsx`, `Layout.tsx`, `Customize.tsx`, auth and all UI. Don't wire sync into the app yourself; `setSyncAccount` with no caller must leave the app exactly as today.

## 1. Local schema (Dexie version 2)
```ts
this.version(2).stores({ outbox: 'key, table' }).upgrade(stubExistingTombstones);
```
(version 1 stores stay declared as they are.) This replaces the plan's `'++seq, &[table+recordId]'`: a string primary key makes enqueue a plain upsert.

```ts
type OutboxTable = 'decks' | 'cards' | 'card_progress' | 'daily_stats';
interface OutboxEntry {
  key: string;          // `${table}:${recordId}`
  table: OutboxTable;
  recordId: string;     // record id, or the DayKey for daily_stats
  rev: number;          // +1 on every enqueue of the same key
  attempts: number;     // failed pushes of this row (reset on enqueue)
  fkRetries: number;    // times a missing parent was re-enqueued for it (reset on enqueue)
  held?: HeldReason;    // set: skipped by push until the record changes again
}
type HeldReason = 'too_large' | 'invalid' | 'parent_missing' | 'foreign' | 'limit';
```
Meta rows (table `meta`, `{ key, value }`):
- `deviceId`: random UUID, created on first need. Not tied to the person.
- `syncOwner`: `{ userId, linkedAt }`. The account this browser's data belongs to. Set once (compare-and-set), never cleared by sign-out.
- `syncCursors`: `{ decks: Cursor | null, cards: Cursor | null, card_progress: Cursor | null }`.
- `guestClaim`: `{ userId, status: 'pending' | 'done' }`.
- `syncState`: `{ lastSyncedAt: number | null }`.

## 2. Feeding the outbox (store write-through, pages stay synchronous)
`IdbRepository.write(changes)` already runs one rw transaction calling `putMerged`. Extend it:
- Add `meta` and `outbox` to that transaction. Read `meta.syncOwner` inside it. **If there is no owner, enqueue nothing** (guests never grow a queue; first sign-in does a full enqueue, section 8).
- Enqueue only the winners `putMerged` returns (it must also tell you what was stored before, so change it to return pairs or compute inside `write`):
  - deck winner -> `decks:<id>`
  - card winner: new card -> both `cards:<id>` and `card_progress:<id>`; otherwise `cards:<id>` if `updatedAt` changed, `card_progress:<id>` if `progressUpdatedAt` changed.
  - review or quiz winner -> `daily_stats:<day>`.
- Upsert: `get(key)`; put `{ ...defaults, ...existing, rev: (existing?.rev ?? 0) + 1, attempts: 0, fkRetries: 0, held: undefined }`.
- The store is unchanged: `commit()` stays synchronous, its queued write now also records outbox rows atomically with the data. Records and their outbox entry can never disagree after a crash.
- The migration's `putMerged` calls and `applyRemote` **never** enqueue (no echo loops).

## 3. Tombstone stubs (space policy)
Today a tombstone keeps the whole record, so "Delete a deck" (the quota notice) frees nothing. From this step:
- `stamp.ts` `tombstone()`: cards become `{ ...old, front: '', back: '', deletedAt, updatedAt }` with `occlusion` and `wrong` removed; `srs`, `variantSrs`, `progressUpdatedAt`, `type`, `deckId`, `createdAt` kept. Decks keep `name` (the server needs 1-200 chars) and get `description: ''`. Reviews and quizzes are never removed (unchanged).
- Undo still works: `restoreCard` re-adds the in-memory live card, which is newer than the stub.
- Remote tombstones are stubbed the same way before they are stored. A remote tombstone for an id that isn't stored locally is **not** stored.
- The version 2 `upgrade()` stubs every existing tombstone (frees space at once).
- The stub is what gets pushed, so the server copy is emptied too (`front`/`back` `''` and `occlusion`/`wrong` null are valid there).
- **No hard purge in this step.** Purging would conflict with step 1's un-rollback re-migration (purged records would come back live from the frozen `margin:data:v1`), and stubs are a few hundred bytes. Occlusion image blobs in `margin-images` are not deleted (undo needs them); list both as open items in your report.
- Update `stamp.test.ts` for stubs; the migration verify accepts them (a tombstone is newer).

## 4. Mapping and limits (`mapping.ts`, pure, tested)
Remote rows are snake_case with ISO timestamps, exactly as `sync_push` takes them (`docs/API.md`). Local times are epoch ms: `new Date(ms).toISOString()` out, `Date.parse(iso)` in (microseconds truncate to ms; harmless, see LWW).
- Deck: `parent_id` null <-> `parentId` absent; `description` default `''`.
- Card content row: `type` `card.type ?? 'basic'`; `occlusion` object or null; `wrong` array or null; absent locally when null.
- Progress row: `{ card_id, srs, variant_srs: card.variantSrs ?? {}, updated_at: progressUpdatedAt, deleted_at: card.deletedAt }`. Incoming `variant_srs` `{}` -> `variantSrs` absent.
- **Assembling a full `Card`** (a pulled row is never stored partially):
  - content row, card exists locally -> `incoming = { ...local, ...content fields, updatedAt, deletedAt }` keeping local `srs`, `variantSrs`, `progressUpdatedAt`; then `mergeRecord(local, incoming)` (progress group ties, so local progress stays).
  - content row, card not local -> a new card with `srs: newSrs(todayKey())`, no `variantSrs`, `progressUpdatedAt: 0`, so any real progress wins later.
  - progress row, card local -> `incoming = { ...local, srs, variantSrs, progressUpdatedAt }`, content untouched; `mergeRecord`.
  - progress row, card not local -> an **orphan**, see section 6.
- Limits, checked **before** a row is sent (mirror the SQL, single place, exported constants): deck name 1-200 chars (after the store's trim), description <= 2,000; front/back <= 20,000 chars (`[...s].length` is not what Postgres counts; use `s.length` as an upper bound for UTF-16 and accept that it's conservative); `type` one of six; `occlusion` object with `JSON.stringify` length <= 32,000; `wrong` array of <= 3 strings each <= 2,000; `srs` JSON <= 2,000 bytes, `variant_srs` <= 16,000 (JSON length is a conservative stand-in for `pg_column_size`). A failing row is **held** (`too_large` or `invalid`), never sent, and reported in status.

## 5. RemoteStore (`remote.ts`), errors (`types.ts`)
```ts
type SyncTable = 'decks' | 'cards' | 'card_progress';
interface Cursor { ts: string; id: string }   // ts: server_updated_at exactly as the server returned it
interface PushBatch { decks: RemoteDeck[]; cards: RemoteCard[]; progress: RemoteProgress[] }
interface DailyStatRow { day: string; cards_reviewed: number; correct: number; quizzes: number }
interface RemoteStore {
  push(batch: PushBatch): Promise<{ decks: number; cards: number; progress: number }>;
  /** Rows with (server_updated_at, id) > after, or server_updated_at >= since when after is null. */
  pull(table: SyncTable, from: { since: string | null; after: Cursor | null }, limit: number):
    Promise<{ rows: (RemoteDeck | RemoteCard | RemoteProgress)[]; last: Cursor | null }>;
  pushDailyStats(deviceId: string, rows: DailyStatRow[]): Promise<number>;
  claimGuestHistory(deviceId: string, rows: DailyStatRow[]): Promise<number>;
}
class RemoteError extends Error { kind: 'network' | 'auth' | 'invalid' | 'fk' | 'limit' | 'claimed' | 'other'; code?: string }
```
Update `docs/API.md` (the old sketch there is superseded). Every pulled row carries `server_updated_at` (string). For `card_progress` the id column is `card_id`.

SQLSTATE -> kind: `42501` auth (but see "foreign ids"), `22023` and `23514` invalid, `23503` fk, `54000` limit, `23505` claimed; fetch failures, HTTP 0/408/429/5xx, timeouts -> network; PostgREST JWT errors (`PGRST301`, `PGRST303`, HTTP 401) -> auth.

### SupabaseRemote (`supabaseRemote.ts`)
Takes a `SupabaseClient` (from `getSupabase()`); no other file in sync imports supabase-js.
- `push`: `rpc('sync_push', { p_decks, p_cards, p_progress })`.
- `pushDailyStats`: `rpc('push_daily_stats', { p_device_id, p_rows })`; `claimGuestHistory`: `rpc('claim_guest_history', { p_device_id, p_rows })`.
- `pull`: plain select with **named columns** (column grants reject `select *`):
  - decks: `id, parent_id, name, description, created_at, updated_at, deleted_at, server_updated_at`
  - cards: `id, deck_id, type, front, back, occlusion, wrong, created_at, updated_at, deleted_at, server_updated_at`
  - card_progress: `card_id, srs, variant_srs, updated_at, deleted_at, server_updated_at`
  - `.order('server_updated_at').order(idCol).limit(n)`; first page `.gte('server_updated_at', since)`; later pages keyset `.or(\`server_updated_at.gt."${ts}",and(server_updated_at.eq."${ts}",${idCol}.gt.${id})\`)`. Double-quote the timestamp (it contains `.`, `:` and `+`). Build this string in a pure exported helper and unit-test it. RLS already limits rows to the caller; don't add a `user_id` filter that could disagree.
- Map every error through one `toRemoteError(error, status)`.

### FakeRemote (`fakeRemote.ts`)
`new FakeServer(options?)` holds all accounts' rows in memory; `server.as(userId): RemoteStore`. It mirrors the SQL exactly (read the function bodies, not just the docs):
- `sync_push`: <= 500 rows per array (`limit`), validation as the CHECKs (`invalid`), parents first (top-level decks, sub decks, cards, progress), FK `(deck_id, user_id)` / `(card_id, user_id)` / `(parent_id, user_id)` (`fk`), upsert where `stored.updated_at < incoming.updated_at` (strict), `updated_at` clamped to `serverNow + 5 min`, a row whose id belongs to another user is skipped silently, per-user caps 2,000 decks / 20,000 cards counting tombstones (`limit`), whole call atomic (any error: nothing written), returns counts of rows actually written.
- `server_updated_at`: transaction **start** time. Represent it as an ISO string with microseconds (`2026-11-19T10:00:00.123456+00:00`) from a controllable clock (`server.clock.now()`, `advance(ms)`), compare as microsecond integers.
- `push_daily_stats` and `claim_guest_history`: same windows (UTC dates from the fake clock), caps, `greatest` per value, cross-device day totals (5,000 / 500, `invalid`), 10 / 3,650 row limits, once per `(user, device)` (`claimed`), 5 devices (`limit`), `do nothing` on conflict. Plus `server.userStats(userId)` mirroring `private.user_stats` enough for step 7 tests (sum across devices, EXP formula, streak).
- Failure injection, per call or per next N calls: `failNext(op, kind)`; `latency(ms)` (awaits a timer); `loseAck(op)` (the server commits, then the call throws `network`); `delayCommit(op, ms)` (the rows get `server_updated_at` = call start but become visible to pulls only after `ms`, to prove the overlap).
- Optional `persistKey` (localStorage JSON, for step 6's DEV fake mode); tests don't use it.

## 6. Engine (`engine.ts`)
One run (`syncOnce()`), only when an account is set, the owner matches, the backend exists and the browser is online:
1. **Link check** (section 8). Not linked -> link; other owner -> state `blocked`, stop.
2. **Guest claim** if `guestClaim.status === 'pending'` (section 7).
3. **Push** the outbox, phase by phase: decks (top-level before sub decks, decided from the stored record's `parentId`), then cards, then progress, then daily_stats. Batches of at most 200 rows per array. Skip held entries. Read each record from Dexie at push time (newest state goes up) and remember each entry's `rev`. A record that no longer exists (should not happen) -> delete its entry.
   - Success: in one rw transaction delete each sent entry **only if its `rev` is unchanged** (an edit during the push keeps it for the next run).
   - `network`: stop the run, back off (section 9). Entries stay.
   - `auth`: stop, state `error: 'auth'`, wait for `setSyncAccount` to be called again (token refresh) before retrying.
   - `fk` / `invalid` (and `auth` from `sync_push` while the session is valid, see foreign ids): **bisect** the batch (halves, recursively, at most 40 extra calls per run) to find the bad rows; good halves are acked normally. For a single bad row:
     - `fk`: if the parent (deck for a sub deck or card, card for progress) exists locally and `fkRetries < 2`, enqueue the parent (it goes in this run's earlier phase next run) and `fkRetries++`; else hold it as `parent_missing` (parent not local) or `foreign` (parent local but still refused).
     - `invalid`: `attempts++`; hold as `invalid` at 3.
   - `limit` (`54000` caps): hold the rows as `limit`, state `error: 'limit'`.
4. **Pull** `decks`, then `cards`, then `card_progress`, each to the end (page size 500):
   - Start each table's pull at `since = cursor.ts - 30 s` (ISO arithmetic via `Date`, flooring is fine) with `after: null`, then keyset pages with `after = last`. The overlap is applied **once per table per run**, not per page. Why 30 s: `server_updated_at = now()` is the transaction start, so a transaction that commits late lands behind the cursor; Supabase's default `statement_timeout` for `authenticated` is 8 s, so 30 s covers any `sync_push` with margin, and re-applying rows is idempotent (ties keep local). This overrides the plan's 60 s.
   - Apply each page in **one** rw transaction (`applyRemote`): assemble full records (section 4), stub tombstones, `putMerged`, no outbox, and save the new cursor in the same transaction. The cursor is the page's last `(ts, id)` and only moves forward. Store `ts` exactly as returned (strings; never through `Date`).
   - **Orphan progress**: progress rows whose card isn't local are held in memory for this run. After the `card_progress` pull, pull `cards` once more from its cursor (the FK guarantees the card committed no later than its progress) and apply the held rows whose card now exists; drop the rest (log the count). Never stall the cursor on an orphan.
   - **Children of deleted decks**: after a complete pull, any live card whose deck is a tombstone, and any live sub deck whose parent is a tombstone, is tombstoned locally through `IdbRepository.write` (so it is enqueued and propagates). Deck deletion wins over a later child edit made offline elsewhere, matching `deleteDeck`.
5. If any apply stored a winner (echoes of our own pushes tie and store nothing), call `announceExternalChange()` once at the end so this tab reloads and other tabs follow. Study is safe: `Study.tsx` fixes its queue at session start and skips deleted keys.
6. Save `syncState.lastSyncedAt`, set state `synced`.

Runs never overlap in one tab (a promise guard; a request during a run sets a "run again" flag). Across tabs: `navigator.locks.request('margin:sync', { ifAvailable: true }, ...)`; no lock -> another tab is syncing, skip. Without `navigator.locks`, run anyway (everything is idempotent). The lock holder posts its status on `BroadcastChannel('margin:sync')`; other tabs mirror it.

Dexie transactions in the engine are one page each, so the store's writes never wait long behind them.

## 7. Daily stats (`dailyStats.ts`)
- One row per local day key from **local** reviews and quizzes (they are only ever made on this device; none are pulled): `cards_reviewed` = reviews that day (study and quiz, as `stats.ts` `activityByDay` and `xp.ts` count them), `correct` = correct reviews, `quizzes` = quiz results that day. Clamp before sending: `cards_reviewed <= 5000`, `correct <= cards_reviewed`, `quizzes <= min(500, cards_reviewed)` (a quiz with no answers would otherwise fail the whole call).
- Push (`push_daily_stats`): only outbox `daily_stats:<day>` entries whose day is within `[UTC today - 6, UTC today + 1]` (one day tighter than the server's 7, because local day keys are local time and the server uses UTC). Older entries are deleted with a console note (an offline gap longer than a week isn't uploaded; documented limitation in the plan). At most 10 rows per call. On `invalid` (the cross-device day cap), retry those rows one per call and drop the ones still rejected. Never retry a rejected row forever.
- Claim (`claim_guest_history`): on first link, all local days (latest 3,650), same clamps; zero days -> mark done without calling (don't use up one of the 5 device slots). `claimed` (23505) counts as done. `limit` (5 devices) -> mark done, log, and enqueue the window days for a normal push instead. `network` -> stays pending, retried next run.

## 8. Linking an account (sign-in merge)
`linkAccount(userId)` in one rw transaction over `meta`, `outbox` and the four data tables:
- No `syncOwner` -> set it, set `guestClaim = { userId, status: 'pending' }`, reset cursors to null, and enqueue **every** stored deck and card (content and progress, tombstones included; held checks happen at push time) and every local review day. Return `'linked'`.
- Same owner -> `'same'`. Different owner -> `'other'` (nothing pushed or pulled; state `blocked`). Two tabs racing get one owner (the transaction is the compare-and-set).
Merge is the union by UUID: push everything local, pull everything remote, LWW per record, deletions only by tombstones. Nothing is lost on either side.

**Foreign ids (known cross-step issue, report it).** Step 3 keeps backup UUIDs on import, so importing someone else's backup can produce ids that already belong to another account on the server. `sync_push` then skips the deck silently (or raises `42501` from RLS on the upsert; `rls_policies.sql` accepts either), and its cards fail with `23503`. Handle it by the bounded `fkRetries` rule and hold as `foreign`; treat a `42501` from `sync_push` while `getSession()` still returns a session as a row error (bisect), not as sign-out. Don't remap ids in this step.

## 9. Scheduling and backoff (background only)
- Triggers: `setSyncAccount(account)` (immediately), `onSaved` (debounced 2 s), `online` event (reset backoff, run now), `visibilitychange` to visible when the last success is over 60 s old, and every 5 minutes while visible. `offline` event: state `offline`, cancel timers. `navigator.onLine === false` -> don't start.
- Retries after `network` errors: full jitter, `delay = random(0, min(300_000, 1_000 * 2 ** n))`, `n` = consecutive failures, reset on success. A retry run is idempotent: unacked rows are re-sent (the strict `<` makes a resent row a no-op), pulls restart from the saved cursor.
- Never throw out of a timer or event handler; catch, log once, set state.
- Inject the environment for tests: `new SyncEngine({ repo, remote, now, random, isOnline, withLock, setTimer, clearTimer })` with browser defaults.

## 10. Seam for step 6 (`sync/index.ts`)
```ts
interface SyncAccount { userId: string }
setSyncAccount(account: SyncAccount | null): void        // step 6 calls this on every auth change; null stops sync (local data and outbox stay)
syncNow(): void                                           // "Sync now" button
useSyncStatus(): SyncStatus; getSyncStatus(): SyncStatus  // useSyncExternalStore
getHeldItems(limit?: number): Promise<{ table; recordId; reason: HeldReason; label: string }[]>  // label: deck name or first 40 chars of the card front
interface SyncStatus {
  state: 'off' | 'offline' | 'syncing' | 'synced' | 'error' | 'blocked';
  error?: 'network' | 'auth' | 'limit' | 'other';
  lastSyncedAt: number | null;
  pending: number;   // outbox entries not held
  held: number;      // entries that can't sync
}
```
The remote is created lazily on the first `setSyncAccount` with a user: `BACKEND === 'supabase'` -> `new SupabaseRemote(await getSupabase())` (null client -> state `off`); `fake` -> a module-level `FakeServer` (step 6 decides on `persistKey`) via `configureFakeRemote(server)` exported for step 6 and tests. With the localStorage repository (no IndexedDB), state is `off`: sync needs Dexie.

## 11. Tests (vitest + fake-indexeddb, node; run from PowerShell)
`src/test/devices.ts`: `makeDevice()` swaps `globalThis.indexedDB` to a fresh `IDBFactory` and `BroadcastChannel` to a per-device registry **before** `vi.resetModules()` + dynamic import of `store` and `sync`, then hydrates; returns `{ store, sync, db }`. `MarginDb` reads the factory at construction, so each device keeps its own. Never import `lib/settings.ts`. Use the injected env (no real timers) except where a test is about scheduling (`vi.useFakeTimers`).

Required:
1. **Offline edits then reconnect**: signed in, offline (`isOnline` false): create a deck, add cards, study (answerStudy) and delete a card; nothing reaches the server and the outbox holds them; go online (`online` event) -> server has deck, cards, progress, the card tombstone (stubbed) and the day's daily_stats; outbox empty.
2. **Two devices, same card**: A edits the front, B answers the card (progress), both sync in either order -> both devices and the server have A's text and B's schedule. Then A and B both edit content; the later `updatedAt` wins everywhere.
3. **Delete propagation**: A deletes a deck with a sub deck and cards -> after A and B sync, B's store has none of them, Dexie holds stubs, the server rows are tombstones with empty front/back. Also: B edits a card of that deck offline after the deletion -> after both sync, the card ends tombstoned (children of deleted decks).
4. **Interrupted sync resumes**: (a) `loseAck('push')` -> the next run re-sends, no duplicates, outbox empties; (b) an apply fails mid-pull (throw in the second page) -> cursor is at the last committed page, the next run finishes, all rows present once; (c) `delayCommit` makes a row land behind the cursor -> it is still pulled thanks to the 30 s overlap.
5. **Sign-in merge**: account has decks X (from device A); guest device B has decks Y with reviews; B links -> B, the server and (after sync) A all have X ∪ Y, nothing lost or duplicated, `guestClaim` done, server daily_stats for B's device equal B's local days; linking B to a different account later -> `blocked`, nothing pushed.
6. **Retry idempotency**: `failNext('push','network')` twice then success -> one copy of each row, backoff delays grow and stay within the cap (assert with an injected `random`), then reset after success; re-running a finished sync changes nothing on the server (counts 0) and stores no local winners (no `announceExternalChange`).
7. Outbox: guest commits enqueue nothing; after linking, commits enqueue atomically with the record; an edit during a push keeps its entry (rev check); held rows (21,000-char front, 201-char deck name) are never sent and are counted in `held`; editing them clears the hold.
8. Daily stats: clamps (quiz without answers), UTC window filter, per-row fallback on the cross-device cap, `claimed` treated as done, zero days -> no claim call.
9. Mapping round trip deck/card/progress (incl. `variantSrs` `{}` <-> absent, `type` missing -> `basic`), the keyset filter string, `toRemoteError` codes.
10. `backendConfig`: fake when unset, supabase only with both env vars; `getSupabase()` resolves null and never imports supabase-js in fake mode.
11. Existing suites still pass (`stamp.test.ts` updated for stubs).

## Acceptance
- `npm run build` and `npm test` pass; no new dependencies; no page or component changes.
- With no `setSyncAccount` call the app behaves exactly as today and makes no network calls; the default build never imports supabase-js at startup.
- Nothing awaits sync in `commit()` or any page. A sync failure never shows the storage notices.
- Docs updated as listed. Report: files changed, decisions, open items (hard purge, image blobs, foreign ids, the >7-day offline stats gap), and the lines you propose for `CLAUDE.md`.
