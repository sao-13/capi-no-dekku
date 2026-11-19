-- Capi's Deck: daily totals per device, guest history claims, and server-side stats.
-- Forward-only. Requires 20261119000100 and 20261119000200.
-- "Today" is the UTC date on the server; the server stores no time zone.

create table if not exists public.daily_stats (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  device_id uuid not null,
  day date not null,
  cards_reviewed integer not null,
  correct integer not null,
  quizzes integer not null default 0,
  -- Same formula as src/lib/xp.ts for one day on one device. Totals recompute the +15 day bonus
  -- once per day across devices (private.user_stats), so they don't sum this column.
  exp_gained integer generated always as (
    correct * 10 + (cards_reviewed - correct) * 3 + quizzes * 20
    + case when cards_reviewed > 0 then 15 else 0 end
  ) stored,
  updated_at timestamptz not null default now(),
  primary key (user_id, day, device_id),
  constraint daily_stats_correct_range check (correct >= 0 and correct <= cards_reviewed),
  constraint daily_stats_cards_cap check (cards_reviewed <= 5000),
  constraint daily_stats_quizzes_range check (quizzes >= 0 and quizzes <= 500 and quizzes <= cards_reviewed),
  constraint daily_stats_day_floor check (day >= date '2020-01-01')
);
alter table public.daily_stats enable row level security;

create table if not exists public.guest_claims (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  device_id uuid not null,
  claimed_at timestamptz not null default now(),
  days integer not null default 0,
  primary key (user_id, device_id)
);
alter table public.guest_claims enable row level security;

-- Clients read their own daily rows; every write goes through the functions below.
revoke all on table public.daily_stats from public, anon, authenticated;
grant select on table public.daily_stats to authenticated;
revoke all on table public.guest_claims from public, anon, authenticated;

drop policy if exists daily_stats_select_own on public.daily_stats;
create policy daily_stats_select_own on public.daily_stats
  for select to authenticated using (user_id = (select auth.uid()));

