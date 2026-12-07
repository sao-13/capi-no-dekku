-- Capi's Deck: RLS and RPC policy tests.
--
-- Run as the migration owner (SQL editor, or psql with -v ON_ERROR_STOP=1) AFTER the eight
-- migrations. Everything runs inside one transaction that ends in ROLLBACK, so no rows are left.
-- Every check raises 'FAIL: ...' on failure, which aborts the transaction. A pass is the final
-- row 'ALL RLS TESTS PASSED' with no error. This is plain SQL, not pgTAP: don't run it with
-- `supabase test db`.
--
-- Fixed test ids (pure hex):
--   users   A 0a000000-0000-4000-8000-00000000000a   B ...00b   C ...00c
--           circle fillers f0000000-0000-4000-8000-0000000000NN (1..30)
--   decks   A: d1...001 (top), d2...002 (sub of d1)   B: db...00b
--   cards   A: ca...001 basic in d1, ca...002 mcq in d2, ca...003 occlusion in d1   B: cb...00b

begin;

-- ---------------------------------------------------------------------------
-- Test helpers (temporary, gone after rollback)
-- ---------------------------------------------------------------------------
create function pg_temp.login(p_user uuid) returns void language plpgsql as $f$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
end $f$;

create function pg_temp.logout() returns void language plpgsql as $f$
begin
  perform set_config('request.jwt.claims', '', true);
end $f$;

-- The statement must fail with one of the given SQLSTATEs.
create function pg_temp.expect_error(p_sql text, p_states text[], p_label text) returns void
language plpgsql as $f$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlstate = any (p_states) then
      return;
    end if;
    raise exception 'FAIL: % (expected SQLSTATE %, got %: %)', p_label, p_states, sqlstate, sqlerrm;
  end;
  raise exception 'FAIL: % (statement succeeded)', p_label;
end $f$;

-- A single-value query must return p_expected.
create function pg_temp.expect_value(p_sql text, p_expected text, p_label text) returns void
language plpgsql as $f$
declare
  v text;
begin
  execute p_sql into v;
  if v is distinct from p_expected then
    raise exception 'FAIL: % (expected %, got %)', p_label, p_expected, v;
  end if;
end $f$;

-- A data-changing statement must affect exactly p_expected rows.
create function pg_temp.expect_rows(p_sql text, p_expected integer, p_label text) returns void
language plpgsql as $f$
declare
  n integer;
begin
  execute p_sql;
  get diagnostics n = row_count;
  if n <> p_expected then
    raise exception 'FAIL: % (expected % rows, got %)', p_label, p_expected, n;
  end if;
end $f$;

-- A query must return no rows, or fail with permission denied.
create function pg_temp.expect_none(p_sql text, p_label text) returns void
language plpgsql as $f$
declare
  n bigint;
begin
  begin
    execute format('select count(*) from (%s) q', p_sql) into n;
  exception when insufficient_privilege then
    return;
  end;
  if n <> 0 then
    raise exception 'FAIL: % (expected no rows, got %)', p_label, n;
  end if;
end $f$;

-- The helpers run as whichever role is active (authenticated or anon).
grant execute on function
  pg_temp.login(uuid), pg_temp.logout(), pg_temp.expect_error(text, text[], text),
  pg_temp.expect_value(text, text, text), pg_temp.expect_rows(text, integer, text),
  pg_temp.expect_none(text, text)
to public;

