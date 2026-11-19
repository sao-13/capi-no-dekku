-- Capi's Deck: share-by-link and moderation reports.
-- Forward-only. Requires 20261119000100 .. 20261119000400.

-- ---------------------------------------------------------------------------
-- deck_shares
-- ---------------------------------------------------------------------------
create table if not exists public.deck_shares (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  deck_id uuid not null,
  token text not null unique check (token ~ '^[0-9a-f]{64}$'),
  title text not null check (private.name_allowed(title)),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  constraint deck_shares_deck_fk foreign key (deck_id, owner_id)
    references public.decks (id, user_id) on delete cascade
);
alter table public.deck_shares enable row level security;
create index if not exists deck_shares_owner_idx on public.deck_shares (owner_id, revoked_at);
create index if not exists deck_shares_deck_idx on public.deck_shares (deck_id, owner_id);

revoke all on table public.deck_shares from public, anon, authenticated;
grant select on table public.deck_shares to authenticated;

drop policy if exists deck_shares_select_own on public.deck_shares;
create policy deck_shares_select_own on public.deck_shares
  for select to authenticated
  using (owner_id = (select auth.uid()));

-- Own, not deleted deck. At most 50 active (unrevoked) shares. The title is the deck name cut
-- to 40 characters and must pass the name filter. Returns the token.
create or replace function public.create_deck_share(p_deck_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_name text;
  v_title text;
  v_token text;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  select d.name into v_name
  from public.decks d
  where d.id = p_deck_id and d.user_id = v_uid and d.deleted_at is null;
  if v_name is null then
    raise exception 'deck not found' using errcode = 'P0002';
  end if;
  v_title := pg_catalog.btrim(pg_catalog.left(pg_catalog.btrim(v_name), 40));
  if not private.name_allowed(v_title) then
    raise exception 'this deck name can''t be used for a share link' using errcode = '22023';
  end if;
  perform 1 from public.profiles p where p.id = v_uid for update;
  if (
    select count(*) from public.deck_shares s where s.owner_id = v_uid and s.revoked_at is null
  ) >= 50 then
    raise exception 'at most 50 active share links' using errcode = '54000';
  end if;
  v_token := private.new_token();
  insert into public.deck_shares (owner_id, deck_id, token, title)
  values (v_uid, p_deck_id, v_token, v_title);
  return v_token;
end;
$$;
revoke all on function public.create_deck_share(uuid) from public, anon, authenticated;
grant execute on function public.create_deck_share(uuid) to authenticated;

-- Owner only. Idempotent: revoking a revoked share is a no-op.
create or replace function public.revoke_deck_share(p_share_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.deck_shares s where s.id = p_share_id and s.owner_id = v_uid
  ) then
    raise exception 'share not found' using errcode = 'P0002';
  end if;
  update public.deck_shares s
  set revoked_at = pg_catalog.now()
  where s.id = p_share_id and s.owner_id = v_uid and s.revoked_at is null;
end;
$$;
revoke all on function public.revoke_deck_share(uuid) from public, anon, authenticated;
grant execute on function public.revoke_deck_share(uuid) to authenticated;

-- Any signed-in user with a valid, unrevoked token for a deck that isn't deleted.
-- Live content of the deck and its live sub decks and cards, without occlusion cards
-- (images are not on the server). No ids, user ids, owner names or progress:
-- { "deck": { "name", "description" },
--   "subDecks": [{ "key", "name", "description" }],
--   "cards": [{ "deckKey", "type", "front", "back", "wrong" }] }
-- deckKey is null for cards in the shared deck itself, else the key of their sub deck.
create or replace function public.get_shared_deck(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_share public.deck_shares%rowtype;
  v_deck public.decks%rowtype;
  v_result jsonb;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    raise exception 'share link not valid' using errcode = 'P0002';
  end if;
  select s.* into v_share
  from public.deck_shares s
  where s.token = p_token and s.revoked_at is null;
  if not found then
    raise exception 'share link not valid' using errcode = 'P0002';
  end if;
  select d.* into v_deck
  from public.decks d
  where d.id = v_share.deck_id and d.user_id = v_share.owner_id and d.deleted_at is null;
  if not found then
    raise exception 'share link not valid' using errcode = 'P0002';
  end if;

  with subs as (
    select o.id, o.name, o.description, o.n, 's' || o.n::text as key
    from (
      select d.id, d.name, d.description,
             row_number() over (order by d.created_at, d.id) as n
      from public.decks d
      where d.parent_id = v_deck.id
        and d.user_id = v_share.owner_id
        and d.deleted_at is null
    ) o
  )
  select pg_catalog.jsonb_build_object(
    'deck', pg_catalog.jsonb_build_object('name', v_deck.name, 'description', v_deck.description),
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
      where c.user_id = v_share.owner_id
        and c.deleted_at is null
        and c.type <> 'occlusion'
        and (c.deck_id = v_deck.id or sd.id is not null)
    ), '[]'::jsonb)
  )
  into v_result;
  return v_result;
end;
$$;
revoke all on function public.get_shared_deck(text) from public, anon, authenticated;
grant execute on function public.get_shared_deck(text) to authenticated;

-- ---------------------------------------------------------------------------
-- reports
-- ---------------------------------------------------------------------------
create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  target_kind text not null check (target_kind in ('friend', 'circle_member', 'circle', 'deck_share')),
  target_ref uuid not null,
  target_user_id uuid references auth.users (id) on delete set null,
  reason text not null
    check (reason in ('spam', 'harassment', 'inappropriate_name', 'inappropriate_content', 'other')),
  details text not null default '' check (char_length(details) <= 500),
  created_at timestamptz not null default now()
);
alter table public.reports enable row level security;
create index if not exists reports_reporter_idx on public.reports (reporter_id, created_at);
create index if not exists reports_target_user_idx on public.reports (target_user_id);

-- Column grant: target_user_id (the reported person's auth id) stays hidden.
revoke all on table public.reports from public, anon, authenticated;
grant select (id, reporter_id, target_kind, target_ref, reason, details, created_at)
  on table public.reports to authenticated;

drop policy if exists reports_select_own on public.reports;
create policy reports_select_own on public.reports
  for select to authenticated
  using (reporter_id = (select auth.uid()));

-- The caller must be related to the target:
--   'friend'        p_ref = friendship id the caller is party to (and can see)
--   'circle_member' p_ref = circle_members.id in a circle the caller belongs to (not themselves)
--   'circle'        p_ref = circle id the caller belongs to
--   'deck_share'    p_token = a valid share token (the receiver never sees share ids); p_ref is ignored
-- At most 20 reports per day. The reported user is resolved here, never sent by the client.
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
  if p_kind is null or p_kind not in ('friend', 'circle_member', 'circle', 'deck_share') then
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
