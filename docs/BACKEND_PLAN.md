# Backend plan: offline-first data layer, sync and social

Written by the orchestrator on 2026-11-19 from the user's overnight brief. Builders follow this plan plus `CLAUDE.md`, `docs/SECURITY.md`, `docs/CODE_STYLE.md`, `docs/DATABASE.md` and `docs/API.md`. If this plan and a brief disagree, the brief for the step wins and the step updates this plan.

## 0. Verified facts (read from the code on 2026-11-19)

### 0a. Ids
- One generator: `uid()` in `src/lib/store.ts`. It returns `crypto.randomUUID()` when that exists, else `` `${Date.now().toString(36)}-${random}` ``. `randomUUID` only exists in secure contexts (https, localhost), so data made over plain http on a LAN address (phone testing) or in an old browser has **non-UUID ids**. Postgres `uuid` columns reject those.
- `uid()` is also used for things that are **not records**: `Mask.id` (OcclusionEditor), `Occlusion.imageId` (draft.ts, key into IndexedDB `margin-images`), Studio doc ids (ephemeral, in component state).
- Conclusion: ids are UUIDs only where `randomUUID` exists. The migration validates every record id against a UUID regex and remaps only the ones that fail, keeping an old->new map.

What gets remapped (record ids and every reference to them):

| Field | Remap |
|---|---|
| `Deck.id`, `Deck.parentId` | yes |
| `Card.id`, `Card.deckId` | yes |
| `Review.id`, `Review.cardId`, `Review.deckId` | yes |
| `QuizResult.id`, `QuizResult.deckId` | yes |
| `margin:notes` keys (card ids) | copy entry to the new key, old key left in place |
| `margin:notebook:<deckId>` | copy to `margin:notebook:<newDeckId>`, old key left in place (`all` is not an id) |
| `Occlusion.imageId` | **no**: opaque blob key, local only, never synced |
| `Mask.id` | **no**: it is the variant key in `Card.variantSrs` and `Review.variant`, so server variant keys are `text`, not uuid |
| Studio doc ids | no (never stored) |

From step 1 on, `uid()` always returns an RFC 4122 v4 UUID: `randomUUID` when present, else one built from `crypto.getRandomValues` (available in insecure contexts too).

### 0b. Browser storage today

| Key | Holds | Read by | Must stay sync / in localStorage? |
|---|---|---|---|
| `margin:data:v1` | `AppData` JSON: `{version:1, decks, cards, reviews, quizzes}` | `lib/storage.ts` at module load of `store.ts` | Moves to IndexedDB in step 1. Left untouched (frozen) after migration. |
| `margin:data:unreadable:<ts>` | Backup of unparsable data | written by `loadData` recovery | stays |
| `margin:settings` | `Settings` JSON | **inline script in `index.html` before first paint**, and `lib/settings.ts` | **Stays in localStorage** (must be synchronous before paint) |
| `margin:theme` | pre-customize theme (legacy, read only) | index.html, settings.ts | stays |
| `margin:notes` | `{ [cardId]: text }` | `lib/notes.ts` at module load | stays (see 2.4) |
| `margin:notebook:open` | `'true'/'false'` | notes.ts | stays |
| `margin:notebook:<deckId or all>` | deck note text | notes.ts (lazy) | stays |
| `margin:pomodoro`, `margin:pomodoro:last` | timer state, last minutes | pomodoro.ts, Pomodoro.tsx | stays |
| `margin:studio:cards-side`, `margin:studio:split` | Studio layout | Studio.tsx | stays |
| `margin:keys` | leftover, unused | nobody | stays |
| IndexedDB `margin-images` / store `images` | occlusion image blobs by `imageId`, plus `wallpaper:custom` | images.ts | stays |

`AppData` has **four** arrays. `quizzes` feeds EXP (+20 each in `xp.ts`), so step 1 migrates quizzes too, or every user's EXP would drop.

