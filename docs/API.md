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

## Sync (step 5, `src/lib/sync/`)
### Seam for step 6 (`sync/index.ts`)
```ts
interface SyncAccount { userId: string }
setSyncAccount(account: SyncAccount | null): void   // every auth change; null stops sync (local data and outbox stay); the same user again = resume after an auth error
syncNow(): void                                      // "Sync now"
useSyncStatus(): SyncStatus; getSyncStatus(): SyncStatus
getHeldItems(limit = 50): Promise<{ table; recordId; reason: HeldReason; label: string }[]>  // label: deck name, first 40 chars of the front, or the day
interface SyncStatus {
  state: 'off' | 'offline' | 'syncing' | 'synced' | 'error' | 'blocked';
  error?: 'network' | 'auth' | 'limit' | 'other';
  lastSyncedAt: number | null; pending: number; held: number;
}
configureFakeRemote(server: FakeServer): void        // fake backend for every account (DEV fake mode, tests)
configureSyncEnv(env: Partial<SyncEnv>): void        // tests: now, random, isOnline, isVisible, withLock, timers, event targets, announce
whenSyncIdle(): Promise<void>                        // tests
```
One tab syncs at a time (`navigator.locks` `margin:sync`); status is mirrored to other tabs on `BroadcastChannel('margin:sync')`. Without a `setSyncAccount` call nothing runs and supabase-js is never loaded. With the localStorage repository, or the supabase backend without both env values, the state is `off`. The remote is made lazily: `fake` -> `FakeServer.as(userId)`; `supabase` -> `new SupabaseRemote(await getSupabase())`.

