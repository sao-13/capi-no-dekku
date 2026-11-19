-- Capi's Deck: friendships, circles, and the definer RPCs that are their only write path.
-- Forward-only. Requires 20261119000100 .. 20261119000300.
-- Other users' auth UUIDs are never returned: rows are keyed by friendship and member ids.

-- ---------------------------------------------------------------------------
-- friendships
-- ---------------------------------------------------------------------------
create table if not exists public.friendships (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references auth.users (id) on delete cascade,
  addressee_id uuid not null references auth.users (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'blocked')),
  blocked_by uuid references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint friendships_not_self check (requester_id <> addressee_id),
  constraint friendships_blocked_by_party check (
    (status = 'blocked') = (blocked_by is not null)
    and (blocked_by is null or blocked_by = requester_id or blocked_by = addressee_id)
  )
);
alter table public.friendships enable row level security;

create unique index if not exists friendships_pair_key
  on public.friendships (least(requester_id, addressee_id), greatest(requester_id, addressee_id));
create index if not exists friendships_requester_idx on public.friendships (requester_id, status);
create index if not exists friendships_addressee_idx on public.friendships (addressee_id, status);
create index if not exists friendships_blocked_by_idx on public.friendships (blocked_by);

-- Column grant: the party UUIDs and blocked_by stay hidden (use list_friends()).
revoke all on table public.friendships from public, anon, authenticated;
grant select (id, status, created_at, updated_at) on table public.friendships to authenticated;

drop policy if exists friendships_select_party on public.friendships;
create policy friendships_select_party on public.friendships
  for select to authenticated
  using (
    (requester_id = (select auth.uid()) or addressee_id = (select auth.uid()))
    and (status <> 'blocked' or blocked_by = (select auth.uid()))
  );