Other facts that shape the design:
- Every page reads data through `useData()`/`useStore()` (`useSyncExternalStore`) and calls store mutators that return synchronously (`createDeck` returns the deck, `deleteCard` returns `{card, index}` for undo).
- Array order is visible: decks are prepended (newest first), cards appended (`addCards` uses `createdAt: now + i`), reviews and quizzes are appended in time order. `restoreCard` splices back at the old index.
- `Card` has no `updatedAt`; `updateCard` bumps nothing; every study answer rewrites `card.srs`. `Deck.updatedAt` is bumped by card adds and read by Studio (picks the latest deck).
- `deleteDeck` removes the deck, its sub decks and their cards but **keeps reviews**. Reviews are never deleted, so per-day counts only grow.
- `xp.ts`: correct +10, wrong +3, quiz +20, each studied day +15. Level n starts at `50*n*(n-1)`.
- Card categories come from local review history (`latestGrades`). On a second device with no reviews, categories fall back to box (documented limitation, not changed).
- `store.ts` loads data at module import (`const initial = loadData()`), and `main.tsx` renders immediately. `notes.ts` also loads at import.
- Node 24 in this repo; vitest runs in the node environment; no jsdom. `tsconfig.json` includes `vite.config.ts`.

## 1. Architecture

```
pages / components  (unchanged: sync reads, sync mutators)
        |
   lib/store.ts      in-memory snapshot (live records only), useSyncExternalStore
        |  commit(): stamp changes -> emit -> enqueue write (async, never awaited by UI)
   lib/repo/         DataRepository: IdbRepository (Dexie "margin-data") | LocalStorageRepository (legacy/fallback)
        |
   lib/sync/ (step 5) outbox -> RemoteStore (FakeRemote | SupabaseRemote)
```

- **Hydrate once before render.** `main.tsx` calls `hydrate()` (async) then `createRoot().render()`. No top-level await. After that every read is synchronous from memory and no page ever awaits storage or network. Study never waits.
- **Write-through.** `commit()` updates memory and notifies synchronously, then queues a per-record write to the repository. Writes are serialized. Failures map onto the existing `saveError` (`'quota' | 'unavailable'`) so `StorageNotice` keeps working; unsaved changes are kept in memory and retried by `retrySave()` and on the next commit.
- **Per-record writes, never whole-snapshot.** A commit diffs the previous and next snapshot by object identity and writes only changed records. Inside the IndexedDB transaction each put is guarded by a timestamp comparison (`mergeRecord`, last-write-wins), so a stale tab cannot overwrite a newer record.
- **Two tabs.** After a write transaction commits, the tab posts `{type:'changed', from: tabId}` on `BroadcastChannel('margin:data')`. Other tabs wait for their own write queue to drain, re-read from Dexie, and swap the snapshot. If BroadcastChannel is missing, cross-tab refresh is skipped (data is still safe thanks to guarded per-record puts). Dexie `versionchange` (a future schema upgrade in another tab): close the DB and reload the page.
- **Soft delete.** Every record has `deletedAt: number | null`. Deleting writes a tombstone (`deletedAt = updatedAt = now`). The in-memory snapshot holds live records only, so pages never see tombstones. `restoreCard` re-puts the card with `deletedAt: null` and a new `updatedAt`.

## 2. Local data model (step 1)

### 2.1 Record fields (camelCase locally, epoch ms; snake_case `timestamptz` on the server)

| Type | New fields | Rules |
|---|---|---|
| `Deck` | `deletedAt: number \| null` | `createdAt`, `updatedAt` exist. Any change stamps `updatedAt = now`. |
| `Card` | `updatedAt: number`, `progressUpdatedAt: number`, `deletedAt: number \| null` | `updatedAt` = content (type, front, back, occlusion, wrong, deckId). `progressUpdatedAt` = schedule (`srs`, `variantSrs`). They are separate so a study answer on one device never overwrites a text edit on another, and an answer doesn't push card content. |
| `Review` | `createdAt`, `updatedAt` (= `ts`), `deletedAt: null` | immutable, local only |
| `QuizResult` | `createdAt`, `updatedAt` (= `ts`), `deletedAt: null` | immutable, local only |

