-- Capi's Deck: capybara accessories, the circle board (streak and weekly leaderboard) and decks
-- shared into circles. Forward-only. Requires 20261119000100 .. 20261119000600.
-- Other users' auth UUIDs are never returned: rows are keyed by member and circle deck ids.

-- ---------------------------------------------------------------------------
-- profiles.accessory: what the person's capybara wears. Set through the profile update path.
-- ---------------------------------------------------------------------------
alter table public.profiles add column if not exists accessory text not null default 'none';

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conname = 'profiles_accessory_check' and conrelid = 'public.profiles'::regclass
  ) then
    alter table public.profiles add constraint profiles_accessory_check
      check (accessory in ('none', 'flower', 'heart', 'tophat', 'bow', 'leaf', 'crown'));
  end if;
end $$;

grant update (accessory) on table public.profiles to authenticated;

-- list_friends gains the accessory column, so its return type changes: drop and recreate.
drop function if exists public.list_friends();
create function public.list_friends()
returns table (
  friendship_id uuid,
  status text,
  direction text,
  display_name text,
  username text,
  accessory text,
  current_streak integer,
  level integer,
  total_exp bigint,
  accuracy_30d numeric,
  cards_7d bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  return query
  select
    f.id,
    f.status,
    case when f.status = 'pending'
      then case when f.addressee_id = v_uid then 'incoming' else 'outgoing' end
    end,
    p.display_name,
    p.username,
    p.accessory,
    s.current_streak,
    s.level,
    s.total_exp,
    s.accuracy_30d,
    s.cards_7d
  from public.friendships f
  join public.profiles p
    on p.id = case when f.requester_id = v_uid then f.addressee_id else f.requester_id end
  left join lateral (
    select x.* from private.shared_stats(p.id) x where f.status = 'accepted'
  ) s on true
  where (f.requester_id = v_uid or f.addressee_id = v_uid)
    and (f.status <> 'blocked' or f.blocked_by = v_uid)
  order by f.status, p.display_name, f.id;
end;
$$;
revoke all on function public.list_friends() from public, anon, authenticated;
grant execute on function public.list_friends() to authenticated;

-- get_circle: same as 20261119000400, plus each member's accessory.
create or replace function public.get_circle(p_circle_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_circle public.circles%rowtype;
  v_is_owner boolean;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if p_circle_id is null or not private.is_circle_member(p_circle_id) then
    raise exception 'circle not found' using errcode = 'P0002';
  end if;
  select c.* into v_circle from public.circles c where c.id = p_circle_id;
  if not found then
    raise exception 'circle not found' using errcode = 'P0002';
  end if;
  v_is_owner := v_circle.owner_id = v_uid;

  return pg_catalog.jsonb_build_object(
    'id', v_circle.id,
    'name', v_circle.name,
    'is_owner', v_is_owner,
    'invite_token', case when v_is_owner then v_circle.invite_token end,
    'members', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'member_id', m.id,
          'display_name', p.display_name,
          'username', p.username,
          'accessory', p.accessory,
          'role', m.role,
          'is_me', m.user_id = v_uid,
          'current_streak', s.current_streak,
          'level', s.level,
          'total_exp', s.total_exp,
          'accuracy_30d', s.accuracy_30d,
          'cards_7d', s.cards_7d
        )
        order by m.joined_at, m.id
      )
      from public.circle_members m
      join public.profiles p on p.id = m.user_id
      left join lateral private.shared_stats(m.user_id) s on true
      where m.circle_id = p_circle_id
    ), '[]'::jsonb)
  );
