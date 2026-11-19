# Database

Two stores: IndexedDB in the browser (source of truth for the app, works offline) and Supabase Postgres (backup, sync and social, signed-in users only). Full reasoning in `docs/BACKEND_PLAN.md`. Steps 1, 4 and 5 keep this file current.

## Browser

### IndexedDB `margin-data` (Dexie), from step 1
| Table | Primary key | Indexes | Synced |
|---|---|---|---|
| `decks` | `id` | `parentId`, `updatedAt` | yes (`decks`) |
| `cards` | `id` | `deckId`, `updatedAt`, `progressUpdatedAt` | content -> `cards`, schedule -> `card_progress` |
| `reviews` | `id` | `cardId`, `deckId`, `day` | no (summed into `daily_stats`) |
| `quizzes` | `id` | `deckId`, `day` | no (counted into `daily_stats.quizzes`) |
| `meta` | `key` | | no: `idMap`, `migration`, later `deviceId`, cursors, `ownerUserId`, `profile` |
| `outbox` (step 5) | `++seq` | unique `[table+recordId]` | queue |

Every record: `id` (UUID), `createdAt`, `updatedAt`, `deletedAt` (epoch ms or null). Cards also have `progressUpdatedAt`.

As built in step 1 (`src/lib/repo/`):
- Stamping (`stamp.ts`): a change sets the time to `max(now, previous + 1)`, so a record's `updatedAt` (and a card's `progressUpdatedAt`) always moves forward, even for two changes in one millisecond. The store's clock never goes back either, so an undo (`restoreCard`) is always newer than the tombstone it replaces. New reviews and quizzes get `createdAt = ts` and `updatedAt` = save time; migrated ones get both `= ts`.
- Tombstones keep the whole record (`{ ...record, deletedAt, updatedAt }`), so deleting does not free space.
- Writes go through `mergeRecord` (`merge.ts`) inside one rw transaction: newer `updatedAt` wins, a tie keeps what is stored; cards merge content (with `deletedAt`) by `updatedAt` and schedule by `progressUpdatedAt`.
- Load order: decks `createdAt` desc, cards `createdAt` asc, reviews and quizzes `ts` asc; ties by `id`.
- `meta` rows: `idMap` (`{ [oldId]: newUuid }` for every non-UUID id ever migrated; never shrinks) and `migration` (`{ firstAt, lastAt, runs }`).
- Migration verify, every run: every legacy id stored (a tombstone counts), stored rows per table >= legacy rows, and each stored record equals its normalized legacy source or is newer (cards per group: content by `updatedAt`, schedule by `progressUpdatedAt`), so a bad copy is never accepted on a later boot. First run only: live rows >= legacy rows and the loaded data equals the legacy data in display order (re-runs follow a rollback, where records edited or deleted in IndexedDB rightly differ).

### localStorage (unchanged keys)
`margin:settings` (read by the inline script before paint, so it stays here), `margin:notes`, `margin:notebook:open`, `margin:notebook:<deckId|all>`, `margin:pomodoro`, `margin:pomodoro:last`, `margin:studio:cards-side`, `margin:studio:split`, `margin:keys` (unused). New: `margin:storage` (backend flag, step 1: `{"backend":"idb","schema":1,"migratedAt":ms}`, `{"backend":"legacy"}` rollback pin, or missing before migration). Frozen after migration: `margin:data:v1` (never written while the flag is `idb`, even when IndexedDB fails to open on a later visit: the app then shows that copy read-only with the "blocking storage" notice).

### IndexedDB `margin-images`
Occlusion image blobs and `wallpaper:custom`. Local only.

## Supabase (step 4)
Migrations in `supabase/migrations/` (forward-only). How to apply: `docs/SUPABASE_SETUP.md`.

| Table | Purpose | Client access |
|---|---|---|
| `profiles` | display name, optional username, friend code, visibility flags | own row: select, update preference columns |
| `decks` | deck content | own rows: select, insert, update (via `sync_push`, RLS applies) |
| `cards` | card content (occlusion masks, no images) | own rows, same as decks |
| `card_progress` | current schedule per card (`srs`, `variant_srs` jsonb) | own rows, same as decks |
| `daily_stats` | per user, day and device: `cards_reviewed`, `correct`, `quizzes`, generated `exp_gained` | own rows: select; writes via `push_daily_stats`, `claim_guest_history` |
| `guest_claims` | one guest-history claim per device | none directly |
| `friendships` | pending / accepted / blocked | own rows: select (blocked rows only to the blocker); writes via RPC |
| `circles`, `circle_members` | groups of up to 30 | own memberships: select; writes via RPC |
| `deck_shares` | revocable share tokens | own rows: select; writes via RPC; content via `get_shared_deck(token)` |
| `reports` | moderation reports | own rows: select; insert via RPC |

Timestamps: `created_at`, `updated_at` (client clock, LWW, clamped to `now() + 5 min`), `deleted_at`, `server_updated_at` (trigger, pull cursor).

Indexes: `(user_id, server_updated_at)` on synced tables, FK columns (`deck_id`, `parent_id`), `daily_stats (user_id, day)`, friendship and membership lookups.

## Policy test plan
`supabase/tests/rls_policies.sql`, run in `begin; ... rollback;`. Creates users A and B, then as each user checks: A can't select, update or soft-delete B's decks, cards, progress, stats, profile; A can't attach a card to B's deck; anon sees nothing; friend stats respect `show_*` flags; non-friends get nothing; share tokens work only while unrevoked; username search returns only searchable users' username and display name; daily caps and the date window reject bad rows. Step 4 writes it in full.
