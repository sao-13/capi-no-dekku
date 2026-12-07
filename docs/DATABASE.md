# Database

Two stores: IndexedDB in the browser (source of truth for the app, works offline) and Supabase Postgres (backup, sync and social, signed-in users only). Full reasoning in `docs/BACKEND_PLAN.md`. Current as of the end of the overnight build (steps 1-8, six migrations), plus `20261123000100_friends_board.sql` (accessories, circle board, circle decks) and `20261128000100_circle_style.sql` (circle colour and look).

## Browser

### IndexedDB `margin-data` (Dexie), from step 1
| Table | Primary key | Indexes | Synced |
|---|---|---|---|
| `decks` | `id` | `parentId`, `updatedAt` | yes (`decks`) |
| `cards` | `id` | `deckId`, `updatedAt`, `progressUpdatedAt` | content -> `cards`, schedule -> `card_progress` |
| `reviews` | `id` | `cardId`, `deckId`, `day` | no (summed into `daily_stats`) |
| `quizzes` | `id` | `deckId`, `day` | no (counted into `daily_stats.quizzes`) |
| `meta` | `key` | | no: `idMap`, `migration`, `deviceId`, `syncOwner`, `syncCursors`, `guestClaim`, `syncState` |
| `outbox` (version 2, step 5) | `key` (`table:recordId`) | `table` | queue |

Every record: `id` (UUID), `createdAt`, `updatedAt`, `deletedAt` (epoch ms or null). Cards also have `progressUpdatedAt`.

