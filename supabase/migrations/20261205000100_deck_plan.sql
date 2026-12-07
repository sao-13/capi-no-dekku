-- Capi's Deck: study plans. Each top-level deck can carry a plan (jsonb, see lib/types.ts StudyPlan).
-- Forward-only: adds a column, widens the column grants and recreates sync_push with it. Drops nothing.

alter table public.decks add column if not exists plan jsonb;

do $$
begin
  if not exists (select 1 from pg_catalog.pg_constraint where conname = 'decks_plan_check' and conrelid = 'public.decks'::regclass) then
    alter table public.decks add constraint decks_plan_check
      check (plan is null or (pg_catalog.jsonb_typeof(plan) = 'object' and pg_catalog.pg_column_size(plan) <= 4096));
  end if;
end;
$$;

grant insert (id, user_id, parent_id, name, description, plan, created_at, updated_at, deleted_at)
  on table public.decks to authenticated;
grant update (parent_id, name, description, plan, updated_at, deleted_at)
  on table public.decks to authenticated;

-- ---------------------------------------------------------------------------
-- sync_push, as in 20261119000200_content.sql, with decks.plan. A row without a plan (an older
-- client) keeps the stored one, as the client's pull does.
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
        (id, user_id, parent_id, name, description, plan, created_at, updated_at, deleted_at)
      select x.id, v_uid, x.parent_id, x.name, coalesce(x.description, ''), x.plan,
             x.created_at, x.updated_at, x.deleted_at
      from (
        select distinct on (j.id) j.*
        from pg_catalog.jsonb_to_recordset(p_decks) as j(
          id uuid, parent_id uuid, name text, description text, plan jsonb,
          created_at timestamptz, updated_at timestamptz, deleted_at timestamptz)
        order by j.id, j.updated_at desc
      ) x
      where (x.parent_id is not null) = v_sub
      on conflict (id) do update set
        parent_id = excluded.parent_id,
        name = excluded.name,
        description = excluded.description,
        plan = coalesce(excluded.plan, t.plan),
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