end;
$$;
revoke all on function public.get_circle(uuid) from public, anon, authenticated;
grant execute on function public.get_circle(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- get_circle_board: the circle streak, who studied today, and cards studied this week.
-- Members only. p_today is the caller's local date (daily_stats days are each person's local
-- dates); anything outside UTC today +/- 1 falls back to the UTC date.
--   streak: consecutive days, since the circle was made, on which anyone now in it studied.
--           Today not studied yet doesn't break it (same rule as the personal streak).
--   studied_today: how many members studied on p_today. A count only: no per-person flag.
--   weeks: [{ member_id, week_cards }], cards reviewed Monday..Sunday of p_today's week.
--          week_cards is null for another member whose show_weekly_cards is off; hidden members
--          still count toward streak and studied_today. No circle total is returned, so a
--          hidden number can't be worked out by subtraction.
-- ---------------------------------------------------------------------------
create or replace function public.get_circle_board(p_circle_id uuid, p_today date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_utc date := (pg_catalog.now() at time zone 'UTC')::date;
  v_today date;
  v_week date;
  v_since date;
  v_active date[];
  v_day date;
  v_streak integer := 0;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if p_circle_id is null or not private.is_circle_member(p_circle_id) then
    raise exception 'circle not found' using errcode = 'P0002';
  end if;
  v_today := case when p_today between v_utc - 1 and v_utc + 1 then p_today else v_utc end;
  v_week := pg_catalog.date_trunc('week', v_today::timestamp)::date;
  -- A day of slack for time zones behind UTC, where the circle was made on the day before.
  select (c.created_at at time zone 'UTC')::date - 1 into v_since from public.circles c where c.id = p_circle_id;

  select coalesce(pg_catalog.array_agg(distinct s.day), '{}') into v_active
  from public.daily_stats s
  join public.circle_members m on m.user_id = s.user_id and m.circle_id = p_circle_id
  where s.cards_reviewed > 0 and s.day between v_since and v_today;

  v_day := case
    when v_today = any (v_active) then v_today
    when v_today - 1 = any (v_active) then v_today - 1
  end;
  while v_day is not null and v_day = any (v_active) loop
    v_streak := v_streak + 1;
    v_day := v_day - 1;
  end loop;

  return pg_catalog.jsonb_build_object(
    'streak', v_streak,
    'studied_today', (
      select count(distinct s.user_id)
      from public.daily_stats s
      join public.circle_members m on m.user_id = s.user_id and m.circle_id = p_circle_id
      where s.day = v_today and s.cards_reviewed > 0
    ),
    'week_start', v_week,
    'weeks', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'member_id', m.id,
          'week_cards', case when m.user_id = v_uid or p.show_weekly_cards then coalesce((
            select sum(s.cards_reviewed)
            from public.daily_stats s
            where s.user_id = m.user_id and s.day between v_week and v_week + 6
          ), 0) end
        )
        order by m.joined_at, m.id
      )
      from public.circle_members m
      join public.profiles p on p.id = m.user_id
      where m.circle_id = p_circle_id
    ), '[]'::jsonb)
  );
end;
$$;
revoke all on function public.get_circle_board(uuid, date) from public, anon, authenticated;
grant execute on function public.get_circle_board(uuid, date) to authenticated;

-- ---------------------------------------------------------------------------
-- circle_decks: a member's own top-level deck shared into a circle. Members read them only
-- through list_circle_decks and get_circle_deck; nothing is granted on the table.
-- ---------------------------------------------------------------------------
create table if not exists public.circle_decks (
  id uuid primary key default gen_random_uuid(),
  circle_id uuid not null references public.circles (id) on delete cascade,
  sharer_id uuid not null references auth.users (id) on delete cascade,
  deck_id uuid not null,
  title text not null check (private.name_allowed(title)),
  created_at timestamptz not null default now(),
  constraint circle_decks_circle_deck_key unique (circle_id, deck_id),
  constraint circle_decks_deck_fk foreign key (deck_id, sharer_id)
    references public.decks (id, user_id) on delete cascade
);
alter table public.circle_decks enable row level security;
create index if not exists circle_decks_deck_idx on public.circle_decks (deck_id, sharer_id);
create index if not exists circle_decks_sharer_idx on public.circle_decks (sharer_id);
revoke all on table public.circle_decks from public, anon, authenticated;

-- Someone who leaves or is removed takes their shared decks with them.
create or replace function private.drop_member_circle_decks()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  delete from public.circle_decks d where d.circle_id = old.circle_id and d.sharer_id = old.user_id;
  return old;
end;
$$;
revoke all on function private.drop_member_circle_decks() from public, anon, authenticated;

create or replace trigger circle_members_drop_decks
  after delete on public.circle_members
  for each row execute function private.drop_member_circle_decks();