-- ---------------------------------------------------------------------------
-- Fixtures: three users. The signup trigger creates their profiles.
-- ---------------------------------------------------------------------------
insert into auth.users
  (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  ('0a000000-0000-4000-8000-00000000000a', '00000000-0000-0000-0000-000000000000', 'authenticated',
   'authenticated', 'rls-test-a@example.invalid', '{}'::jsonb, '{"display_name":"Alice RLS"}'::jsonb, now(), now()),
  ('0b000000-0000-4000-8000-00000000000b', '00000000-0000-0000-0000-000000000000', 'authenticated',
   'authenticated', 'rls-test-b@example.invalid', '{}'::jsonb, '{"display_name":"Bob RLS"}'::jsonb, now(), now()),
  ('0c000000-0000-4000-8000-00000000000c', '00000000-0000-0000-0000-000000000000', 'authenticated',
   'authenticated', 'rls-test-c@example.invalid', '{}'::jsonb, '{"display_name":"porn star"}'::jsonb, now(), now());

do $$
begin
  if (select count(*) from public.profiles
      where id in ('0a000000-0000-4000-8000-00000000000a', '0b000000-0000-4000-8000-00000000000b',
                   '0c000000-0000-4000-8000-00000000000c')) <> 3 then
    raise exception 'FAIL 0: signup trigger did not create three profiles';
  end if;
  if (select display_name from public.profiles where id = '0a000000-0000-4000-8000-00000000000a') <> 'Alice RLS' then
    raise exception 'FAIL 0: display name from signup metadata not used';
  end if;
  if (select display_name from public.profiles where id = '0c000000-0000-4000-8000-00000000000c') <> 'Learner' then
    raise exception 'FAIL 0: blocked display name was not replaced with the default';
  end if;
  if exists (select 1 from public.profiles
             where id = '0a000000-0000-4000-8000-00000000000a'
               and (searchable or not show_streak or show_weekly_cards or username is not null)) then
    raise exception 'FAIL 0: profile defaults are not private by default';
  end if;
end $$;

select set_config('test_rls.code_a',
  (select friend_code from public.profiles where id = '0a000000-0000-4000-8000-00000000000a'), true);

-- ===========================================================================
-- As signed-in users from here on (role authenticated; identity set by pg_temp.login).
-- ===========================================================================
set local role authenticated;

-- ---------------------------------------------------------------------------
-- Setup: A pushes content; last-write-wins, ordering and validation of sync_push.
-- ---------------------------------------------------------------------------
select pg_temp.login('0a000000-0000-4000-8000-00000000000a');
do $$
declare
  r jsonb;
begin
  -- Sub deck listed before its parent: sync_push must insert parents first.
  r := public.sync_push(
    $j$[
      {"id":"d2000000-0000-4000-8000-000000000002","parent_id":"d1000000-0000-4000-8000-000000000001",
       "name":"A sub deck","description":"","created_at":"2026-01-01T00:00:00Z",
       "updated_at":"2026-01-01T00:00:00Z","deleted_at":null},
      {"id":"d1000000-0000-4000-8000-000000000001","parent_id":null,"name":"A deck",
       "description":"Alice's deck","created_at":"2026-01-01T00:00:00Z",
       "updated_at":"2026-01-01T00:00:00Z","deleted_at":null}
    ]$j$::jsonb,
    $j$[
      {"id":"ca000000-0000-4000-8000-000000000001","deck_id":"d1000000-0000-4000-8000-000000000001",
       "type":"basic","front":"Q1","back":"A1","occlusion":null,"wrong":null,
       "created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z","deleted_at":null},
      {"id":"ca000000-0000-4000-8000-000000000002","deck_id":"d2000000-0000-4000-8000-000000000002",
       "type":"mcq","front":"Q2","back":"A2","occlusion":null,"wrong":["w1","w2","w3"],
       "created_at":"2026-01-01T00:00:01Z","updated_at":"2026-01-01T00:00:01Z","deleted_at":null},
      {"id":"ca000000-0000-4000-8000-000000000003","deck_id":"d1000000-0000-4000-8000-000000000001",
       "type":"occlusion","front":"","back":"",
       "occlusion":{"imageId":"img-1","width":100,"height":100,"mode":"hide-one",
                    "masks":[{"id":"m1","x":0.1,"y":0.1,"w":0.2,"h":0.2}]},
       "wrong":null,"created_at":"2026-01-01T00:00:02Z","updated_at":"2026-01-01T00:00:02Z","deleted_at":null}
    ]$j$::jsonb,
    $j$[
      {"card_id":"ca000000-0000-4000-8000-000000000001",
       "srs":{"box":1,"due":"2026-01-02","reps":1,"lapses":0,"lastReviewed":null},
       "variant_srs":{},"updated_at":"2026-01-01T00:00:00Z","deleted_at":null}
    ]$j$::jsonb);
  if r <> '{"decks":2,"cards":3,"progress":1}'::jsonb then
    raise exception 'FAIL setup: sync_push returned %', r;
  end if;

  -- Older write loses, newer write wins.
  r := public.sync_push($j$[{"id":"d1000000-0000-4000-8000-000000000001","parent_id":null,"name":"stale",
        "description":"","created_at":"2026-01-01T00:00:00Z","updated_at":"2025-12-31T00:00:00Z"}]$j$::jsonb,
        '[]'::jsonb, '[]'::jsonb);
  if r <> '{"decks":0,"cards":0,"progress":0}'::jsonb then
    raise exception 'FAIL setup: an older deck write was applied (%)', r;
  end if;
  r := public.sync_push($j$[{"id":"d1000000-0000-4000-8000-000000000001","parent_id":null,"name":"A deck v2",
        "description":"Alice's deck","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-02T00:00:00Z"}]$j$::jsonb,
        '[]'::jsonb, '[]'::jsonb);
  if r <> '{"decks":1,"cards":0,"progress":0}'::jsonb then
    raise exception 'FAIL setup: a newer deck write was not applied (%)', r;
  end if;
  if (select name from public.decks where id = 'd1000000-0000-4000-8000-000000000001') <> 'A deck v2' then
    raise exception 'FAIL setup: deck name after LWW update is wrong';
  end if;

  -- Study plan: stored with the deck, and a later row without one (an older client) keeps it.
  r := public.sync_push($j$[{"id":"d1000000-0000-4000-8000-000000000001","parent_id":null,"name":"A deck v2",
        "description":"Alice's deck","plan":{"style":"steady","newPerDay":20},
        "created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-02T06:00:00Z"}]$j$::jsonb,
        '[]'::jsonb, '[]'::jsonb);
  r := public.sync_push($j$[{"id":"d1000000-0000-4000-8000-000000000001","parent_id":null,"name":"A deck v2",
        "description":"Alice's deck","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-02T12:00:00Z"}]$j$::jsonb,
        '[]'::jsonb, '[]'::jsonb);
  if (select plan->>'style' from public.decks where id = 'd1000000-0000-4000-8000-000000000001') is distinct from 'steady' then
    raise exception 'FAIL setup: a push without a plan cleared the stored plan';
  end if;
  perform pg_temp.expect_error(
    $q$select public.sync_push('[{"id":"d1000000-0000-4000-8000-000000000001","name":"x","plan":[1],"created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-05T00:00:00Z"}]'::jsonb, '[]'::jsonb, '[]'::jsonb)$q$,
    array['23514'], 'setup: a plan that is not an object accepted');

  -- Validation: 4 wrong answers, an unknown type, over 500 rows, a non-array argument.
  perform pg_temp.expect_error(
    $q$select public.sync_push('[]'::jsonb, '[{"id":"ca000000-0000-4000-8000-0000000000ff","deck_id":"d1000000-0000-4000-8000-000000000001","type":"mcq","front":"q","back":"a","wrong":["1","2","3","4"],"created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"}]'::jsonb, '[]'::jsonb)$q$,
    array['23514'], 'setup: four wrong answers accepted');
  perform pg_temp.expect_error(
    $q$select public.sync_push('[]'::jsonb, '[{"id":"ca000000-0000-4000-8000-0000000000fe","deck_id":"d1000000-0000-4000-8000-000000000001","type":"essay","front":"q","back":"a","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"}]'::jsonb, '[]'::jsonb)$q$,
    array['23514'], 'setup: unknown card type accepted');
  perform pg_temp.expect_error(
    $q$select public.sync_push((select jsonb_agg(jsonb_build_object('id', gen_random_uuid(), 'name', 'x', 'created_at', now(), 'updated_at', now())) from generate_series(1, 501)), '[]'::jsonb, '[]'::jsonb)$q$,
    array['54000'], 'setup: 501 rows accepted');
  perform pg_temp.expect_error(
    $q$select public.sync_push('{}'::jsonb, '[]'::jsonb, '[]'::jsonb)$q$,
    array['22023'], 'setup: non-array argument accepted');

  -- Per-user cap: one statement inserting 2,001 decks is rejected.
  perform pg_temp.expect_error(
    $q$insert into public.decks (id, name, created_at, updated_at)
       select gen_random_uuid(), 'cap test', now(), now() from generate_series(1, 2001)$q$,
    array['54000'], 'setup: deck cap not enforced');
end $$;

-- ---------------------------------------------------------------------------
-- 4. Daily stats: window, caps, monotonic values, guest claim. (Before the friend tests,
--    which read A's stats.)
-- ---------------------------------------------------------------------------
select pg_temp.login('0a000000-0000-4000-8000-00000000000a');
do $$
declare
  v_today date := (now() at time zone 'UTC')::date;
  dev constant uuid := 'de000000-0000-4000-8000-00000000000a';
  n integer;
  s record;
begin
  n := public.push_daily_stats(dev, jsonb_build_array(
         jsonb_build_object('day', v_today, 'cards_reviewed', 20, 'correct', 15, 'quizzes', 1)));
  if n <> 1 then
    raise exception 'FAIL 4: push_daily_stats returned % for one row', n;
  end if;

  perform pg_temp.expect_error(format('select public.push_daily_stats(%L, %L::jsonb)', dev,
    jsonb_build_array(jsonb_build_object('day', v_today - 30, 'cards_reviewed', 1, 'correct', 1))),
    array['22023'], '4: a day 30 days ago was accepted');
  perform pg_temp.expect_error(format('select public.push_daily_stats(%L, %L::jsonb)', dev,
    jsonb_build_array(jsonb_build_object('day', v_today + 3, 'cards_reviewed', 1, 'correct', 1))),
    array['22023'], '4: a day 3 days ahead was accepted');
  -- Against an existing higher row too: each incoming row is validated on its own.
  perform pg_temp.expect_error(format('select public.push_daily_stats(%L, %L::jsonb)', dev,
    jsonb_build_array(jsonb_build_object('day', v_today, 'cards_reviewed', 5, 'correct', 6))),
    array['22023'], '4: correct > cards_reviewed was accepted');
  perform pg_temp.expect_error(format('select public.push_daily_stats(%L, %L::jsonb)', dev,
    jsonb_build_array(jsonb_build_object('day', v_today - 1, 'cards_reviewed', 9999, 'correct', 1))),
    array['22023'], '4: cards_reviewed = 9999 was accepted');
  perform pg_temp.expect_error(format('select public.push_daily_stats(%L, %L::jsonb)', dev,
    (select jsonb_agg(jsonb_build_object('day', v_today, 'cards_reviewed', 1, 'correct', 1))
     from generate_series(1, 11))),
    array['54000'], '4: 11 rows in one push were accepted');
  -- New device ids can't push a day past the cross-device cap (5000 cards).
  perform pg_temp.expect_error(format('select public.push_daily_stats(%L, %L::jsonb)',
    'de000000-0000-4000-8000-0000000000aa',
    jsonb_build_array(jsonb_build_object('day', v_today, 'cards_reviewed', 4990, 'correct', 1))),
    array['22023'], '4: a second device pushed the day past 5000 cards');

  -- A lower value is ignored, not an error.
  perform public.push_daily_stats(dev, jsonb_build_array(
    jsonb_build_object('day', v_today, 'cards_reviewed', 5, 'correct', 1, 'quizzes', 0)));
  select * into s from public.daily_stats d where d.device_id = dev and d.day = v_today;
  if s.cards_reviewed <> 20 or s.correct <> 15 or s.quizzes <> 1 then
    raise exception 'FAIL 4: a lower push decreased the stored values (% % %)', s.cards_reviewed, s.correct, s.quizzes;
  end if;
  if s.exp_gained <> 200 then
    raise exception 'FAIL 4: exp_gained is %, expected 200', s.exp_gained;
  end if;

  -- Guest claim: old days within caps, once per device.
  n := public.claim_guest_history('de000000-0000-4000-8000-0000000000a9', jsonb_build_array(
         jsonb_build_object('day', '2021-03-01', 'cards_reviewed', 10, 'correct', 8),
         jsonb_build_object('day', '2021-03-02', 'cards_reviewed', 4, 'correct', 4),
         jsonb_build_object('day', v_today - 1, 'cards_reviewed', 10, 'correct', 5, 'quizzes', 0)));
  if n <> 3 then
    raise exception 'FAIL 4: claim_guest_history returned %, expected 3', n;
  end if;
  perform pg_temp.expect_error(
    $q$select public.claim_guest_history('de000000-0000-4000-8000-0000000000a9', '[{"day":"2022-01-01","cards_reviewed":1,"correct":1}]'::jsonb)$q$,
    array['23505'], '4: a second claim for the same device succeeded');
  perform pg_temp.expect_error(
    $q$select public.claim_guest_history('de000000-0000-4000-8000-0000000000a8', '[{"day":"2019-12-31","cards_reviewed":1,"correct":1}]'::jsonb)$q$,
    array['22023'], '4: a claim before 2020-01-01 was accepted');
  perform pg_temp.expect_error(
    $q$select public.claim_guest_history('de000000-0000-4000-8000-0000000000a8', '[{"day":"2022-01-01","cards_reviewed":6000,"correct":1}]'::jsonb)$q$,
    array['22023'], '4: a claim above the daily cap was accepted');

  -- Server-side stats: days today, today-1, 2021-03-01, 2021-03-02.
  select * into s from public.get_my_stats();
  if s.current_streak <> 2 or s.longest_streak <> 2 or s.total_exp <> 436 or s.level <> 3
     or s.accuracy_30d <> 0.667 or s.cards_7d <> 30 then
    raise exception 'FAIL 4: get_my_stats returned %', row_to_json(s);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Setup: B's own content (with a far-future updated_at to check the clamp).
-- ---------------------------------------------------------------------------
select pg_temp.login('0b000000-0000-4000-8000-00000000000b');
do $$
declare
  r jsonb;
begin
  r := public.sync_push(
    $j$[{"id":"db000000-0000-4000-8000-00000000000b","name":"B deck","created_at":"2026-01-01T00:00:00Z",
         "updated_at":"2026-01-01T00:00:00Z"}]$j$::jsonb,
    $j$[{"id":"cb000000-0000-4000-8000-00000000000b","deck_id":"db000000-0000-4000-8000-00000000000b",
         "front":"BQ","back":"BA","created_at":"2026-01-01T00:00:00Z","updated_at":"2999-01-01T00:00:00Z"}]$j$::jsonb,
    '[]'::jsonb);
  if r <> '{"decks":1,"cards":1,"progress":0}'::jsonb then
    raise exception 'FAIL setup: B sync_push returned %', r;
  end if;
  if (select updated_at from public.cards where id = 'cb000000-0000-4000-8000-00000000000b')
     > now() + interval '5 minutes' then
    raise exception 'FAIL setup: updated_at was not clamped to now() + 5 minutes';
  end if;
  if (select type from public.cards where id = 'cb000000-0000-4000-8000-00000000000b') <> 'basic' then
    raise exception 'FAIL setup: missing card type did not default to basic';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. A's rows are invisible to B.
-- ---------------------------------------------------------------------------
select pg_temp.login('0b000000-0000-4000-8000-00000000000b');
do $$
begin
  perform pg_temp.expect_value($q$select count(*) from public.decks where user_id = '0a000000-0000-4000-8000-00000000000a' or id in ('d1000000-0000-4000-8000-000000000001', 'd2000000-0000-4000-8000-000000000002')$q$, '0', '1: B sees A''s decks');
  perform pg_temp.expect_value($q$select count(*) from public.cards where user_id <> '0b000000-0000-4000-8000-00000000000b'$q$, '0', '1: B sees other users'' cards');
  perform pg_temp.expect_value($q$select count(*) from public.card_progress where user_id <> '0b000000-0000-4000-8000-00000000000b'$q$, '0', '1: B sees other users'' progress');
  perform pg_temp.expect_value($q$select count(*) from public.daily_stats where user_id <> '0b000000-0000-4000-8000-00000000000b'$q$, '0', '1: B sees other users'' daily stats');
  perform pg_temp.expect_value($q$select count(*) from public.profiles where id <> '0b000000-0000-4000-8000-00000000000b'$q$, '0', '1: B sees other profiles');
  perform pg_temp.expect_value($q$select count(*) from public.decks$q$, '1', '1: B does not see exactly its own deck');
  perform pg_temp.expect_value($q$select count(*) from public.profiles$q$, '1', '1: B does not see its own profile');
  perform pg_temp.expect_error($q$select * from public.guest_claims$q$, array['42501'], '1: guest_claims readable by clients');
end $$;

-- ---------------------------------------------------------------------------
-- 2. B can't change A's rows.
-- ---------------------------------------------------------------------------
do $$
declare
  r jsonb;
begin
  perform pg_temp.expect_rows($q$update public.decks set name = 'hacked' where id = 'd1000000-0000-4000-8000-000000000001'$q$, 0, '2: B renamed A''s deck');
  perform pg_temp.expect_rows($q$update public.decks set deleted_at = now(), updated_at = now() where id = 'd1000000-0000-4000-8000-000000000001'$q$, 0, '2: B soft-deleted A''s deck');
  perform pg_temp.expect_rows($q$update public.cards set front = 'hacked' where id = 'ca000000-0000-4000-8000-000000000001'$q$, 0, '2: B edited A''s card');
  perform pg_temp.expect_rows($q$update public.cards set deleted_at = now() where user_id = '0a000000-0000-4000-8000-00000000000a'$q$, 0, '2: B soft-deleted A''s cards');
  perform pg_temp.expect_rows($q$update public.card_progress set srs = '{}'::jsonb where card_id = 'ca000000-0000-4000-8000-000000000001'$q$, 0, '2: B changed A''s progress');
  perform pg_temp.expect_rows($q$update public.profiles set display_name = 'hacked' where id = '0a000000-0000-4000-8000-00000000000a'$q$, 0, '2: B changed A''s profile');

  perform pg_temp.expect_error($q$insert into public.decks (id, user_id, name, created_at, updated_at) values (gen_random_uuid(), '0a000000-0000-4000-8000-00000000000a', 'x', now(), now())$q$,
    array['42501'], '2: B inserted a deck owned by A');
  perform pg_temp.expect_error($q$insert into public.cards (id, user_id, deck_id, front, back, created_at, updated_at) values (gen_random_uuid(), '0b000000-0000-4000-8000-00000000000b', 'd1000000-0000-4000-8000-000000000001', 'q', 'a', now(), now())$q$,
    array['23503'], '2: B attached a card to A''s deck');
  perform pg_temp.expect_error($q$insert into public.cards (id, user_id, deck_id, front, back, created_at, updated_at) values (gen_random_uuid(), '0a000000-0000-4000-8000-00000000000a', 'd1000000-0000-4000-8000-000000000001', 'q', 'a', now(), now())$q$,
    array['42501'], '2: B inserted a card owned by A');
  perform pg_temp.expect_error($q$insert into public.card_progress (card_id, user_id, srs, updated_at) values ('ca000000-0000-4000-8000-000000000002', '0b000000-0000-4000-8000-00000000000b', '{}'::jsonb, now())$q$,
    array['23503'], '2: B attached progress to A''s card');

  -- sync_push with A's ids: either an error or nothing applied; checked below as the owner.
  begin
    r := public.sync_push(
      $j$[{"id":"d1000000-0000-4000-8000-000000000001","name":"hacked","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-06-01T00:00:00Z"}]$j$::jsonb,
      $j$[{"id":"ca000000-0000-4000-8000-000000000001","deck_id":"db000000-0000-4000-8000-00000000000b","front":"hacked","back":"x","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-06-01T00:00:00Z"}]$j$::jsonb,
      $j$[{"card_id":"ca000000-0000-4000-8000-000000000001","srs":{"box":6},"updated_at":"2026-06-01T00:00:00Z"}]$j$::jsonb);
    if r <> '{"decks":0,"cards":0,"progress":0}'::jsonb then
      raise exception 'FAIL 2: sync_push from B with A''s ids applied %', r;
    end if;
  exception when others then
    if sqlerrm like 'FAIL%' then
      raise;
    end if;
  end;
end $$;

-- ---------------------------------------------------------------------------
-- 3. No deletes on synced tables; no writes to server-owned columns or RPC-only tables.
-- ---------------------------------------------------------------------------
do $$
begin
  perform pg_temp.expect_error($q$delete from public.decks where id = 'db000000-0000-4000-8000-00000000000b'$q$, array['42501'], '3: delete on decks allowed');
  perform pg_temp.expect_error($q$delete from public.cards where id = 'cb000000-0000-4000-8000-00000000000b'$q$, array['42501'], '3: delete on cards allowed');
  perform pg_temp.expect_error($q$delete from public.card_progress$q$, array['42501'], '3: delete on card_progress allowed');
  perform pg_temp.expect_error($q$delete from public.profiles$q$, array['42501'], '3: delete on profiles allowed');
  perform pg_temp.expect_error($q$truncate public.decks$q$, array['42501'], '3: truncate on decks allowed');
  perform pg_temp.expect_error($q$update public.decks set server_updated_at = now() where id = 'db000000-0000-4000-8000-00000000000b'$q$, array['42501'], '3: server_updated_at writable (update)');
  perform pg_temp.expect_error($q$insert into public.decks (id, name, created_at, updated_at, server_updated_at) values (gen_random_uuid(), 'x', now(), now(), now())$q$, array['42501'], '3: server_updated_at writable (insert)');
  perform pg_temp.expect_error($q$update public.cards set server_updated_at = now()$q$, array['42501'], '3: cards.server_updated_at writable');
  perform pg_temp.expect_error($q$update public.decks set user_id = '0a000000-0000-4000-8000-00000000000a' where id = 'db000000-0000-4000-8000-00000000000b'$q$, array['42501'], '3: decks.user_id updatable');
  perform pg_temp.expect_error($q$update public.profiles set friend_code = 'ABCDEFGH' where id = '0b000000-0000-4000-8000-00000000000b'$q$, array['42501'], '3: friend_code writable');
  perform pg_temp.expect_error($q$update public.profiles set id = gen_random_uuid() where id = '0b000000-0000-4000-8000-00000000000b'$q$, array['42501'], '3: profiles.id writable');
  perform pg_temp.expect_error($q$insert into public.profiles (id, friend_code) values (gen_random_uuid(), 'ABCDEFGH')$q$, array['42501'], '3: profiles insertable');
  perform pg_temp.expect_error($q$insert into public.daily_stats (device_id, day, cards_reviewed, correct) values (gen_random_uuid(), current_date, 1, 1)$q$, array['42501'], '3: daily_stats insertable');
  perform pg_temp.expect_error($q$update public.daily_stats set cards_reviewed = 5000$q$, array['42501'], '3: daily_stats updatable');
  perform pg_temp.expect_error($q$update public.daily_stats set exp_gained = 1$q$, array['42501', '428C9'], '3: exp_gained writable');
  perform pg_temp.expect_error($q$insert into public.guest_claims (device_id) values (gen_random_uuid())$q$, array['42501'], '3: guest_claims insertable');
  perform pg_temp.expect_error($q$insert into public.friendships (requester_id, addressee_id, status) values ('0b000000-0000-4000-8000-00000000000b', '0a000000-0000-4000-8000-00000000000a', 'accepted')$q$, array['42501'], '3: friendships insertable');
  perform pg_temp.expect_error($q$update public.friendships set status = 'accepted'$q$, array['42501'], '3: friendships updatable');
  perform pg_temp.expect_error($q$delete from public.friendships$q$, array['42501'], '3: friendships deletable');
  perform pg_temp.expect_error($q$insert into public.circles (owner_id, name, invite_token) values ('0b000000-0000-4000-8000-00000000000b', 'x', repeat('a', 64))$q$, array['42501'], '3: circles insertable');
  perform pg_temp.expect_error($q$insert into public.circle_members (circle_id, user_id) values (gen_random_uuid(), '0b000000-0000-4000-8000-00000000000b')$q$, array['42501'], '3: circle_members insertable');
  perform pg_temp.expect_error($q$update public.circle_members set role = 'owner'$q$, array['42501'], '3: circle_members updatable');
  perform pg_temp.expect_error($q$insert into public.deck_shares (deck_id, token, title) values ('db000000-0000-4000-8000-00000000000b', repeat('a', 64), 'x')$q$, array['42501'], '3: deck_shares insertable');
  perform pg_temp.expect_error($q$update public.deck_shares set revoked_at = null$q$, array['42501'], '3: deck_shares updatable');
  perform pg_temp.expect_error($q$insert into public.reports (target_kind, target_ref, reason) values ('friend', gen_random_uuid(), 'spam')$q$, array['42501'], '3: reports insertable');
end $$;

-- ---------------------------------------------------------------------------
-- 1 and 2, checked as the owner: A's rows are unchanged.
-- ---------------------------------------------------------------------------
reset role;
do $$
begin
  if not exists (select 1 from public.decks
                 where id = 'd1000000-0000-4000-8000-000000000001' and user_id = '0a000000-0000-4000-8000-00000000000a'
                   and name = 'A deck v2' and deleted_at is null) then
    raise exception 'FAIL 2: A''s deck was changed by B';
  end if;
  if not exists (select 1 from public.cards
                 where id = 'ca000000-0000-4000-8000-000000000001' and user_id = '0a000000-0000-4000-8000-00000000000a'
                   and front = 'Q1' and deck_id = 'd1000000-0000-4000-8000-000000000001' and deleted_at is null) then
    raise exception 'FAIL 2: A''s card was changed by B';
  end if;
  if not exists (select 1 from public.card_progress
                 where card_id = 'ca000000-0000-4000-8000-000000000001' and user_id = '0a000000-0000-4000-8000-00000000000a'
                   and (srs ->> 'box')::integer = 1) then
    raise exception 'FAIL 2: A''s progress was changed by B';
  end if;
  if (select display_name from public.profiles where id = '0a000000-0000-4000-8000-00000000000a') <> 'Alice RLS' then
    raise exception 'FAIL 2: A''s profile was changed by B';
  end if;
  if (select count(*) from public.decks where user_id = '0a000000-0000-4000-8000-00000000000a') <> 2 then
    raise exception 'FAIL 2: A''s deck count changed (cap test or B leaked rows)';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. Anon sees nothing and can call nothing.
-- ---------------------------------------------------------------------------
set local role anon;
select pg_temp.logout();
do $$
begin
  perform pg_temp.expect_none('select 1 from public.profiles', '1: anon reads profiles');
  perform pg_temp.expect_none('select 1 from public.decks', '1: anon reads decks');
  perform pg_temp.expect_none('select 1 from public.cards', '1: anon reads cards');
  perform pg_temp.expect_none('select 1 from public.card_progress', '1: anon reads card_progress');
  perform pg_temp.expect_none('select 1 from public.daily_stats', '1: anon reads daily_stats');
  perform pg_temp.expect_none('select 1 from public.guest_claims', '1: anon reads guest_claims');
  perform pg_temp.expect_none('select 1 from public.friendships', '1: anon reads friendships');
  perform pg_temp.expect_none('select 1 from public.circles', '1: anon reads circles');
  perform pg_temp.expect_none('select 1 from public.circle_members', '1: anon reads circle_members');
  perform pg_temp.expect_none('select 1 from public.deck_shares', '1: anon reads deck_shares');
  perform pg_temp.expect_none('select 1 from public.reports', '1: anon reads reports');
  perform pg_temp.expect_error($q$insert into public.decks (id, name, created_at, updated_at) values (gen_random_uuid(), 'x', now(), now())$q$, array['42501'], '1: anon inserts decks');
  perform pg_temp.expect_error($q$select public.sync_push('[]'::jsonb, '[]'::jsonb, '[]'::jsonb)$q$, array['42501'], '1: anon calls sync_push');
  perform pg_temp.expect_error($q$select * from public.get_my_stats()$q$, array['42501'], '1: anon calls get_my_stats');
  perform pg_temp.expect_error($q$select public.push_daily_stats(gen_random_uuid(), '[]'::jsonb)$q$, array['42501'], '1: anon calls push_daily_stats');
  perform pg_temp.expect_error($q$select * from public.list_friends()$q$, array['42501'], '1: anon calls list_friends');
  perform pg_temp.expect_error($q$select * from public.search_profiles('rlstest')$q$, array['42501'], '1: anon calls search_profiles');
  perform pg_temp.expect_error($q$select public.get_shared_deck(repeat('a', 64))$q$, array['42501'], '1: anon calls get_shared_deck');
end $$;

reset role;
set local role authenticated;

-- ---------------------------------------------------------------------------
-- 5. Friends: stats only after acceptance, filtered by flags; non-friends and blocks reveal nothing.
-- ---------------------------------------------------------------------------
select pg_temp.login('0b000000-0000-4000-8000-00000000000b');
do $$
declare
  v text;
  r record;
begin
  v := public.send_friend_request(p_code => lower(current_setting('test_rls.code_a')));
  if v <> 'sent' then
    raise exception 'FAIL 5: send_friend_request returned %', v;
  end if;
  perform pg_temp.expect_value('select count(*) from public.list_friends()', '1', '5: B does not see its outgoing request');
  select * into r from public.list_friends();
  if r.status <> 'pending' or r.direction <> 'outgoing' or r.display_name <> 'Alice RLS'
     or r.current_streak is not null or r.level is not null or r.total_exp is not null
     or r.accuracy_30d is not null or r.cards_7d is not null then
    raise exception 'FAIL 5: pending request row is wrong or carries stats: %', row_to_json(r);
  end if;
  perform pg_temp.expect_error($q$select public.send_friend_request()$q$, array['22023'], '5: request with no code or username accepted');
  perform pg_temp.expect_error($q$select public.send_friend_request('ABCDEFGH', 'someone')$q$, array['22023'], '5: request with both code and username accepted');
  -- B can't accept its own outgoing request.
  perform pg_temp.expect_error(format('select public.respond_friend_request(%L, true)', r.friendship_id), array['P0002'], '5: requester accepted its own request');
end $$;

select pg_temp.login('0a000000-0000-4000-8000-00000000000a');
do $$
declare
  r record;
  n integer;
begin
  perform pg_temp.expect_error(format('select public.send_friend_request(%L)', current_setting('test_rls.code_a')), array['22023'], '5: A befriended itself');
  select * into r from public.list_friends() f where f.direction = 'incoming';
  if r.friendship_id is null then
    raise exception 'FAIL 5: A does not see the incoming request';
  end if;
  perform public.respond_friend_request(r.friendship_id, true);
  perform set_config('test_rls.friendship_ab', r.friendship_id::text, true);
  update public.profiles set show_streak = false where id = '0a000000-0000-4000-8000-00000000000a';
  get diagnostics n = row_count;
  if n <> 1 then
    raise exception 'FAIL 5: A could not update its own visibility flags';
  end if;
end $$;

select pg_temp.login('0b000000-0000-4000-8000-00000000000b');
do $$
declare
  r record;
begin
  select * into r from public.list_friends();
  if r.status <> 'accepted' or r.direction is not null then
    raise exception 'FAIL 5: accepted friendship row is wrong: %', row_to_json(r);
  end if;
  if r.current_streak is not null then
    raise exception 'FAIL 5: streak visible although show_streak = false';
  end if;
  if r.level is distinct from 3 or r.total_exp is distinct from 436 or r.accuracy_30d is distinct from 0.667 then
    raise exception 'FAIL 5: allowed stats missing or wrong: %', row_to_json(r);
  end if;
  if r.cards_7d is not null then
    raise exception 'FAIL 5: weekly cards visible although show_weekly_cards defaults to false';
  end if;
  if public.send_friend_request(p_code => current_setting('test_rls.code_a')) <> 'already_friends' then
    raise exception 'FAIL 5: repeat request did not return already_friends';
  end if;
  -- Friendship is never a back door to the tables.
  perform pg_temp.expect_value($q$select count(*) from public.daily_stats where user_id = '0a000000-0000-4000-8000-00000000000a'$q$, '0', '5: friend reads A''s daily_stats');
  perform pg_temp.expect_value($q$select count(*) from public.profiles where id = '0a000000-0000-4000-8000-00000000000a'$q$, '0', '5: friend reads A''s profile');
  perform pg_temp.expect_error($q$select requester_id from public.friendships$q$, array['42501'], '5: party user ids readable from friendships');
  perform pg_temp.expect_value($q$select count(id) from public.friendships$q$, '1', '5: B does not see its own friendship row');
end $$;

select pg_temp.login('0a000000-0000-4000-8000-00000000000a');
update public.profiles set show_weekly_cards = true where id = '0a000000-0000-4000-8000-00000000000a';

select pg_temp.login('0b000000-0000-4000-8000-00000000000b');
do $$
begin
  if (select f.cards_7d from public.list_friends() f) is distinct from 30::bigint then
    raise exception 'FAIL 5: weekly cards hidden after A turned show_weekly_cards on';
  end if;
end $$;

-- C: not a friend, then blocked by A.
select pg_temp.login('0c000000-0000-4000-8000-00000000000c');
do $$
begin
  perform pg_temp.expect_value('select count(*) from public.list_friends()', '0', '5: C (not a friend) sees friendships');
  perform pg_temp.expect_value('select count(id) from public.friendships', '0', '5: C reads friendship rows');
  if public.send_friend_request(p_code => current_setting('test_rls.code_a')) <> 'sent' then
    raise exception 'FAIL 5: C request did not return sent';
  end if;
  perform pg_temp.expect_value('select count(*) from public.list_friends() f where f.status = ''pending'' and f.level is null and f.current_streak is null and f.accuracy_30d is null', '1', '5: C''s pending request shows stats');
end $$;

select pg_temp.login('0a000000-0000-4000-8000-00000000000a');
do $$
declare
  r record;
begin
  select * into r from public.list_friends() f where f.direction = 'incoming';
  if r.friendship_id is null then
    raise exception 'FAIL 5: A does not see C''s request';
  end if;
  perform set_config('test_rls.friendship_ac', r.friendship_id::text, true);
  perform public.block_friend(r.friendship_id);
  select * into r from public.list_friends() f where f.status = 'blocked';
  if r.friendship_id is null or r.direction is not null or r.current_streak is not null or r.level is not null
     or r.total_exp is not null or r.accuracy_30d is not null or r.cards_7d is not null then
    raise exception 'FAIL 5: blocker''s view of the blocked row is wrong: %', row_to_json(r);
  end if;
end $$;

select pg_temp.login('0c000000-0000-4000-8000-00000000000c');
do $$
begin
  perform pg_temp.expect_value('select count(*) from public.list_friends()', '0', '5: blocked user sees the blocked row');
  perform pg_temp.expect_value('select count(id) from public.friendships', '0', '5: blocked user reads the blocked row');
  if public.send_friend_request(p_code => current_setting('test_rls.code_a')) <> 'sent' then
    raise exception 'FAIL 5: request to a blocker did not look like a normal send';
  end if;
  perform pg_temp.expect_value('select count(*) from public.list_friends()', '0', '5: request to a blocker created a row');
  perform pg_temp.expect_error(format('select public.block_friend(%L)', current_setting('test_rls.friendship_ac')), array['P0002'], '5: blocked user could act on the blocked row');
  perform pg_temp.expect_error(format('select public.remove_friend(%L)', current_setting('test_rls.friendship_ab')), array['P0002'], '5: C removed A and B''s friendship');
end $$;

select pg_temp.login('0a000000-0000-4000-8000-00000000000a');
do $$
begin
  perform pg_temp.expect_value($q$select count(*) from public.list_friends() f where f.status = 'blocked'$q$, '1', '5: block row missing or duplicated');
  perform pg_temp.expect_value($q$select count(*) from public.list_friends() f where f.status = 'pending'$q$, '0', '5: blocked user''s request reappeared');
end $$;

-- ---------------------------------------------------------------------------
-- 6. search_profiles: searchable users only, username and display name only.
-- ---------------------------------------------------------------------------
select pg_temp.login('0a000000-0000-4000-8000-00000000000a');
update public.profiles set username = 'rlstest_alice' where id = '0a000000-0000-4000-8000-00000000000a';

select pg_temp.login('0b000000-0000-4000-8000-00000000000b');
do $$
begin
  perform pg_temp.expect_value($q$select count(*) from public.search_profiles('rlstest_al')$q$, '0', '6: non-searchable user found by search');
  perform pg_temp.expect_error($q$select public.send_friend_request(p_username => 'rlstest_alice')$q$, array['P0002'], '6: non-searchable username resolved by send_friend_request');
end $$;

select pg_temp.login('0a000000-0000-4000-8000-00000000000a');
do $$
begin
  perform pg_temp.expect_error($q$update public.profiles set username = 'Bad Name!' where id = '0a000000-0000-4000-8000-00000000000a'$q$, array['23514'], '6: invalid username accepted');
  perform pg_temp.expect_error($q$update public.profiles set display_name = 'tangina mo' where id = '0a000000-0000-4000-8000-00000000000a'$q$, array['23514'], '6: blocked display name accepted');
  perform pg_temp.expect_error($q$update public.profiles set display_name = '   ' where id = '0a000000-0000-4000-8000-00000000000a'$q$, array['23514'], '6: blank display name accepted');
  update public.profiles set searchable = true where id = '0a000000-0000-4000-8000-00000000000a';
  perform pg_temp.expect_value($q$select count(*) from public.search_profiles('rlstest_al')$q$, '0', '6: search returned the caller');
end $$;

select pg_temp.login('0b000000-0000-4000-8000-00000000000b');
do $$
declare
  j jsonb;
begin
  perform pg_temp.expect_value($q$select count(*) from public.search_profiles('  RLSTEST_al ')$q$, '1', '6: searchable user not found');
  select to_jsonb(s) into j from public.search_profiles('rlstest_al') s;
  if (select array_agg(k order by k) from jsonb_object_keys(j) k) <> array['display_name', 'username']
     or j ->> 'username' <> 'rlstest_alice' or j ->> 'display_name' <> 'Alice RLS' then
    raise exception 'FAIL 6: search returned more than username and display name: %', j;
  end if;
  -- 'rls_est' would match 'rlstest_alice' if '_' were a LIKE wildcard.
  perform pg_temp.expect_value($q$select count(*) from public.search_profiles('rls_est')$q$, '0', '6: underscore acted as a wildcard');
  perform pg_temp.expect_error($q$select * from public.search_profiles('ab')$q$, array['22023'], '6: 2-character search accepted');
  if public.send_friend_request(p_username => 'rlstest_alice') <> 'already_friends' then
    raise exception 'FAIL 6: request by searchable username did not resolve';
  end if;
end $$;

select pg_temp.login('0c000000-0000-4000-8000-00000000000c');
select pg_temp.expect_value($q$select count(*) from public.search_profiles('rlstest_al')$q$, '0', '6: blocked user found the blocker by search');

-- ---------------------------------------------------------------------------
-- 7. Circles: members only, token only for the owner, owner-only removal, 30 members max.
-- ---------------------------------------------------------------------------
select pg_temp.login('0a000000-0000-4000-8000-00000000000a');
do $$
declare
  v_id uuid;
  j jsonb;
begin
  v_id := public.create_circle('  RLS circle ');
  j := public.get_circle(v_id);
  if (j ->> 'is_owner')::boolean is not true or j ->> 'invite_token' is null or j ->> 'name' <> 'RLS circle'
     or jsonb_array_length(j -> 'members') <> 1 then
    raise exception 'FAIL 7: owner view of a new circle is wrong: %', j;
  end if;
  perform set_config('test_rls.circle', v_id::text, true);
  perform set_config('test_rls.invite', j ->> 'invite_token', true);
  perform pg_temp.expect_error($q$select public.create_circle('porn club')$q$, array['22023'], '7: blocked circle name accepted');
end $$;

select pg_temp.login('0b000000-0000-4000-8000-00000000000b');
do $$
declare
  v uuid;
  j jsonb;
  o jsonb;
begin
  v := public.join_circle(current_setting('test_rls.invite'));
  if v::text <> current_setting('test_rls.circle') then
    raise exception 'FAIL 7: join_circle returned the wrong circle';
  end if;
  if public.join_circle(current_setting('test_rls.invite'))::text <> current_setting('test_rls.circle') then
    raise exception 'FAIL 7: joining twice is not idempotent';
  end if;
  j := public.get_circle(current_setting('test_rls.circle')::uuid);
  if j -> 'invite_token' <> 'null'::jsonb or (j ->> 'is_owner')::boolean or jsonb_array_length(j -> 'members') <> 2 then
    raise exception 'FAIL 7: member view of the circle is wrong: %', j;
  end if;
  if position('0a000000-0000-4000-8000-00000000000a' in j::text) > 0
     or position('0b000000-0000-4000-8000-00000000000b' in j::text) > 0 then
    raise exception 'FAIL 7: get_circle leaked a user id';
  end if;
  select m into o from jsonb_array_elements(j -> 'members') m where m ->> 'role' = 'owner';
  if o -> 'current_streak' <> 'null'::jsonb or (o ->> 'level')::integer <> 3 or o ->> 'display_name' <> 'Alice RLS' then
    raise exception 'FAIL 7: owner''s stats in the circle ignore the show_* flags: %', o;
  end if;
  perform set_config('test_rls.owner_member', o ->> 'member_id', true);

  perform pg_temp.expect_error('select invite_token from public.circles', array['42501'], '7: invite_token readable from the table');
  perform pg_temp.expect_error('select owner_id from public.circles', array['42501'], '7: owner_id readable from the table');
  perform pg_temp.expect_value('select count(id) from public.circles', '1', '7: member does not see the circle');
  perform pg_temp.expect_value('select count(*) from public.circle_members', '1', '7: member reads other members'' rows');
  perform pg_temp.expect_error(format('select public.remove_circle_member(%L)', o ->> 'member_id'), array['P0002'], '7: member removed the owner');
  perform pg_temp.expect_error(format('select public.rotate_circle_invite(%L)', current_setting('test_rls.circle')), array['P0002'], '7: member rotated the invite');
end $$;

select pg_temp.login('0c000000-0000-4000-8000-00000000000c');
do $$
begin
  perform pg_temp.expect_error(format('select public.get_circle(%L)', current_setting('test_rls.circle')), array['P0002'], '7: non-member read the circle');
  perform pg_temp.expect_value('select count(id) from public.circles', '0', '7: non-member sees the circle row');
  perform pg_temp.expect_error($q$select public.join_circle('not-a-token')$q$, array['P0002'], '7: malformed token accepted');
  perform pg_temp.expect_error(format('select public.join_circle(%L)', repeat('0', 64)), array['P0002'], '7: unknown token accepted');
  perform pg_temp.expect_error(format('select public.remove_circle_member(%L)', current_setting('test_rls.owner_member')), array['P0002'], '7: non-member removed a member');
end $$;

select pg_temp.login('0a000000-0000-4000-8000-00000000000a');
do $$
declare
  j jsonb;
  v_member text;
begin
  j := public.get_circle(current_setting('test_rls.circle')::uuid);
  select m ->> 'member_id' into v_member from jsonb_array_elements(j -> 'members') m where m ->> 'role' = 'member';
  perform pg_temp.expect_error(format('select public.remove_circle_member(%L)', current_setting('test_rls.owner_member')), array['22023'], '7: owner removed themselves');
  perform public.remove_circle_member(v_member::uuid);
  j := public.get_circle(current_setting('test_rls.circle')::uuid);
  if jsonb_array_length(j -> 'members') <> 1 then
    raise exception 'FAIL 7: owner could not remove a member';
  end if;
end $$;

select pg_temp.login('0b000000-0000-4000-8000-00000000000b');
select pg_temp.expect_error(format('select public.get_circle(%L)', current_setting('test_rls.circle')), array['P0002'], '7: removed member still reads the circle');

-- 29 more members fill the circle to 30 (owner included); the next join is rejected.
reset role;
insert into auth.users
  (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
select ('f0000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, '00000000-0000-0000-0000-000000000000',
       'authenticated', 'authenticated', 'rls-test-filler-' || i || '@example.invalid', '{}'::jsonb, '{}'::jsonb, now(), now()
from generate_series(1, 30) as i;
set local role authenticated;

do $$
declare
  j jsonb;
begin
  for i in 1..29 loop
    perform pg_temp.login(('f0000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid);
    perform public.join_circle(current_setting('test_rls.invite'));
  end loop;
  perform pg_temp.login('f0000000-0000-4000-8000-000000000030');
  perform pg_temp.expect_error(format('select public.join_circle(%L)', current_setting('test_rls.invite')), array['54000'], '7: a 31st member was accepted');

  perform pg_temp.login('0a000000-0000-4000-8000-00000000000a');
  j := public.get_circle(current_setting('test_rls.circle')::uuid);
  if jsonb_array_length(j -> 'members') <> 30 then
    raise exception 'FAIL 7: circle has % members, expected 30', jsonb_array_length(j -> 'members');
  end if;
  -- Rotating the invite kills the old link.
  if public.rotate_circle_invite(current_setting('test_rls.circle')::uuid) = current_setting('test_rls.invite') then
    raise exception 'FAIL 7: rotate_circle_invite returned the same token';
  end if;
  perform pg_temp.login('f0000000-0000-4000-8000-000000000030');
  perform pg_temp.expect_error(format('select public.join_circle(%L)', current_setting('test_rls.invite')), array['P0002'], '7: old invite still works after rotation');

  -- The owner leaves: ownership passes to another member.
  perform pg_temp.login('0a000000-0000-4000-8000-00000000000a');
  perform public.leave_circle(current_setting('test_rls.circle')::uuid);
  perform pg_temp.expect_error(format('select public.get_circle(%L)', current_setting('test_rls.circle')), array['P0002'], '7: owner still a member after leaving');
end $$;

reset role;
do $$
begin
  if (select count(*) from public.circle_members m
      join public.circles c on c.id = m.circle_id and c.owner_id = m.user_id
      where m.circle_id = current_setting('test_rls.circle')::uuid and m.role = 'owner') <> 1
     or (select count(*) from public.circle_members m
         where m.circle_id = current_setting('test_rls.circle')::uuid and m.role = 'owner') <> 1 then
    raise exception 'FAIL 7: ownership was not handed to exactly one remaining member';
  end if;
end $$;
set local role authenticated;

-- ---------------------------------------------------------------------------
-- 8. Shares: valid token works, revoked token fails, no ids in the payload.
-- ---------------------------------------------------------------------------
select pg_temp.login('0a000000-0000-4000-8000-00000000000a');
do $$
declare
  v_token text;
begin
  v_token := public.create_deck_share('d1000000-0000-4000-8000-000000000001');
  if v_token !~ '^[0-9a-f]{64}$' then
    raise exception 'FAIL 8: share token has the wrong shape';
  end if;
  perform set_config('test_rls.share', v_token, true);
  perform pg_temp.expect_error($q$select public.create_deck_share('db000000-0000-4000-8000-00000000000b')$q$, array['P0002'], '8: shared someone else''s deck');
end $$;

select pg_temp.login('0b000000-0000-4000-8000-00000000000b');
do $$
declare
  j jsonb;
  t text;
  v_id text;
begin
  j := public.get_shared_deck(current_setting('test_rls.share'));
  t := j::text;
  if j -> 'deck' ->> 'name' <> 'A deck v2' or j -> 'deck' ->> 'description' <> 'Alice''s deck'
     or jsonb_array_length(j -> 'subDecks') <> 1 or jsonb_array_length(j -> 'cards') <> 2 then
    raise exception 'FAIL 8: shared deck content is wrong: %', j;
  end if;
  if (select array_agg(k order by k) from jsonb_object_keys(j) k) <> array['cards', 'deck', 'subDecks'] then
    raise exception 'FAIL 8: unexpected top-level keys: %', j;
  end if;
  if exists (select 1 from jsonb_array_elements(j -> 'cards') c where c ->> 'type' = 'occlusion') then
    raise exception 'FAIL 8: occlusion card included';
  end if;
  if (select c ->> 'deckKey' from jsonb_array_elements(j -> 'cards') c where c ->> 'front' = 'Q2')
       is distinct from (j -> 'subDecks' -> 0 ->> 'key')
     or (select c -> 'deckKey' from jsonb_array_elements(j -> 'cards') c where c ->> 'front' = 'Q1') <> 'null'::jsonb then
    raise exception 'FAIL 8: deckKey mapping is wrong: %', j;
  end if;
  foreach v_id in array array[
    '0a000000-0000-4000-8000-00000000000a', 'd1000000-0000-4000-8000-000000000001',
    'd2000000-0000-4000-8000-000000000002', 'ca000000-0000-4000-8000-000000000001',
    'ca000000-0000-4000-8000-000000000002', 'ca000000-0000-4000-8000-000000000003'] loop
    if position(v_id in t) > 0 then
      raise exception 'FAIL 8: get_shared_deck leaked id %', v_id;
    end if;
  end loop;
  if position('"id"' in t) > 0 or position('srs' in t) > 0 or position('Alice RLS' in t) > 0 then
    raise exception 'FAIL 8: get_shared_deck returned ids, progress or the owner''s name';
  end if;
  perform pg_temp.expect_value('select count(*) from public.deck_shares', '0', '8: B reads A''s share rows');
  perform pg_temp.expect_error($q$select public.create_deck_share('d1000000-0000-4000-8000-000000000001')$q$, array['P0002'], '8: B shared A''s deck');
  -- Report the shared deck by token (the receiver never sees share ids).
  perform public.submit_report('deck_share', null, 'inappropriate_content', 'test', current_setting('test_rls.share'));
end $$;

select pg_temp.login('0a000000-0000-4000-8000-00000000000a');
do $$
declare
  v_share uuid;
begin
  select s.id into v_share from public.deck_shares s where s.token = current_setting('test_rls.share');
  perform set_config('test_rls.share_id', v_share::text, true);
  perform public.revoke_deck_share(v_share);
end $$;

select pg_temp.login('0b000000-0000-4000-8000-00000000000b');
do $$
begin
  perform pg_temp.expect_error(format('select public.get_shared_deck(%L)', current_setting('test_rls.share')), array['P0002'], '8: revoked share still works');
  perform pg_temp.expect_error(format('select public.revoke_deck_share(%L)', current_setting('test_rls.share_id')), array['P0002'], '8: B revoked A''s share');
  perform pg_temp.expect_error($q$select public.get_shared_deck('nope')$q$, array['P0002'], '8: malformed share token accepted');
end $$;

-- ---------------------------------------------------------------------------
-- Reports: related targets only; the reported user's id stays hidden.
-- ---------------------------------------------------------------------------
select pg_temp.login('0b000000-0000-4000-8000-00000000000b');
do $$
begin
  perform public.submit_report('friend', current_setting('test_rls.friendship_ab')::uuid, 'harassment', 'test report');
  perform pg_temp.expect_error(format('select public.submit_report(%L, %L, %L)', 'friend', gen_random_uuid(), 'spam'), array['P0002'], 'reports: unrelated friendship accepted');
  perform pg_temp.expect_error(format('select public.submit_report(%L, %L, %L)', 'friend', current_setting('test_rls.friendship_ab'), 'rude'), array['22023'], 'reports: unknown reason accepted');
  perform pg_temp.expect_error(format('select public.submit_report(%L, %L, %L, %L)', 'friend', current_setting('test_rls.friendship_ab'), 'spam', repeat('x', 501)), array['22023'], 'reports: 501-character details accepted');
  perform pg_temp.expect_value('select count(id) from public.reports', '2', 'reports: reporter does not see exactly its own reports');
  perform pg_temp.expect_error('select target_user_id from public.reports', array['42501'], 'reports: target_user_id readable');
end $$;

select pg_temp.login('0c000000-0000-4000-8000-00000000000c');
do $$
begin
  perform pg_temp.expect_error(format('select public.submit_report(%L, %L, %L)', 'circle', current_setting('test_rls.circle'), 'spam'), array['P0002'], 'reports: non-member reported a circle');
  perform pg_temp.expect_error(format('select public.submit_report(%L, %L, %L)', 'friend', current_setting('test_rls.friendship_ab'), 'spam'), array['P0002'], 'reports: non-party reported a friendship');
  perform pg_temp.expect_value('select count(id) from public.reports', '0', 'reports: C reads others'' reports');
end $$;

-- ---------------------------------------------------------------------------
-- Success paths not exercised above: accept by counter-request, decline, remove,
-- member and last-owner leave, circle reports, shares of deleted decks, claim limit.
-- ---------------------------------------------------------------------------
reset role;
select set_config('test_rls.code_f1', (select friend_code from public.profiles where id = 'f0000000-0000-4000-8000-000000000001'), true);
select set_config('test_rls.code_f2', (select friend_code from public.profiles where id = 'f0000000-0000-4000-8000-000000000002'), true);
set local role authenticated;

do $$
declare
  v_id uuid;
  j jsonb;
  r record;
begin
  -- Counter-request accepts; remove_friend deletes; decline deletes.
  perform pg_temp.login('f0000000-0000-4000-8000-000000000001');
  if public.send_friend_request(current_setting('test_rls.code_f2')) <> 'sent' then
    raise exception 'FAIL extra: first request not sent';
  end if;
  perform pg_temp.login('f0000000-0000-4000-8000-000000000002');
  if public.send_friend_request(current_setting('test_rls.code_f1')) <> 'accepted' then
    raise exception 'FAIL extra: counter-request did not accept';
  end if;
  select * into r from public.list_friends();
  if r.status <> 'accepted' then
    raise exception 'FAIL extra: friendship not accepted after counter-request';
  end if;
  perform public.remove_friend(r.friendship_id);
  perform pg_temp.expect_value('select count(*) from public.list_friends()', '0', 'extra: remove_friend left a row');
  perform pg_temp.login('f0000000-0000-4000-8000-000000000001');
  perform pg_temp.expect_value('select count(*) from public.list_friends()', '0', 'extra: removed friend still listed for the other side');
  perform public.send_friend_request(current_setting('test_rls.code_f2'));
  perform pg_temp.login('f0000000-0000-4000-8000-000000000002');
  select * into r from public.list_friends() f where f.direction = 'incoming';
  perform public.respond_friend_request(r.friendship_id, false);
  perform pg_temp.expect_value('select count(*) from public.list_friends()', '0', 'extra: declined request still listed');
  perform pg_temp.login('f0000000-0000-4000-8000-000000000001');
  perform pg_temp.expect_value('select count(*) from public.list_friends()', '0', 'extra: declined request still listed for the requester');

  -- A plain member leaves.
  perform pg_temp.login('f0000000-0000-4000-8000-000000000005');
  perform public.leave_circle(current_setting('test_rls.circle')::uuid);
  perform pg_temp.expect_error(format('select public.get_circle(%L)', current_setting('test_rls.circle')), array['P0002'], 'extra: member still in the circle after leaving');

  -- The last member (the owner) leaves: the circle is deleted.
  perform pg_temp.login('f0000000-0000-4000-8000-000000000006');
  v_id := public.create_circle('Solo circle');
  perform public.leave_circle(v_id);
  perform pg_temp.expect_value('select count(id) from public.circles', '1', 'extra: solo circle not deleted (or the shared circle missing)');

  -- Reports on a circle and a circle member, by a member.
  perform pg_temp.login('f0000000-0000-4000-8000-000000000010');
  v_id := public.create_circle('Report circle');
  j := public.get_circle(v_id);
  perform pg_temp.login('f0000000-0000-4000-8000-000000000011');
  perform public.join_circle(j ->> 'invite_token');
  perform public.submit_report('circle', v_id, 'inappropriate_name');
  perform public.submit_report('circle_member', (j -> 'members' -> 0 ->> 'member_id')::uuid, 'spam', 'x');
  perform pg_temp.expect_value('select count(id) from public.reports', '2', 'extra: circle reports not stored');
  j := public.get_circle(v_id);
  perform pg_temp.expect_error(format('select public.submit_report(%L, %L, %L)', 'circle_member',
    (select m ->> 'member_id' from jsonb_array_elements(j -> 'members') m where (m ->> 'is_me')::boolean), 'spam'),
    array['P0002'], 'extra: reported oneself');

  -- A share stops working once its deck is soft-deleted.
  perform pg_temp.login('0a000000-0000-4000-8000-00000000000a');
  perform set_config('test_rls.share2', public.create_deck_share('d1000000-0000-4000-8000-000000000001'), true);
  perform public.sync_push($j$[{"id":"d1000000-0000-4000-8000-000000000001","name":"A deck v2","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-03T00:00:00Z","deleted_at":"2026-01-03T00:00:00Z"}]$j$::jsonb, '[]'::jsonb, '[]'::jsonb);
  perform pg_temp.login('0b000000-0000-4000-8000-00000000000b');
  perform pg_temp.expect_error(format('select public.get_shared_deck(%L)', current_setting('test_rls.share2')), array['P0002'], 'extra: share of a deleted deck still works');

  -- At most 5 claimed devices: A has 1, four more succeed, the sixth fails.
  perform pg_temp.login('0a000000-0000-4000-8000-00000000000a');
  perform public.claim_guest_history('de000000-0000-4000-8000-0000000000b1', '[]'::jsonb);
  perform public.claim_guest_history('de000000-0000-4000-8000-0000000000b2', '[]'::jsonb);
  perform public.claim_guest_history('de000000-0000-4000-8000-0000000000b3', '[]'::jsonb);
  perform public.claim_guest_history('de000000-0000-4000-8000-0000000000b4', '[]'::jsonb);
  perform pg_temp.expect_error($q$select public.claim_guest_history('de000000-0000-4000-8000-0000000000b5', '[]'::jsonb)$q$, array['54000'], 'extra: a sixth device claim succeeded');
end $$;

-- ---------------------------------------------------------------------------
-- 11. Accessories, the circle board (streak, today, weekly cards) and circle decks.
--     B owns the circle; filler f20 joins; C is an outsider.
-- ---------------------------------------------------------------------------
select pg_temp.login('0b000000-0000-4000-8000-00000000000b');
do $$
declare
  v_circle uuid;
  j jsonb;
  v_today date := (now() at time zone 'UTC')::date;
begin
  perform pg_temp.expect_rows($q$update public.profiles set accessory = 'tophat' where id = '0b000000-0000-4000-8000-00000000000b'$q$, 1, '11: accessory not updatable');
  perform pg_temp.expect_error($q$update public.profiles set accessory = 'cape' where id = '0b000000-0000-4000-8000-00000000000b'$q$, array['23514'], '11: unknown accessory accepted');
  perform pg_temp.expect_error($q$select * from public.circle_decks$q$, array['42501'], '11: circle_decks readable directly');

  v_circle := public.create_circle('Board circle');
  j := public.get_circle(v_circle);
  if j -> 'members' -> 0 ->> 'accessory' <> 'tophat' then
    raise exception 'FAIL 11: get_circle has no accessory: %', j;
  end if;
  perform set_config('test_rls.board', v_circle::text, true);
  perform set_config('test_rls.board_invite', j ->> 'invite_token', true);
  perform public.push_daily_stats('de000000-0000-4000-8000-0000000000c1',
    jsonb_build_array(jsonb_build_object('day', v_today, 'cards_reviewed', 7, 'correct', 5, 'quizzes', 0)));
  perform set_config('test_rls.board_deck', public.share_deck_to_circle(v_circle, 'db000000-0000-4000-8000-00000000000b')::text, true);
  if public.share_deck_to_circle(v_circle, 'db000000-0000-4000-8000-00000000000b')::text <> current_setting('test_rls.board_deck') then
    raise exception 'FAIL 11: sharing the same deck twice made a second row';
  end if;
end $$;

select pg_temp.login('0a000000-0000-4000-8000-00000000000a');
select pg_temp.expect_value($q$select accessory from public.list_friends() where display_name = 'Bob RLS'$q$, 'tophat', '11: list_friends has no accessory');

-- f20 joins, keeps weekly cards hidden (the default) and studied yesterday only.
select pg_temp.login('f0000000-0000-4000-8000-000000000020');
do $$
declare
  j jsonb;
  t text;
  v_today date := (now() at time zone 'UTC')::date;
  v_id text;
begin
  perform public.join_circle(current_setting('test_rls.board_invite'));
  perform public.push_daily_stats('de000000-0000-4000-8000-0000000000c2',
    jsonb_build_array(jsonb_build_object('day', v_today - 1, 'cards_reviewed', 3, 'correct', 3, 'quizzes', 0)));

  -- Rows made in this one transaction share now(), so members are picked by role, never by position.
  j := public.get_circle(current_setting('test_rls.board')::uuid);
  perform set_config('test_rls.board_owner', (select m ->> 'member_id' from jsonb_array_elements(j -> 'members') m where m ->> 'role' = 'owner'), true);
  perform set_config('test_rls.board_me', (select m ->> 'member_id' from jsonb_array_elements(j -> 'members') m where (m ->> 'is_me')::boolean), true);

  j := public.get_circle_board(current_setting('test_rls.board')::uuid, v_today);
  if (j ->> 'streak')::integer <> 2 or (j ->> 'studied_today')::integer <> 1 or jsonb_array_length(j -> 'weeks') <> 2 then
    raise exception 'FAIL 11: board streak or today count is wrong (a hidden member must still count): %', j;
  end if;
  if (select w -> 'week_cards' from jsonb_array_elements(j -> 'weeks') w where w ->> 'member_id' = current_setting('test_rls.board_owner')) <> 'null'::jsonb then
    raise exception 'FAIL 11: B''s weekly cards shown although B hides them: %', j;
  end if;
  if (select (w ->> 'week_cards')::integer from jsonb_array_elements(j -> 'weeks') w where w ->> 'member_id' = current_setting('test_rls.board_me'))
     <> (case when date_trunc('week', v_today::timestamp)::date <= v_today - 1 then 3 else 0 end) then
    raise exception 'FAIL 11: own weekly cards are wrong: %', j;
  end if;
  if j ? 'total' or position('0b000000-0000-4000-8000-00000000000b' in j::text) > 0 or position('f0000000-0000-4000-8000-000000000020' in j::text) > 0 then
    raise exception 'FAIL 11: board returned a total or a user id: %', j;
  end if;
  if public.get_circle_board(current_setting('test_rls.board')::uuid, date '2000-01-01') <> public.get_circle_board(current_setting('test_rls.board')::uuid, null) then
    raise exception 'FAIL 11: an out-of-range p_today did not fall back to the UTC date';
  end if;

  j := public.list_circle_decks(current_setting('test_rls.board')::uuid);
  t := j::text;
  if jsonb_array_length(j) <> 1 or j -> 0 ->> 'title' <> 'B deck' or (j -> 0 ->> 'card_count')::integer <> 1
     or (j -> 0 ->> 'is_mine')::boolean or (j -> 0 ->> 'can_remove')::boolean or j -> 0 ->> 'shared_by' <> 'Bob RLS' then
    raise exception 'FAIL 11: member view of circle decks is wrong: %', j;
  end if;
  foreach v_id in array array['0b000000-0000-4000-8000-00000000000b', 'db000000-0000-4000-8000-00000000000b', 'cb000000-0000-4000-8000-00000000000b'] loop
    if position(v_id in t) > 0 then
      raise exception 'FAIL 11: list_circle_decks leaked id %', v_id;
    end if;
  end loop;
  j := public.get_circle_deck(current_setting('test_rls.board_deck')::uuid);
  if j -> 'deck' ->> 'name' <> 'B deck' or jsonb_array_length(j -> 'cards') <> 1 or position('cb000000' in j::text) > 0 then
    raise exception 'FAIL 11: get_circle_deck payload is wrong: %', j;
  end if;
  perform pg_temp.expect_error(format('select public.unshare_circle_deck(%L)', current_setting('test_rls.board_deck')), array['P0002'], '11: a member took someone else''s deck off');
  perform pg_temp.expect_error(format('select public.share_deck_to_circle(%L, %L)', current_setting('test_rls.board'), 'db000000-0000-4000-8000-00000000000b'), array['P0002'], '11: shared someone else''s deck');
  perform public.submit_report('circle_deck', current_setting('test_rls.board_deck')::uuid, 'inappropriate_content');

  -- f20's own deck with a sub deck: only the top-level deck can be shared.
  perform public.sync_push(
    $j$[{"id":"df000000-0000-4000-8000-000000000020","name":"F deck","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"},
        {"id":"df000000-0000-4000-8000-000000000021","parent_id":"df000000-0000-4000-8000-000000000020","name":"F sub","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"}]$j$::jsonb,
    '[]'::jsonb, '[]'::jsonb);
  perform pg_temp.expect_error(format('select public.share_deck_to_circle(%L, %L)', current_setting('test_rls.board'), 'df000000-0000-4000-8000-000000000021'), array['P0002'], '11: a sub deck was shared');
  perform set_config('test_rls.board_deck_f', public.share_deck_to_circle(current_setting('test_rls.board')::uuid, 'df000000-0000-4000-8000-000000000020')::text, true);
  if not (select (d ->> 'can_remove')::boolean from jsonb_array_elements(public.list_circle_decks(current_setting('test_rls.board')::uuid)) d where d ->> 'title' = 'F deck') then
    raise exception 'FAIL 11: the sharer can''t take their deck off';
  end if;
end $$;

select pg_temp.login('0c000000-0000-4000-8000-00000000000c');
do $$
begin
  perform pg_temp.expect_error(format('select public.get_circle_board(%L)', current_setting('test_rls.board')), array['P0002'], '11: non-member read the board');
  perform pg_temp.expect_error(format('select public.list_circle_decks(%L)', current_setting('test_rls.board')), array['P0002'], '11: non-member listed circle decks');
  perform pg_temp.expect_error(format('select public.get_circle_deck(%L)', current_setting('test_rls.board_deck')), array['P0002'], '11: non-member opened a circle deck');
  perform pg_temp.expect_error(format('select public.unshare_circle_deck(%L)', current_setting('test_rls.board_deck')), array['P0002'], '11: non-member took a deck off');
  perform pg_temp.expect_error(format('select public.submit_report(%L, %L, %L)', 'circle_deck', current_setting('test_rls.board_deck'), 'spam'), array['P0002'], '11: non-member reported a circle deck');
end $$;

-- B shows weekly cards; the owner takes f20's deck off; f20 shares again and leaves, taking it along.
select pg_temp.login('0b000000-0000-4000-8000-00000000000b');
update public.profiles set show_weekly_cards = true where id = '0b000000-0000-4000-8000-00000000000b';
do $$
begin
  perform public.unshare_circle_deck(current_setting('test_rls.board_deck_f')::uuid);
  perform pg_temp.expect_value(format('select jsonb_array_length(public.list_circle_decks(%L))', current_setting('test_rls.board')), '1', '11: the owner could not take a deck off');
end $$;

select pg_temp.login('f0000000-0000-4000-8000-000000000020');
do $$
declare
  j jsonb;
begin
  j := public.get_circle_board(current_setting('test_rls.board')::uuid, (now() at time zone 'UTC')::date);
  if (select (w ->> 'week_cards')::integer from jsonb_array_elements(j -> 'weeks') w where w ->> 'member_id' = current_setting('test_rls.board_owner')) <> 7 then
    raise exception 'FAIL 11: B''s weekly cards hidden after B turned them on: %', j;
  end if;
  perform public.share_deck_to_circle(current_setting('test_rls.board')::uuid, 'df000000-0000-4000-8000-000000000020');
  perform public.leave_circle(current_setting('test_rls.board')::uuid);
end $$;

select pg_temp.login('0b000000-0000-4000-8000-00000000000b');
select pg_temp.expect_value(format('select jsonb_array_length(public.list_circle_decks(%L))', current_setting('test_rls.board')), '1', '11: a member who left still has a deck in the circle');

-- ---------------------------------------------------------------------------
-- 12. Circle colour and look: set on create, owner-only edits, checked values.
--     f22 owns the circle; f23 is a member.
-- ---------------------------------------------------------------------------
select pg_temp.login('f0000000-0000-4000-8000-000000000022');
do $$
declare
  v_id uuid;
  j jsonb;
begin
  v_id := public.create_circle('Style circle', 'navy', 'sleepy');
  j := public.get_circle(v_id);
  if j ->> 'color' <> 'navy' or j ->> 'mascot' <> 'sleepy' then
    raise exception 'FAIL 12: colour and look not stored: %', j;
  end if;
  perform set_config('test_rls.style', v_id::text, true);
  perform set_config('test_rls.style_invite', j ->> 'invite_token', true);
  perform pg_temp.expect_error($q$select public.create_circle('Bad colour', 'purple', 'plain')$q$, array['22023'], '12: unknown colour accepted');
  perform pg_temp.expect_error($q$select public.create_circle('Bad look', 'tan', 'party')$q$, array['22023'], '12: unknown look accepted');
  -- Two statements: get_circle is stable, so inside one it can't see the circle just made.
  v_id := public.create_circle('Default style');
  j := public.get_circle(v_id);
  if j ->> 'color' <> 'rust' or j ->> 'mascot' <> 'plain' then
    raise exception 'FAIL 12: defaults are wrong: %', j;
  end if;
end $$;

select pg_temp.login('f0000000-0000-4000-8000-000000000023');
do $$
begin
  perform public.join_circle(current_setting('test_rls.style_invite'));
  perform pg_temp.expect_value(format('select color || %L || mascot from public.circles where id = %L', '/', current_setting('test_rls.style')), 'navy/sleepy', '12: member can''t read colour and look');
  perform pg_temp.expect_error(format('select public.update_circle(%L, %L, %L, %L)', current_setting('test_rls.style'), 'Taken over', 'tan', 'plain'), array['P0002'], '12: a member edited the circle');
end $$;

select pg_temp.login('0c000000-0000-4000-8000-00000000000c');
select pg_temp.expect_error(format('select public.update_circle(%L, %L, %L, %L)', current_setting('test_rls.style'), 'Outsider', 'tan', 'plain'), array['P0002'], '12: a non-member edited the circle');

select pg_temp.login('f0000000-0000-4000-8000-000000000022');
do $$
declare
  j jsonb;
begin
  perform pg_temp.expect_error(format('select public.update_circle(%L, %L, %L, %L)', current_setting('test_rls.style'), 'porn club', 'tan', 'plain'), array['22023'], '12: blocked name accepted on edit');
  perform pg_temp.expect_error(format('select public.update_circle(%L, %L, %L, %L)', current_setting('test_rls.style'), 'Fine', 'tan', null), array['22023'], '12: missing look accepted on edit');
  perform public.update_circle(current_setting('test_rls.style')::uuid, '  Renamed  ', 'peach', 'flower');
  j := public.get_circle(current_setting('test_rls.style')::uuid);
  if j ->> 'name' <> 'Renamed' or j ->> 'color' <> 'peach' or j ->> 'mascot' <> 'flower' then
    raise exception 'FAIL 12: owner edit not saved: %', j;
  end if;
end $$;

-- Account deletion cascades through every table (as the owner).
reset role;
delete from auth.users where id = '0a000000-0000-4000-8000-00000000000a';
do $$
declare
  a constant uuid := '0a000000-0000-4000-8000-00000000000a';
begin
  if exists (select 1 from public.profiles where id = a)
     or exists (select 1 from public.decks where user_id = a)
     or exists (select 1 from public.cards where user_id = a)
     or exists (select 1 from public.card_progress where user_id = a)
     or exists (select 1 from public.daily_stats where user_id = a)
     or exists (select 1 from public.guest_claims where user_id = a)
     or exists (select 1 from public.friendships where a in (requester_id, addressee_id))
     or exists (select 1 from public.circle_members where user_id = a)
     or exists (select 1 from public.deck_shares where owner_id = a)
     or exists (select 1 from public.circle_decks where sharer_id = a)
     or exists (select 1 from public.reports where target_user_id = a) then
    raise exception 'FAIL extra: deleting an account left rows behind';
  end if;
  if (select count(*) from public.reports where reporter_id = '0b000000-0000-4000-8000-00000000000b') <> 2 then
    raise exception 'FAIL extra: reports about a deleted account were lost';
  end if;
end $$;

-- Friend request limit survives declines: 30 send/decline rounds, then the 31st send is refused.
reset role;
select set_config('test_rls.code_f4', (select friend_code from public.profiles where id = 'f0000000-0000-4000-8000-000000000004'), true);
set local role authenticated;
do $$
declare
  i integer;
  v_id uuid;
begin
  for i in 1 .. 30 loop
    perform pg_temp.login('f0000000-0000-4000-8000-000000000003');
    if public.send_friend_request(current_setting('test_rls.code_f4')) <> 'sent' then
      raise exception 'FAIL extra: request % not sent', i;
    end if;
    perform pg_temp.login('f0000000-0000-4000-8000-000000000004');
    select l.friendship_id into v_id from public.list_friends() l where l.direction = 'incoming';
    perform public.respond_friend_request(v_id, false);
  end loop;
  perform pg_temp.login('f0000000-0000-4000-8000-000000000003');
  perform pg_temp.expect_error(format('select public.send_friend_request(%L)', current_setting('test_rls.code_f4')),
    array['54000'], 'extra: a 31st friend request after 30 declines was accepted');
  if has_table_privilege('authenticated', 'private.friend_request_log', 'SELECT,INSERT,UPDATE,DELETE') then
    raise exception 'FAIL extra: clients can touch private.friend_request_log';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 9 and 10. Catalog checks, as the owner.
-- ---------------------------------------------------------------------------
reset role;
do $$
declare
  v text;
begin
  -- 9. RLS on every table in public (and private).
  select string_agg(n.nspname || '.' || c.relname, ', ') into v
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ('public', 'private') and c.relkind in ('r', 'p') and not c.relrowsecurity;
  if v is not null then
    raise exception 'FAIL 9: RLS is off on %', v;
  end if;

  -- No table privilege at all for anon; no delete or truncate for signed-in clients.
  select string_agg(c.relname, ', ') into v
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm')
    and (has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
         or has_any_column_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
         or has_table_privilege('authenticated', c.oid, 'DELETE, TRUNCATE'));
  if v is not null then
    raise exception 'FAIL 9: anon has privileges, or clients can delete, on %', v;
  end if;

  -- 10. No function in public or private executable by anon. Event trigger functions (Supabase's own
  -- rls_auto_enable behind its ensure_rls trigger) are skipped: Postgres refuses to call them directly.
  select string_agg(p.oid::regprocedure::text, ', ') into v
  from pg_catalog.pg_proc p
  join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'private')
    and p.prorettype <> 'pg_catalog.event_trigger'::pg_catalog.regtype
    and has_function_privilege('anon', p.oid, 'EXECUTE')
    and not exists (
      select 1 from pg_catalog.pg_depend d
      where d.classid = 'pg_catalog.pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e'
    );
  if v is not null then
    raise exception 'FAIL 10: anon can execute %', v;
  end if;

  -- 10. Every security definer function pins an empty search_path.
  select string_agg(p.oid::regprocedure::text, ', ') into v
  from pg_catalog.pg_proc p
  join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'private')
    and p.prosecdef
    and p.prorettype <> 'pg_catalog.event_trigger'::pg_catalog.regtype
    and not coalesce(p.proconfig && array['search_path=""', 'search_path='''''], false);
  if v is not null then
    raise exception 'FAIL 10: security definer without search_path = '''': %', v;
  end if;

  -- Private helpers that clients must not call directly.
  select string_agg(p.oid::regprocedure::text, ', ') into v
  from pg_catalog.pg_proc p
  join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'private'
    and p.proname in ('user_stats', 'shared_stats', 'handle_new_user', 'new_token', 'new_friend_code', 'deck_payload', 'drop_member_circle_decks')
    and has_function_privilege('authenticated', p.oid, 'EXECUTE');
  if v is not null then
    raise exception 'FAIL 10: authenticated can execute private helper %', v;
  end if;
end $$;

select 'ALL RLS TESTS PASSED' as result;

rollback;
