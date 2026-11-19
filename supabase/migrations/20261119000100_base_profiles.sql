-- Capi's Deck: schema `private`, shared helpers, and `public.profiles`.
-- Forward-only. Applies on an empty `public` schema. See docs/SUPABASE_SETUP.md.

-- ---------------------------------------------------------------------------
-- Schema `private`: helpers that the API does not expose.
-- ---------------------------------------------------------------------------
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

-- Blocked words for names (display names, usernames, circle names, share titles).
-- Conservative on purpose: only words that rarely appear inside innocent words.
create table if not exists private.blocked_words (
  word text primary key check (word = pg_catalog.lower(word) and pg_catalog.char_length(word) between 3 and 40)
);
alter table private.blocked_words enable row level security;
revoke all on table private.blocked_words from public, anon, authenticated;

insert into private.blocked_words (word) values
  ('fuck'), ('shit'), ('cunt'), ('bitch'), ('whore'), ('slut'), ('faggot'),
  ('nigger'), ('nigga'), ('retard'), ('porn'), ('hentai'), ('nazi'),
  ('putangina'), ('tangina'), ('kantot'), ('pakyu')
on conflict (word) do nothing;

-- 1-40 characters, not blank, no control characters, no blocked word.
-- Security definer so CHECK constraints can read private.blocked_words while running as the client role.
-- It has no "not signed in" check because it also runs inside the auth.users signup trigger.
create or replace function private.name_allowed(t text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when t is null then false
    when pg_catalog.char_length(t) not between 1 and 40 then false
    when pg_catalog.char_length(pg_catalog.btrim(t)) < 1 then false
    when t operator(pg_catalog.~) '[[:cntrl:]]' then false
    else not exists (
      select 1
      from private.blocked_words b
      where pg_catalog.strpos(pg_catalog.translate(pg_catalog.lower(t), '_.-*', ''), b.word) > 0
    )
  end;
$$;
revoke all on function private.name_allowed(text) from public, anon;
grant execute on function private.name_allowed(text) to authenticated;

-- Trigger: keeps updated_at current on server-managed tables (profiles, friendships, circles).
create or replace function private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := pg_catalog.now();
  return new;
end;
$$;
revoke all on function private.set_updated_at() from public, anon, authenticated;

-- Trigger for synced tables (decks, cards, card_progress): server_updated_at drives the pull
-- cursor; updated_at is the client's clock (last-write-wins) and is clamped so a fast clock
-- can't win forever.
create or replace function private.touch_synced_row()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.server_updated_at := pg_catalog.now();
  new.updated_at := least(new.updated_at, pg_catalog.now() + interval '5 minutes');
  return new;
end;
$$;
revoke all on function private.touch_synced_row() from public, anon, authenticated;

-- 8 characters from an alphabet without I, O, 0 and 1. Bytes 0-5 and 10-11 of a v4 UUID are
-- fully random, and 256 is a multiple of 32, so there is no modulo bias (40 random bits).
create or replace function private.new_friend_code()
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_bytes bytea := pg_catalog.uuid_send(pg_catalog.gen_random_uuid());
  v_code text := '';
  i integer;
begin
  foreach i in array array[0, 1, 2, 3, 4, 5, 10, 11] loop
    v_code := v_code || pg_catalog.substr(v_alphabet, (pg_catalog.get_byte(v_bytes, i) % 32) + 1, 1);
  end loop;
  return v_code;
end;
$$;
revoke all on function private.new_friend_code() from public, anon, authenticated;

-- Share and invite tokens: two v4 UUIDs as hex, 64 characters, 244 random bits.
create or replace function private.new_token()
returns text
language sql
volatile
set search_path = ''
as $$
  select pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '')
      || pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '');
$$;
revoke all on function private.new_token() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- public.profiles
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default 'Learner' check (private.name_allowed(display_name)),
  username text unique check (
    username is null or (username ~ '^[a-z0-9_]{3,20}$' and private.name_allowed(username))
  ),
  searchable boolean not null default false,
  friend_code text not null unique check (friend_code ~ '^[A-HJ-NP-Z2-9]{8}$'),
  show_streak boolean not null default true,
  show_level boolean not null default true,
  show_accuracy boolean not null default true,
  show_weekly_cards boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.profiles enable row level security;

-- Prefix search over searchable usernames (search_profiles uses LIKE 'prefix%').
create index if not exists profiles_username_search_idx
  on public.profiles (username text_pattern_ops)
  where searchable;

revoke all on table public.profiles from public, anon, authenticated;
grant select on table public.profiles to authenticated;
grant update (display_name, username, searchable, show_streak, show_level, show_accuracy, show_weekly_cards)
  on table public.profiles to authenticated;

drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own on public.profiles
  for select to authenticated
  using (id = (select auth.uid()));

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

create or replace trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function private.set_updated_at();

-- Creates the profile when Supabase Auth creates a user. Runs during signup, when auth.uid()
-- is null, so it has no "not signed in" check (nothing can call it directly: it is a trigger).
create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text := pg_catalog.btrim(coalesce(new.raw_user_meta_data ->> 'display_name', ''));
  v_tries integer := 0;
begin
  if not private.name_allowed(v_name) then
    v_name := 'Learner';
  end if;
  loop
    begin
      insert into public.profiles (id, display_name, friend_code)
      values (new.id, v_name, private.new_friend_code())
      on conflict (id) do nothing;
      exit;
    exception when unique_violation then
      -- friend_code collision: try another code
      v_tries := v_tries + 1;
      if v_tries >= 5 then
        raise;
      end if;
    end;
  end loop;
  return new;
end;
$$;
revoke all on function private.handle_new_user() from public, anon, authenticated;

create or replace trigger capi_deck_on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();

-- Additive backfill for accounts created before this migration.
insert into public.profiles (id, friend_code)
select u.id, private.new_friend_code()
from auth.users u
on conflict do nothing;
