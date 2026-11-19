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
- Never stored on the server: individual review events, quiz history, notes, images, settings, age, birthday, school, location, analytics or tracking ids. No ads, no third-party scripts.
- Defaults: `searchable = false`, `show_weekly_cards = false`. Streak, level and accuracy are visible **only** to accepted friends and fellow circle members, and each can be turned off.
- Other users' emails and user UUIDs are never returned to a client. Social functions return display name, username and allowed stats, keyed by friendship/member/share ids.
- Guests send nothing to any server. `VITE_BACKEND=fake` (default) makes no network calls.

## Row Level Security
- RLS is enabled on **every** table in `public`, including join and log tables. A table without RLS fails review.
- Policies target `to authenticated` and compare against `(select auth.uid())`. Nothing is granted to `anon`.
- Users read and write only their own rows (`user_id = (select auth.uid())`), with `with check` on insert and update.
- Social tables (`friendships`, `circles`, `circle_members`, `deck_shares`, `reports`, `daily_stats`, `guest_claims`) have **no** direct insert/update/delete privileges for clients. All writes go through RPC functions.
- `profiles`: users select their own row and update only the preference columns (column-level grants). The row is created by a trigger.
- Cross-table ownership is enforced with composite foreign keys (`(deck_id, user_id) -> decks(id, user_id)`), so nobody can attach rows to someone else's deck.
- Deletes are soft (`deleted_at`). Clients get no `delete` privilege on synced tables; account deletion cascades from `auth.users`. The only hard deletes are inside RPCs: declining a pending friend request and removing a friend delete that friendship row, and leaving a circle deletes the membership row.

## What the client may never write
- `user_id`/`owner_id`/`reporter_id` of another user (defaults to `auth.uid()`, checked by RLS).
- `server_updated_at`, `friend_code`, `profiles.id`, `created_at` on profiles.
- `exp_gained` (generated column), streak, level, accuracy (computed by SQL).
- `daily_stats` outside `[current_date - 7, current_date + 1]`, decreasing values, or values above the caps (except the one capped guest claim per device).
- Friendship status, circle membership or roles, share tokens, report target user ids (resolved server side).

## Security-definer functions
- Only when RLS alone can't express the rule (cross-user reads with visibility flags, social writes, claims).
- Always `security definer set search_path = ''`, every name schema-qualified (`public.x`, `auth.uid()`, `pg_catalog` functions).
- First line checks the caller: `if (select auth.uid()) is null then raise exception 'not signed in'`.
- `revoke execute on function ... from public, anon;` then `grant execute ... to authenticated` only for functions clients call. Helpers live in schema `private` (not exposed by the API).
- Validate every argument (lengths, ranges, row counts); return only the columns the caller may see.
- Rate limits inside functions where abuse is cheap (friend requests, reports, circles, shares).

## Input limits
Display name, circle name, share title: 1-40 chars after trim, no control characters, basic blocked-word check (client and server). Username: `^[a-z0-9_]{3,20}$`. Card text: <= 20,000 chars per side. Report details: <= 500 chars. Per user: 2,000 decks, 20,000 cards.

## Migrations
- Forward-only files in `supabase/migrations/`. Never `drop table`, `truncate`, or delete user data. Changes add or alter.
- Applied to the TEST project only, by the dispatcher, and logged in `docs/OVERNIGHT_LOG.md`.
- RLS tests run inside `begin; ... rollback;` so they leave no data.

## Client
- No `dangerouslySetInnerHTML` with user or shared content (shared decks render through the existing markup renderer).
- Share and invite tokens are random (>= 128 bits) and revocable.
- The service worker never caches Supabase API or auth responses.
