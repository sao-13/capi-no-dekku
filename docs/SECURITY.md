# Security

Short rules every step follows. Step 8 reviews the branch against this file. Later steps extend it; they don't loosen it without saying why.

## Secrets
- Only the public **publishable/anon** key and the project URL may be in the client, and only through `.env.local` (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`). `.env.local` is git-ignored. Never print, log, commit or copy its values into docs, tests, logs or messages.
- Never use, request or store the `service_role`/secret key, database passwords or access tokens anywhere in this repo.
- Docs use placeholders (`https://your-project-ref.supabase.co`, `sb_publishable_...`). No real project refs or keys in any file.
- Before every commit the dispatcher scans the diff for keys (`sb_secret`, `service_role`, `eyJ`, `sbp_`, `.supabase.co` with a real ref).

## Data we collect (minimal, privacy by default)
Many learners are under 18. Collect the least that makes the feature work.
- Server stores: email (inside Supabase Auth only), display name, optional username, friend code, visibility flags, decks, cards, current card progress, daily totals per device, friendships, circles, share links, reports.
- Never stored on the server: individual review events, quiz history, notes, images, settings, age, birthday, school, location, analytics or tracking ids. No ads. The one third-party script is Google's sign-in button (Google Identity Services, `accounts.google.com/gsi/client`), loaded only by the sign-in card (below).
- Defaults: `searchable = false`, `show_weekly_cards = false`. Streak, level and accuracy are visible **only** to accepted friends and fellow circle members, and each can be turned off.
- Other users' emails and user UUIDs are never returned to a client. Social functions return display name, username and allowed stats, keyed by friendship/member/share ids.
- Guests send nothing to our servers. Besides Vercel Web Analytics page views, the only outside request a guest's page makes is loading Google's sign-in button while the sign-in card is on screen (supabase build with `VITE_GOOGLE_CLIENT_ID`, online); Google gets that visit under its own policy. `VITE_BACKEND=fake` (default) makes no network calls.

## Row Level Security
- RLS is enabled on **every** table in `public` and `private` (`private.blocked_words`, `private.friend_request_log`), including join and log tables. A table without RLS fails review.
- Policies target `to authenticated` and compare against `(select auth.uid())`. Nothing is granted to `anon`.
- Users read and write only their own rows (`user_id = (select auth.uid())`), with `with check` on insert and update.
- Social tables (`friendships`, `circles`, `circle_members`, `circle_decks`, `deck_shares`, `reports`, `daily_stats`, `guest_claims`) have **no** direct insert/update/delete privileges for clients. All writes go through RPC functions.
- `profiles`: users select their own row and update only the preference columns (column-level grants). The row is created by a trigger.
- Cross-table ownership is enforced with composite foreign keys (`(deck_id, user_id) -> decks(id, user_id)`), so nobody can attach rows to someone else's deck.
- Supabase grants new `public` tables and functions to `anon` and `authenticated` by default, and Postgres grants function execute to `PUBLIC`. Every migration therefore revokes all from `public, anon, authenticated` first and then grants back exactly what is listed in `docs/DATABASE.md` ("What clients can read and write directly"). Server-owned columns are protected by column-level grants, not only by triggers.
- Column-level select grants hide other users' UUIDs even where RLS lets a row through: `friendships` exposes only `id, status, created_at, updated_at`; `circles` only `id, name, color, mascot, created_at, updated_at` (no `owner_id`, no `invite_token`); `reports` everything but `target_user_id`.
- Deletes are soft (`deleted_at`). Clients get no `delete` or `truncate` privilege on any table; account deletion cascades from `auth.users`. The only hard deletes happen inside RPCs, each removing a row that is not user content:
  - `respond_friend_request(id, false)` deletes a **pending** friendship row (declining a request).
  - `remove_friend(id)` deletes an **accepted** friendship row (either party may later send a new request).
  - `leave_circle` and `remove_circle_member` delete a membership row; `leave_circle` by an owner who is the last member deletes the circle.
  - `unshare_circle_deck` deletes a `circle_decks` link row (the deck and any copies stay), and the `circle_members` delete trigger removes the leaving member's link rows in that circle.
  - `send_friend_request` deletes the caller's own `private.friend_request_log` rows older than 24 hours (rate-limit bookkeeping).
  - Blocked friendship rows are never deleted (there is no unblock yet), so a block can't be lifted by the blocked person.

## What the client may never write
- `user_id`/`owner_id`/`reporter_id` of another user (defaults to `auth.uid()`, checked by RLS).
- `server_updated_at`, `friend_code`, `profiles.id`, `created_at` on profiles.
- `exp_gained` (generated column), streak, level, accuracy (computed by SQL).
- `daily_stats` outside `[current_date - 7, current_date + 1]`, decreasing values, or values above the caps (except the one capped guest claim per device). `push_daily_stats` also rejects a push that takes a day's total across all devices above 5000 cards or 500 quizzes, so new device ids can't inflate EXP.
- Friendship status, circle membership or roles, share tokens, report target user ids (resolved server side).

## Security-definer functions
- Only when RLS alone can't express the rule (cross-user reads with visibility flags, social writes, claims).
- Always `security definer set search_path = ''`, every name schema-qualified (`public.x`, `auth.uid()`, `pg_catalog` functions).
- First line checks the caller: `if (select auth.uid()) is null then raise exception 'not signed in'`. Three definer helpers in `private` can't, because they run where no user is signed in or must answer instead of failing:
  - `private.handle_new_user()`: the `auth.users` insert trigger (signup has no session). Not callable: execute revoked from everyone.
  - `private.name_allowed(text)`: used by CHECK constraints (also during signup); definer only so it can read `private.blocked_words`. Read-only, returns a boolean.
  - `private.is_circle_member(uuid)`: used by the `circles` select policy; returns false without a session.
- `revoke execute on function ... from public, anon;` then `grant execute ... to authenticated` only for functions clients call. Helpers live in schema `private` (not exposed by the API). `authenticated` has usage on `private` and execute only on the three helpers that CHECK constraints or policies call (`name_allowed`, `valid_wrong`, `is_circle_member`). `private.user_stats` and `private.shared_stats` are not executable by clients; the friend and circle RPCs call them and apply the `show_*` flags.
- `sync_push` is security **invoker**: RLS and the column grants apply to every row it writes.
- Errors don't reveal existence: an unknown, revoked or not-allowed target answers `P0002` the same way. A friend request to someone who blocked you (or whom you blocked) returns `'sent'` and changes nothing. A username resolves (search or friend request) only when the profile is `searchable`, so a private username can't be confirmed by guessing. Rate limits are checked before the target is looked up.
- Validate every argument (lengths, ranges, row counts); return only the columns the caller may see.
- Rate limits inside functions where abuse is cheap (friend requests, reports, circles, shares).

## Input limits
Display name, circle name, share title: 1-40 chars after trim, no control characters, basic blocked-word check (client and server). Username: `^[a-z0-9_]{3,20}$`. Card text: <= 20,000 chars per side. Report details: <= 500 chars. Per user: 2,000 decks, 20,000 cards.

Server values (enforced by CHECK constraints and RPCs):
- Names: `private.name_allowed` rejects text over 40 characters, blank after trim, with control characters, or containing a word from `private.blocked_words` after lowercasing and removing `_ . - *`. The seeded list is short and conservative (strong English slurs and profanity plus a few Filipino ones) to avoid blocking innocent names; it applies to display names, usernames, circle names and share titles. Signup metadata that fails falls back to "Learner".
- Deck name 1-200, description <= 2,000; `occlusion` <= 32 KB; `wrong` <= 3 strings of <= 2,000; `srs` <= 2 KB; `variant_srs` <= 16 KB.
- Per call: `sync_push` 500 rows per array, `push_daily_stats` 10 rows, `claim_guest_history` 3,650 rows.
- Rate limits: 30 friend requests (every call that finds a learner, logged in `private.friend_request_log`, so declined or removed requests still count) and 20 reports per 24 hours; 10 owned circles; 30 members per circle; 50 active share links; 5 guest-history claims per account.
- Caps count soft-deleted rows too, so deleting doesn't free room (storage stays bounded).
- Tokens (share, circle invite): 64 hex characters from two `gen_random_uuid()` values (244 random bits). Friend codes: 8 characters from 32 symbols (40 bits), only usable to send a request.

## Migrations
- Forward-only files in `supabase/migrations/`. Never `drop table`, `truncate`, or delete user data. Changes add or alter.
- Applied to the TEST project only, by the dispatcher, and logged in `docs/OVERNIGHT_LOG.md`.
- RLS tests run inside `begin; ... rollback;` so they leave no data.

## Accounts and sessions (step 6)
- Sign-in is an email magic link with PKCE (`flowType: 'pkce'`): the link carries a one-time code that only the browser holding the matching verifier (`sb-<ref>-auth-token-code-verifier`) can exchange, so a forwarded or intercepted link is useless elsewhere. The link returns to the site root; after `initAuth()` settles, `code`, `error`, `error_code` and `error_description` are removed from the address bar.
- The session (access and refresh tokens) lives in localStorage under supabase-js's own key `sb-<ref>-auth-token`. `margin:account` caches only `{ userId, email }` so the UI knows the state before supabase-js loads; it is never used to authorize anything.
- Sign-out uses `scope: 'local'`: this browser's session is removed first, so it works offline. Local decks stay.
- A failed token refresh (offline) never signs anyone out; only an explicit `SIGNED_OUT` event or no stored session does.
- "Continue with Google" is Google's own button (Google Identity Services), so Google's account picker names this site, not the Supabase project. `lib/googleSignIn.ts` loads the script lazily (only on a visible sign-in card, supabase mode with `VITE_GOOGLE_CLIENT_ID`, online; once per page; an error or an 8 s timeout falls back), and the card calls `initialize` with `auto_select: false`, `use_fedcm_for_button: true` and a nonce. There is no One Tap (`prompt()` is never called). Each `initialize` gets a fresh random nonce (32 bytes from `crypto.getRandomValues`): Google gets its SHA-256 hex and puts it in the ID token, and `signInWithIdToken({ provider: 'google', token, nonce: raw })` sends the raw one so Supabase can match them (keep "Skip nonce checks" off). A nonce is used for one answer only. The GIS script sets a first-party `g_state` cookie (Google's sign-in prompt state), disclosed on `/privacy`. The ID token is never stored or logged; supabase-js turns it into the usual session. When the script can't load, in fake mode, or with no client id, the card's own look-alike button uses `signInWithOAuth` with the same PKCE flow and return address. Google sends email, name and picture; Supabase Auth keeps them in the user's identity record, and the app reads only the email (no other Google scopes). No `display_name` goes along, so the guest's name is uploaded after sign-in while the profile still says `Learner`. The public policy at `/privacy` (`src/pages/Privacy.tsx`) must stay true to this file.
- What is sent at sign-up: the email (to Supabase Auth) and, only if the guest has set one, the display name as `display_name` metadata, once. Guests send nothing; their name never leaves the browser before sign-in. No other metadata. The sign-in card is on My Friends (guests) and the circle invite page; the signed-in account card sits at the bottom of My Friends.
- The default build (`VITE_BACKEND` unset) has no working sign-in: the fake auth client runs only in `npm run dev`, and supabase-js is loaded only in supabase mode. Emails and tokens are never logged.
- New localStorage keys: `margin:profile`, `margin:account`, DEV fake only `margin:fake-remote`, `margin:fake-session` and (step 7) `margin:fake-social`, plus supabase-js's `sb-<ref>-auth-token` (and its code verifier) in supabase mode. See `docs/DATABASE.md`.

## Social (step 7)
- Online only and signed-in only. Guests and builds without accounts make no social calls; the default build has no social API at all (the fake one runs only in `npm run dev`), and supabase-js still loads only in supabase mode.
- The client name filter (`src/lib/nameFilter.ts`) mirrors `private.name_allowed` and the 17 seeded `private.blocked_words` for display names, usernames, circle names and share titles. It only saves a round trip: the server stays the authority, and a test fails if the word list drifts from the SQL. Messages never echo the matched word.
- Server error messages never reach the UI; each action picks its own words by error kind.
- Other people appear only with display name, username and the stats their `show_*` flags allow. The UI shows nothing for a hidden stat (no placeholder), so hiding reveals nothing beyond the flag. Friendship, member and share ids are the only handles; no other user's UUID or email is requested or stored.
- Cache: `margin:social:cache` keeps the own profile (with the own friend code) and the accepted friends and pending requests, with their names and allowed stats, in this browser until sign-out or a switch to another account (then it is removed). No blocked rows, circle members, share links or other tokens. It is shown read-only while offline.
- Analytics: Vercel Web Analytics (cookie-free) gets page views from every visitor, guests included. `beforeSendAnalytics` (`src/lib/analytics.ts`, tested) strips query strings and hashes and replaces share and invite tokens and deck ids with placeholders, so no token, sign-in code or friend code reaches it. Don't add custom events that carry card text, names or emails.
- Link tokens in URLs: share links (`/share/<token>`) and circle invites (`/join/<token>`, and the older `/friends?join=<token>`) carry the token in the address, so it ends up in browser history and wherever the link is pasted. Anyone signed in who has a link can use it until it is revoked (share) or renewed (circle). Tokens never go into document titles, toasts or logs; `/share/:token` is titled "Shared deck", `/join/:token` "Circle invite", and `?add=`/`?join=` are removed from the address once read.
- A guest who opens an invite or share link gets it kept in `margin:social:pending` for 24 hours, so it survives the magic-link sign-in. It is never applied automatically: the signed-in Friends page asks first.
- Circle board (`get_circle_board`): a member's weekly cards are null unless their `show_weekly_cards` is on (the caller always sees their own). Everyone still counts toward the circle streak and "N of M studied today", which are counts only; no total is returned, so hidden numbers can't be found by subtraction. In a very small circle the today count can still hint whether a hidden member studied today; that is the accepted trade-off. Circle decks are readable by members only, through RPCs, and copying one uses the same checked import as a share link.
- A shared deck becomes the receiver's own copy with fresh ids, checked by step 3's backup rules (`parseBackup`) before import. Shared text renders through the markup renderer, never as HTML. Share content is live until revoked: later edits by the owner show to anyone who opens the link.

## Client
- No `dangerouslySetInnerHTML` with user or shared content (shared decks render through the existing markup renderer).
- Share and invite tokens are random (>= 128 bits) and revocable.
- A copied share link carries the share title (the deck name) as `?d=`, so link previews and signed-out visitors can show it with no server call; anyone with the link, and the app it's pasted into, sees the name. Anyone can edit it, so it is only a hint: the app checks it like a name (`shareNameHint`), shows it only until the real name loads, and never trusts it for anything else; `middleware.ts` checks it the same way (its own copy of the blocked words, tested against `nameFilter.ts`) and HTML-escapes it before writing `og:title` and `<title>`. Analytics drops the query string, so the name never reaches it.
- The service worker never caches Supabase API or auth responses.