-- The get_shared_deck payload for one deck: live content of the deck and its live sub decks,
-- no occlusion cards, no ids, names or progress. Invoker rights: only definer RPCs call it.
create or replace function private.deck_payload(p_owner uuid, p_deck uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with deck as (
    select d.* from public.decks d
    where d.id = p_deck and d.user_id = p_owner and d.deleted_at is null
  ),
  subs as (
    select o.id, o.name, o.description, o.n, 's' || o.n::text as key
    from (
      select d.id, d.name, d.description,
             row_number() over (order by d.created_at, d.id) as n
      from public.decks d
      where d.parent_id = p_deck and d.user_id = p_owner and d.deleted_at is null
    ) o
  )
  select pg_catalog.jsonb_build_object(
    'deck', pg_catalog.jsonb_build_object('name', deck.name, 'description', deck.description),
    'subDecks', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object('key', sd.key, 'name', sd.name, 'description', sd.description)
        order by sd.n
      )
      from subs sd
    ), '[]'::jsonb),
    'cards', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'deckKey', sd.key, 'type', c.type, 'front', c.front, 'back', c.back, 'wrong', c.wrong
        )
        order by c.created_at, c.id
      )
      from public.cards c
      left join subs sd on sd.id = c.deck_id
      where c.user_id = p_owner
        and c.deleted_at is null
        and c.type <> 'occlusion'
        and (c.deck_id = p_deck or sd.id is not null)
    ), '[]'::jsonb)
  )
  from deck;
$$;
revoke all on function private.deck_payload(uuid, uuid) from public, anon, authenticated;

