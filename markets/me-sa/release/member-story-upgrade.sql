-- Additive 055 member-store migration. The initial lab migration and initial
-- membership provisioning must never run on a populated database. This adds
-- storage only, without enabling a route or increasing model authority.
begin;
set local search_path=pg_catalog;
set local lock_timeout='2s';
set local statement_timeout='12s';
do $$ begin
  if current_database()<>'qiyu_sa_member' or session_user<>'postgres' or current_user<>session_user
    or pg_is_in_recovery() or current_setting('server_version_num')::int not between 160000 and 169999
    or not pg_try_advisory_xact_lock(7182,39)
    or to_regclass('sa.member_cohort') is not null
    or to_regclass('sa.story_profiles') is not null or to_regclass('sa.story_quota') is not null
    or sa.member_ready() is not true
    or not exists(select from sa.realm r join sa.member_release p using(realm_id)
      join sa.public_registration g on p.digest=g.release_digest join sa_luna.budget b on r.realm_id=b.realm_id
      where r.market='SA' and r.stage='PRODUCTION' and r.revision=2 and p.singleton and g.singleton
        and b.singleton and b.enabled and b.limit_nano between 12627875 and 1000000000
        and p.digest='efec42a33910a187935c1e176bcc1f350ac45b6aa63a86648dda50cd1f2558b0'
        and g.policy_digest='abc250a2d4ce0c0ed2b31521fb20fc52cbef5f25c3e61b890aaba2a29490fd5d')
    or not exists(select from pg_trigger where tgrelid='sa.accounts'::regclass and tgname='on_age_declaration' and tgenabled='O')
  then raise exception 'STORY_REQUIRES_PUBLIC_055'; end if;
end $$;

-- Account row is the serialization boundary. No private turn, evidence or preference references.
-- The worker never receives raw profile access. The next due time also
-- includes command retention and cannot be extended by opening the story.
create function sa.story_due(data jsonb) returns bigint
language sql immutable strict set search_path=pg_catalog as $$
  select least(
    (select min((v->>'expires')::bigint) from jsonb_array_elements(data->'lines') v),
    (select min((value->>'at')::bigint)+2592000000 from jsonb_each(data->'commands')))
$$;
revoke all on function sa.story_due(jsonb) from public;
grant execute on function sa.story_due(jsonb) to sa_app;
create table sa.story_profiles (
  owner uuid primary key references sa.accounts on delete cascade,
  payload jsonb not null check(jsonb_typeof(payload)='object' and jsonb_typeof(payload->'lines')='array'),
  touched bigint not null,
  next_expiry bigint generated always as (sa.story_due(payload)) stored
);
create index story_expiry on sa.story_profiles(next_expiry,owner) where next_expiry is not null;
-- Holds and settled input survive deletion or replacement of the visible utterance.
create table sa.story_quota (
  owner uuid not null references sa.accounts on delete cascade,
  id uuid not null, service_day text not null,
  charged boolean not null, input integer not null check(input between 1 and 320000),
  deadline bigint not null, primary key(owner,id)
);
create index story_daily on sa.story_quota(owner,service_day);
do $$ declare obj text;
begin
  foreach obj in array array['story_profiles','story_quota'] loop
    execute format('alter table sa.%I enable row level security',obj);
    execute format('alter table sa.%I force row level security',obj);
    execute format('create policy story_owner on sa.%I to sa_app using(owner=sa.actor()) with check(owner=sa.actor())',obj);
    execute format('grant select,insert,update,delete on sa.%I to sa_app',obj);
  end loop;
end $$;

create function sa.purge_story_expired() returns integer
language plpgsql security definer set search_path=pg_catalog as $$
declare at_ms bigint:=floor(extract(epoch from clock_timestamp())*1000); affected integer;
begin
  if session_user<>'sa_worker' or current_database()<>'qiyu_sa_member'
    or not exists(select from sa.realm where stage='PRODUCTION' and market='SA' and revision=2)
  then raise exception 'STORY_WORKER_REQUIRED'; end if;
  with due as (
    select p.owner from sa.story_profiles p join sa.accounts a using(owner)
    where p.next_expiry<=at_ms order by p.next_expiry,p.owner
    limit 100 for update of a,p skip locked
  )
  update sa.story_profiles p set payload=p.payload||jsonb_build_object(
    'lines',coalesce((select jsonb_agg(v order by pos) from jsonb_array_elements(p.payload->'lines')
      with ordinality t(v,pos) where (v->>'expires')::bigint>at_ms),'[]'::jsonb),
    'commands',coalesce((select jsonb_object_agg(key,value) from jsonb_each(p.payload->'commands')
      where (value->>'at')::bigint>at_ms-2592000000),'{}'::jsonb))
    from due where p.owner=due.owner;
  get diagnostics affected=row_count;
  return affected;
end $$;
revoke all on function sa.purge_story_expired() from public;
grant execute on function sa.purge_story_expired() to sa_worker;

do $$ begin
  if (select count(*) from pg_class where oid in ('sa.story_profiles'::regclass,'sa.story_quota'::regclass)
      and relrowsecurity and relforcerowsecurity)<>2 or not sa.member_ready()
    then raise exception 'STORY_STORAGE_NOT_READY'; end if;
end $$;
commit;