create or replace trigger friendships_set_updated_at
  before update on public.friendships
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------------
-- circles and circle_members
-- ---------------------------------------------------------------------------
create table if not exists public.circles (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (private.name_allowed(name)),
  invite_token text not null unique check (invite_token ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.circles enable row level security;
create index if not exists circles_owner_idx on public.circles (owner_id);

create table if not exists public.circle_members (
  id uuid primary key default gen_random_uuid(),
  circle_id uuid not null references public.circles (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'member')),
  joined_at timestamptz not null default now(),
  constraint circle_members_circle_user_key unique (circle_id, user_id)
);
alter table public.circle_members enable row level security;
create index if not exists circle_members_user_idx on public.circle_members (user_id);

create or replace trigger circles_set_updated_at
  before update on public.circles
  for each row execute function private.set_updated_at();

-- Membership check for the circles policy. Security definer so the policy doesn't recurse
-- through circle_members RLS. Returns false (no exception) when nobody is signed in.
create or replace function private.is_circle_member(p_circle_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.circle_members m
    where m.circle_id = p_circle_id
      and m.user_id = (select auth.uid())
  );
$$;
revoke all on function private.is_circle_member(uuid) from public, anon;
grant execute on function private.is_circle_member(uuid) to authenticated;

-- Column grant: invite_token (owner only, via get_circle) and owner_id stay hidden.
revoke all on table public.circles from public, anon, authenticated;
grant select (id, name, created_at, updated_at) on table public.circles to authenticated;
revoke all on table public.circle_members from public, anon, authenticated;
grant select on table public.circle_members to authenticated;

drop policy if exists circles_select_member on public.circles;
create policy circles_select_member on public.circles
  for select to authenticated
  using (owner_id = (select auth.uid()) or private.is_circle_member(id));

drop policy if exists circle_members_select_own on public.circle_members;
create policy circle_members_select_own on public.circle_members
  for select to authenticated
  using (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Stats another user may see, by their show_* flags. The caller decides eligibility
-- (accepted friend or fellow circle member). Not granted to clients.
-- ---------------------------------------------------------------------------
create or replace function private.shared_stats(p_user uuid)
returns table (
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
  v_profile public.profiles%rowtype;
  v_stats record;
begin
  if (select auth.uid()) is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  select p.* into v_profile from public.profiles p where p.id = p_user;
  if not found then
    return;
  end if;
  select s.* into v_stats from private.user_stats(p_user) s;
  current_streak := case when v_profile.show_streak then v_stats.current_streak end;
  level := case when v_profile.show_level then v_stats.level end;
  total_exp := case when v_profile.show_level then v_stats.total_exp end;
  accuracy_30d := case when v_profile.show_accuracy then v_stats.accuracy_30d end;
  cards_7d := case when v_profile.show_weekly_cards then v_stats.cards_7d end;
  return next;
end;
$$;
revoke all on function private.shared_stats(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Friend RPCs
-- ---------------------------------------------------------------------------

-- Exactly one of p_code (friend code) or p_username. A username only resolves for searchable
-- profiles, so a private username looks the same as one that doesn't exist.
-- Returns 'sent' | 'accepted' | 'already_friends'. A block on either side returns 'sent'
-- and changes nothing, so blocks are never revealed.
create or replace function public.send_friend_request(p_code text default null, p_username text default null)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_code text := nullif(pg_catalog.upper(pg_catalog.btrim(p_code)), '');
  v_name text := nullif(pg_catalog.lower(pg_catalog.btrim(p_username)), '');
  v_target uuid;
  v_row public.friendships%rowtype;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if (v_code is null) = (v_name is null) then
    raise exception 'give exactly one of p_code or p_username' using errcode = '22023';
  end if;
  if pg_catalog.char_length(coalesce(v_code, v_name)) > 40 then
    raise exception 'no learner found' using errcode = 'P0002';
  end if;

  -- Rate limit first, so a block can't be told apart by hitting the limit.
  if (
    select count(*) from public.friendships f
    where f.requester_id = v_uid and f.created_at > pg_catalog.now() - interval '1 day'
  ) >= 30 then
    raise exception 'too many friend requests today' using errcode = '54000';
  end if;

  if v_code is not null then
    select p.id into v_target from public.profiles p where p.friend_code = v_code;
  else
    select p.id into v_target from public.profiles p where p.username = v_name and p.searchable;
  end if;
  if v_target is null then
    raise exception 'no learner found' using errcode = 'P0002';
  end if;
  if v_target = v_uid then
    raise exception 'that is your own code' using errcode = '22023';
  end if;

  select f.* into v_row
  from public.friendships f
  where least(f.requester_id, f.addressee_id) = least(v_uid, v_target)
    and greatest(f.requester_id, f.addressee_id) = greatest(v_uid, v_target)
  for update;

  if found then
    if v_row.status = 'blocked' then
      return 'sent';
    elsif v_row.status = 'accepted' then
      return 'already_friends';
    elsif v_row.requester_id = v_uid then
      return 'sent';
    end if;
    update public.friendships f set status = 'accepted' where f.id = v_row.id;
    return 'accepted';
  end if;

  begin
    insert into public.friendships (requester_id, addressee_id) values (v_uid, v_target);
  exception when unique_violation then
    -- The other person sent one at the same moment; theirs stands.
    return 'sent';
  end;
  return 'sent';
end;
$$;
revoke all on function public.send_friend_request(text, text) from public, anon, authenticated;
grant execute on function public.send_friend_request(text, text) to authenticated;

-- Addressee only. Accept marks it accepted; decline deletes the pending row (allowed hard delete).
create or replace function public.respond_friend_request(p_friendship_id uuid, p_accept boolean)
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
  if p_friendship_id is null or p_accept is null then
    raise exception 'p_friendship_id and p_accept are required' using errcode = '22023';
  end if;
  select f.id into v_id
  from public.friendships f
  where f.id = p_friendship_id and f.addressee_id = v_uid and f.status = 'pending'
  for update;
  if v_id is null then
    raise exception 'request not found' using errcode = 'P0002';
  end if;
  if p_accept then
    update public.friendships f set status = 'accepted' where f.id = v_id;
  else
    delete from public.friendships f where f.id = v_id;
  end if;
end;
$$;
revoke all on function public.respond_friend_request(uuid, boolean) from public, anon, authenticated;
grant execute on function public.respond_friend_request(uuid, boolean) to authenticated;

-- Either party. Deletes the accepted row (allowed hard delete); either side may send a new request later.
create or replace function public.remove_friend(p_friendship_id uuid)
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
  select f.id into v_id
  from public.friendships f
  where f.id = p_friendship_id
    and (f.requester_id = v_uid or f.addressee_id = v_uid)
    and f.status = 'accepted'
  for update;
  if v_id is null then
    raise exception 'friend not found' using errcode = 'P0002';
  end if;
  delete from public.friendships f where f.id = v_id;
end;
$$;
revoke all on function public.remove_friend(uuid) from public, anon, authenticated;
grant execute on function public.remove_friend(uuid) to authenticated;

-- Either party, any status. A row the other person already blocked looks like "not found".
create or replace function public.block_friend(p_friendship_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_row public.friendships%rowtype;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  select f.* into v_row
  from public.friendships f
  where f.id = p_friendship_id and (f.requester_id = v_uid or f.addressee_id = v_uid)
  for update;
  if not found or (v_row.status = 'blocked' and v_row.blocked_by <> v_uid) then
    raise exception 'friend not found' using errcode = 'P0002';
  end if;
  if v_row.status <> 'blocked' then
    update public.friendships f set status = 'blocked', blocked_by = v_uid where f.id = v_row.id;
  end if;
end;
$$;
revoke all on function public.block_friend(uuid) from public, anon, authenticated;
grant execute on function public.block_friend(uuid) to authenticated;

-- The caller's friendships. Stats only for accepted friends, filtered by the friend's flags.
-- direction: 'incoming' | 'outgoing' for pending rows, null otherwise. Blocked rows appear only
-- to the blocker, without stats.
create or replace function public.list_friends()
returns table (
  friendship_id uuid,
  status text,
  direction text,
  display_name text,
  username text,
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

-- Prefix search on usernames of searchable profiles. 3-20 characters after trim.
-- Excludes the caller and anyone blocked either way. Returns username and display name only.
create or replace function public.search_profiles(p_query text)
returns table (username text, display_name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid uuid := (select auth.uid());
  v_q text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_query, '')));
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if pg_catalog.char_length(v_q) not between 3 and 20 then
    raise exception 'search needs 3 to 20 characters' using errcode = '22023';
  end if;
  if v_q !~ '^[a-z0-9_]+$' then
    return;
  end if;
  return query
  select p.username, p.display_name
  from public.profiles p
  where p.searchable
    and p.username like pg_catalog.replace(v_q, '_', '\_') || '%'
    and p.id <> v_uid
    and not exists (
      select 1
      from public.friendships f
      where f.status = 'blocked'
        and least(f.requester_id, f.addressee_id) = least(v_uid, p.id)
        and greatest(f.requester_id, f.addressee_id) = greatest(v_uid, p.id)
    )
  order by p.username
  limit 10;
end;
$$;
revoke all on function public.search_profiles(text) from public, anon, authenticated;
grant execute on function public.search_profiles(text) to authenticated;

-- ---------------------------------------------------------------------------
-- Circle RPCs
-- ---------------------------------------------------------------------------

-- At most 10 owned circles. The owner joins as role 'owner'. Returns the circle id.
create or replace function public.create_circle(p_name text)
returns uuid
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
  perform 1 from public.profiles p where p.id = v_uid for update;
  if (select count(*) from public.circles c where c.owner_id = v_uid) >= 10 then
    raise exception 'you can own at most 10 circles' using errcode = '54000';
  end if;
  insert into public.circles (owner_id, name, invite_token)
  values (v_uid, v_name, private.new_token())
  returning id into v_id;
  insert into public.circle_members (circle_id, user_id, role) values (v_id, v_uid, 'owner');
  return v_id;
end;
$$;
revoke all on function public.create_circle(text) from public, anon, authenticated;
grant execute on function public.create_circle(text) to authenticated;

-- Owner only. Replaces the invite token (old links stop working) and returns the new one.
create or replace function public.rotate_circle_invite(p_circle_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_token text;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  update public.circles c
  set invite_token = private.new_token()
  where c.id = p_circle_id and c.owner_id = v_uid
  returning c.invite_token into v_token;
  if v_token is null then
    raise exception 'circle not found' using errcode = 'P0002';
  end if;
  return v_token;
end;
$$;
revoke all on function public.rotate_circle_invite(uuid) from public, anon, authenticated;
grant execute on function public.rotate_circle_invite(uuid) to authenticated;

-- Join by invite token. Idempotent for members. At most 30 members. Returns the circle id.
create or replace function public.join_circle(p_token text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_circle uuid;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    raise exception 'invite link not valid' using errcode = 'P0002';
  end if;
  select c.id into v_circle from public.circles c where c.invite_token = p_token for update;
  if v_circle is null then
    raise exception 'invite link not valid' using errcode = 'P0002';
  end if;
  if exists (
    select 1 from public.circle_members m where m.circle_id = v_circle and m.user_id = v_uid
  ) then
    return v_circle;
  end if;
  if (select count(*) from public.circle_members m where m.circle_id = v_circle) >= 30 then
    raise exception 'this circle is full (30 members)' using errcode = '54000';
  end if;
  insert into public.circle_members (circle_id, user_id, role) values (v_circle, v_uid, 'member');
  return v_circle;
end;
$$;
revoke all on function public.join_circle(text) from public, anon, authenticated;
grant execute on function public.join_circle(text) to authenticated;

-- Leave a circle (deletes the membership row). An owner hands the circle to the
-- longest-standing member, or deletes the circle when nobody else is in it.
create or replace function public.leave_circle(p_circle_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_member public.circle_members%rowtype;
  v_next public.circle_members%rowtype;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  perform 1 from public.circles c where c.id = p_circle_id for update;
  select m.* into v_member
  from public.circle_members m
  where m.circle_id = p_circle_id and m.user_id = v_uid;
  if not found then
    raise exception 'circle not found' using errcode = 'P0002';
  end if;

  if v_member.role = 'owner' then
    select m.* into v_next
    from public.circle_members m
    where m.circle_id = p_circle_id and m.user_id <> v_uid
    order by m.joined_at, m.id
    limit 1;
    if not found then
      delete from public.circles c where c.id = p_circle_id;
      return;
    end if;
    update public.circles c set owner_id = v_next.user_id where c.id = p_circle_id;
    update public.circle_members m set role = 'owner' where m.id = v_next.id;
  end if;

  delete from public.circle_members m where m.id = v_member.id;
end;
$$;
revoke all on function public.leave_circle(uuid) from public, anon, authenticated;
grant execute on function public.leave_circle(uuid) to authenticated;

-- Owner only, and not themselves (they use leave_circle).
create or replace function public.remove_circle_member(p_member_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_member public.circle_members%rowtype;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  select m.* into v_member
  from public.circle_members m
  join public.circles c on c.id = m.circle_id
  where m.id = p_member_id and c.owner_id = v_uid
  for update of m;
  if not found then
    raise exception 'member not found' using errcode = 'P0002';
  end if;
  if v_member.user_id = v_uid then
    raise exception 'use leave_circle to leave your own circle' using errcode = '22023';
  end if;
  delete from public.circle_members m where m.id = v_member.id;
end;
$$;
revoke all on function public.remove_circle_member(uuid) from public, anon, authenticated;
grant execute on function public.remove_circle_member(uuid) to authenticated;

-- Members only. Returns
-- { id, name, is_owner, invite_token (owner only, else null),
--   members: [{ member_id, display_name, username, role, is_me,
--               current_streak, level, total_exp, accuracy_30d, cards_7d }] }
-- Member stats follow each member's show_* flags.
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
