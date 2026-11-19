# Step 7 brief: social (friends, circles, share links, reports)

Builder: Opus. Starts after step 6 is committed. Read first: `CLAUDE.md`, `docs/BACKEND_PLAN.md` section 6, `docs/CODE_STYLE.md`, `docs/SECURITY.md`, `docs/API.md` (Supabase > Friends, Circles, Shares, Reports, and the Auth section step 6 added), `docs/briefs/step5.md` section 10 and `docs/briefs/step6.md`, and the **actual code, which wins over this brief**: `src/lib/backend.ts`, `src/lib/auth.ts`, `src/lib/authClients.ts`, `src/lib/profile.ts`, `src/components/SignInGate.tsx`, `src/components/AccountSection.tsx`, `src/lib/sync/index.ts`, `src/lib/sync/fakeRemote.ts` (`FakeServer`, `userStats`), `src/lib/importExport.ts` (`parseBackup`, `planImport`, `Backup`), `src/lib/store.ts` (`importData`, `getSnapshot`), `src/pages/Friends.tsx` + `.css`, `src/pages/DeckDetail.tsx`, `src/pages/Customize.tsx` + `.css` (`.check`, `.switch`), `src/components/Dialog.tsx`, `src/components/CardContent.tsx` (`CardSummary`), `src/lib/toast.ts`, `src/lib/dates.ts`, `src/lib/useRouteTitle.ts`, `src/App.tsx`, `src/styles/ui.css`, `tokens.css`, `nofluff.css`, and the SQL: `supabase/migrations/20261119000100_base_profiles.sql` (`profiles`, `name_allowed`, `blocked_words`), `20261119000400_social.sql`, `20261119000500_shares_reports.sql`, `20261119000300_daily_stats.sql` (`get_my_stats`).

**Do not change the look of existing UI, study behavior or scheduling.** Reuse existing classes (`.page`, `.page-head`, `.page-lede`, `.section`, `.section-head`, `.section-aside`, `.field`, `.field-label`, `.field-hint`, `.field-error`, `.input`, `.textarea`, `.select`, `.search-field`, `.btn`, `.btn-primary`, `.btn-sm`, `.btn-quiet`, `.btn-danger`, `.btn-row`, `.icon-btn`, `.notice`, `.notice.is-error`, `.notice-title`, `.empty`, `.tag`, `.skeleton`, `.spinner`, `.check`, `.dialog-*`, `.muted`, `.visually-hidden`); tokens only; no new visual language, no new animation. Don't start a dev server or browser. Run `npm run build` and `npm test` (from PowerShell) before handing back. Don't commit. Don't edit `docs/OVERNIGHT_LOG.md`, `CLAUDE.md` (propose lines in your report), `supabase/**`, package files, `vite.config.ts`, `index.html`, step 5's sync internals or step 6's auth internals beyond the small seams named below. No new dependencies.

## Goal
Replace the Friends placeholder with a working social page, online only and for signed-in users:
1. Friend code + copy, invite link, optional searchable username (default off).
2. Friend requests (incoming / outgoing), accept, decline, remove, block, report.
3. Friends list with streak, level/EXP and accuracy, each shown only as that person's `show_*` flags allow (the server already nulls hidden stats).
4. Privacy toggles: `show_streak`, `show_level`, `show_accuracy`, `show_weekly_cards`, `searchable`, username.
5. Circles: create, invite link, join, leave, owner removes members, owner renews the invite link, members see each other's allowed stats.
6. Share a deck by link (revocable). The receiver opens `/share/:token`, previews it and gets a **copy** through step 3's import path.
7. Report button on friends, requests, circle members, circles and shared decks.
8. Length limits and the basic profanity filter mirrored client-side for display names, usernames, circle names and share titles.
9. Clear offline states and a cached friends list.
10. Everything behind a `SocialApi` interface with `SupabaseSocial` and `FakeSocial`; fully testable with `VITE_BACKEND=fake`.

**Quotes:** user-facing strings use the curly apostrophe `’` like the existing app copy ("You’re offline."); this brief writes some with `'` for readability.

**Friends copy:** `CLAUDE.md` says the Friends copy is fixed; the user's brief asks to replace the placeholder, and the user wins. Keep the two existing strings **verbatim** for the "no backend in this build" state (see 6.1). `src/content/messages.ts` stays verbatim (don't add social lines to it).

