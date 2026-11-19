# Step 4 brief: Supabase schema, RLS and policy tests (SQL + docs only)

Builder: Opus. Read first: `docs/BACKEND_PLAN.md` (sections 4-6 fix the data model), `docs/SECURITY.md` (binding), `docs/DATABASE.md`, `docs/API.md`, `src/lib/xp.ts` (EXP formula), `src/lib/types.ts` (`Card`, `Srs`, `Occlusion`). If the `supabase-postgres-best-practices` skill is available, load it before writing SQL.

This step runs **in parallel with steps 1-3**. Touch only `supabase/**`, `docs/SUPABASE_SETUP.md`, `docs/DATABASE.md`, `docs/API.md`, `docs/SECURITY.md`. No `src/` changes, no dependencies, no dev server, no browser. **Do not apply migrations** and do not call any Supabase tools: the dispatcher applies them to the test project and runs the tests. No project refs, URLs or keys in any file.

## Files to create
```
supabase/migrations/20261119000100_base_profiles.sql
supabase/migrations/20261119000200_content.sql
supabase/migrations/20261119000300_daily_stats.sql
supabase/migrations/20261119000400_social.sql
supabase/migrations/20261119000500_shares_reports.sql
supabase/tests/rls_policies.sql
docs/SUPABASE_SETUP.md
```
Forward-only: no `drop table`, `truncate`, or data deletion; `create ... if not exists` where it helps re-running. Each file is self-contained and applies in order on an empty `public` schema.

## Global rules (every file)
- `alter table ... enable row level security` on every table, right after creating it.
- `revoke all on table public.<t> from anon, public;` then grant `authenticated` only what the table needs (below). Supabase grants new tables and functions to `anon` by default, so revoke explicitly.
- Policies: `to authenticated`, use `(select auth.uid())`. Separate policies per command; `with check` on insert/update.
- Functions: `set search_path = ''`, schema-qualify everything (`public.`, `auth.uid()`, `pg_catalog.now()` etc.). Security definer only where listed. After each: `revoke execute on function ... from public, anon;` and `grant execute ... to authenticated` only for client-called RPCs. Definer functions start with `if (select auth.uid()) is null then raise exception 'not signed in' using errcode = '42501'; end if;`.
- Helpers in schema `private` (`create schema if not exists private; revoke all on schema private from public, anon; grant usage on schema private to authenticated;`). Grant execute on a helper to `authenticated` only if a policy calls it.
- Prefer `gen_random_uuid()` (core) for ids and tokens (token = two uuids, hex, no dashes = 244 random bits). Don't depend on `pgcrypto` unless qualified as `extensions.` and noted.
- Index every FK column and every column used in RLS predicates.