Store additions: `onSaved(listener): () => void` (after each successful IndexedDB write that stored something), `announceExternalChange(): Promise<void>` (`reloadFromRepo()`, then `{ type: 'changed' }` on `margin:data`), and `getRepository(): DataRepository | null` (read-only; sync must use the store's own IndexedDB connection and must know when the store fell back to localStorage). `WriteResult` gained an optional `stored` count.

Repository additions: `putMerged` returns `{ record, previous }[]`; `IdbRepository.write` also enqueues outbox entries in the same transaction when `meta.syncOwner` is set; `IdbRepository.applyRemote(table, rows, idOf, build, inside?)` stores records built from pulled rows (never enqueues), running `inside` (the cursor) in the same transaction. `stamp.ts` exports `stubCard`, `stubDeck`, `tombstoneCard`, `tombstoneDeck`.

### RemoteStore (`sync/remote.ts`, rows in `sync/types.ts`)
```ts
type SyncTable = 'decks' | 'cards' | 'card_progress';
interface Cursor { ts: string; id: string }   // ts: server_updated_at exactly as returned; id = card_id for card_progress
interface PushBatch { decks: RemoteDeck[]; cards: RemoteCard[]; progress: RemoteProgress[] }
interface DailyStatRow { day: string; cards_reviewed: number; correct: number; quizzes: number }
interface RemoteStore {
  push(batch: PushBatch): Promise<{ decks: number; cards: number; progress: number }>;
  /** (server_updated_at, id) > after, or server_updated_at >= since when after is null; ordered by both. */
  pull(table: SyncTable, from: { since: string | null; after: Cursor | null }, limit: number): Promise<{ rows; last: Cursor | null }>;
  pushDailyStats(deviceId: string, rows: DailyStatRow[]): Promise<number>;
  claimGuestHistory(deviceId: string, rows: DailyStatRow[]): Promise<number>;
  hasSession(): Promise<boolean>;   // a 42501 from sync_push with a live session is a row error (foreign ids)
}
class RemoteError extends Error { kind: 'network' | 'auth' | 'invalid' | 'fk' | 'limit' | 'claimed' | 'other'; code?: string }
```
Rows are exactly what `sync_push` takes (below); pulled rows add `server_updated_at`. Mapping and limit checks live in `sync/mapping.ts`: epoch ms <-> ISO (microseconds truncate to ms), `parent_id` null <-> no `parentId`, `type ?? 'basic'`, `occlusion`/`wrong` null <-> absent, `variant_srs` `{}` <-> no `variantSrs`, deck `plan` null <-> no `plan` (a pulled deck without a valid plan keeps the stored one; `readPlan` cleans what comes in).

`SupabaseRemote(client)`: `rpc('sync_push' | 'push_daily_stats' | 'claim_guest_history')`. Pull is a select with named columns, `.order('server_updated_at').order(idCol).limit(n)`; the first page uses `.gte('server_updated_at', since)`, later pages `.or(keysetFilter(after, idCol))`, which is `server_updated_at.gt."<ts>",and(server_updated_at.eq."<ts>",<idCol>.gt.<id>)`. Errors go through `toRemoteError(error, status)`: `42501`, `PGRST301`, `PGRST303` and HTTP 401 -> auth; `22023`, `23514`, `23502`, `22P02` -> invalid; `23503` -> fk; `54000` -> limit; `23505` -> claimed; `57014`, thrown fetches and HTTP 0/408/429/5xx -> network; anything else -> other.

`FakeServer(options?: { startMs?, foreignIds?: 'skip' | 'error', persistKey? })`, `server.as(userId): RemoteStore`. It mirrors the SQL: validation, 500-row arrays, parents first, composite FKs, strict `<` LWW after the 5-minute clamp, foreign ids skipped, caps counting tombstones, atomic calls, daily windows, caps and claims. `server_updated_at` is the call's start time on `server.clock` (microseconds; `advance(ms)`). Failure injection: `failNext(op, kind, times?)`, `latency(ms)`, `loseAck(op, times?)`, `delayCommit(op, ms)`, `signOut(userId)`. Inspection: `rows(table)`, `dailyStats(userId?)`, `claims(userId?)`, `userStats(userId)` (as `private.user_stats`), `calls`.

### Outbox (`sync/outbox.ts`, Dexie table `outbox`)
`enqueue(db, items)` (inside a rw transaction; upsert by key, `rev + 1`, resets `attempts`, `fkRetries` and `held`), `itemsForWinners`, `readSendable(db, table)`, `ack(db, sent)` (deletes only entries whose `rev` is unchanged), `patchEntries`, `countOutbox`, `readOwner`.

## Auth and guest (step 6)
### Guest profile (`src/lib/profile.ts`, localStorage `margin:profile`)
```ts
interface Profile { displayName: string }        // '' = no name, shown as "Learner"
getProfile(): Profile; useProfile(): Profile; shownName(p?): string
checkDisplayName(name): { ok: true; name } | { ok: false; message }   // trimmed, 1-40 characters, no control characters
setDisplayName(name): { ok: true } | { ok: false; message }           // "Use 1 to 40 characters." / "Use letters, numbers and spaces only." / "Try a different name." (checkName from nameFilter.ts)
```

### Auth clients (`src/lib/authClients.ts`)
```ts
interface AuthUser { userId: string; email: string }
interface AuthClient {
  getUser(): Promise<AuthUser | null>;   // stored session, no network; throws when it can't be read (offline refresh)
  onChange(cb: (user: AuthUser | null, event: string) => void): () => void;
  sendMagicLink(email, { redirectTo, displayName? }): Promise<{ ok: true } | { ok: false; reason: 'offline' | 'rate_limited' | 'invalid_email' | 'other' }>;
  signInWithGoogle({ redirectTo }): Promise<LinkResult>;          // signInWithOAuth redirect; resolves only when it couldn't start
  signInWithGoogleIdToken(token, nonce): Promise<LinkResult>;     // signInWithIdToken({ provider: 'google', token, nonce }); fake: FAKE_GOOGLE_EMAIL
  signOut(): Promise<void>;              // this browser only
  getDisplayName(): Promise<string | null>;
  updateDisplayName(name): Promise<{ ok: true } | { ok: false; reason: 'offline' | 'rejected' | 'other' }>;
}
```
`SupabaseAuthClient(client)`: `getSession()`; `onAuthStateChange` with the callback deferred by `setTimeout(0)` (supabase-js deadlocks on its own calls awaited inside it); `signInWithOtp({ email, options: { emailRedirectTo, shouldCreateUser: true, data: { display_name }? } })` with errors mapped (offline or `AuthRetryableFetchError` -> offline; 429, `over_email_send_rate_limit`, `over_request_rate_limit` -> rate_limited; `validation_failed`, `email_address_invalid` -> invalid_email); `signOut({ scope: 'local' })`; `profiles` select/update of `display_name` by id (`23514` -> rejected). Imports supabase-js types only.

`FakeAuthClient(server: FakeServer, { persistKey? })`: a "magic link" signs in at once. User ids come from `fakeUserId(email)` (a UUID-shaped hash, stable across devices and reloads, so FakeServer needs no user map). Profile names are kept per client (`nameOf(userId)` for tests) and persisted with the session under `persistKey`.

### Account state (`src/lib/auth.ts`)
```ts
type Account = { status: 'unavailable' } | { status: 'guest' } | { status: 'signed-in'; userId: string; email: string };
useAccount(): Account; getAccount(): Account
initAuth(options?: { client?: AuthClient | null }): Promise<void>   // main.tsx, after the render; tests pass a client
sendSignInLink(email, returnTo?): Promise<{ ok: true } | { ok: false; reason: 'offline' | 'rate_limited' | 'invalid_email' | 'other' }>
signInWithGoogle(returnTo?): Promise<SignInResult>                     // fallback: signInWithOAuth redirect (PKCE)
signInWithGoogleIdToken(token, rawNonce): Promise<SignInResult>        // Google's own button: signInWithIdToken, no navigation
signOut(): Promise<void>
saveDisplayName(name): Promise<{ ok: true } | { ok: false; message }>   // signed in: profile row first, then local
requireAccount(): { allowed: true } | { allowed: false; reason: 'guest' | 'unavailable' | 'offline' }
statusText(status: SyncStatus): string | null                          // the account card's sync words
```
- Client: supabase backend with both env values -> `SupabaseAuthClient`; `fake` in a DEV build -> `FakeAuthClient` over `new FakeServer({ persistKey: 'margin:fake-remote' })`, registered with `configureFakeRemote` (session `margin:fake-session`); otherwise `unavailable`.
- First state is synchronous: `unavailable` when there is no client, else `margin:account` decides signed-in or guest. `initAuth()` starts sync for a cached account at once, then reconciles with `getUser()`: a user -> signed in; null -> guest; a throw -> keep the cache. `onChange`: a user -> signed in; null only with `SIGNED_OUT` -> guest.
- Signed in: cache written, `setSyncAccount({ userId })` (again for the same user only after a sync error), the account's `display_name` copied into `margin:profile` (online, once per sign-in). Guest: cache removed, `setSyncAccount(null)`.
- `sendSignInLink`: email shape and length (<= 254) first, then offline, then `redirectTo: location.origin` and the guest name (if any) as `displayName`.
- Magic link return: after `getUser()` settles, `code`, `error`, `error_code`, `error_description` (query or hash) are removed with `history.replaceState`; an `error_description` shows the error toast "That sign-in link didn't work. ...".

### UI
- The sidebar and phone top bar no longer show a sync indicator; `AccountSection`'s sync line (`statusText`) is the one place that shows sync state and errors.
- `AccountSection` (`components/AccountSection.tsx`): the "Your account" card at the bottom of My Friends (`/friends`) for signed-in people, `id="account"` (avatar, name, email, sync line, Edit name / Sync now / Sign out). Its exported `SignInForm({ heading?, returnTo? })` is the sign-in "member card" shown to guests on My Friends (`returnTo="/friends"`) and on `JoinCircle` ("Sign in to join"). Google first: Google's own button through Google Identity Services (`lib/googleSignIn.ts`: `loadGoogleIdentity()` shared script promise resolving null on error or after 8 s, `makeNonce()` -> `{ raw, hashed }`, `sha256Hex()`), whose credential goes to `signInWithGoogleIdToken(token, rawNonce)` in `lib/auth.ts` (`AuthClient.signInWithGoogleIdToken`, `signInWithIdToken({ provider: 'google', token, nonce })`; the fake client signs in as `FAKE_GOOGLE_EMAIL`), with nothing navigating. The look-alike fallback (fake mode, no `VITE_GOOGLE_CLIENT_ID`, script failed) uses `signInWithGoogle(returnTo)` (`signInWithOAuth`, PKCE redirect). Then the email link form.
- `SignInGate`'s guest line links to `/friends` ("Sign in on My Friends").
- `SignInGate` (`components/SignInGate.tsx`): `<SignInGate feature="Friends">{children}</SignInGate>` renders children when `requireAccount()` allows, else a `.notice` "Sign in to use this" with the reason.

## Social (step 7, `src/lib/social/`)
Online only, signed-in only. Pages use the store in `social/index.ts`; only `supabaseSocial.ts` touches supabase-js (types only, the client comes from `getSupabase()`).

### SocialApi (`social/api.ts`, rows in `social/types.ts`)
One call per method. Every failure is a `SocialError { kind: 'offline' | 'auth' | 'invalid' | 'not_found' | 'limit' | 'other'; code? }` (check it with `isSocialError`, by shape).
```ts
getMyProfile(): Promise<MyProfile>            // from('profiles').select('display_name, username, searchable, friend_code, show_streak, show_level, show_accuracy, show_weekly_cards, accessory').eq('id', userId).single()
updateMyProfile(patch): Promise<void>         // from('profiles').update({ username?, searchable?, show_*?, accessory? }).eq('id', userId)
getMyStats(): Promise<MyStats>                // rpc('get_my_stats'), first row
listFriends(): Promise<FriendRow[]>           // rpc('list_friends')
sendFriendRequest({ code } | { username })    // rpc('send_friend_request', { p_code }) or ({ p_username }), never both -> 'sent' | 'accepted' | 'already_friends'
respondFriendRequest(id, accept)              // rpc('respond_friend_request', { p_friendship_id, p_accept })
removeFriend(id) / blockFriend(id)            // rpc('remove_friend' | 'block_friend', { p_friendship_id })
searchProfiles(query)                         // rpc('search_profiles', { p_query }) -> { username, displayName }[]
listCircles()                                 // from('circles').select('id, name, color, mascot').order('name')
createCircle(name, style?) -> id              // rpc('create_circle', { p_name, p_color?, p_mascot? })
updateCircle(id, name, style)                 // rpc('update_circle', { p_circle_id, p_name, p_color, p_mascot }); owner only
getCircle(id) -> CircleDetail                 // rpc('get_circle', { p_circle_id })
getCircleBoard(id, today) -> CircleBoard      // rpc('get_circle_board', { p_circle_id, p_today }); today = the local day key
listCircleDecks(id) -> CircleDeck[]           // rpc('list_circle_decks', { p_circle_id })
shareDeckToCircle(id, deckId) -> circleDeckId // rpc('share_deck_to_circle', { p_circle_id, p_deck_id })
unshareCircleDeck(circleDeckId)               // rpc('unshare_circle_deck', { p_circle_deck_id })
getCircleDeck(circleDeckId) -> SharedDeck     // rpc('get_circle_deck', { p_circle_deck_id }); same payload as getSharedDeck
rotateCircleInvite(id) -> token               // rpc('rotate_circle_invite', { p_circle_id })
joinCircle(token) -> id                       // rpc('join_circle', { p_token })
leaveCircle(id)                               // rpc('leave_circle', { p_circle_id })
removeCircleMember(memberId)                  // rpc('remove_circle_member', { p_member_id })
listMyShares()                                // from('deck_shares').select('id, deck_id, title, token, created_at, revoked_at').is('revoked_at', null).order('created_at', { ascending: false })
createDeckShare(deckId) -> token              // rpc('create_deck_share', { p_deck_id })
revokeDeckShare(shareId)                      // rpc('revoke_deck_share', { p_share_id })
getSharedDeck(token) -> SharedDeck            // rpc('get_shared_deck', { p_token })
submitReport({ kind, ref, reason, details?, token? })  // rpc('submit_report', { p_kind, p_ref, p_reason, p_details, p_token }); deck_share sends p_ref null
```
`numeric` and `bigint` values arrive as strings or numbers and are converted with `Number()`; null stays null.

Client error mapping, `toSocialError(error, status)` (pure): `navigator.onLine === false` or a thrown `TypeError`/`AbortError` -> `offline`. Then by SQLSTATE: `42501`, `PGRST301`, `PGRST303` -> `auth`; `22023`, `23514`, `23505` -> `invalid` (code kept); `P0002` -> `not_found`; `54000` -> `limit`. The code is checked before the HTTP status, because PostgREST answers `P0002` and `54000` with 500. Then HTTP 0, 408 and 5xx -> `offline`; 401 -> `auth`; 429 -> `limit`; anything else -> `other`. Server messages never reach the UI: each action picks its own words by kind.

`FakeSocialServer(remote: FakeServer, { persistKey? })` mirrors the SQL bodies in memory: `.as(userId)`, `ensureProfile(userId, name?)`, `failNext(method, kind)`, `offline(bool)`, and `reports`. It starts empty: no made-up friends or circles. Decks, cards, stats and the clock come from the `FakeServer` (`rows()`, `userStats()`, `clock`), so a share needs a deck that has synced there.

### Store (`social/index.ts`)
```ts
socialGate(account, online): { mode: 'unavailable' } | { mode: 'guest' } | { mode: 'offline'; userId } | { mode: 'online'; userId }
useSocialGate(); useOnline(); useSocial(): SocialState; getSocialState()
refreshSocial(): Promise<void>                // profile, stats, friends, circles, shares in parallel; one failure doesn't blank the others
useSocialAutoRefresh(enabled)                 // Friends page: on mount, on 'online', on focus after 60 s; no polling
configureSocialApi(factory | null)            // tests; null = choose from the environment again
// actions return { ok: true; value } | { ok: false; kind; code?; message } and reload what they changed:
// sendFriendRequest, respondFriendRequest, removeFriend, blockFriend, searchUsernames, setPrivacy (optimistic, reverts on failure),
// saveUsername (blank clears it and turns search off), createCircle(name, style), updateCircle, loadCircle, loadCircleBoard (by todayKey()), loadCircleDecks,
// shareDeckToCircle, unshareCircleDeck, getCircleDeck, rotateCircleInvite, joinCircle (+ the circle's name), leaveCircle, removeCircleMember, refreshShares, createDeckShare, revokeDeckShare, getSharedDeck, submitReport
formatSavedAt(savedAt, now); savePendingLink(kind, value) /* guests only */; getPendingLink(); clearPendingLink()
extractToken(text); cleanCode(raw); isToken(t); friendInviteLink(code); circleInviteLink(token) (`/join/<token>`); shareLink(token, title?) (`/share/<token>?d=<title>`); copyText(text)
```
- API choice, lazy and per user id (reset when the account changes; a missing API is never kept): supabase with a client -> `SupabaseSocial`; fake in DEV -> one `FakeSocialServer` over `getFakeServer()` from `auth.ts` (persisted under `margin:fake-social`, the profile named with `shownName()`); otherwise none.
- Guests and `unavailable` never call anything. Offline, actions fail at once with "You’re offline. Try again when you’re back online." and refreshes keep what is shown.
- `onAccountChange` (from `auth.ts`) drops the state and the API, and removes the cache, on sign-out or a switch to another user.

### Share helpers (`social/share.ts`, pure)
`shareTitle(name)`: trim, first 40 code points, trim (same as the SQL). `sharedDeckToBackup(shared, { now })` builds a version 1 backup with fresh `uid()`s for the deck, sub decks and cards: the shared deck top-level, sub decks parented to it, cards placed by `deckKey` (unknown keys dropped), `createdAt = now + i`, no `srs`, no images. `prepareSharedCopy(shared, { now })` runs it through `parseBackup` and returns `{ backup, deckId, skipped }`. The page imports it with `importData(planImport(data, { kind: 'backup', backup, keepProgress: false }, ...))`, building it again for every copy.

### Names (`src/lib/nameFilter.ts`, pure)
`BLOCKED_WORDS` (the 17 seeded words, same order; a test compares them with the SQL), `NAME_MAX = 40`, `REPORT_DETAILS_MAX = 500`, `nameProblem(raw)`, `checkName(raw)`, `usernameProblem(raw)`, `checkUsername(raw)`. Same rules as `private.name_allowed`. `profile.ts` `checkDisplayName` uses `checkName`, so display names get the word check too, before any server call.

Circle styles: `CIRCLE_COLORS` (`rust`, `navy`, `peach`, `tan`), `CIRCLE_MASCOTS` (`flower`, `heart`, `sleepy`, `plain`), `toCircleColor(v)` (null when unknown or missing: old circles), `toCircleMascot(v)` (`plain` when unknown). `CircleCard.tsx` `circleColor(circle)` falls back to a hash of the id.

`src/lib/startHere.ts`: `markCodeShared()`, `codeShared()`, `useCodeShared()` (localStorage `margin:friends:start`).

Accessories: `ACCESSORIES` (`none`, `flower`, `heart`, `tophat`, `bow`, `leaf`, `crown`, same list as `profiles_accessory_check`) and `toAccessory(v)` (anything else, including caches from before accessories, reads as `none`).

### UI
`pages/Friends.tsx` (states by `useSocialGate()`), `pages/SharedDeck.tsx` (route `/share/:token`, document title "Shared deck"), `components/FriendRow.tsx`, `CircleCard.tsx` (`CirclePanel`: scene, streak, leaderboard, shared decks, invite link), `Capybara.tsx` (Capi's sprite with an accessory), `ReportDialog.tsx`, `ShareDeckDialog.tsx` (DeckDetail's "Share deck" button, shown unless accounts are `unavailable`).

## Supabase (step 4)
Every function below is executable by `authenticated` only (never `anon`) and raises SQLSTATE `42501` "not signed in" without a session. Call them with `supabase.rpc('name', { p_...: ... })`. All definer functions use `search_path = ''`.

Error codes clients should handle:

| SQLSTATE | Meaning |
|---|---|
| `42501` | not signed in, or no privilege |
| `22023` | bad argument (shape, range, name filter, date window) |
| `P0002` | not found or not allowed (deliberately the same, so nothing is revealed) |
| `54000` | a limit was hit (row counts per call, per-user caps, rate limits, full circle) |
| `23505` | guest history from this device was already claimed |
| `23503` | foreign key: the referenced deck or card isn't on the server yet (sync re-enqueues the parent) |
| `23514` | a CHECK failed (text too long, bad card type, bad `wrong` array, bad username) |

### Pull (plain PostgREST select, RLS applies)
Keyset on `(server_updated_at, id)`; for `card_progress` the id column is `card_id` (so `Cursor.id` means `card_id` for that table):
```
select <columns> from <table>
where server_updated_at > :t or (server_updated_at = :t and id > :id)
order by server_updated_at, id limit :n
```
Name the columns: tables with column grants reject `select *` (see `docs/DATABASE.md`). Tombstones (`deleted_at` not null) are included.

### Sync and stats
**`sync_push(p_decks jsonb, p_cards jsonb, p_progress jsonb) returns jsonb`** (security invoker, so RLS applies). Each argument is a JSON array (null = empty), at most 500 rows each. Keys are snake_case, timestamps ISO 8601 strings, unknown keys ignored. `user_id` always comes from the session, never the payload.
```jsonc
// p_decks
{ "id": "uuid", "parent_id": "uuid|null", "name": "1-200 chars", "description": "<= 2000, default ''",
  "plan": { /* StudyPlan object, <= 4 KB */ } | null /* missing or null keeps the stored plan */,
  "created_at": "iso", "updated_at": "iso", "deleted_at": "iso|null" }
// p_cards
{ "id": "uuid", "deck_id": "uuid", "type": "basic|reversed|cloze|occlusion|mcq|typein (default basic)",
  "front": "<= 20000", "back": "<= 20000", "occlusion": { /* object, <= 32 KB */ } | null,
  "wrong": ["<= 3 strings of <= 2000"] | null,
  "created_at": "iso", "updated_at": "iso (content)", "deleted_at": "iso|null" }
// p_progress
{ "card_id": "uuid", "srs": { /* Srs object */ }, "variant_srs": { "rev": { /* Srs */ } } /* default {} */,
  "updated_at": "iso (= progressUpdatedAt)", "deleted_at": "iso|null" }
```
Order applied: top-level decks, sub decks, cards, progress. Each row is an upsert on its id: a new id is inserted; an existing row of the caller's is overwritten only if the incoming `updated_at` is newer (`updated_at` is first clamped to `now() + 5 min`). `created_at` and `user_id` never change after insert. A row whose id belongs to another account is skipped. Duplicate ids in one array: the newest `updated_at` wins. Returns `{ "decks": n, "cards": n, "progress": n }`, the rows actually inserted or updated (a stale row counts 0 but is still acknowledged). Any invalid row fails the whole call.

**`push_daily_stats(p_device_id uuid, p_rows jsonb) returns integer`**. `p_rows`: up to 10 of `{ "day": "YYYY-MM-DD", "cards_reviewed": int, "correct": int, "quizzes": int (default 0) }`. Every day must be within `[UTC today - 7, UTC today + 1]` and every row within the caps (`0 <= correct <= cards_reviewed <= 5000`, `0 <= quizzes <= 500`, `quizzes <= cards_reviewed`), else `22023` and nothing is written. Upserts by `(user, day, device)` keeping the larger of each value, so a lower value is ignored. Returns the rows written.

**`claim_guest_history(p_device_id uuid, p_rows jsonb) returns integer`**. Same row shape, up to 3650 rows, days from 2020-01-01 to UTC today + 1, same caps. Once per `(user, device)` (`23505` after that) and at most 5 devices per user (`54000`). Never overwrites existing rows. Returns the rows inserted.

**`get_my_stats()`** returns one row: `current_streak int, longest_streak int, total_exp bigint, level int, accuracy_30d numeric (0-1, 3 decimals, null if no reviews in 30 days), cards_7d bigint`. Days are UTC; a streak stays alive while the latest active day is at most 2 days ago.

### Friends
**`send_friend_request(p_code text default null, p_username text default null) returns text`**. Give exactly one (`22023` otherwise). Codes are case-insensitive. A username resolves only for `searchable` profiles; unknown code or username: `P0002`. Own code: `22023`. More than 30 requests in 24 hours (every call that finds a learner counts, including ones later declined): `54000`. Returns `'sent'` (new or already pending from the caller; also returned, with nothing changed, when either side has blocked the other), `'accepted'` (the other person had already asked the caller), or `'already_friends'`.

**`respond_friend_request(p_friendship_id uuid, p_accept boolean) returns void`**. Addressee of a pending request only (`P0002` otherwise). `true` accepts; `false` deletes the pending row.

**`remove_friend(p_friendship_id uuid) returns void`**. Either party of an accepted friendship; deletes the row.

**`block_friend(p_friendship_id uuid) returns void`**. Either party, any status. The row becomes `blocked` by the caller and disappears for the other person. There is no unblock yet.

**`list_friends()`** returns rows `friendship_id uuid, status text, direction text, display_name text, username text, accessory text, current_streak int, level int, total_exp bigint, accuracy_30d numeric, cards_7d bigint`. `direction` is `'incoming'`/`'outgoing'` for pending rows, else null. Stats are filled only for accepted friends and only where the friend allows: `show_streak` -> `current_streak`, `show_level` -> `level` and `total_exp`, `show_accuracy` -> `accuracy_30d`, `show_weekly_cards` -> `cards_7d`; otherwise null. Blocked rows are listed only for the blocker, without stats.

**`search_profiles(p_query text)`** returns up to 10 rows `username text, display_name text`, prefix match on usernames of searchable profiles, case-insensitive, excluding the caller and anyone blocked either way. The query is trimmed and must be 3-20 characters (`22023`).

### Circles
**`create_circle(p_name text, p_color text default null, p_mascot text default null) returns uuid`** (colour and look from `20261128000100`; the one-argument version was dropped): the name is trimmed and must pass the name filter (`22023`); `p_color` one of `rust`, `navy`, `peach`, `tan` (default `rust`) and `p_mascot` one of `flower`, `heart`, `sleepy`, `plain` (default `plain`), else `22023`; at most 10 owned circles (`54000`). The caller joins as `owner`.

**`update_circle(p_circle_id uuid, p_name text, p_color text, p_mascot text) returns void`**: owner only (`P0002` otherwise); same name, colour and look checks (`22023`).

**`rotate_circle_invite(p_circle_id uuid) returns text`**: owner only; returns the new 64-hex token, old links stop working.

**`join_circle(p_token text) returns uuid`**: returns the circle id; idempotent for members; `P0002` for an unknown token; `54000` when the circle has 30 members.

**`leave_circle(p_circle_id uuid) returns void`**: deletes the caller's membership. An owner hands the circle to the longest-standing member, or deletes the circle if alone.

**`remove_circle_member(p_member_id uuid) returns void`**: owner only, not themselves (`22023`).

**`get_circle(p_circle_id uuid) returns jsonb`**: members only (`P0002` otherwise).
```jsonc
{ "id": "uuid", "name": "text", "color": "navy|null", "mascot": "sleepy", "is_owner": true, "invite_token": "64 hex, owner only, else null",
  "members": [{ "member_id": "uuid", "display_name": "text", "username": "text|null", "accessory": "none", "role": "owner|member",
                "is_me": false, "current_streak": 3, "level": 2, "total_exp": 150,
                "accuracy_30d": 0.8, "cards_7d": null }] }
```
Member stats follow the same `show_*` rules as friends (also for the caller's own entry; use `get_my_stats` for the full set).

**`get_circle_board(p_circle_id uuid, p_today date default null) returns jsonb`** (`20261123000100`): members only (`P0002`). `p_today` is the caller's local date (the same basis as `daily_stats.day`); outside UTC today +/- 1 it falls back to the UTC date.
```jsonc
{ "streak": 5,            // consecutive days, since the circle was made (minus a day of slack), on which anyone now in it studied; today not studied yet doesn't break it
  "studied_today": 3,     // members with cards on p_today: a count only
  "week_start": "2026-11-23",
  "weeks": [{ "member_id": "uuid", "week_cards": 96 /* null: hidden by show_weekly_cards (never for the caller) */ }] }
```
Cards are summed Monday..Sunday of `p_today`'s week. Hidden members still count toward `streak` and `studied_today`. No circle total is returned; the page adds up only the numbers it can see.

**`list_circle_decks(p_circle_id uuid) returns jsonb`**: members only. `[{ "id", "title", "card_count", "shared_by" (display name), "is_mine", "can_remove" }]`, newest first; decks deleted by their owner are left out. `card_count` counts what a copy gets (live cards of the deck and its sub decks, no occlusion).

**`share_deck_to_circle(p_circle_id uuid, p_deck_id uuid) returns uuid`**: a member shares their own live top-level deck (`P0002` otherwise, also for sub decks); the title is the name cut to 40 characters and must pass the name filter (`22023`); at most 30 per circle (`54000`); sharing the same deck again returns the existing id.

**`unshare_circle_deck(p_circle_deck_id uuid) returns void`**: the sharer or the circle owner (`P0002` otherwise). Leaving or being removed from a circle also takes your shared decks off it (trigger on `circle_members`).

**`get_circle_deck(p_circle_deck_id uuid) returns jsonb`**: members only; exactly the `get_shared_deck` payload (via `private.deck_payload`), so the copy goes through `prepareSharedCopy` and `importData` like a share link.

### Shares
**`create_deck_share(p_deck_id uuid) returns text`**: own, not deleted deck (`P0002`); the title is the deck name cut to 40 characters and must pass the name filter (`22023`); at most 50 active shares (`54000`). Returns the token. The owner lists shares with `select id, deck_id, title, token, created_at, revoked_at from deck_shares`.

**`revoke_deck_share(p_share_id uuid) returns void`**: owner only; idempotent.

**`get_shared_deck(p_token text) returns jsonb`**: any signed-in user with a valid, unrevoked token for a deck that isn't deleted (`P0002` otherwise). Live content, no ids, user ids, owner name or progress, occlusion cards left out:
```jsonc
{ "deck": { "name": "text", "description": "text" },
  "subDecks": [{ "key": "s1", "name": "text", "description": "text" }],
  "cards": [{ "deckKey": null /* the shared deck */ | "s1", "type": "basic", "front": "text", "back": "text",
              "wrong": ["..."] | null }] }
```
Sub decks are ordered by creation and keyed `s1`, `s2`, ...; cards by creation.

### Reports
**`submit_report(p_kind text, p_ref uuid, p_reason text, p_details text default null, p_token text default null) returns void`**. `p_reason`: `spam`, `harassment`, `inappropriate_name`, `inappropriate_content`, `other`. `p_details` <= 500 characters after trim. At most 20 per 24 hours (`54000`). The caller must be related to the target, else `P0002`:

| `p_kind` | Reference |
|---|---|
| `friend` | `p_ref` = a friendship id the caller can see |
| `circle_member` | `p_ref` = a `member_id` from `get_circle` (not the caller) |
| `circle` | `p_ref` = a circle the caller belongs to and doesn't own |
| `deck_share` | `p_token` = a valid share token; `p_ref` is ignored (pass null), since receivers never see share ids |
| `circle_deck` | `p_ref` = a circle deck id in a circle the caller belongs to, shared by someone else (`20261123000100`) |

The reported user is resolved on the server and never returned.

## Import and export (step 3)
Store: `importData(plan: ImportPlan): ImportResult` (`src/lib/store.ts`). Synchronous, one `commit`. It **plans again** from `plan.source` against the current snapshot (decks may have changed while the preview was open), adds the new decks and cards, bumps `updatedAt` of live decks that received cards, re-sorts decks and cards with `sortForDisplay` (memory order = reload order) and returns `ImportCounts & { deckId? }` (`deckId`: the deck a text import went into). Backup images must be written first with `writeBackupImages(backup)`.

`src/lib/importExport.ts` (no store import, so no cycle):
```ts
type ImportSource = { kind: 'backup'; backup: Backup; keepProgress: boolean } | { kind: 'text'; rows: ParsedRow[]; target: TextTarget };
type TextTarget = { deckId: Id } | { newDeck: { name: string; parentId?: Id } };
interface ImportCounts { decks; cards; duplicates; alreadyThere; unreadable }
interface ImportPlan { source: ImportSource; decks: Deck[]; cards: Card[]; counts: ImportCounts; deckId?: Id }
planBackupImport(data, backup, { keepProgress, today, now }): ImportPlan
planTextImport(data, rows, target, { today, now }): ImportPlan
planImport(data, source, { today, now }): ImportPlan            // what importData calls
parseBackup(text): { ok: true; backup: Backup } | { ok: false; message: string }
writeBackupImages(backup): Promise<{ written; failed }>         // putImage only when absent
exportBackup(data, { deckId?, today, now }): Promise<{ fileName; text; decks; cards }>
exportDecks(data, deckId?)                                       // Export buttons: download + toast
downloadFile(name, blob); cardKey(card); blobToDataUrl(blob); dataUrlToBlob(url); backupFileName(today, deckName?)
cardImageIds(card): string[]                                      // occlusion image + ![](img:id) pictures; export and writeBackupImages use it
```
`src/lib/textImport.ts` (pure): `detectOptions(text, fileName?)`, `parseText(text, options): { rows, unreadable, extraColumns, anki }`.

Rules:
- Ids: UUIDs from a backup are kept (re-import is idempotent); others get a new `uid()` through one map (`parentId`, `deckId` follow). A live deck id merges (live name and description kept); a live card id is skipped (`alreadyThere`); a card whose deck is in neither is `unreadable`; a missing parent, or a parent that is itself a sub deck, makes the deck top-level. A card id that is only a tombstone is imported and wins (new `updatedAt`/`progressUpdatedAt = now`).
- Duplicates: key `type \0 norm(front) \0 norm(back)` (+ `\0 wrong.map(norm).join('\u0001')` for mcq), `norm` = NFC, whitespace runs to one space, trimmed; case-sensitive, markup as written. Text imports check the target deck's own live cards and earlier rows of the same import. Backup imports check new-id cards against the deck's live cards only, so a restore keeps two identical cards that have their own ids. Occlusion cards dedupe by id only.
- Text cards: `id: uid()`, `createdAt: now + i`, `srs: newSrs(today)`. A new deck is only created when at least one card is new.

### Anki packages
`src/lib/anki/` (all pure but `importAnki.ts`, which touches `margin-images`):
```ts
readAnkiPackage(file: Blob): Promise<AnkiPackage>       // { notetypes, decks: id -> path[], notes, cards (did = odid when set), media: name -> zip entry, readMedia(name) }
convertAnki(pkg, { newId, max? = 20000 }): AnkiImport  // { decks: { key, name, parentKey? }[], cards: { deckKey, type, front, back, occlusion? }[], images: media name -> image id, skipped: { sounds, images, empty, tooLong, overLimit }, mergedDecks }
htmlToMarkup(html, { image(src) -> id | null, dropped }): string
openAnki(file): Promise<OpenedAnki>                      // read + convert, record ids made once; AnkiError 'not-anki' | 'empty' | 'unreadable'
saveAnkiImages(opened, onProgress): Promise<{ ids, failed, sizes }>   // sizes of occlusion pictures
ankiBackup(opened, { sizes?, studyPlan? }): Backup      // srs null; without sizes (preview) occlusion cards are counted as they are
rootIds(opened); discardImages(ids)
```
The import is `importData(planBackupImport(data, ankiBackup(opened, { sizes, studyPlan }), { keepProgress: false, ... }))` after `saveAnkiImages`. Pixel occlusion masks become fractions of the saved picture's size; an occlusion card whose picture didn't save is left out (`skipped.records`).

### Backup file, version 1
```jsonc
{ "format": "capis-deck", "version": 1, "exportedAt": "<ISO>", "app": "Capi’s Deck",
  "decks": [ { "id", "name", "description", "parentId"?, "createdAt" } ],          // display order
  "cards": [ { "id", "deckId", "type", "front", "back", "occlusion"?, "wrong"?, "createdAt", "srs", "variantSrs"? } ],
  "images": { "<imageId>": "data:image/png;base64,..." } }
```
Left out on purpose: `updatedAt`, `progressUpdatedAt`, `deletedAt`, tombstones, reviews, quizzes, notes, settings. File name `capis-deck[-<slug>]-YYYY-MM-DD.json`. Import checks: file up to 50 MB; `format` must match and `version` <= 1; deck name 1-200 after trim, description <= 2000; card type one of six, front/back <= 20000, mcq `wrong` exactly 3 strings <= 2000, occlusion shape checked; a bad `srs` resets to new; images must be `data:image/(png|jpeg|webp|gif);base64,` and <= 10 MB. Bad records and images are skipped and counted, never fatal; unknown fields are dropped.

## PWA (step 2)
`vite.config.ts` (vite-plugin-pwa: manifest, precache, SPA navigation fallback; no service worker in dev; the `supabase-[hash].js` chunk is precached only when `VITE_BACKEND=supabase`), `components/PwaUpdates.tsx` (`useRegisterSW`: update toast with Reload, first-install toast), `lib/documentTitle.ts` (`pageTitle(part?)`, `setRouteTitle`, `setTimerTitle`; the Pomodoro title wins while running) and `lib/useRouteTitle.ts` (per-route titles). Icons come from `public/favicon.svg` via `scripts/make_icons.py`.

## Environment
`VITE_BACKEND=fake|supabase` (default `fake`), `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`. Read in one place, `src/lib/backend.ts`: `BACKEND`, `backendConfig(env)` (pure) and `getSupabase(config?)`, which dynamically imports supabase-js and creates one client (`flowType: 'pkce'`, `persistSession`, `autoRefreshToken`, `detectSessionInUrl`) only when the backend is `supabase` and both values are non-empty, else resolves `null`. Types in `src/env.d.ts`.