-- Members only. [{ id, title, card_count, shared_by, is_mine, can_remove }], newest first.
-- card_count is what a copy gets: live cards of the deck and its sub decks, no occlusion cards.
create or replace function public.list_circle_decks(p_circle_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_is_owner boolean;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if p_circle_id is null or not private.is_circle_member(p_circle_id) then
    raise exception 'circle not found' using errcode = 'P0002';
  end if;
  select c.owner_id = v_uid into v_is_owner from public.circles c where c.id = p_circle_id;

  return coalesce((
    select pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', cd.id,
        'title', cd.title,
        'card_count', (
          select count(*)
          from public.cards c
          join public.decks d on d.id = c.deck_id and d.user_id = c.user_id
          where c.user_id = cd.sharer_id
            and c.deleted_at is null
            and c.type <> 'occlusion'
            and d.deleted_at is null
            and (d.id = cd.deck_id or d.parent_id = cd.deck_id)
        ),
        'shared_by', p.display_name,
        'is_mine', cd.sharer_id = v_uid,
        'can_remove', cd.sharer_id = v_uid or coalesce(v_is_owner, false)
      )
      order by cd.created_at desc, cd.id
    )
    from public.circle_decks cd
    join public.decks dk on dk.id = cd.deck_id and dk.user_id = cd.sharer_id and dk.deleted_at is null
    join public.profiles p on p.id = cd.sharer_id
    where cd.circle_id = p_circle_id
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.list_circle_decks(uuid) from public, anon, authenticated;
grant execute on function public.list_circle_decks(uuid) to authenticated;

-- A member shares one of their own live top-level decks. At most 30 decks per circle.
-- Sharing the same deck again returns the existing id. The title is the deck name cut to 40
-- characters and must pass the name filter. Returns the circle deck id.
create or replace function public.share_deck_to_circle(p_circle_id uuid, p_deck_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_name text;
  v_title text;
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if p_circle_id is null or not private.is_circle_member(p_circle_id) then
    raise exception 'circle not found' using errcode = 'P0002';
  end if;
  select d.name into v_name
  from public.decks d
  where d.id = p_deck_id and d.user_id = v_uid and d.deleted_at is null and d.parent_id is null;
  if v_name is null then
    raise exception 'deck not found' using errcode = 'P0002';
  end if;
  v_title := pg_catalog.btrim(pg_catalog.left(pg_catalog.btrim(v_name), 40));
  if not private.name_allowed(v_title) then
    raise exception 'this deck name can''t be shared' using errcode = '22023';
  end if;
  perform 1 from public.circles c where c.id = p_circle_id for update;
  select cd.id into v_id from public.circle_decks cd where cd.circle_id = p_circle_id and cd.deck_id = p_deck_id;
  if v_id is not null then
    return v_id;
  end if;
  if (select count(*) from public.circle_decks cd where cd.circle_id = p_circle_id) >= 30 then
    raise exception 'at most 30 shared decks per circle' using errcode = '54000';
  end if;
  insert into public.circle_decks (circle_id, sharer_id, deck_id, title)
  values (p_circle_id, v_uid, p_deck_id, v_title)
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.share_deck_to_circle(uuid, uuid) from public, anon, authenticated;
grant execute on function public.share_deck_to_circle(uuid, uuid) to authenticated;

-- The sharer or the circle owner takes a deck off the circle (deletes the link row; the deck
-- itself and copies people made are untouched).
create or replace function public.unshare_circle_deck(p_circle_deck_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  select cd.id into v_id
  from public.circle_decks cd
  join public.circles c on c.id = cd.circle_id
  where cd.id = p_circle_deck_id
    and private.is_circle_member(cd.circle_id)
    and (cd.sharer_id = v_uid or c.owner_id = v_uid)
  for update of cd;
  if v_id is null then
    raise exception 'shared deck not found' using errcode = 'P0002';
  end if;
  delete from public.circle_decks cd where cd.id = v_id;
end;
$$;
revoke all on function public.unshare_circle_deck(uuid) from public, anon, authenticated;
grant execute on function public.unshare_circle_deck(uuid) to authenticated;

-- Members only. The same payload as get_shared_deck, for making one's own copy.
create or replace function public.get_circle_deck(p_circle_deck_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_row public.circle_decks%rowtype;
  v_result jsonb;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  select cd.* into v_row from public.circle_decks cd where cd.id = p_circle_deck_id;
  if not found or not private.is_circle_member(v_row.circle_id) then
    raise exception 'shared deck not found' using errcode = 'P0002';
  end if;
  v_result := private.deck_payload(v_row.sharer_id, v_row.deck_id);
  if v_result is null then
    raise exception 'shared deck not found' using errcode = 'P0002';
  end if;
  return v_result;
end;
$$;
revoke all on function public.get_circle_deck(uuid) from public, anon, authenticated;
grant execute on function public.get_circle_deck(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Reports gain 'circle_deck': p_ref = a circle deck id in a circle the caller belongs to,
-- shared by someone else.
-- ---------------------------------------------------------------------------
alter table public.reports drop constraint if exists reports_target_kind_check;
alter table public.reports add constraint reports_target_kind_check
  check (target_kind in ('friend', 'circle_member', 'circle', 'deck_share', 'circle_deck'));

create or replace function public.submit_report(
  p_kind text,
  p_ref uuid,
  p_reason text,
  p_details text default null,
  p_token text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_details text := pg_catalog.btrim(coalesce(p_details, ''));
  v_ref uuid;
  v_target uuid;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('friend', 'circle_member', 'circle', 'deck_share', 'circle_deck') then
    raise exception 'unknown report kind' using errcode = '22023';
  end if;
  if p_reason is null
     or p_reason not in ('spam', 'harassment', 'inappropriate_name', 'inappropriate_content', 'other') then
    raise exception 'unknown report reason' using errcode = '22023';
  end if;
  if pg_catalog.char_length(v_details) > 500 then
    raise exception 'details can be at most 500 characters' using errcode = '22023';
  end if;
  if (
    select count(*) from public.reports r
    where r.reporter_id = v_uid and r.created_at > pg_catalog.now() - interval '1 day'
  ) >= 20 then
    raise exception 'too many reports today' using errcode = '54000';
  end if;

  if p_kind = 'friend' then
    select f.id,
           case when f.requester_id = v_uid then f.addressee_id else f.requester_id end
    into v_ref, v_target
    from public.friendships f
    where f.id = p_ref
      and (f.requester_id = v_uid or f.addressee_id = v_uid)
      and (f.status <> 'blocked' or f.blocked_by = v_uid);
  elsif p_kind = 'circle_member' then
    select m.id, m.user_id into v_ref, v_target
    from public.circle_members m
    where m.id = p_ref
      and m.user_id <> v_uid
      and private.is_circle_member(m.circle_id);
  elsif p_kind = 'circle' then
    select c.id, c.owner_id into v_ref, v_target
    from public.circles c
    where c.id = p_ref
      and c.owner_id <> v_uid
      and private.is_circle_member(c.id);
  elsif p_kind = 'circle_deck' then
    select cd.id, cd.sharer_id into v_ref, v_target
    from public.circle_decks cd
    where cd.id = p_ref
      and cd.sharer_id <> v_uid
      and private.is_circle_member(cd.circle_id);
  else
    if p_token is not null and p_token ~ '^[0-9a-f]{64}$' then
      select s.id, s.owner_id into v_ref, v_target
      from public.deck_shares s
      where s.token = p_token and s.revoked_at is null and s.owner_id <> v_uid;
    end if;
  end if;

  if v_ref is null then
    raise exception 'nothing to report' using errcode = 'P0002';
  end if;

  insert into public.reports (reporter_id, target_kind, target_ref, target_user_id, reason, details)
  values (v_uid, p_kind, v_ref, v_target, p_reason, v_details);
end;
$$;
revoke all on function public.submit_report(text, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.submit_report(text, uuid, text, text, text) to authenticated;
