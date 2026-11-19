-- Capi's Deck: synced content (decks, cards, card_progress) and sync_push.
-- Forward-only. Requires 20261119000100_base_profiles.sql.

-- Multiple Choice wrong answers: null, or an array of at most 3 strings of at most 2,000 characters.
-- Called by a CHECK constraint, so the client role needs execute.
create or replace function private.valid_wrong(w jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when w is null then true
    when pg_catalog.jsonb_typeof(w) <> 'array' then false
    when pg_catalog.jsonb_array_length(w) > 3 then false
    else not exists (
      select 1
      from pg_catalog.jsonb_array_elements(w) as e(v)
      where pg_catalog.jsonb_typeof(e.v) <> 'string'
         or pg_catalog.char_length(e.v operator(pg_catalog.#>>) '{}'::text[]) > 2000
    )
  end;
$$;
revoke all on function private.valid_wrong(jsonb) from public, anon;
grant execute on function private.valid_wrong(jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists public.decks (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  parent_id uuid,
  name text not null check (char_length(name) between 1 and 200),
  description text not null default '' check (char_length(description) <= 2000),
  created_at timestamptz not null,
  updated_at timestamptz not null,
  deleted_at timestamptz,
  server_updated_at timestamptz not null default now(),
  constraint decks_id_user_key unique (id, user_id),
  constraint decks_parent_fk foreign key (parent_id, user_id)
    references public.decks (id, user_id) on delete cascade,
  constraint decks_parent_not_self check (parent_id is null or parent_id <> id)
);
alter table public.decks enable row level security;

create table if not exists public.cards (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  deck_id uuid not null,
  type text not null default 'basic'
    check (type in ('basic', 'reversed', 'cloze', 'occlusion', 'mcq', 'typein')),
  front text not null check (char_length(front) <= 20000),
  back text not null check (char_length(back) <= 20000),
  occlusion jsonb check (
    occlusion is null
    or (jsonb_typeof(occlusion) = 'object' and pg_column_size(occlusion) <= 32768)
  ),
  wrong jsonb check (private.valid_wrong(wrong)),
  created_at timestamptz not null,
  updated_at timestamptz not null,
  deleted_at timestamptz,
  server_updated_at timestamptz not null default now(),
  constraint cards_id_user_key unique (id, user_id),
  constraint cards_deck_fk foreign key (deck_id, user_id)
    references public.decks (id, user_id) on delete cascade
);
alter table public.cards enable row level security;

create table if not exists public.card_progress (
  card_id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  srs jsonb not null check (jsonb_typeof(srs) = 'object' and pg_column_size(srs) <= 2048),
  variant_srs jsonb not null default '{}'::jsonb
    check (jsonb_typeof(variant_srs) = 'object' and pg_column_size(variant_srs) <= 16384),
  updated_at timestamptz not null,
  deleted_at timestamptz,
  server_updated_at timestamptz not null default now(),
  constraint card_progress_card_fk foreign key (card_id, user_id)
    references public.cards (id, user_id) on delete cascade
);
alter table public.card_progress enable row level security;

-- ---------------------------------------------------------------------------
-- Indexes: pull keyset (user, server_updated_at, id), foreign keys, RLS predicates.
-- ---------------------------------------------------------------------------
create index if not exists decks_user_sync_idx on public.decks (user_id, server_updated_at, id);
create index if not exists decks_parent_idx on public.decks (parent_id, user_id);
create index if not exists cards_user_sync_idx on public.cards (user_id, server_updated_at, id);
create index if not exists cards_deck_idx on public.cards (deck_id, user_id);
create index if not exists card_progress_user_sync_idx on public.card_progress (user_id, server_updated_at, card_id);
-- card_progress (card_id, user_id) -> cards: the card_id primary key serves that lookup.

-- ---------------------------------------------------------------------------
-- Privileges and policies: own rows only; no delete (soft delete via deleted_at).
-- server_updated_at is never writable; id, user_id and created_at are insert-only.
-- ---------------------------------------------------------------------------
revoke all on table public.decks from public, anon, authenticated;
grant select on table public.decks to authenticated;
grant insert (id, user_id, parent_id, name, description, created_at, updated_at, deleted_at)
  on table public.decks to authenticated;
grant update (parent_id, name, description, updated_at, deleted_at)
  on table public.decks to authenticated;

revoke all on table public.cards from public, anon, authenticated;
grant select on table public.cards to authenticated;
grant insert (id, user_id, deck_id, type, front, back, occlusion, wrong, created_at, updated_at, deleted_at)
  on table public.cards to authenticated;
grant update (deck_id, type, front, back, occlusion, wrong, updated_at, deleted_at)
  on table public.cards to authenticated;

revoke all on table public.card_progress from public, anon, authenticated;
grant select on table public.card_progress to authenticated;
grant insert (card_id, user_id, srs, variant_srs, updated_at, deleted_at)
  on table public.card_progress to authenticated;
grant update (srs, variant_srs, updated_at, deleted_at)
  on table public.card_progress to authenticated;

drop policy if exists decks_select_own on public.decks;
create policy decks_select_own on public.decks
  for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists decks_insert_own on public.decks;
create policy decks_insert_own on public.decks
  for insert to authenticated with check (user_id = (select auth.uid()));
drop policy if exists decks_update_own on public.decks;
create policy decks_update_own on public.decks
  for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

drop policy if exists cards_select_own on public.cards;
create policy cards_select_own on public.cards
  for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists cards_insert_own on public.cards;
create policy cards_insert_own on public.cards
  for insert to authenticated with check (user_id = (select auth.uid()));
drop policy if exists cards_update_own on public.cards;
create policy cards_update_own on public.cards
  for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

drop policy if exists card_progress_select_own on public.card_progress;
create policy card_progress_select_own on public.card_progress
  for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists card_progress_insert_own on public.card_progress;
create policy card_progress_insert_own on public.card_progress
  for insert to authenticated with check (user_id = (select auth.uid()));
drop policy if exists card_progress_update_own on public.card_progress;
create policy card_progress_update_own on public.card_progress
  for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Triggers: server_updated_at + clamp, and per-user caps.
-- ---------------------------------------------------------------------------
create or replace trigger decks_touch
  before insert or update on public.decks
  for each row execute function private.touch_synced_row();
create or replace trigger cards_touch
  before insert or update on public.cards
  for each row execute function private.touch_synced_row();
create or replace trigger card_progress_touch
  before insert or update on public.card_progress
  for each row execute function private.touch_synced_row();

-- Caps are checked once per INSERT statement, after it runs, over the rows it actually inserted
-- (an upsert that takes the update path is not in the transition table, so a user at the cap
-- can still update existing rows). Tombstones count, because they still use storage.
create or replace function private.enforce_deck_cap()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (
    select 1
    from (select distinct n.user_id from new_rows n) u
    where (select count(*) from public.decks d where d.user_id = u.user_id) > 2000
  ) then
    raise exception 'deck limit reached (2000 per account)' using errcode = '54000';
  end if;
  return null;
end;
$$;
revoke all on function private.enforce_deck_cap() from public, anon, authenticated;

create or replace function private.enforce_card_cap()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (
    select 1
    from (select distinct n.user_id from new_rows n) u
    where (select count(*) from public.cards c where c.user_id = u.user_id) > 20000
  ) then
    raise exception 'card limit reached (20000 per account)' using errcode = '54000';
  end if;
  return null;
end;
$$;
revoke all on function private.enforce_card_cap() from public, anon, authenticated;

create or replace trigger decks_cap
  after insert on public.decks
  referencing new table as new_rows
  for each statement execute function private.enforce_deck_cap();
create or replace trigger cards_cap
  after insert on public.cards
  referencing new table as new_rows
  for each statement execute function private.enforce_card_cap();

-- ---------------------------------------------------------------------------
-- sync_push: last-write-wins upsert of the caller's rows. Security invoker, so RLS applies.
-- Row format (snake_case keys, ISO 8601 timestamps) is documented in docs/API.md.
-- ---------------------------------------------------------------------------
create or replace function public.sync_push(
  p_decks jsonb default '[]'::jsonb,
  p_cards jsonb default '[]'::jsonb,
  p_progress jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_sub boolean;
  v_n integer;
  v_decks integer := 0;
  v_cards integer := 0;
  v_progress integer := 0;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;

  p_decks := coalesce(p_decks, '[]'::jsonb);
  p_cards := coalesce(p_cards, '[]'::jsonb);
  p_progress := coalesce(p_progress, '[]'::jsonb);
  if pg_catalog.jsonb_typeof(p_decks) <> 'array'
     or pg_catalog.jsonb_typeof(p_cards) <> 'array'
     or pg_catalog.jsonb_typeof(p_progress) <> 'array' then
    raise exception 'p_decks, p_cards and p_progress must be JSON arrays' using errcode = '22023';
  end if;
  if pg_catalog.jsonb_array_length(p_decks) > 500
     or pg_catalog.jsonb_array_length(p_cards) > 500
     or pg_catalog.jsonb_array_length(p_progress) > 500 then
    raise exception 'at most 500 rows per array' using errcode = '54000';
  end if;

  -- Top-level decks first, then sub decks, so a parent pushed in the same batch exists.
  foreach v_sub in array array[false, true] loop
    with r as (
      insert into public.decks as t
        (id, user_id, parent_id, name, description, created_at, updated_at, deleted_at)
      select x.id, v_uid, x.parent_id, x.name, coalesce(x.description, ''),
             x.created_at, x.updated_at, x.deleted_at
      from (
        select distinct on (j.id) j.*
        from pg_catalog.jsonb_to_recordset(p_decks) as j(
          id uuid, parent_id uuid, name text, description text,
          created_at timestamptz, updated_at timestamptz, deleted_at timestamptz)
        order by j.id, j.updated_at desc
      ) x
      where (x.parent_id is not null) = v_sub
      on conflict (id) do update set
        parent_id = excluded.parent_id,
        name = excluded.name,
        description = excluded.description,
        updated_at = excluded.updated_at,
        deleted_at = excluded.deleted_at
      where t.user_id = v_uid and t.updated_at < excluded.updated_at
      returning 1
    )
    select count(*) into v_n from r;
    v_decks := v_decks + v_n;
  end loop;

  with r as (
    insert into public.cards as t
      (id, user_id, deck_id, type, front, back, occlusion, wrong, created_at, updated_at, deleted_at)
    select x.id, v_uid, x.deck_id, coalesce(x.type, 'basic'), x.front, x.back, x.occlusion, x.wrong,
           x.created_at, x.updated_at, x.deleted_at
    from (
      select distinct on (j.id) j.*
      from pg_catalog.jsonb_to_recordset(p_cards) as j(
        id uuid, deck_id uuid, type text, front text, back text, occlusion jsonb, wrong jsonb,
        created_at timestamptz, updated_at timestamptz, deleted_at timestamptz)
      order by j.id, j.updated_at desc
    ) x
    on conflict (id) do update set
      deck_id = excluded.deck_id,
      type = excluded.type,
      front = excluded.front,
      back = excluded.back,
      occlusion = excluded.occlusion,
      wrong = excluded.wrong,
      updated_at = excluded.updated_at,
      deleted_at = excluded.deleted_at
    where t.user_id = v_uid and t.updated_at < excluded.updated_at
    returning 1
  )
  select count(*) into v_cards from r;

  with r as (
    insert into public.card_progress as t
      (card_id, user_id, srs, variant_srs, updated_at, deleted_at)
    select x.card_id, v_uid, x.srs, coalesce(x.variant_srs, '{}'::jsonb), x.updated_at, x.deleted_at
    from (
      select distinct on (j.card_id) j.*
      from pg_catalog.jsonb_to_recordset(p_progress) as j(
        card_id uuid, srs jsonb, variant_srs jsonb, updated_at timestamptz, deleted_at timestamptz)
      order by j.card_id, j.updated_at desc
    ) x
    on conflict (card_id) do update set
      srs = excluded.srs,
      variant_srs = excluded.variant_srs,
      updated_at = excluded.updated_at,
      deleted_at = excluded.deleted_at
    where t.user_id = v_uid and t.updated_at < excluded.updated_at
    returning 1
  )
  select count(*) into v_progress from r;

  return pg_catalog.jsonb_build_object('decks', v_decks, 'cards', v_cards, 'progress', v_progress);
end;
$$;
revoke all on function public.sync_push(jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.sync_push(jsonb, jsonb, jsonb) to authenticated;