## File ownership
Create:
- `src/lib/nameFilter.ts`: pure limits + blocked-word filter (section 1).
- `src/lib/social/types.ts`: row types, `SocialError`.
- `src/lib/social/api.ts`: `SocialApi` interface.
- `src/lib/social/supabaseSocial.ts`: `SupabaseSocial` + pure `toSocialError(error, status)`.
- `src/lib/social/fakeSocial.ts`: `FakeSocialServer` + `FakeSocial`.
- `src/lib/social/share.ts`: pure `sharedDeckToBackup()` and `shareTitle()` helpers (section 5).
- `src/lib/social/index.ts`: the social store (`useSocial()`, actions, cache, pending link, gate) (section 4).
- `src/components/ReportDialog.tsx`.
- `src/components/ShareDeckDialog.tsx` (+ `.css` only if existing classes can't do it).
- `src/components/FriendRow.tsx` (one row used by friends, requests and circle members) + `FriendRow.css`.
- `src/components/CircleCard.tsx` (one circle, expandable) + `CircleCard.css` only if needed.
- `src/pages/SharedDeck.tsx` + `SharedDeck.css` only if needed.
- Tests: `src/lib/nameFilter.test.ts`, `src/lib/social/fakeSocial.test.ts`, `src/lib/social/supabaseSocial.test.ts`, `src/lib/social/index.test.ts` (gate + cache + pending link), `src/lib/social/share.test.ts`.

Change:
- `src/pages/Friends.tsx` and `Friends.css`: rewritten (keep `.friends-why` and `.friends-sorry` rules).
- `src/pages/DeckDetail.tsx`: one "Share deck" button and the dialog mount (section 7). Nothing else.
- `src/App.tsx`: one route `<Route path="share/:token" element={<SharedDeck />} />` under `Layout`.
- `src/lib/useRouteTitle.ts`: `/share/:token` -> `pageTitle('Shared deck')` (don't put the token in the title).
- `src/lib/profile.ts`: `setDisplayName` uses `checkName()` from `nameFilter.ts` (adds the word check; keep step 6's two messages, add the third). `AccountSection`'s signed-in name save goes through the same check before calling the server.
- `src/lib/auth.ts` / `authClients.ts`: only if needed, the smallest export so social can reach (a) the DEV `FakeServer` instance (`getFakeServer(): FakeServer | null`) and (b) the current account. Report any seam you add.
- `src/lib/sync/fakeRemote.ts`: only if needed, the smallest **read-only** accessors `FakeSocialServer` needs (live decks/cards of a user, `userStats`). Report it.
- Docs: `docs/API.md` (SocialApi section + client error mapping), `docs/SECURITY.md` (client filter mirrors server, cache, link tokens in URLs), `docs/DATABASE.md` (new localStorage keys), `docs/BACKEND_PLAN.md` section 6 (what was built).

## 1. Names and limits (`nameFilter.ts`, pure)
Mirror `private.name_allowed` exactly, so the client rejects what the server rejects (the server stays the authority; a `22023`/`23514` from it still shows the same message).
```ts
export const BLOCKED_WORDS: readonly string[]  // exactly the 17 seeded words in 20261119000100_base_profiles.sql, same order
export const NAME_MAX = 40;
export type NameProblem = 'length' | 'control' | 'word';
export function nameProblem(raw: string): NameProblem | null   // checks the TRIMMED text
export function checkName(raw: string): { ok: true; value: string } | { ok: false; message: string }
export function usernameProblem(raw: string): 'shape' | 'word' | null  // after trim + lowercase
export function checkUsername(raw: string): { ok: true; value: string } | { ok: false; message: string }
export const REPORT_DETAILS_MAX = 500;
```
- Length counts code points (`[...t].length`, like Postgres `char_length`), 1-40 after trim. Blank -> `length`.
- Control characters: `/[\u0000-\u001f\u007f-\u009f]/` -> `control`.
- Word check: `t.toLowerCase()` with every `_ . - *` removed (same as `translate(lower(t), '_.-*', '')`), then `includes(word)` for each blocked word -> `word`. This blocks some innocent names too (it is a substring check); that matches the server on purpose.
- Username: trimmed and lowercased, `^[a-z0-9_]{3,20}$` -> else `shape`; then the word check.
- Messages (exact): `length` "Use 1 to 40 characters."; `control` "Use letters, numbers and spaces only."; `word` "Try a different name." (never echo the matched word); username `shape` "Use 3 to 20 lowercase letters, numbers or underscores."; username `word` "Try a different username."
- Applies to: display name (profile.ts, AccountSection), username and circle name (Friends), share title (section 5). Report details: `maxLength={500}` on the textarea plus a trimmed-length check.

## 2. Types and the `SocialApi` interface
`types.ts` (camelCase on the client; mapping lives only in `supabaseSocial.ts`):
```ts
interface Stats { currentStreak: number | null; level: number | null; totalExp: number | null; accuracy30d: number | null; cards7d: number | null }
interface FriendRow extends Stats { friendshipId: string; status: 'pending' | 'accepted' | 'blocked'; direction: 'incoming' | 'outgoing' | null; displayName: string; username: string | null }
interface MyProfile { displayName: string; username: string | null; searchable: boolean; friendCode: string; showStreak: boolean; showLevel: boolean; showAccuracy: boolean; showWeeklyCards: boolean }
interface MyStats { currentStreak: number; longestStreak: number; totalExp: number; level: number; accuracy30d: number | null; cards7d: number }
interface CircleSummary { id: string; name: string }
interface CircleMember extends Stats { memberId: string; displayName: string; username: string | null; role: 'owner' | 'member'; isMe: boolean }
interface CircleDetail { id: string; name: string; isOwner: boolean; inviteToken: string | null; members: CircleMember[] }
interface DeckShare { id: string; deckId: string; title: string; token: string; createdAt: string; revokedAt: string | null }
interface SharedDeck { deck: { name: string; description: string }; subDecks: { key: string; name: string; description: string }[]; cards: { deckKey: string | null; type: string; front: string; back: string; wrong: string[] | null }[] }
type ReportKind = 'friend' | 'circle_member' | 'circle' | 'deck_share';
type ReportReason = 'spam' | 'harassment' | 'inappropriate_name' | 'inappropriate_content' | 'other';
class SocialError extends Error { kind: 'offline' | 'auth' | 'invalid' | 'not_found' | 'limit' | 'other'; code?: string }
```
`api.ts`: each method maps to exactly one call. RPC names and parameter names are **exactly** those in the SQL:
```ts
interface SocialApi {
  getMyProfile(): Promise<MyProfile>;          // from('profiles').select('display_name, username, searchable, friend_code, show_streak, show_level, show_accuracy, show_weekly_cards').eq('id', userId).single()
  updateMyProfile(patch: Partial<Pick<MyProfile, 'username' | 'searchable' | 'showStreak' | 'showLevel' | 'showAccuracy' | 'showWeeklyCards'>>): Promise<void>;
                                               // from('profiles').update({ snake_case columns }).eq('id', userId); only granted columns; 23505 on username -> invalid with code '23505'
  getMyStats(): Promise<MyStats>;              // rpc('get_my_stats') -> first row
  listFriends(): Promise<FriendRow[]>;         // rpc('list_friends')
  sendFriendRequest(by: { code: string } | { username: string }): Promise<'sent' | 'accepted' | 'already_friends'>;
                                               // rpc('send_friend_request', { p_code }) or ({ p_username }); never both
  respondFriendRequest(friendshipId: string, accept: boolean): Promise<void>;  // rpc('respond_friend_request', { p_friendship_id, p_accept })
  removeFriend(friendshipId: string): Promise<void>;                           // rpc('remove_friend', { p_friendship_id })
  blockFriend(friendshipId: string): Promise<void>;                            // rpc('block_friend', { p_friendship_id })
  searchProfiles(query: string): Promise<{ username: string; displayName: string }[]>; // rpc('search_profiles', { p_query })
  listCircles(): Promise<CircleSummary[]>;     // from('circles').select('id, name').order('name') (RLS: member circles only; there is no list RPC)
  createCircle(name: string): Promise<string>;                 // rpc('create_circle', { p_name }) -> id
  getCircle(circleId: string): Promise<CircleDetail>;          // rpc('get_circle', { p_circle_id })
  rotateCircleInvite(circleId: string): Promise<string>;       // rpc('rotate_circle_invite', { p_circle_id })
  joinCircle(token: string): Promise<string>;                  // rpc('join_circle', { p_token })
  leaveCircle(circleId: string): Promise<void>;                // rpc('leave_circle', { p_circle_id })
  removeCircleMember(memberId: string): Promise<void>;         // rpc('remove_circle_member', { p_member_id })
  listMyShares(): Promise<DeckShare[]>;        // from('deck_shares').select('id, deck_id, title, token, created_at, revoked_at').is('revoked_at', null).order('created_at', { ascending: false })
  createDeckShare(deckId: string): Promise<string>;            // rpc('create_deck_share', { p_deck_id }) -> token
  revokeDeckShare(shareId: string): Promise<void>;             // rpc('revoke_deck_share', { p_share_id })
  getSharedDeck(token: string): Promise<SharedDeck>;           // rpc('get_shared_deck', { p_token })
  submitReport(r: { kind: ReportKind; ref: string | null; reason: ReportReason; details?: string; token?: string }): Promise<void>;
                                               // rpc('submit_report', { p_kind, p_ref, p_reason, p_details, p_token }); deck_share: p_ref null, p_token set
}
```
- `SupabaseSocial(client: SupabaseClient, userId: string)`: the only social file that touches supabase-js (type import only; the client comes from `getSupabase()`). Named columns everywhere (column grants reject `select *`). `accuracy_30d` arrives as a string or number (numeric): convert with `Number()`, keep `null`. `bigint` likewise.
- `toSocialError(error, status)` (pure, exported, tested): fetch failure / `navigator.onLine === false` / HTTP 0, 408, 5xx -> `offline`; `42501`, `PGRST301`, `PGRST303`, HTTP 401 -> `auth`; `22023`, `23514`, `23505` -> `invalid` (keep `code`); `P0002` -> `not_found`; `54000` and HTTP 429 -> `limit`; else `other`. Never put server messages in the UI; the UI picks text by kind + action.

### FakeSocial (`fakeSocial.ts`)
`new FakeSocialServer(remote: FakeServer, opts?: { persistKey?: string })`, `server.as(userId): SocialApi`. In memory; **mirror the SQL bodies, not just the docs**:
- Profiles keyed by user id, created on first use (`ensureProfile(userId, displayName?)`, display name defaults to "Learner"; the DEV wiring passes the name FakeAuthClient stored). `friend_code`: 8 characters from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, unique. Defaults: `searchable false`, `show_weekly_cards false`, others true. `updateMyProfile` validates like the CHECKs (username shape + `nameProblem`, unique -> `invalid` `23505`).
- `send_friend_request`: exactly one of code/username (`invalid`); code upper-cased + trimmed, username lower-cased + trimmed; > 40 chars -> `not_found`; rate limit 30 requests created by the caller in 24 h checked **before** lookup (`limit`); username only resolves when `searchable`; unknown -> `not_found`; own -> `invalid`; existing pair: blocked -> `'sent'` (no change), accepted -> `'already_friends'`, pending from caller -> `'sent'`, pending from the other -> becomes accepted, `'accepted'`; else insert pending, `'sent'`.
- `respond`: addressee of a pending row only, else `not_found`; decline deletes. `remove_friend`: party of an accepted row; deletes. `block_friend`: party, any status; a row the other blocked -> `not_found`; sets blocked by caller.
- `list_friends`: rows of the caller, blocked only for the blocker; stats only for accepted, from `remote.userStats(friendId)` with each friend's `show_*` applied (`show_level` gates `level` and `totalExp`; `show_weekly_cards` gates `cards7d`). Order: status, display name, id.
- `search_profiles`: trim+lower, 3-20 chars else `invalid`; non `[a-z0-9_]` -> `[]`; prefix match on searchable usernames, excludes caller and blocked pairs either way, sorted, max 10.
- Circles: name trimmed + `nameProblem` (`invalid`); 10 owned (`limit`); 64-hex tokens; `join_circle` bad shape or unknown -> `not_found`, idempotent for members, 30 members -> `limit`; `leave_circle` owner hands over to the earliest joined member or deletes the circle when alone; `remove_circle_member` owner only (`not_found`), self -> `invalid`; `get_circle` members only, `inviteToken` only for the owner, members ordered by join time, stats as friends; `rotate` owner only, old token stops working; `listCircles` member circles by name.
- Shares: the deck must be a live deck of the caller in `remote` (`not_found`; this is also what happens when the deck hasn't synced yet), title = `shareTitle(name)` must pass `nameProblem` (`invalid`), 50 active (`limit`); revoke owner only, idempotent; `get_shared_deck` valid unrevoked token and live deck, live sub decks keyed `s1..` by `(createdAt, id)`, live non-occlusion cards of the deck and its sub decks by `(createdAt, id)`, no ids.
- Reports: kinds/reasons checked (`invalid`), details trimmed <= 500 (`invalid`), 20 per 24 h (`limit`), relation checks as the SQL (friend row visible to caller; member in a circle the caller belongs to, not self; circle the caller belongs to and doesn't own; share by valid token not owned by caller), else `not_found`. Stored in `server.reports` for tests.
- Time: use `remote.clock` if step 5 exposes it, else its own controllable clock, for the 24 h windows.
- Failure injection: `failNext(method, kind)` and `offline(true|false)` (every call throws `offline`).
- Optional `persistKey` (DEV only: `margin:fake-social`); tests don't use it.

## 3. Gate, online state, which API
In `social/index.ts`:
```ts
type SocialGate = { mode: 'unavailable' } | { mode: 'guest' } | { mode: 'offline'; userId: string } | { mode: 'online'; userId: string };
export function socialGate(account: Account, online: boolean): SocialGate   // pure, tested
export function useSocialGate(): SocialGate                                  // useAccount() + an online store (online/offline events, navigator.onLine)
```
- Signed-in and offline is **not** blocked here (unlike step 6's `requireAccount()`), because the page shows the cached list. Guests and `unavailable` use step 6's `<SignInGate>` (its "Sign in to use this" wording is the gate text; don't duplicate it), except the Friends page's `unavailable` state (6.1).
- API choice (lazy, cached per user id, reset on account change): `BACKEND === 'supabase'` and `getSupabase()` non-null -> `new SupabaseSocial(client, userId)`; `fake` in DEV -> `new FakeSocialServer(getFakeServer(), { persistKey: 'margin:fake-social' }).as(userId)` (one server instance per page load); otherwise none (gate is `unavailable` anyway). Tests inject with `configureSocialApi(factory | null)`.
- The default production build imports no supabase-js at startup and makes no social calls. Guests never call the network.

## 4. Social store, cache and pending links (`social/index.ts`)
`useSyncExternalStore` store, no JSX:
```ts
interface SocialState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  profile: MyProfile | null; stats: MyStats | null;
  friends: FriendRow[]; circles: CircleSummary[]; shares: DeckShare[];
  savedAt: number | null;          // when the shown friends/profile were last fetched (cache or live)
  fromCache: boolean;
}
useSocial(): SocialState
refreshSocial(): Promise<void>     // profile, stats, friends, circles, shares in parallel; one failure doesn't blank the others
// actions return { ok: true, ... } | { ok: false; message: string } and refresh what changed
```
Refresh triggers: Friends page mount, `online` event, window focus when the last refresh is over 60 s old, after every action, and a quiet `icon-btn` (RefreshCw, `aria-label="Refresh"`) in the friends section head. No polling.

**Cache** (localStorage `margin:social:cache`, written only by this module):
- `{ v: 1, userId, savedAt, profile, friends }`. Only accepted friends **and** pending rows (no blocked rows, no circle member stats, no shares, no tokens other than the own friend code). Written after each successful `listFriends` + `getMyProfile`.
- Read synchronously at store creation; ignored unless `userId` equals the signed-in user. Bad JSON -> ignored. Removed when the account becomes guest (sign-out) or a different user.
- Shown while the first live load runs (no empty flash) and whenever offline. Staleness line under the friends heading, `.muted`: online + live: nothing; loading from cache: "Updating..."; offline: "You're offline. Showing your friends as of {time}." where `{time}` = `formatSavedAt(savedAt, now)`: under 1 min "just now", under 60 min "{n} minutes ago", same day "today at {h:mm}", yesterday "yesterday", else the short date (`dates.ts` formatter). Pure, exported, tested. No cache and offline: "You're offline. Your friends list will show here once you're back online."

**Pending link** (localStorage `margin:social:pending`, `{ kind: 'friend' | 'circle' | 'share'; value; savedAt }`, expires after 24 h): a guest who opens an invite or share link must sign in first, and the magic link returns to the site root (step 6), so the link is kept. Saved when a guest lands on `?add=`, `?join=` or `/share/:token`; cleared once used or dismissed. When signed in, the Friends page shows a `.notice` "You opened a link before signing in." with `Continue` (applies it as in 6.2 / navigates to `/share/:token`) and `Dismiss`. Never auto-sends a request or auto-joins.

## 5. Share helpers (`share.ts`, pure)
- `shareTitle(deckName)` = trim, first 40 code points, trim (same as the SQL). The Share dialog checks `nameProblem(shareTitle(name))` before calling and shows "This deck’s name can’t be used for a share link. Rename the deck, then try again." on `word`/`length`/`control` (and on server `invalid`).
- `sharedDeckToBackup(shared, { now }): BackupFile`: builds a step 3 backup **with fresh ids** (`uid()` for the deck, every sub deck and every card) so a copy never reuses anyone's ids (this avoids the foreign-id sync problem in the log): the shared deck as a top-level deck, sub decks with `parentId` = the new deck id, cards with `deckId` from `deckKey` (null -> the deck; unknown key -> dropped), `createdAt: now + i` (keeps order), `srs` omitted/invalid so every card starts new, `images: {}`. Then run it through `parseBackup(JSON.stringify(file))`, so step 3's checks (types, lengths, mcq `wrong` exactly 3) apply to remote content; skipped records are counted.
- Import: `importData(planImport(getSnapshot().data, { kind: 'backup', backup, keepProgress: false }, { today: todayKey(), now }))`. The result's new deck id is the fresh top-level id. Each "Add a copy" makes a new copy (fresh ids); the button is disabled after success and the page shows "Added to your decks." with a link "Open the deck". Works offline afterwards like any deck; it syncs as the receiver's own deck.

## 6. Friends page (`pages/Friends.tsx`)
`.page.friends`, `<header className="page-head"><h1>Friends</h1>` + `.page-lede` "Study together. Only friends and people in your circles see your stats." Sections are `.section` with `.section-head h2` and `aria-labelledby`. Single column, `max-width: var(--content-max)`; at 390px everything stacks, `.btn-row` wraps, no horizontal scroll.

### 6.1 States (by `useSocialGate()`)
- `unavailable`: exactly the old content, both strings verbatim: `.friends-why` "Everything in Capi’s Deck lives in this browser, so there’s no way to see anyone else’s streak or share a deck yet." and `.friends-sorry` (`lang="tl"`) "sorri wala pa po :<". Nothing else.
- `guest`: `.page-lede`, then `<SignInGate feature="Friends" />` (renders "Sign in to use this" + the link to Customize). If a pending link was just saved, add `.muted` "We’ll keep your link. Open Friends again after signing in."
- `offline`: sections render from the cache, read only: every action button is `disabled` with a single `.notice` at the top "You're offline. Friends, circles and share links need the internet." Circles and share lists show "Back online to see your circles." / "...your share links."
- `online`: everything below. While the first load has no cache: `.skeleton` rows (existing class), `aria-busy="true"` on the list.
- Load error (not offline): `.notice.is-error` "Couldn't load your friends. Try again in a moment." + `Try again` button. `auth` errors: "Sign in again to use this." with a link to `/customize#account`.

### 6.2 Add a friend (section "Add a friend")
- "Your friend code": the code in a `<span className="friends-code">` (Friends.css: `font-family: var(--font-sans)`, `font-size: var(--fs-xl)`, `user-select: all`; no letter-spacing) with `aria-label` reading the characters spaced ("Friend code: A B C ..."). Buttons `.btn.btn-sm`: "Copy code" (Copy icon) and "Copy invite link" (Link2 icon). Invite link = `${location.origin}/friends?add=${code}`. `.field-hint` "Share it only with people you know."
- Copy: `navigator.clipboard.writeText`; success toast "Copied."; failure toast (error tone) "Couldn't copy. Select the text and copy it yourself." and the text is also in a read-only `.input` for invite links, so it can always be selected.
- Form "Add by friend code": `.field` label "Friend code", `.input` (`autocapitalize="characters"`, `autocomplete="off"`, `maxLength={40}`), submit `.btn.btn-primary` "Send request" (UserPlus). Shows "Sending..." disabled while busy. Results: `sent` toast "Request sent."; `accepted` "You're now friends."; `already_friends` "You're already friends."; errors under the field (`.field-error`, `aria-describedby`): `not_found` "No one has that code. Check it and try again."; `invalid` "That's your own code."; `limit` "You've sent a lot of requests today. Try again tomorrow."; `offline` "You're offline. Try again when you're back online."; other "Couldn't send the request. Try again in a moment."
- `?add=CODE` on load: prefill the field, focus it, show `.muted` "Someone shared their friend code with you. Send a request?"; remove the param with `navigate({ search: '' }, { replace: true })`. Never send automatically.
- "Find by username": `.search-field` (Search icon) labelled "Search usernames", query 3-20 characters, debounced 300 ms, at most one request in flight; results (max 10) as rows "Display name @username" + `.btn.btn-sm` "Add". Under 3 characters: no call, `.muted` "Type at least 3 letters." No results: "No one found. People only show up here if they turn on search." This search always exists; finding **you** needs your own setting (6.6).

### 6.3 Requests (section "Requests", hidden when none)
- Incoming: `FriendRow` with "Accept" (`.btn-primary.btn-sm`), "Decline" (`.btn-sm`), "Block" and "Report" (`.btn-quiet.btn-sm`). Outgoing: `FriendRow` with `.tag` "Waiting" and "Block" (there is no cancel RPC; say nothing about cancelling).
- Accept toast "You're now friends with {name}."; decline is silent (row disappears); block opens a `ConfirmDialog` (below).

### 6.4 Friends list (section "Friends", count in `.section-aside`)
- `FriendRow`: display name (`--fs-md`), `@username` `.muted` when set, then stats as `.tag`s, each only when non-null: streak `Flame` "{n}-day streak" (0 -> "No streak"), level "Level {level} · {totalExp} EXP", accuracy "{round(acc*100)}% right (30 days)", weekly cards "{n} cards this week". All null: `.muted` "Keeps their stats private." Never show placeholders for hidden stats (no "hidden" or dashes: absence reveals nothing beyond the flag).
- Actions per row in a `.btn-row`: "Remove", "Block", "Report" as `.btn-quiet.btn-sm` (Remove/Block open `ConfirmDialog`). On narrow widths they wrap under the name.
  - Remove: title "Remove {name}?", body "You'll stop seeing each other's stats. You can send a new request later.", confirm "Remove".
  - Block: title "Block {name}?", body "They won't see you in their list or be able to send you requests. There's no unblock yet.", confirm "Block".
- Empty: `.empty` with "No friends yet." and "Share your friend code to add someone."
- Your own stats: a small line under the heading from `getMyStats()`: "What friends can see:" followed by the same tags filtered by your own flags (so people understand what is shared). Hide when stats aren't loaded.

### 6.5 Circles (section "Circles")
- List of `CircleCard`s (from `listCircles`). Each is a button header with the circle name and `aria-expanded`; opening it calls `getCircle` (spinner while loading) and shows members as `FriendRow`s (role "Owner" `.tag`, "You" `.tag` for `isMe`) with their allowed stats.
- Owner extras: "Copy invite link" (link `${origin}/friends?join=${inviteToken}`, read-only `.input` + copy), "New invite link" (ConfirmDialog "Make a new invite link?" / "The old link will stop working." / "Make new link" -> `rotateCircleInvite`), per member "Remove" (ConfirmDialog "Remove {name} from {circle}?") and "Report".
- Everyone: "Leave circle" (ConfirmDialog; owner body adds "The member who joined first becomes the owner. If you're the only one, the circle is deleted."). Non-owners: "Report circle" and "Report" on other members.
- Create form: label "Circle name", `maxLength={40}`, `checkName` before calling, submit "Create circle". Errors: name messages from section 1; `limit` "You can own up to 10 circles."; created -> the new circle opens and its invite link is shown.
- Join: `?join=<token>` on load (64 hex, else ignore): `.notice` "You've been invited to a circle." + `Join` (`.btn-primary.btn-sm`) and `Not now`; the param is removed either way. Also a small form "Join with an invite link" (paste the link or token; extract the 64-hex token). Errors: `not_found` "This invite link doesn't work. Ask for a new one."; `limit` "This circle is full (30 people)." Success toast "You joined {name}." (name from `getCircle` after joining).
- Empty: `.muted` "Make a circle for your class or study group, then share its invite link."

### 6.6 Privacy (section "Privacy")
- Checkboxes with the existing `.check` class (it lives in `Customize.css`, already global and already reused by `ImportDialog`): "Show my streak", "Show my level and EXP", "Show my accuracy", "Show how many cards I studied this week". Each saves immediately via `updateMyProfile` (optimistic; on failure revert and toast "Couldn't save that. Try again."). Disabled offline. `.field-hint` "Only friends and people in your circles see these."
- Username: `.field` "Username (optional)", `.input` with `@` shown as a `.muted` prefix text before it, `maxLength={20}`, save button "Save username"; `checkUsername` first; server `invalid` with `23505` -> "That username is taken."; clearing the field sets `username: null` (and forces `searchable: false`).
- "Let people find me by username" `.check`, default off, disabled until a username is saved, hint "Off by default. When it's on, anyone signed in can find your username and name."

### 6.7 Your share links (section "Share links", only when there are active shares)
Rows: title, created date (`formatShortDate`-style from the ISO), "Copy link", "Stop sharing" (ConfirmDialog "Stop sharing {title}?" / "The link stops working. Copies people already made stay with them." / "Stop sharing"). Revoked rows disappear.

### 6.8 `FriendRow`
`<li>` in a `<ul role="list">`: name block, tags, actions. `FriendRow.css`: flex with wrap, `gap: var(--s2)`, `padding: var(--s2) 0`, `border-bottom: 1px solid var(--border)`; tokens only.

## 7. Share a deck (`DeckDetail.tsx`, `ShareDeckDialog.tsx`)
- Button: in `.deck-admin`, right after "Export deck": `<button type="button" className="btn btn-quiet"><Share2 size={16} aria-hidden="true" />Share deck</button>`. Rendered when the account status is not `unavailable` (so the default build's deck page looks exactly as today). Shown for top-level and sub decks.
- Dialog (`Dialog`, title "Share {deck name}"):
  - guest: `<SignInGate feature="Sharing" />`; offline: "You're offline. Sharing needs the internet."
  - signed in: `.muted` "Anyone signed in with the link can add their own copy. Changes you make later won't reach copies people already added." If the deck tree has occlusion cards: `.muted` "Image cards aren't shared." If sync status has `pending > 0` or isn't `synced`: `.notice` "Your latest changes haven't synced yet, so the link may show an older version." and call `syncNow()`.
  - Existing active links for this deck (from `listMyShares`, filtered by `deckId`): read-only `.input` + "Copy link" + "Stop sharing". Else button "Make a share link" (`.btn-primary`) -> `createDeckShare(deck.id)` -> show the link (`${origin}/share/${token}`) + copy.
  - Errors: name check (section 5); `not_found` "This deck hasn't synced yet. Wait until it says Synced, then try again."; `limit` "You have 50 share links. Stop sharing one first."; offline / other as in 6.2.

## 8. Received link (`pages/SharedDeck.tsx`, route `/share/:token`)
- Token not 64 hex -> "This link doesn't work." (no call). Guest / unavailable -> save pending (guest only) + `SignInGate`. Offline -> "You're offline. Open this link again when you're back online."
- Online: `getSharedDeck(token)`, then `.page-head` with breadcrumb `ArrowLeft` "All decks" (`/decks`), h1 = deck name (plain text), description `.page-lede`, summary "{n} cards" (+ ", {m} sub decks"), preview of the first 5 cards through `CardSummary` (build `Card`-shaped objects from the validated backup; never `dangerouslySetInnerHTML`), `.muted` "You'll get your own copy. Your progress starts fresh.", buttons "Add a copy to my decks" (`.btn-primary.btn-lg`, `CopyPlus`) and "Report" (`.btn-quiet`, `Flag`). `not_found` -> `.empty` "This link doesn't work. It may have been switched off." with a link to My decks. After adding: toast "Added {name} to your decks." and the "Open the deck" link.
- Don't put the token into the document title, logs or toasts.

## 9. Report dialog (`ReportDialog.tsx`)
Props `{ open, onClose, target: { kind; ref: string | null; token?: string; name: string } }`. Title "Report {name}". `.field` "What's wrong?" with a `.select`: Spam (`spam`), Bullying or harassment (`harassment`), Inappropriate name (`inappropriate_name`), Inappropriate content (`inappropriate_content`), Something else (`other`). `.textarea` "Anything else? (optional)", `maxLength={500}`, live count `.field-hint` "{n} of 500". `.dialog-actions`: "Cancel" and "Send report" (`.btn-primary`). Success: close + toast "Thanks. Your report was sent." For friends add `.muted` "You can also block them." Errors: `limit` "You've sent a lot of reports today. Try again tomorrow."; `not_found` "This can't be reported anymore."; offline/other as usual. Targets: friend/request -> `friend` + `friendshipId`; circle member -> `circle_member` + `memberId`; circle -> `circle` + circle id; shared deck -> `deck_share`, `ref: null`, `token`.

## 10. Accessibility, No fluff, motion
- Real buttons and labels; every icon-only button has `aria-label`; focus returns to the opener after dialogs (Dialog already does this). Lists use `<ul>`/`<li>`; counts in headings use `.section-aside`.
- One `visually-hidden` `aria-live="polite"` region on the page for results of actions that don't move focus (request sent, accepted, removed); toasts still show.
- No new animation; nothing needs a No fluff guard. Don't use pixel sprites or Capi here. Contrast: only existing text tokens; `.tag` on `--surface` is already checked.
- Mobile 390px: check by reading the CSS (no browser in this step): no fixed widths, inputs `width: 100%`, code + buttons wrap.

## 11. Tests (vitest, node; FakeServer + FakeSocialServer; no network)
1. `nameFilter.test.ts`: every blocked word blocked, with case and `_ . - *` separators (`F.u_c-k`); innocent names pass ("Capi", "カピバラ", "Study group 3", 40 emoji); 0, 41 code points, blank and control characters fail; trim applied; usernames shape + word; messages exact. **Drift guard**: import the SQL as text with Vite's raw import (`import sql from '../../supabase/migrations/20261119000100_base_profiles.sql?raw'`; typed by `vite/client`, works in vitest). Don't use `node:fs`: there is no `@types/node` and `npm run build` typechecks tests. Then extract the words from the `insert into private.blocked_words` statement and assert they equal `BLOCKED_WORDS`.
2. `fakeSocial.test.ts`, flows across users A, B, C on one `FakeServer` (seed decks via `remote.as(user).push` and stats via `pushDailyStats`):
   - code request -> B sees incoming, A outgoing -> accept -> both accepted; mutual request auto-accepts; already friends; own code `invalid`; unknown `not_found`; 31st request in a day `limit` (and the limit fires before lookup).
   - stats follow flags: B turns `showLevel` off -> A sees `level` and `totalExp` null, streak still shown; `cards7d` null by default.
   - username: not searchable -> search empty and request by username `not_found`; searchable -> found; taken username `invalid` `23505`.
   - block: B blocks A -> A's list no longer has the row, A's new request returns `'sent'` and changes nothing, search hides both ways; decline deletes; remove deletes then a new request works.
   - circles: create, 11th owned `limit`, join by token (idempotent), 31st member `limit`, members see each other's allowed stats, only owner gets `inviteToken`, rotate kills the old token, owner removes a member (not self), owner leaves -> earliest member becomes owner, last member leaves -> circle gone, non-member `getCircle` `not_found`.
   - shares: create on a live synced deck -> receiver gets name, sub decks keyed, cards ordered, occlusion left out; unsynced/deleted deck `not_found`; revoke -> `not_found`; 51st active `limit`; title over 40 is cut.
   - reports: each kind needs the relation; deck_share by token; 21st in a day `limit`; details 501 `invalid`.
3. `supabaseSocial.test.ts`: a stub client records calls; table-driven assertions that every method calls the exact RPC name with the exact `p_*` keys (and `send_friend_request` never sends both), selects use named columns, numeric strings convert; `toSocialError` for every code in section 2.
4. `index.test.ts`: `socialGate` for unavailable/guest/offline/online; guest makes no API call; cache saved after a refresh, loaded for the same user only, ignored for another user, removed on sign-out, bad JSON tolerated, blocked rows never cached; `formatSavedAt` cases; offline refresh keeps the cached friends and sets `fromCache`; pending link saved for guests, expires after 24 h, cleared after use.
5. `share.test.ts`: `sharedDeckToBackup` -> `parseBackup` -> `planImport`: all ids are new UUIDs (none equal across two runs), sub decks parented to the new deck, cards in order and new (`reps 0`), mcq with 3 wrong answers kept, an mcq with 2 wrong answers and a card with an unknown `deckKey` skipped and counted, `shareTitle` cut at 40 code points; `importData` on a fresh store adds the copy and returns counts.
6. Existing suites still pass.

## Acceptance
- `npm run build` and `npm test` pass; no new dependencies.
- Default build (`VITE_BACKEND` unset): Friends shows exactly the old two strings, the deck page has no Share button, no network calls, supabase-js not imported at startup. `VITE_BACKEND=fake` in DEV: the whole page works against the fake.
- Guests send nothing; every social feature says "Sign in to use this" through `SignInGate`. Offline: cached friends with the staleness line, every action disabled, no spinners that never end.
- Every RPC call uses the SQL's exact name and parameters; no other users' UUIDs are requested or stored; no tokens in titles, logs or toasts.
- Study and quiz never wait on social; nothing social runs in `FocusLayout`.
- New localStorage keys only `margin:social:cache`, `margin:social:pending` and (DEV fake) `margin:fake-social`, documented in `DATABASE.md` and `SECURITY.md` (the cache holds friends' names and allowed stats in this browser until sign-out).
- Report: files changed, seams added to step 5/6 files, decisions, open items (no cancel for outgoing requests, no unblock, link tokens appear in the URL and browser history, share content is live until revoked), and the lines you propose for `CLAUDE.md` (Friends page, Layout/routes `/share/:token`, DeckDetail Share button, Storage keys, Features).