Study plans (optional fields, so older records load unchanged):
- `Deck.plan?` (top-level decks only): `{ style: 'practice'|'steady'|'exam'|'custom', newPerDay, sureness?: 'pretty'|'very'|'super', retention? (0.70-0.97, set in Advanced settings; else from sureness), maxReviewsPerDay?, learningSteps? (minutes), slipAfterCards?, stubbornAfter?, stubbornAction?: 'aside'|'mark', maxIntervalDays? (null = no limit), sidesApart?, tune? (0.5-2), examDate? (DayKey), paused?, offered50?, examPassedSeen?, catchUpFrom?: { day, pile } (a missed-days pile spread over three days, stored on the first answer of its first day) }`. Read through `readPlan()` (`lib/plan.ts`), which drops junk and clamps numbers. It is part of the deck record, so it syncs with the deck and goes in JSON backups (on top-level decks only); share links never carry it.
- `Srs.introduced?`: the DayKey an item got its first study answer (a card's `srs` or a `variantSrs` entry). Reset cards lose it. Paced plans count today's new cards by it.
- Reviews may have `mode: 'practice'` ("Just practice"): the answer is logged for EXP and activity, the schedule doesn't move, and `latestGrades` skips it.

As built in step 1 (`src/lib/repo/`):
- Stamping (`stamp.ts`): a change sets the time to `max(now, previous + 1)`, so a record's `updatedAt` (and a card's `progressUpdatedAt`) always moves forward, even for two changes in one millisecond. The store's clock never goes back either, so an undo (`restoreCard`) is always newer than the tombstone it replaces. New reviews and quizzes get `createdAt = ts` and `updatedAt` = save time; migrated ones get both `= ts`.
- Tombstones are stubs (step 5). Cards keep `id`, `deckId`, `type`, `createdAt` and the schedule (`srs`, `variantSrs`, `progressUpdatedAt`), with `front`/`back` set to `''` and no `occlusion` or `wrong`. Decks keep `name` (the server needs 1-200 chars), with `description: ''`. Reviews and quizzes are never removed. Remote tombstones are stubbed the same way, and one for an id that isn't stored here is not stored. The version 2 upgrade stubbed every existing tombstone. Undo (`restoreCard`) re-adds the live card from memory, which is newer than the stub. There is no hard purge (it would fight the un-rollback re-migration from the frozen `margin:data:v1`), and occlusion image blobs stay in `margin-images` (undo needs them).
- Writes go through `mergeRecord` (`merge.ts`) inside one rw transaction: newer `updatedAt` wins, a tie keeps what is stored; cards merge content (with `deletedAt`) by `updatedAt` and schedule by `progressUpdatedAt`.
- Load order: decks `createdAt` desc, cards `createdAt` asc, reviews and quizzes `ts` asc; ties by `id`.
- `meta` rows: `idMap` (`{ [oldId]: newUuid }` for every non-UUID id ever migrated; never shrinks) and `migration` (`{ firstAt, lastAt, runs }`). Step 5 adds `deviceId` (random UUID made on the first sync, not tied to the person), `syncOwner` (`{ userId, linkedAt }`, set once by compare-and-set, never cleared by sign-out), `syncCursors` (`{ decks, cards, card_progress }`, each `{ ts, id }` or null; `ts` is the server's string), `guestClaim` (`{ userId, status: 'pending' | 'done' }`) and `syncState` (`{ lastSyncedAt }`).
- `outbox` rows (step 5): `{ key, table: 'decks' | 'cards' | 'card_progress' | 'daily_stats', recordId (id or DayKey), rev, attempts, fkRetries, held? }`, with `held` one of `too_large`, `invalid`, `parent_missing`, `foreign`, `limit`. They are written in the same transaction as the records (`IdbRepository.write`), and only once `syncOwner` is set. A deck winner gives `decks:<id>`. A new card gives `cards:<id>` and `card_progress:<id>`; an existing one gives whichever of `updatedAt`/`progressUpdatedAt` moved. A review or quiz gives `daily_stats:<day>`. The migration and pulled rows never enqueue.
- Migration verify, every run: every legacy id stored (a tombstone counts), stored rows per table >= legacy rows, and each stored record equals its normalized legacy source or is newer (cards per group: content by `updatedAt`, schedule by `progressUpdatedAt`), so a bad copy is never accepted on a later boot. First run only: live rows >= legacy rows and the loaded data equals the legacy data in display order (re-runs follow a rollback, where records edited or deleted in IndexedDB rightly differ).

### localStorage (unchanged keys)
`margin:settings` (read by the inline script before paint, so it stays here), `margin:notes`, `margin:notebook:open`, `margin:notebook:<deckId|all>`, `margin:pomodoro`, `margin:pomodoro:last`, `margin:studio:cards-side`, `margin:studio:split`, `margin:studio:docs` (files open in the Card studio: `{ docs: [{ id, name }], active }`, removed when the last one closes), `margin:keys` (unused), `margin:plan:catchup` (`{ day, decks: [id] }`, the decks whose catch-up line Capi said that day; other days are ignored). Legacy, read only when `margin:settings` is missing: `margin:theme` (theme from before Customizations). New: `margin:storage` (backend flag, step 1: `{"backend":"idb","schema":1,"migratedAt":ms}`, `{"backend":"legacy"}` rollback pin, or missing before migration). Frozen after migration: `margin:data:v1` (never written while the flag is `idb`, even when IndexedDB fails to open on a later visit: the app then shows that copy read-only with the "blocking storage" notice).

### localStorage, accounts (step 6)
- `margin:profile`: `{ "displayName": string }`, the guest profile (synchronous so the name renders on first paint; overrides the plan's `meta.profile` in Dexie). Missing or unreadable means no name, shown as "Learner". After sign-in it holds the account's name.
- `margin:account`: `{ "userId": uuid, "email": string }` of the signed-in person, written on sign-in, removed on sign-out. Only a cache so the first render knows "signed in" (offline too); the session itself is supabase-js's.
- `sb-<project-ref>-auth-token` (and `sb-<project-ref>-auth-token-code-verifier` while a PKCE link is pending): written by supabase-js, supabase mode only.
- Cookie `g_state`: set by Google's sign-in script (Google Identity Services) on this origin once a sign-in card has loaded it (supabase mode, guests); Google's own prompt state, never read by the app.
- DEV fake mode only (`npm run dev` with `VITE_BACKEND` unset or `fake`): `margin:fake-remote` (the FakeServer's tables) and `margin:fake-session` (`{ user, names }`, the fake session and fake profile names). Never written by a production build.

Signing out removes `margin:account` and the supabase session only. Decks, the outbox and Dexie `meta.syncOwner` stay, so signing back in with the same account pushes what changed meanwhile, and a different account gets the `blocked` sync state.

### localStorage, social (step 7)
- `margin:social:cache`: `{ "v": 1, "userId": uuid, "savedAt": ms, "profile": MyProfile, "friends": FriendRow[] }` (profile and friends carry `accessory`; older caches without it read as `none`), written after each successful load of the profile and friends list. Only accepted friends and pending requests (names, usernames and allowed stats); no blocked rows, circles, shares or tokens other than the own friend code. Read only when `userId` is the signed-in person; removed on sign-out or a switch to another account.
- `margin:friends:start`: `{ "sharedCode": true }` once the friend code or invite link was copied on this device (Friends "Start here" step 1, `src/lib/startHere.ts`). Not tied to an account.
- `margin:welcomed`: `1` once the landing page (`/welcome`) was shown on this device (`src/lib/welcome.ts`). Without it, and with no saved data, a visit to `/` opens the landing page first (inline script in `index.html`).
- `margin:social:pending`: `{ "kind": "friend" | "circle" | "share", "value": string, "savedAt": ms }`, a link a guest opened before signing in. Expires after 24 hours; removed once used or dismissed.
- DEV fake mode only: `margin:fake-social` (the FakeSocialServer's profiles, friendships, circles, circle decks, shares and reports).

### Cross-tab channels (not storage)
`BroadcastChannel('margin:data')`: the store's "changed" message after each IndexedDB write. `navigator.locks` `margin:sync` (one syncing tab at a time) and `BroadcastChannel('margin:sync')` (sync status mirrored to other tabs).

### IndexedDB `margin-images`
Occlusion image blobs, pictures from Anki imports (keyed by the uid in a card's `![alt](img:<id>)` text; never synced, so other devices show "Picture isn’t in this browser"), `wallpaper:custom`, and `studio:<docId>` (a file open in the Card studio, deleted when its tab is closed). Local only.

## Supabase (step 4)
Migrations in `supabase/migrations/` (forward-only, apply in name order). How to apply and test: `docs/SUPABASE_SETUP.md`. RLS is on for every table, including `private.blocked_words`. `anon` has no privileges on any table or function.

### Synced content (`20261119000200_content.sql`)
Ids are the client's UUIDs. `updated_at` is the client clock (last-write-wins); a trigger clamps it to at most `now() + 5 minutes` and sets `server_updated_at = now()` on every insert and update (pull cursor). Deletes are tombstones (`deleted_at`).

| `decks` | Type | Notes |
|---|---|---|
| `id` | uuid pk | |
| `user_id` | uuid not null | default `auth.uid()`, FK `auth.users` on delete cascade |
| `parent_id` | uuid null | FK `(parent_id, user_id) -> decks (id, user_id)`; not equal to `id` |
| `name` | text not null | 1-200 chars |
| `description` | text not null default `''` | <= 2,000 chars |
| `plan` | jsonb null | `20261205000100_deck_plan.sql`. The study plan (camelCase keys as in `Deck.plan`); a JSON object of at most 4,096 bytes (`decks_plan_check`). `sync_push` keeps the stored plan when an incoming row has none |
| `created_at`, `updated_at` | timestamptz not null | client values |
| `deleted_at` | timestamptz null | tombstone |
| `server_updated_at` | timestamptz not null | trigger only |

Also `unique (id, user_id)`, the target of the composite FKs.

| `cards` | Type | Notes |
|---|---|---|
| `id` | uuid pk | |
| `user_id` | uuid not null | as decks |
| `deck_id` | uuid not null | FK `(deck_id, user_id) -> decks (id, user_id)` |
| `type` | text not null default `basic` | `basic`, `reversed`, `cloze`, `occlusion`, `mcq`, `typein` |
| `front`, `back` | text not null | <= 20,000 chars each |
| `occlusion` | jsonb null | object, `pg_column_size` <= 32 KB (masks and sizes; the image stays local) |
| `wrong` | jsonb null | array of <= 3 strings, each <= 2,000 chars |
| `created_at`, `updated_at`, `deleted_at`, `server_updated_at` | | as decks |

| `card_progress` | Type | Notes |
|---|---|---|
| `card_id` | uuid pk | FK `(card_id, user_id) -> cards (id, user_id)` |
| `user_id` | uuid not null | as decks |
| `srs` | jsonb not null | object (the local `Srs`, camelCase keys kept), <= 2 KB |
| `variant_srs` | jsonb not null default `{}` | object keyed by variant id (`rev`, `c2`, mask ids), <= 16 KB |
| `updated_at` | timestamptz not null | = local `progressUpdatedAt` |
| `deleted_at`, `server_updated_at` | | as decks |

Per-user caps: 2,000 decks and 20,000 cards, tombstones included (they still use storage). A statement-level `AFTER INSERT` trigger checks them over the rows actually inserted, so an upsert that updates an existing row still works at the cap.

### Daily totals (`20261119000300_daily_stats.sql`)
| `daily_stats` | Type | Notes |
|---|---|---|
| `user_id` | uuid not null | default `auth.uid()` |
| `device_id` | uuid not null | random per browser, not tied to the person |
| `day` | date not null | >= 2020-01-01 |
| `cards_reviewed` | int not null | <= 5,000 |
| `correct` | int not null | 0 to `cards_reviewed` |
| `quizzes` | int not null default 0 | 0 to 500, and <= `cards_reviewed` |
| `exp_gained` | int, generated, stored | `correct*10 + (cards_reviewed-correct)*3 + quizzes*20 + 15 if cards_reviewed > 0` |
| `updated_at` | timestamptz not null | server time |

Primary key `(user_id, day, device_id)`. `exp_gained` is per device; totals add the +15 day bonus once per day across devices, like `xp.ts`.

`guest_claims`: `user_id` and `device_id` (primary key together), `claimed_at`, `days` (rows the claim inserted).

Server stats (`private.user_stats`), from `daily_stats` summed across devices per UTC day: `current_streak` (consecutive active days ending at the latest active day; 0 if that day is before `current_date - 2`), `longest_streak`, `total_exp`, `level` (largest n with `50*n*(n-1) <= total_exp`, at least 1), `accuracy_30d` (correct / reviewed over the last 30 days, 3 decimals, null if none), `cards_7d` (reviewed over the last 7 days).

### Social (`20261119000100`, `20261119000400`, `20261119000500`)
| Table | Columns | Notes |
|---|---|---|
| `profiles` | `id` (= auth user id), `display_name` (default `Learner`), `username` (unique, `^[a-z0-9_]{3,20}$`), `searchable` (false), `friend_code` (unique, 8 chars of `A-HJ-NP-Z2-9`), `show_streak`, `show_level`, `show_accuracy` (true), `show_weekly_cards` (false), `accessory` (`none`/`flower`/`heart`/`tophat`/`bow`/`leaf`/`crown`, default `none`, from `20261123000100`), `created_at`, `updated_at` | created by a trigger on `auth.users`; names pass `private.name_allowed` |
| `friendships` | `id`, `requester_id`, `addressee_id`, `status` (`pending`/`accepted`/`blocked`), `blocked_by`, `created_at`, `updated_at` | one row per pair (unique on `least`/`greatest` of the two ids); `blocked_by` is set exactly when blocked |
| `circles` | `id`, `owner_id`, `name`, `invite_token` (64 hex), `color` (`rust`/`navy`/`peach`/`tan`, null on circles made before `20261128000100`), `mascot` (`flower`/`heart`/`sleepy`/`plain`, default `plain`), `created_at`, `updated_at` | at most 10 owned per user; colour and look set by `create_circle` and the owner's `update_circle` |
| `circle_members` | `id`, `circle_id`, `user_id`, `role` (`owner`/`member`), `joined_at` | unique `(circle_id, user_id)`, at most 30 per circle |
| `deck_shares` | `id`, `owner_id`, `deck_id`, `token` (64 hex), `title`, `created_at`, `revoked_at` | FK `(deck_id, owner_id) -> decks`; at most 50 active per user |
| `circle_decks` | `id`, `circle_id`, `sharer_id`, `deck_id`, `title`, `created_at` | `20261123000100`. A member's own top-level deck shared into a circle. FK `(deck_id, sharer_id) -> decks`, unique `(circle_id, deck_id)`, at most 30 per circle; rows go when the sharer leaves or is removed (trigger `circle_members_drop_decks`) |
| `reports` | `id`, `reporter_id`, `target_kind` (adds `circle_deck` in `20261123000100`), `target_ref`, `target_user_id`, `reason`, `details` (<= 500), `created_at` | `target_user_id` resolved by `submit_report`, on delete set null |

`private.blocked_words (word)` holds the server-side name filter list (RLS on, no grants).
`private.friend_request_log (user_id, created_at)` holds one row per friend request that found a learner, for the 30-per-24-hours limit (RLS on, no grants). `send_friend_request` deletes the caller's rows older than a day.

### What clients can read and write directly
With column grants, `select *` fails through PostgREST, so always name the columns.

| Table | select | insert | update | delete |
|---|---|---|---|---|
| `profiles` | own row, all columns | - | own row: `display_name`, `username`, `searchable`, `show_*`, `accessory` | - |
| `decks` | own rows, all columns | own rows, all but `server_updated_at` | own rows: `parent_id`, `name`, `description`, `plan`, `updated_at`, `deleted_at` | - |
| `cards` | own rows, all columns | own rows, all but `server_updated_at` | own rows: `deck_id`, `type`, `front`, `back`, `occlusion`, `wrong`, `updated_at`, `deleted_at` | - |
| `card_progress` | own rows, all columns | own rows, all but `server_updated_at` | own rows: `srs`, `variant_srs`, `updated_at`, `deleted_at` | - |
| `daily_stats` | own rows, all columns | - | - | - |
| `guest_claims` | - | - | - | - |
| `friendships` | rows the caller is party to (blocked rows only for the blocker): `id`, `status`, `created_at`, `updated_at` | - | - | - |
| `circles` | circles the caller owns or belongs to: `id`, `name`, `color`, `mascot`, `created_at`, `updated_at` | - | - | - |
| `circle_members` | own membership rows, all columns | - | - | - |
| `deck_shares` | own rows, all columns | - | - | - |
| `circle_decks` | - | - | - | - |
| `reports` | own reports, all but `target_user_id` | - | - | - |

Everything else goes through the RPCs in `docs/API.md`.

### Indexes
- `decks`, `cards`: `(user_id, server_updated_at, id)` for the pull keyset and RLS; `card_progress`: `(user_id, server_updated_at, card_id)`.
- FKs: `decks (parent_id, user_id)`, `cards (deck_id, user_id)`, `deck_shares (deck_id, owner_id)`; `card_progress` uses its `card_id` primary key.
- `daily_stats` and `guest_claims`: their primary keys (user first).
- `profiles (username text_pattern_ops) where searchable` for prefix search; unique `username` and `friend_code`.
- `friendships`: unique pair, `(requester_id, status)`, `(addressee_id, status)`, `(blocked_by)`.
- `circles (owner_id)`, unique `invite_token`; `circle_members (user_id)`, unique `(circle_id, user_id)`.
- `circle_decks (deck_id, sharer_id)`, `(sharer_id)`, unique `(circle_id, deck_id)`.
- `deck_shares (owner_id, revoked_at)`, unique `token`; `reports (reporter_id, created_at)`, `reports (target_user_id)`.

## Policy tests
`supabase/tests/rls_policies.sql` runs in one transaction that ends in `rollback`. It creates users A, B and C (plus 30 circle fillers) in `auth.users` and switches identity with `set local role` and `request.jwt.claims`. It checks:
1. A's decks, cards, progress, daily stats and profile are invisible to B and to anon; anon can call no function.
2. B can't update or soft-delete A's rows (0 rows), insert rows owned by A, attach cards or progress to A's deck or card, or change A's rows through `sync_push`.
3. No client deletes or truncates; `server_updated_at`, `user_id`, `friend_code`, `profiles.id` and `exp_gained` are not writable; `daily_stats`, `guest_claims`, `friendships`, `circles`, `circle_members`, `deck_shares` and `reports` have no direct writes.
4. `push_daily_stats` window, caps, row limit and monotonic values; `claim_guest_history` once per device with old days; `get_my_stats` streak, EXP, level, accuracy and 7-day cards.
5. Friend stats appear only after acceptance and only as the `show_*` flags allow; non-friends and blocked users see nothing; a request to a blocker looks like a normal send.
6. `search_profiles` finds only searchable users, returns only `username` and `display_name`, and treats `_` literally; the name filter rejects bad display names and usernames.
7. Circles: token only for the owner, members only, owner-only removal, 31st member rejected, invite rotation, owner hand-over.
8. Shares: a valid token works, a revoked one fails, the payload has no ids, owner name or progress, and occlusion cards are left out.
9. RLS on every table in `public` and `private`; anon has no table privileges; clients can't delete.
10. No function in `public` or `private` is executable by anon; every security definer function has `search_path=""`; the private stat helpers (and `deck_payload`, `drop_member_circle_decks`) aren't executable by clients.
11. Accessories (only listed values, shown in `list_friends` and `get_circle`), the circle board (streak and today count include a member who hides weekly cards, whose number is null; no total, no user ids; out-of-range dates fall back), and circle decks (members only, top-level own decks only, sharer or owner removes, leaving takes them along, report path).
12. Circle colour and look: stored by `create_circle` (defaults rust / plain), unknown values rejected, members can read the columns, only the owner can `update_circle` (name filter applies).

It also covers LWW ordering, the `updated_at` clamp, the deck cap, input validation and reports.
