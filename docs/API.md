# API

Interfaces between the app and its storage/backends. Signatures here are the contract; steps may add members but must update this file.

## Store (pages use only this; unchanged for pages)
`src/lib/store.ts`: `useStore()`, `useData()`, mutators (`createDeck`, `updateDeck`, `deleteDeck`, `addCards`, `addCard`, `updateCard`, `deleteCard`, `restoreCard`, `resetCards`, `restoreSchedules`, `answerStudy`, `recordQuiz`, `dismissLoadNotice`, `retrySave`), `uid()`. All synchronous. New in step 1:
- `hydrate(): Promise<void>`: called once by `main.tsx` before render.
- `reloadFromRepo(): Promise<void>`: re-read after another tab or sync changed IndexedDB. Waits for this tab's queued writes first; skips the swap while this tab has unsaved changes (after a failed write), so they stay on screen.
- `whenSaved(): Promise<void>`: resolves when every queued write has finished (saved or failed). For tests and bulk operations; pages never await it.
- `getSnapshot(): Snapshot`: the current snapshot outside React (what `useStore()` returns).
- `uid()` now always returns a v4 UUID (lives in `lib/repo/uuid.ts`, re-exported by the store).
- After each successful IndexedDB write the store posts `{ type: 'changed', from: tabId }` on `BroadcastChannel('margin:data')`; other tabs call `reloadFromRepo()`. Under the localStorage backend it listens to the `storage` event for `margin:data:v1` instead.

## DataRepository (step 1, `src/lib/repo/`)
```ts
interface ChangeSet { decks: Deck[]; cards: Card[]; reviews: Review[]; quizzes: QuizResult[] }
type WriteResult = { ok: true } | { ok: false; reason: 'quota' | 'unavailable' };
interface DataRepository {
  readonly kind: 'idb' | 'localStorage';
  loadLive(): Promise<AppData>;
  write(changes: ChangeSet, live: AppData): Promise<WriteResult>;
}
```
Also exported: `openRepository(): Promise<{ repo; data; loadNotice }>` (`lib/repo/index.ts`, boot + migration), `setStorageBackend('legacy' | null)` (rollback), `mergeRecord(existing, incoming)` (`lib/repo/merge.ts`, LWW shared with sync; returns `existing` itself when nothing of `incoming` should be stored, else `incoming` or a card merged from both), `stampChanges(prev, next, now)` (`lib/repo/stamp.ts`), `migrateFromLegacy(db, loaded?)` and `verifyMigration(db, legacy, firstRun)` (`lib/repo/migrate.ts`), `normalize`, `sortForDisplay` (`lib/repo/normalize.ts`), `putMerged(table, records)` (`lib/repo/idbRepository.ts`, the guarded put used by writes and the migration; step 5 can reuse it for remote rows).

`LocalStorageRepository(frozen)`: with `frozen = true` (flag is `idb` but IndexedDB failed to open) it reads `margin:data:v1` and refuses every write with `unavailable`, so the frozen copy is never overwritten.

## RemoteStore (step 5, `src/lib/sync/remote.ts`)
```ts
type SyncTable = 'decks' | 'cards' | 'card_progress';
interface Cursor { serverUpdatedAt: string; id: string }
interface RemoteStore {
  push(batch: { decks: RemoteDeck[]; cards: RemoteCard[]; progress: RemoteProgress[] }): Promise<void>;
  pull(table: SyncTable, after: Cursor | null, limit: number): Promise<{ rows: RemoteRow[]; next: Cursor | null }>;
  pushDailyStats(deviceId: string, rows: DailyStatRow[]): Promise<void>;
  claimGuestHistory(deviceId: string, rows: DailyStatRow[]): Promise<{ claimed: number }>;
}
interface DailyStatRow { day: string; cardsReviewed: number; correct: number; quizzes: number }
```
Implementations: `FakeRemote` (in memory, same LWW rules and caps as SQL; used by tests and `VITE_BACKEND=fake`) and `SupabaseRemote` (supabase-js). Remote rows use snake_case and ISO timestamps; mapping lives in one file.

## Supabase RPC (step 4; all `authenticated` only)
| Function | Kind | Purpose |
|---|---|---|
| `sync_push(p_decks jsonb, p_cards jsonb, p_progress jsonb)` | invoker | LWW upsert of own rows |
| `push_daily_stats(p_device_id uuid, p_rows jsonb)` | definer | daily totals, 7-day window, monotonic, capped |
| `claim_guest_history(p_device_id uuid, p_rows jsonb)` | definer | once per device, capped |
| `get_my_stats()` | definer | streak, longest, total EXP, level, 30-day accuracy, 7-day cards |
| `send_friend_request(p_code text, p_username text)` | definer | by friend code or username |
| `respond_friend_request(p_friendship_id uuid, p_accept boolean)` | definer | |
| `remove_friend(p_friendship_id uuid)`, `block_friend(p_friendship_id uuid)` | definer | |
| `list_friends()` | definer | friends and requests with allowed stats |
| `search_profiles(p_query text)` | definer | searchable users only: username, display name |
| `create_circle(p_name text)`, `join_circle(p_token text)`, `leave_circle(p_circle_id uuid)`, `remove_circle_member(p_member_id uuid)`, `rotate_circle_invite(p_circle_id uuid)` | definer | |
| `get_circle(p_circle_id uuid)` | definer | members with allowed stats |
| `create_deck_share(p_deck_id uuid)`, `revoke_deck_share(p_share_id uuid)` | definer | |
| `get_shared_deck(p_token text)` | definer | deck content, no ids or owner data |
| `submit_report(p_kind text, p_ref uuid, p_reason text, p_details text)` | definer | |

Exact argument and return shapes are documented by step 4 in the SQL and here.

## Environment
`VITE_BACKEND=fake|supabase` (default `fake`), `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`. Read in one place (`src/lib/backend.ts`, step 5).
