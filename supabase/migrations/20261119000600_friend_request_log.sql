-- Capi's Deck: friend request rate limit that survives declines and counts misses.
-- Forward-only. Requires 20261119000100 .. 20261119000500.
--
-- The limit used to count friendships rows, but declining and removing delete those rows, so a
-- send/decline loop had no limit. Now every call that finds a learner is logged, whatever the
-- outcome ('sent', 'accepted', 'already_friends', or a silent block), so the quota can't tell a
-- block apart either. Calls that raise (no learner found, own code) roll the log row back with
-- the rest of the call, so they still aren't counted.

create table if not exists private.friend_request_log (
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table private.friend_request_log enable row level security;
revoke all on table private.friend_request_log from public, anon, authenticated;
create index if not exists friend_request_log_user_idx on private.friend_request_log (user_id, created_at);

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

  -- Rate limit first (30 per 24 hours), so a block can't be told apart by hitting the limit.
  -- Serialized per user so concurrent calls can't overshoot. Expired log rows are pruned here.
  perform 1 from public.profiles p where p.id = v_uid for update;
  delete from private.friend_request_log l
  where l.user_id = v_uid and l.created_at <= pg_catalog.now() - interval '1 day';
  if (select count(*) from private.friend_request_log l where l.user_id = v_uid) >= 30 then
    raise exception 'too many friend requests today' using errcode = '54000';
  end if;
  insert into private.friend_request_log (user_id) values (v_uid);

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
