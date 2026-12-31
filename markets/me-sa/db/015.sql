-- Local B2 only. Apply after 014 and before creating any members.
-- Rollback: disable B2 writes, preserve the quota reader until all holds have expired.
begin;
do $$ begin
  if current_database()<>'qiyu_sa_lab' or not exists(select from sa.realm where market='SA' and stage='SYNTHETIC' and revision=2)
     or not exists(select from pg_trigger where tgrelid='sa.accounts'::regclass and tgname='on_age_declaration' and tgenabled='O')
     or exists(select from sa.members) or exists(select from sa.accounts) or exists(select from sa.invites)
     or not exists(select from sa.switches where updated=0 and not service and not invitations)
  then raise exception 'EMPTY_SA_B2_LAB_REQUIRED'; end if;
end $$;

-- Account row is the serialization boundary. No private turn, evidence or preference references.
create table sa.story_profiles (
  owner uuid primary key references sa.accounts on delete cascade,
  payload jsonb not null check(jsonb_typeof(payload)='object' and jsonb_typeof(payload->'lines')='array'),
  touched bigint not null
);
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
commit;
