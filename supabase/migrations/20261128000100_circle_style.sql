-- Capi's Deck: a colour and a mascot look per circle, set when it is made and changed by the owner.
-- Forward-only. Requires 20261119000100 .. 20261123000100.

-- color: null for circles made before this file (the page then picks one by a hash of the id).
alter table public.circles add column if not exists color text;
alter table public.circles add column if not exists mascot text not null default 'plain';

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conname = 'circles_color_check' and conrelid = 'public.circles'::regclass
  ) then
    alter table public.circles add constraint circles_color_check
      check (color is null or color in ('rust', 'navy', 'peach', 'tan'));
  end if;
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conname = 'circles_mascot_check' and conrelid = 'public.circles'::regclass
  ) then
    alter table public.circles add constraint circles_mascot_check
      check (mascot in ('flower', 'heart', 'sleepy', 'plain'));
  end if;
end $$;

-- Members may read them like the name (column grant; owner_id and invite_token stay hidden).
grant select (color, mascot) on table public.circles to authenticated;

-- create_circle gains p_color and p_mascot. A new parameter list would add an overload that
-- PostgREST can't choose between, so the old one is dropped first.
drop function if exists public.create_circle(text);
create or replace function public.create_circle(p_name text, p_color text default null, p_mascot text default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_name text := pg_catalog.btrim(coalesce(p_name, ''));
  v_color text := coalesce(p_color, 'rust');
  v_mascot text := coalesce(p_mascot, 'plain');
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if not private.name_allowed(v_name) then
    raise exception 'circle name not allowed' using errcode = '22023';
  end if;
  if v_color not in ('rust', 'navy', 'peach', 'tan') or v_mascot not in ('flower', 'heart', 'sleepy', 'plain') then
    raise exception 'unknown colour or look' using errcode = '22023';
  end if;
  perform 1 from public.profiles p where p.id = v_uid for update;
  if (select count(*) from public.circles c where c.owner_id = v_uid) >= 10 then
    raise exception 'you can own at most 10 circles' using errcode = '54000';
  end if;
  insert into public.circles (owner_id, name, invite_token, color, mascot)
  values (v_uid, v_name, private.new_token(), v_color, v_mascot)
  returning id into v_id;
  insert into public.circle_members (circle_id, user_id, role) values (v_id, v_uid, 'owner');
  return v_id;
end;
$$;
revoke all on function public.create_circle(text, text, text) from public, anon, authenticated;
grant execute on function public.create_circle(text, text, text) to authenticated;

-- Owner only: the name (name filter), colour and look. Anyone else gets P0002.
create or replace function public.update_circle(p_circle_id uuid, p_name text, p_color text, p_mascot text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_name text := pg_catalog.btrim(coalesce(p_name, ''));
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if not private.name_allowed(v_name) then
    raise exception 'circle name not allowed' using errcode = '22023';
  end if;
  if p_color is null or p_color not in ('rust', 'navy', 'peach', 'tan')
     or p_mascot is null or p_mascot not in ('flower', 'heart', 'sleepy', 'plain') then
    raise exception 'unknown colour or look' using errcode = '22023';
  end if;
  update public.circles c
  set name = v_name, color = p_color, mascot = p_mascot
  where c.id = p_circle_id and c.owner_id = v_uid
  returning c.id into v_id;
  if v_id is null then
    raise exception 'circle not found' using errcode = 'P0002';
  end if;
end;
$$;
revoke all on function public.update_circle(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.update_circle(uuid, text, text, text) to authenticated;

-- get_circle: as in 20261123000100, plus color and mascot.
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
    'color', v_circle.color,
    'mascot', v_circle.mascot,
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