## 000100 base_profiles
- Schema `private`; `private.touch_server_updated_at()` trigger function (sets `server_updated_at = now()`; also clamps `new.updated_at := least(new.updated_at, now() + interval '5 minutes')` when the table has `updated_at` from the client; make two small functions if cleaner).
- `private.name_allowed(t text) returns boolean`: trimmed length 1-40, no control characters, not containing a word from `private.blocked_words(word text primary key)` (seed a short, conservative list; RLS on, no grants).
- `public.profiles`: `id uuid primary key references auth.users on delete cascade`, `display_name text not null default 'Learner' check (private.name_allowed(display_name))` (or a trigger if a check can't call it), `username text unique check (username ~ '^[a-z0-9_]{3,20}$')`, `searchable boolean not null default false`, `friend_code text not null unique` (8 chars from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, generated server-side with retry on collision), `show_streak/show_level/show_accuracy boolean not null default true`, `show_weekly_cards boolean not null default false`, `created_at`, `updated_at timestamptz not null default now()`.
- Trigger on `auth.users` after insert -> definer `private.handle_new_user()` creating the profile (display name from `raw_user_meta_data->>'display_name'` if it passes `name_allowed`, else default).
- Privileges: `grant select on public.profiles to authenticated; grant update (display_name, username, searchable, show_streak, show_level, show_accuracy, show_weekly_cards) on public.profiles to authenticated;`. Policies: select own, update own. No insert, no delete.

## 000200 content
- `public.decks`: `id uuid primary key`, `user_id uuid not null default auth.uid() references auth.users on delete cascade`, `parent_id uuid`, `name text not null check (char_length(name) between 1 and 200)`, `description text not null default '' check (char_length(description) <= 2000)`, `created_at timestamptz not null`, `updated_at timestamptz not null`, `deleted_at timestamptz`, `server_updated_at timestamptz not null default now()`, `unique (id, user_id)`, `foreign key (parent_id, user_id) references public.decks (id, user_id)`.
- `public.cards`: `id uuid primary key`, `user_id` as decks, `deck_id uuid not null`, `type text not null default 'basic' check (type in ('basic','reversed','cloze','occlusion','mcq','typein'))`, `front text not null check (char_length(front) <= 20000)`, `back` same, `occlusion jsonb` (masks only; `pg_column_size(occlusion) <= 32768`), `wrong jsonb` (array of up to 3 strings, each <= 2000 chars), timestamps as decks, `unique (id, user_id)`, `foreign key (deck_id, user_id) references public.decks (id, user_id)`.
- `public.card_progress`: `card_id uuid primary key`, `user_id`, `srs jsonb not null`, `variant_srs jsonb not null default '{}'` (keys are text variant ids such as `rev`, `c2` or mask ids; `pg_column_size <= 16384`), `updated_at`, `deleted_at`, `server_updated_at`, `foreign key (card_id, user_id) references public.cards (id, user_id)`.
- Triggers on all three for `server_updated_at` and the clamp. Per-user caps by `before insert` trigger: 2,000 decks, 20,000 cards (count with the `user_id` index).
- Indexes: `(user_id, server_updated_at, id)` on each; `cards (deck_id)`; `decks (parent_id)`.
- Privileges: `select, insert, update` to authenticated (no delete). Policies: select/insert/update own rows (`user_id = (select auth.uid())`, `with check` the same).
- `public.sync_push(p_decks jsonb, p_cards jsonb, p_progress jsonb) returns jsonb`, **security invoker** (RLS applies), `set search_path = ''`: max 500 rows per array; upserts in order top-level decks, sub decks, cards, progress; `insert ... on conflict (id) do update set ... where <table>.updated_at < excluded.updated_at` (card_progress keyed by `card_id`). `user_id` comes from `auth.uid()`, never from the payload. Returns `{ "decks": n, "cards": n, "progress": n }` applied counts. Input row shape (camelCase or snake_case, pick one and document it in `docs/API.md`): mirror the columns above, timestamps as ISO strings.
- Pull is plain PostgREST `select` with RLS (`server_updated_at`, `id` keyset); nothing to add except the indexes.

## 000300 daily_stats
- `public.daily_stats`: `user_id` (default `auth.uid()`), `device_id uuid not null`, `day date not null`, `cards_reviewed int not null`, `correct int not null`, `quizzes int not null default 0`, `exp_gained int generated always as (correct*10 + (cards_reviewed - correct)*3 + quizzes*20 + case when cards_reviewed > 0 then 15 else 0 end) stored`, `updated_at timestamptz not null default now()`, primary key `(user_id, day, device_id)`. Checks: `0 <= correct`, `correct <= cards_reviewed`, `cards_reviewed <= 5000`, `0 <= quizzes`, `quizzes <= 500`, `quizzes <= cards_reviewed`, `day >= date '2020-01-01'`.
- `public.guest_claims`: `user_id`, `device_id`, `claimed_at`, `days int`, primary key `(user_id, device_id)`.
- Privileges: `select` on `daily_stats` (own rows policy); nothing on `guest_claims` for clients (RLS on, select-own policy is fine). No insert/update grants: writes only through:
- `public.push_daily_stats(p_device_id uuid, p_rows jsonb) returns int` (definer): <= 10 rows; each `day` within `[current_date - 7, current_date + 1]`; upsert; on conflict keep `greatest()` of each value (values never decrease; a lower value is ignored, not an error); caps via the CHECKs (a violating row raises).
- `public.claim_guest_history(p_device_id uuid, p_rows jsonb) returns int` (definer): fails if `(uid, device)` already in `guest_claims` or the user already has 5 claims; <= 3650 rows; days between `2020-01-01` and `current_date + 1`; `insert ... on conflict do nothing`; records the claim; returns rows inserted.
- `private.user_stats(p_user uuid)` (definer, not granted): sums devices per day, returns `current_streak` (consecutive days ending at the latest active day, 0 if that day is before `current_date - 2`), `longest_streak`, `total_exp`, `level` (largest n with `50*n*(n-1) <= total_exp`, minimum 1), `accuracy_30d` (sum correct / sum cards_reviewed over the last 30 days, null if none), `cards_7d`.
- `public.get_my_stats()` (definer) returns that row for the caller.

## 000400 social
- `public.friendships`: `id uuid pk default gen_random_uuid()`, `requester_id`, `addressee_id` (both `references auth.users on delete cascade`), `status text check in ('pending','accepted','blocked')`, `blocked_by uuid`, `created_at`, `updated_at`, `check (requester_id <> addressee_id)`, unique index on `(least(requester_id, addressee_id), greatest(...))`. Indexes on `(requester_id, status)`, `(addressee_id, status)`. Select policy: caller is a party, and if `status = 'blocked'` only when `blocked_by = caller`. No write grants.
- `public.circles`: `id`, `owner_id`, `name` (`private.name_allowed`), `invite_token text unique not null`, `created_at`, `updated_at`. `public.circle_members`: `id uuid pk`, `circle_id references circles on delete cascade`, `user_id`, `role text check in ('owner','member')`, `joined_at`, `unique (circle_id, user_id)`; index `(user_id)`. Policies: circles select if owner or member (via `private.is_circle_member(circle_id)` definer helper, to avoid recursive RLS); circle_members select own rows only. No write grants.
- Definer RPCs (all check caller, validate input, return no auth user ids or emails):
  - `send_friend_request(p_code text default null, p_username text default null) returns text`: exactly one argument; no self; if either side blocked, return `'sent'` without inserting (don't reveal blocks); if the other person already sent a pending request, accept it; max 30 new requests per day per caller. Returns `'sent' | 'accepted' | 'already_friends'`.
  - `respond_friend_request(p_friendship_id uuid, p_accept boolean)`: addressee only; decline deletes the pending row (a pending request is not user data worth keeping; this is the one allowed delete, of a pending friendship row only).
  - `remove_friend(p_friendship_id uuid)`: either party; deletes the accepted row (same reasoning; document it).
  - `block_friend(p_friendship_id uuid)`: either party; sets `status='blocked', blocked_by = caller`.
  - `list_friends()`: rows `(friendship_id, status, direction 'incoming'|'outgoing'|null, display_name, username, current_streak, level, total_exp, accuracy_30d, cards_7d)`, each stat null unless the friend is accepted and the friend's matching `show_*` flag is true (`show_level` covers level and total_exp; `show_weekly_cards` covers cards_7d). Pending rows carry no stats. Blocked rows appear only to the blocker, without stats.
  - `search_profiles(p_query text)`: query trimmed, 3-20 chars, prefix match on `username` for `searchable` profiles, excluding self and anyone blocked either way, limit 10, returns `(username, display_name)` only.
  - `create_circle(p_name text) returns uuid` (max 10 owned circles; adds owner as member with role owner), `rotate_circle_invite(p_circle_id uuid) returns text` (owner), `join_circle(p_token text) returns uuid` (lock the circle row `for update`, max 30 members, idempotent if already a member), `leave_circle(p_circle_id uuid)` (owner leaving: transfer to the longest-standing member, or delete the circle if alone), `remove_circle_member(p_member_id uuid)` (owner only, not self).
  - `get_circle(p_circle_id uuid)`: members only; returns circle name, invite token only to the owner, and members `(member_id, display_name, username, role, allowed stats by the same flag rules)`.
  - Members and friends both see stats only via these functions, never by table reads.

## 000500 shares_reports
- `public.deck_shares`: `id`, `owner_id`, `deck_id`, `token text unique not null`, `title text` (`private.name_allowed`), `created_at`, `revoked_at timestamptz`, FK `(deck_id, owner_id) -> decks (id, user_id)`. Select own policy; no write grants.
- RPCs: `create_deck_share(p_deck_id uuid) returns text` (own, not deleted deck; max 50 active shares per user; title from deck name), `revoke_deck_share(p_share_id uuid)` (owner), `get_shared_deck(p_token text) returns jsonb` (any signed-in user; only if the token exists and `revoked_at is null` and the deck isn't deleted): `{ "deck": {name, description}, "subDecks": [{key, name, description}], "cards": [{deckKey, type, front, back, wrong}] }` with live content of the deck and its non-deleted sub decks and cards, excluding occlusion cards (images aren't on the server). No ids, user ids, owner names or progress.
- `public.reports`: `id`, `reporter_id default auth.uid()`, `target_kind text check in ('friend','circle_member','circle','deck_share')`, `target_ref uuid`, `target_user_id uuid` (resolved by the function), `reason text check in ('spam','harassment','inappropriate_name','inappropriate_content','other')`, `details text check (char_length(details) <= 500)`, `created_at`. Select own policy; no write grants. `submit_report(p_kind, p_ref, p_reason, p_details)` (definer): the caller must be related to the target (party to the friendship, member of the circle, or holder of a valid share token ref); max 20 per day.

## supabase/tests/rls_policies.sql
One script that runs `begin; ... rollback;` as a superuser (SQL editor or MCP `execute_sql`). Helper: insert users A, B, C into `auth.users` (minimal columns), then switch identity with `set local role authenticated; select set_config('request.jwt.claims', json_build_object('sub', <uuid>, 'role','authenticated')::text, true);` and `reset role` between users; `set local role anon` for anon checks. Each check is a `do $$ ... $$` block that raises `exception 'FAIL: ...'` on failure; end with `select 'ALL RLS TESTS PASSED';`. Cover:
1. A's decks/cards/progress/stats/profile are invisible to B (selects return 0 rows) and to anon (permission denied or 0 rows).
2. B can't update or soft-delete A's rows (0 rows affected), can't insert a row with `user_id = A`, can't insert a card into A's deck (FK/RLS error), and `sync_push` from B with A's ids changes nothing of A's.
3. No client can `delete` from synced tables, write `exp_gained`, `server_updated_at` or `friend_code`, or insert/update `daily_stats`, `friendships`, `circles`, `circle_members`, `deck_shares`, `reports` directly.
4. `push_daily_stats` rejects a day 30 days ago, a day 3 days ahead, `correct > cards_reviewed`, `cards_reviewed = 9999`; lowering a value leaves the higher one; `claim_guest_history` works once per device and accepts old days within caps, a second claim for the same device fails.
5. Friends: B sees A's stats only after A accepts, and only those A's `show_*` flags allow; with `show_streak = false` the streak is null; C (not a friend) gets nothing; blocked requests reveal nothing.
6. `search_profiles` returns nothing for non-searchable users and never more than `username, display_name`.
7. Circles: a 31st member is rejected; non-members can't `get_circle`; only the owner can remove members or see the token.
8. Shares: `get_shared_deck` works for a valid token, fails after revoke, returns no ids.
9. Every table in `public` has RLS enabled (query `pg_class.relrowsecurity` and fail if any is false).
10. No function in `public` is executable by `anon` (`has_function_privilege('anon', oid, 'execute')`), and every `security definer` function in `public` and `private` has `search_path=''` in `proconfig`.

## docs
- `docs/SUPABASE_SETUP.md`: how to paste the five migrations in order into the SQL editor (or run them with the CLI), then run `supabase/tests/rls_policies.sql` and expect `ALL RLS TESTS PASSED`; Auth settings to check (email magic link on, site URL / redirect URLs to the app origin, placeholders only); how to set `VITE_BACKEND=supabase`. No real refs or keys.
- Update `docs/DATABASE.md` (final columns), `docs/API.md` (exact RPC arguments, return shapes, `sync_push` row format), `docs/SECURITY.md` (anything you tightened, and the two allowed friendship-row deletes).

## Acceptance criteria
- SQL is syntactically valid Postgres 15+ and applies in order on an empty project (the dispatcher will check by applying to the test project; write it so it would pass on the first try).
- Every table has RLS; no `anon` grants; every definer function has `set search_path = ''` and revoked public/anon execute.
- `rls_policies.sql` covers items 1-10 and leaves no data (rollback).
- `npm run build` and `npm test` still pass (you didn't touch `src/`, but run them).
- Report back: files written, any deviation from `docs/BACKEND_PLAN.md` section 4 and why, and the exact order to apply.
