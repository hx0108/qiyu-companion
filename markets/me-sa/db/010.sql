-- New, disposable SA lab only. Never store raw page or session identifiers.
begin;
do $$ begin
  if current_database()<>'qiyu_sa_lab' or
    not exists(select from sa.realm where market='SA' and stage='SYNTHETIC' and revision=2) or
    not exists(select from pg_constraint where conrelid='sa.accounts'::regclass and conname='explicit_nickname') or
    exists(select from sa.accounts) or exists(select from sa.members)
  then raise exception 'EMPTY_SA_LAB_ACTIVITY_REQUIRED'; end if;
end $$;
create table sa.activity_windows(
  owner uuid primary key references sa.accounts on delete cascade,
  updated bigint not null check(updated>=0),
  data jsonb not null check(jsonb_typeof(data)='object' and data ? 'streams'
    and jsonb_typeof(data->'streams')='array' and jsonb_array_length(data->'streams') between 1 and 32)
);
create index activity_expiry on sa.activity_windows(updated);
alter table sa.activity_windows enable row level security;
alter table sa.activity_windows force row level security;
create policy mine on sa.activity_windows to sa_app using(owner=sa.actor()) with check(owner=sa.actor());
grant select,insert,update on sa.activity_windows to sa_app;

create function sa.clear_activity() returns trigger language plpgsql security definer
set search_path=pg_catalog as $$
begin
  if new.paused or not new.consent or new.status<>'OPEN' or new.age<>'VERIFIED' then
    delete from sa.activity_windows where owner=new.owner;
    if not new.consent or new.status<>'OPEN' or new.age<>'VERIFIED' then
      new.active_ms=0;
      new.last_active=null;
    end if;
  end if;
  return new;
end $$;
revoke all on function sa.clear_activity() from public;
create trigger on_activity_stop before update of paused,consent,status,age on sa.accounts
  for each row execute function sa.clear_activity();

create function sa.purge_activity(at_ms bigint) returns void language plpgsql security definer
set search_path=pg_catalog as $$
begin
  if not exists(select from sa.realm where market='SA' and stage='SYNTHETIC') then raise exception 'LAB_ONLY'; end if;
  delete from sa.activity_windows where updated<at_ms-300000;
end $$;
revoke all on function sa.purge_activity(bigint) from public;
grant execute on function sa.purge_activity(bigint) to sa_worker;
commit;