-- No grant on guest_claims, so this policy only matters if a grant is added later.
drop policy if exists guest_claims_select_own on public.guest_claims;
create policy guest_claims_select_own on public.guest_claims
  for select to authenticated using (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- push_daily_stats: normal writes. <= 10 rows, day in [today - 7, today + 1], values only grow.
-- p_rows: [{ "day": "YYYY-MM-DD", "cards_reviewed": n, "correct": n, "quizzes": n }]
-- ---------------------------------------------------------------------------
create or replace function public.push_daily_stats(p_device_id uuid, p_rows jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_today date := (pg_catalog.now() at time zone 'UTC')::date;
  v_n integer;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if p_device_id is null then
    raise exception 'p_device_id is required' using errcode = '22023';
  end if;
  if p_rows is null or pg_catalog.jsonb_typeof(p_rows) <> 'array' then
    raise exception 'p_rows must be a JSON array' using errcode = '22023';
  end if;
  if pg_catalog.jsonb_array_length(p_rows) > 10 then
    raise exception 'at most 10 rows per call' using errcode = '54000';
  end if;

  -- Validate every incoming row on its own: on the conflict path the CHECKs only see the merged row.
  if exists (
    select 1
    from pg_catalog.jsonb_to_recordset(p_rows) as x(day date, cards_reviewed integer, correct integer, quizzes integer)
    where x.day is null
       or x.day < v_today - 7
       or x.day > v_today + 1
  ) then
    raise exception 'day outside the allowed window' using errcode = '22023';
  end if;
  if exists (
    select 1
    from pg_catalog.jsonb_to_recordset(p_rows) as x(day date, cards_reviewed integer, correct integer, quizzes integer)
    where x.cards_reviewed is null
       or x.correct is null
       or x.correct < 0
       or x.correct > x.cards_reviewed
       or x.cards_reviewed > 5000
       or coalesce(x.quizzes, 0) < 0
       or coalesce(x.quizzes, 0) > 500
       or coalesce(x.quizzes, 0) > x.cards_reviewed
  ) then
    raise exception 'daily numbers out of range' using errcode = '22023';
  end if;

  -- Serialize per user so the cross-device day cap below holds under concurrent pushes.
  perform 1 from public.profiles p where p.id = v_uid for update;

  with r as (
    insert into public.daily_stats as s
      (user_id, device_id, day, cards_reviewed, correct, quizzes, updated_at)
    select v_uid, p_device_id, x.day,
           max(x.cards_reviewed), max(x.correct), max(coalesce(x.quizzes, 0)), pg_catalog.now()
    from pg_catalog.jsonb_to_recordset(p_rows) as x(day date, cards_reviewed integer, correct integer, quizzes integer)
    group by x.day
    on conflict (user_id, day, device_id) do update set
      cards_reviewed = greatest(s.cards_reviewed, excluded.cards_reviewed),
      correct = greatest(s.correct, excluded.correct),
      quizzes = greatest(s.quizzes, excluded.quizzes),
      updated_at = pg_catalog.now()
    returning 1
  )
  select count(*) into v_n from r;

  -- The per-row caps hold per device; without this, new device ids would make EXP unbounded.
  if exists (
    select 1
    from public.daily_stats s
    where s.user_id = v_uid
      and s.day in (select x.day from pg_catalog.jsonb_to_recordset(p_rows) as x(day date))
    group by s.day
    having sum(s.cards_reviewed) > 5000 or sum(s.quizzes) > 500
  ) then
    raise exception 'daily totals across devices out of range' using errcode = '22023';
  end if;
  return v_n;
end;
$$;
revoke all on function public.push_daily_stats(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.push_daily_stats(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- claim_guest_history: first sign-in on a device. Once per (user, device), at most 5 devices,
-- <= 3650 rows, days 2020-01-01 .. today + 1, never overwrites existing rows.
-- ---------------------------------------------------------------------------
create or replace function public.claim_guest_history(p_device_id uuid, p_rows jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_today date := (pg_catalog.now() at time zone 'UTC')::date;
  v_n integer;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if p_device_id is null then
    raise exception 'p_device_id is required' using errcode = '22023';
  end if;
  if p_rows is null or pg_catalog.jsonb_typeof(p_rows) <> 'array' then
    raise exception 'p_rows must be a JSON array' using errcode = '22023';
  end if;
  if pg_catalog.jsonb_array_length(p_rows) > 3650 then
    raise exception 'at most 3650 rows' using errcode = '54000';
  end if;

  -- Serialize claims per user so the 5-device limit holds under concurrency.
  perform 1 from public.profiles p where p.id = v_uid for update;

  if exists (
    select 1 from public.guest_claims g where g.user_id = v_uid and g.device_id = p_device_id
  ) then
    raise exception 'history from this device was already claimed' using errcode = '23505';
  end if;
  if (select count(*) from public.guest_claims g where g.user_id = v_uid) >= 5 then
    raise exception 'history can be claimed from at most 5 devices' using errcode = '54000';
  end if;

  if exists (
    select 1
    from pg_catalog.jsonb_to_recordset(p_rows) as x(day date, cards_reviewed integer, correct integer, quizzes integer)
    where x.day is null
       or x.day < date '2020-01-01'
       or x.day > v_today + 1
  ) then
    raise exception 'day outside the allowed range' using errcode = '22023';
  end if;
  if exists (
    select 1
    from pg_catalog.jsonb_to_recordset(p_rows) as x(day date, cards_reviewed integer, correct integer, quizzes integer)
    where x.cards_reviewed is null
       or x.correct is null
       or x.correct < 0
       or x.correct > x.cards_reviewed
       or x.cards_reviewed > 5000
       or coalesce(x.quizzes, 0) < 0
       or coalesce(x.quizzes, 0) > 500
       or coalesce(x.quizzes, 0) > x.cards_reviewed
  ) then
    raise exception 'daily numbers out of range' using errcode = '22023';
  end if;

  with r as (
    insert into public.daily_stats (user_id, device_id, day, cards_reviewed, correct, quizzes)
    select v_uid, p_device_id, x.day,
           max(x.cards_reviewed), max(x.correct), max(coalesce(x.quizzes, 0))
    from pg_catalog.jsonb_to_recordset(p_rows) as x(day date, cards_reviewed integer, correct integer, quizzes integer)
    group by x.day
    on conflict (user_id, day, device_id) do nothing
    returning 1
  )
  select count(*) into v_n from r;

  insert into public.guest_claims (user_id, device_id, days) values (v_uid, p_device_id, v_n);
  return v_n;
end;
$$;
revoke all on function public.claim_guest_history(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.claim_guest_history(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- private.user_stats: computed from daily_stats summed across devices per day. Not granted to
-- clients; get_my_stats, list_friends and get_circle call it and apply visibility rules.
-- ---------------------------------------------------------------------------
create or replace function private.user_stats(p_user uuid)
returns table (
  current_streak integer,
  longest_streak integer,
  total_exp bigint,
  level integer,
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
  v_today date := (pg_catalog.now() at time zone 'UTC')::date;
  v_run integer;
  v_last date;
  v_longest integer;
  v_exp bigint;
  v_acc numeric;
  v_cards bigint;
  v_level integer;
begin
  if (select auth.uid()) is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;

  with d as (
    select s.day,
           sum(s.cards_reviewed)::bigint as cr,
           sum(s.correct)::bigint as c,
           sum(s.quizzes)::bigint as q
    from public.daily_stats s
    where s.user_id = p_user
    group by s.day
    having sum(s.cards_reviewed) > 0
  ),
  g as (
    select d.day, d.day - (row_number() over (order by d.day))::integer as grp
    from d
  ),
  runs as (
    select count(*)::integer as len, max(g.day) as last_day
    from g
    group by g.grp
  )
  select
    (select r.len from runs r order by r.last_day desc limit 1),
    (select max(r.last_day) from runs r),
    coalesce((select max(r.len) from runs r), 0),
    coalesce((select sum(d.c * 10 + (d.cr - d.c) * 3 + d.q * 20 + 15) from d), 0)::bigint,
    (select case when sum(d.cr) > 0 then round(sum(d.c)::numeric / sum(d.cr), 3) end
       from d where d.day >= v_today - 29),
    coalesce((select sum(d.cr) from d where d.day >= v_today - 6), 0)::bigint
  into v_run, v_last, v_longest, v_exp, v_acc, v_cards;

  -- Level n starts at 50*n*(n-1) EXP (src/lib/xp.ts).
  v_level := greatest(1, floor((1 + sqrt(1 + 0.08 * v_exp::numeric)) / 2)::integer);
  while 50::bigint * (v_level + 1) * v_level <= v_exp loop
    v_level := v_level + 1;
  end loop;
  while v_level > 1 and 50::bigint * v_level * (v_level - 1) > v_exp loop
    v_level := v_level - 1;
  end loop;

  current_streak := case when v_last is null or v_last < v_today - 2 then 0 else v_run end;
  longest_streak := v_longest;
  total_exp := v_exp;
  level := v_level;
  accuracy_30d := v_acc;
  cards_7d := v_cards;
  return next;
end;
$$;
revoke all on function private.user_stats(uuid) from public, anon, authenticated;

-- The caller's own stats.
create or replace function public.get_my_stats()
returns table (
  current_streak integer,
  longest_streak integer,
  total_exp bigint,
  level integer,
  accuracy_30d numeric,
  cards_7d bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  return query select s.* from private.user_stats((select auth.uid())) s;
end;
$$;
revoke all on function public.get_my_stats() from public, anon, authenticated;
grant execute on function public.get_my_stats() to authenticated;