`AppData` keeps `version: 1` and its shape so pages do not change. Normalization of old records: card `updatedAt = createdAt`, `progressUpdatedAt = max(srs.lastReviewed, variantSrs[*].lastReviewed, createdAt)`; reviews and quizzes `createdAt = updatedAt = ts`; missing `deletedAt` = `null`.

### 2.2 Dexie database `margin-data` (name keeps the `margin` prefix)

```ts
db.version(1).stores({
  decks:   'id, parentId, updatedAt',
  cards:   'id, deckId, updatedAt, progressUpdatedAt',
  reviews: 'id, cardId, deckId, day',
  quizzes: 'id, deckId, day',
  meta:    'key',            // { key, value }: 'idMap', 'migration', later 'deviceId', sync cursors
});
// step 5 adds version(2): outbox: '++seq, &[table+recordId]'
```

Hydrate sort (must reproduce today's order): decks by `createdAt` desc, then id; cards by `createdAt` asc, then id; reviews by `ts` asc, then id; quizzes by `ts` asc, then id. `restoreCard`'s index is respected in memory; after a reload the card sits at its `createdAt` position, which is the same place.

### 2.3 Repository interface (step 1, `src/lib/repo/types.ts`)

```ts
export interface ChangeSet { decks: Deck[]; cards: Card[]; reviews: Review[]; quizzes: QuizResult[] } // full records, tombstones included
export type WriteResult = { ok: true } | { ok: false; reason: 'quota' | 'unavailable' };
export interface DataRepository {
  readonly kind: 'idb' | 'localStorage';
  loadLive(): Promise<AppData>;                         // live records, display order
  write(changes: ChangeSet, live: AppData): Promise<WriteResult>; // idb uses changes (guarded); localStorage writes `live`
}
```
Step 5 extends `IdbRepository` (not the interface pages see) with `getAll(table)` including tombstones, `applyRemote(changes)` and the outbox.

### 2.4 Notes stay in localStorage (decision)
Card notes and deck notes are not in the sync scope (the brief syncs card state and daily totals only), are small, are already synchronous, and have their own store with no cross-dependency. Moving them adds risk for no gain tonight. Step 1 only copies note keys for remapped ids (additive) and adds `reloadNotes()` to `notes.ts`, because `notes.ts` reads its data at import, before the migration runs. Settings, pomodoro and studio keys stay where they are.

## 3. Migration (step 1)

Flag: localStorage `margin:storage`, JSON. Synchronous to read, trivial to roll back.
- `{"backend":"idb","schema":1,"migratedAt":<ms>}`: use IndexedDB.
- `{"backend":"legacy"}`: rollback pin, use `margin:data:v1` exactly like today.
- missing: not migrated yet.

Boot (`hydrate()`):
1. Flag `legacy` -> `LocalStorageRepository` (today's behavior, including the unreadable-data backup). Done.
2. Open Dexie. If IndexedDB is unavailable or opening fails -> `LocalStorageRepository` for this session (flag untouched). If the flag is already `idb`, that repository is read-only (`frozen`: shows `margin:data:v1`, every save reports `unavailable`), because rule 5 says the old key is never written again once migrated. (Step 1 change.)
3. Flag `idb` -> load from Dexie. Done.
4. No flag -> migrate:
   a. Read `margin:data:v1` read-only. Missing -> nothing to copy. Unparsable -> today's recovery (copy raw to `margin:data:unreadable:<ts>`, `loadNotice: recovered`), nothing to copy.
   b. In **one** Dexie rw transaction over all five tables: read `meta.idMap` (existing mappings win), assign a new UUID to every record id that fails the UUID regex, save `idMap`, normalize and remap the records, and put each one only if it is absent or newer by `mergeRecord` (union, last-write-wins). IndexedDB serializes overlapping rw transactions, so two tabs migrating at once produce one id map and no duplicates.
   c. Copy note keys for remapped card/deck ids (copy-if-absent; old keys untouched). Then `reloadNotes()`.
   d. **Verify** by reading back: every legacy record's mapped id exists in Dexie (a tombstone counts as present), stored counts >= legacy counts per table (live counts too on a first migration only, so a re-run after a rollback isn't failed by records deleted in IndexedDB; step 1 change), every stored record deep-equals its normalized legacy source or is newer (cards per group; checked on every run, not only for records written in this run), and the hydrated arrays equal `sortForDisplay(mapped legacy)` for a first migration. If legacy order differs from that sort only among equal timestamps, log it but don't fail.
   e. Pass -> write the `idb` flag, hydrate from Dexie. Fail -> console error, use `LocalStorageRepository` for this session, flag not set, retried next boot.
5. `margin:data:v1` is never written again once the `idb` flag is set (frozen copy).

Rollback: `setStorageBackend('legacy')` (exported from `lib/repo`; also documented as a DevTools one-liner `localStorage.setItem('margin:storage','{"backend":"legacy"}')`), then reload. The app reads `margin:data:v1` again. **Edits made after migration are not in `margin:data:v1` and are not visible while rolled back** (they remain in IndexedDB). Undo the rollback by removing the flag: the union migration runs again, and LWW keeps the newer copy of each record, so neither side's edits are lost (deletions made during the rollback period are not carried over; documented).

## 4. Supabase data model (step 4)

All tables in `public`, RLS on every table, `user_id uuid not null default auth.uid() references auth.users on delete cascade`. Ids for synced records are client-generated UUIDs. Helpers live in schema `private` (not exposed by the API).

| Table | Key columns | Notes |
|---|---|---|
| `profiles` | `id` = auth user id, `display_name` (1-40), `username` unique nullable `^[a-z0-9_]{3,20}$`, `searchable` false, `friend_code` unique (8 chars, server generated), `show_streak/show_level/show_accuracy` true, `show_weekly_cards` false | Created by trigger on `auth.users` insert. Users read only their own row; may update only the listed preference columns (column grants). No email, birthday or school stored. |
| `decks` | `id`, `user_id`, `parent_id` nullable, `name`, `description`, `created_at`, `updated_at`, `deleted_at`, `server_updated_at` | composite FK `(parent_id, user_id) -> decks(id, user_id)` |
| `cards` | `id`, `user_id`, `deck_id`, `type`, `front`, `back`, `occlusion jsonb` (masks, no image), `wrong jsonb`, timestamps as decks | FK `(deck_id, user_id) -> decks(id, user_id)`; size checks |
| `card_progress` | `card_id` pk, `user_id`, `srs jsonb`, `variant_srs jsonb` (text keys), `updated_at` (= local `progressUpdatedAt`), `deleted_at`, `server_updated_at` | FK `(card_id, user_id) -> cards(id, user_id)`; `pg_column_size` caps |
| `daily_stats` | pk `(user_id, day, device_id)`, `cards_reviewed`, `correct`, `quizzes`, `exp_gained` **generated**, `updated_at` | Per device so two devices studying the same day don't overwrite each other; the server sums devices. |
| `guest_claims` | pk `(user_id, device_id)`, `claimed_at`, `days` | one claim per device |
| `friendships` | `id`, `requester_id`, `addressee_id`, `status` pending/accepted/blocked, `blocked_by`, timestamps; unique pair | RPC-only writes |
| `circles` | `id`, `owner_id`, `name` (1-40), `invite_token` unique, timestamps | RPC-only writes |
| `circle_members` | `id`, `circle_id`, `user_id`, `role` owner/member, `joined_at`; unique `(circle_id, user_id)`; max 30 per circle | RPC-only writes |
| `deck_shares` | `id`, `owner_id`, `deck_id`, `token` unique, `title`, `created_at`, `revoked_at` | RPC-only writes |
| `reports` | `id`, `reporter_id`, `target_kind`, `target_user_id` (resolved server side), `target_ref`, `reason`, `details` (<= 500), `created_at` | insert via RPC, reporter reads own |

Time columns: `updated_at` is the client's clock and drives last-write-wins; a trigger clamps it to at most `now() + 5 minutes` so a wrong clock can't win forever. `server_updated_at` is always set by trigger to `now()` and drives the pull cursor.

EXP: `exp_gained` is a stored generated column, `correct*10 + (cards_reviewed-correct)*3 + quizzes*20 + (case when cards_reviewed > 0 then 15 else 0 end)`, the same formula as `xp.ts` summed per day. Clients cannot write it. Level uses `50*n*(n-1)`. Streak, level, total EXP, 30-day accuracy and 7-day cards are computed in SQL from `daily_stats` summed across devices.

**Implausible numbers vs claiming guest history (decision).**
- Normal writes go through `push_daily_stats(device_id, rows)` (security definer): day must be in `[current_date - 7, current_date + 1]` (UTC server date; the 7 days let an offline week sync later, the +1 covers time zones), values per row may only grow, and CHECK constraints cap every row: `0 <= correct <= cards_reviewed <= 5000`, `0 <= quizzes <= 500`, `quizzes <= cards_reviewed`.
- First sign-in uses `claim_guest_history(device_id, rows)` (security definer): once per `(user, device)`, at most 5 claimed devices per user, at most 3650 rows, days between 2020-01-01 and `current_date + 1`, same per-row CHECK caps, `on conflict do nothing` (never overwrites rows already pushed).
- Why: honest guests keep their real history and streak, while the worst a cheater can do is bounded by the same caps a very heavy real learner could hit. Stats are social only (no rewards), so bounded cheating is acceptable; unbounded or retroactive edits after the claim are not possible.
- Streak liveness: the latest active day must be `>= current_date - 2` (UTC), because the server does not store a time zone (minimal data). Friends may see a streak survive up to a day longer than locally. Documented.

Known limitation (by design): local EXP, streak and heatmap come from **local review history** (`xp.ts`, `stats.ts`, unchanged). A second device shows its own local numbers; the server totals (what friends see) cover all devices. `xp.ts` is not changed.

## 5. Sync design (step 5, as built; `docs/briefs/step5.md` overrode the first draft)

- **What syncs:** decks, cards (content), card_progress, daily_stats. **Local only:** reviews, quizzes, notes, images (occlusion cards sync their masks; the image shows "missing" on other devices, which `useImageUrl` already handles), settings, pomodoro, studio layout. Only signed-in users sync (`setSyncAccount`, step 6).
- **Outbox:** Dexie `outbox` (version 2), primary key `${table}:${recordId}`, so enqueue is a plain upsert with `rev + 1`. `IdbRepository.write` enqueues the merge winners in the same transaction as the records, and only once `meta.syncOwner` is set (guests never grow a queue). A card's content change gives `cards`, a schedule change `card_progress`, a review or quiz `daily_stats:<day>`. The record is read at push time, so the newest state goes up. An entry is deleted only if its `rev` is unchanged since it was sent (an edit during a push stays queued). Rows over the SQL limits are held (`too_large`/`invalid`) and never sent until edited.
- **Tombstone stubs:** deletes keep only what sync needs (cards: no text, masks or wrong choices; decks: no description), and the version 2 upgrade stubbed old tombstones, so deleting frees space. No hard purge yet.
- **Push:** phases top-level decks, sub decks, cards, progress, then daily_stats, at most 200 rows per call through `sync_push` (security invoker; strict `updated_at <` LWW). Errors: `network` stops the run and backs off; `auth` stops until `setSyncAccount` is called again; `fk`/`invalid` (and a `42501` while the session is fine, for foreign ids) bisect the batch (at most 40 extra calls per run). For a single bad row, `fk` re-enqueues the parent (deck or card) up to 2 times, then holds it as `foreign` (parent here) or `parent_missing`; `invalid` holds it after 3 attempts. `limit` holds the rows and shows `error: 'limit'`. A `parent_missing` row is released once its parent is stored and no longer held.
- **Pull:** decks, cards, card_progress, each to the end in pages of 500, keyset on `(server_updated_at, id)` from the cursor in `meta.syncCursors`. Each table starts once per run at `cursor.ts - 30 s` (`server_updated_at` is the transaction start, so a late commit lands behind the cursor; Supabase's 8 s `statement_timeout` for `authenticated` makes 30 s ample; re-applying is idempotent). Each page is applied in one transaction with the cursor (which only moves forward; `ts` is stored as the server string). Rows become full records (`mapping.ts`) and go through `mergeRecord`; tombstones are stubbed, and unknown tombstones aren't stored. Progress for a card not here is held for the run, cards are pulled once more, and leftovers are dropped. After a complete pull, live cards of a deleted deck and live sub decks of a deleted parent are tombstoned locally and enqueued (deck deletion wins, as `deleteDeck`). If anything was stored, `announceExternalChange()` reloads this tab and tells the others.
- **Daily stats:** recomputed per local day from local reviews and quizzes, clamped to the server caps. Pushed for days in `[UTC today - 6, UTC today + 1]` (one day tighter than the server), 10 per call; on `invalid` each row goes alone, and refused rows are dropped. **Known limitation:** days older than that window that never got pushed (offline for over a week) are dropped with a console note; the guest claim covers history only once, at first sign-in.
- **Scheduling:** background only, never awaited by pages or `commit()`. Runs on `setSyncAccount`, 2 s after a save, on `online` (backoff reset), on becoming visible when the last success is over 60 s old, and every 5 minutes. `offline` cancels timers. One run per tab (a re-run flag), one tab at a time (`navigator.locks` `margin:sync`, `ifAvailable`; without locks it runs anyway). Status is mirrored to other tabs on `BroadcastChannel('margin:sync')`. Network retries use full jitter: `random(0, min(300 s, 1 s * 2^n))`, n = failures before this one, reset on success.
- **Sign-in merge:** `linkAccount` sets `syncOwner` by compare-and-set in one transaction, resets the cursors, enqueues every deck and card (tombstones included) and every local day, and marks the guest claim pending. It is a union by UUID with LWW per record, and nothing is deleted except by tombstones. `claim_guest_history` sends all local days once (none: no call, so no device slot is used); `claimed` counts as done; `limit` marks it done and enqueues this week's days.
- **Different account on the same browser:** `meta.syncOwner` records the account the local data belongs to. If another account signs in, the state is `blocked`: nothing is pushed or pulled, and local data is never pushed into a different account.
- **Foreign ids (open issue):** step 3 keeps backup UUIDs, so importing someone else's backup can produce ids another account owns. Those decks are skipped by the server, and their cards end held as `foreign`. Ids are not remapped yet.
- `RemoteStore` interface, `FakeServer`/`FakeRemote` (in memory, mirrors the SQL), `SupabaseRemote` (supabase-js, loaded only on demand). `VITE_BACKEND=fake|supabase`, default `fake`. See `docs/API.md`.

## 6. Auth, guest and social (steps 6-7)

- Guest = local profile with a display name only (`meta.profile` in Dexie; no network). Sync, friends, streak sharing, circles and share-by-link show "Sign in to use this".
- Email magic link (`signInWithOtp`). Google sign-in: hidden, disabled button behind a flag. The supabase-js session lives in localStorage under its own `sb-...` key (document it). Sign-out keeps local data.
- Social is online only, signed-in only, with a cached friends list (in `meta`) and clear offline states. All social writes go through security-definer RPCs; other users' UUIDs are never sent to the client (friendship, member and share ids are used as handles).
- **Friends page copy:** `CLAUDE.md` says the Friends copy is fixed, but the user's brief explicitly asks to replace the placeholder, and the user's request wins. Keep the two existing strings verbatim wherever they still fit (for example the "sorri wala pa po :<" line can stay for the "no backend configured" state). `src/content/messages.ts` stays verbatim. Step 7 updates the Friends line in `CLAUDE.md`.
- **As built (step 7):** `src/lib/social/` (types, `SocialApi`, `SupabaseSocial`, `FakeSocialServer`, the store in `index.ts`, share helpers) and `src/lib/nameFilter.ts`. The friends cache lives in localStorage (`margin:social:cache`), not Dexie `meta`, so it renders synchronously like `margin:profile`. The Friends page keeps the two old strings for the `unavailable` state (no accounts in this build); guests see `SignInGate`; signed-in people get friend code and invite link, requests, friends with allowed stats, circles, privacy toggles and share links, read-only from the cache when offline. Decks are shared from the deck page and received at `/share/:token` as a fresh copy through step 3's import. Not built: cancelling an outgoing request, unblocking (no RPCs for either).

## 7. Steps, dependencies and parallelism

| Step | Depends on | Runs in parallel with | Touches |
|---|---|---|---|
| 1 Data layer | - | 4 | `src/lib/store.ts`, `types.ts`, `storage.ts`, new `src/lib/repo/*`, `notes.ts`, `main.tsx`, `vitest.config.ts`, tests |
| 4 Supabase schema | plan only | 1, 2, 3 | `supabase/**`, `docs/DATABASE.md`, `docs/SUPABASE_SETUP.md`, `docs/SECURITY.md` |
| 2 PWA | 1 (boot order in `main.tsx`) | 3, 4 | `vite.config.ts`, `main.tsx` (SW registration only), `index.html`, `public/`, document titles via one central route-title hook (don't edit each page) |
| 3 Import/export | 1 (store API, adds a bulk-import mutator) | 2, 4 | new `src/lib/importExport.ts`, UI in Decks/DeckDetail/Customize |
| 5 Sync | 1, 4 | - | `src/lib/sync/*`, Dexie version(2), store hooks |
| 6 Auth and guest | 4, 5 | - | `src/lib/auth.ts`, small status indicator in Layout |
| 7 Social | 4, 6 | - | `pages/Friends.tsx`, `src/lib/social.ts` |
| 8 Review | all | - | fixes only |

Builders never start dev servers or browsers (port 5173 is strict and may be in use). Only checkers use headless Chrome on port 9223 against `npm run preview` (4173), after `npm run build`.

## 8. Risks

| Risk | Mitigation |
|---|---|
| Migration loses or duplicates data | Old key never written after migration; one rw transaction with persisted id map; verify by ids, counts, fields and order before setting the flag; tests for interrupted and concurrent runs. |
| Rollback hides post-migration edits | Stated plainly; un-rollback re-runs the LWW union so nothing is lost. |
| A stale tab overwrites newer data | Per-record writes guarded by `mergeRecord` inside the transaction; BroadcastChannel refresh. |
| Tab closed mid-write | Writes start in the same tick as the commit; IndexedDB transactions are small. Accepted. |
| Old-code tab still open writes `margin:data:v1` after migration | Those writes aren't picked up. Single user, dev stage; noted in the report. |
| IndexedDB unavailable (private modes) | Fall back to the localStorage path, same as today. |
| Wrong device clocks win LWW | Server clamps `updated_at` to `now() + 5 min`. |
| Free tier (500 MB) | No review events on the server; size CHECKs on text and jsonb; per-user caps (2,000 decks, 20,000 cards) by trigger. |
| Cheating stats | Server-derived EXP, per-row caps, 7-day write window, one capped claim per device. Bounded, not impossible. |
| Leaking minors' data | Searchable off by default, no email or user ids exposed, stats only via flag-respecting definer functions, friends/circle members only. |
| Security-definer mistakes | `set search_path = ''`, fully qualified names, `auth.uid()` checks inside, execute revoked from `public, anon`. RLS tests in `begin; ... rollback;`. |
| Parallel steps clash | Step 2 and 3 split files as in section 7; step 4 touches no `src/` files. |
