-- psql with ON_ERROR_STOP, local peer authentication and no network only.
-- Input is a data stream, never an SQL dump. The target is deliberately not an application database.
begin;
set local search_path=pg_catalog;
set local statement_timeout='12s';
set local lock_timeout='1s';
set local log_statement='none';
set local log_min_error_statement='panic';
set local log_min_messages='panic';
set local log_min_duration_statement=-1;
do $$
begin
  if current_database()<>'qiyu_sa_quarantine' or session_user<>'postgres' or current_user<>session_user
    or system_user is distinct from 'peer:postgres'
    or current_setting('listen_addresses')<>'' or inet_server_addr() is not null or inet_client_addr() is not null
    or current_setting('server_version_num')::int not between 160000 and 169999
    or current_setting('data_checksums')<>'on' or pg_is_in_recovery()
    or not pg_try_advisory_xact_lock(7182,49)
    or exists(select from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid())
    or exists(select from pg_namespace where nspname not in ('pg_catalog','information_schema','public','pg_toast')
       and nspname !~ '^pg_(toast_)?temp_[0-9]+$')
    or exists(select from pg_class where relnamespace='public'::regnamespace)
    or exists(select from pg_roles where rolname<>'postgres' and (oid>=16384 or rolname !~ '^pg_')
      and (rolcanlogin or rolsuper or rolbypassrls or has_database_privilege(oid,current_database(),'CONNECT')
       or rolname not in ('sa_app','sa_identity','sa_ops','sa_worker')))
    or exists(select from pg_database d cross join lateral aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a
       where datname=current_database() and a.grantee<>d.datdba)
    then raise exception 'RESTORE_TARGET'; end if;
end $$;
create temporary table incoming(data text) on commit drop;
copy pg_temp.incoming(data) from stdin;
__COPY_DATA__
\.
create temporary table plan on commit drop as
  select convert_from(decode(data,'base64'),'UTF8')::jsonb as j from pg_temp.incoming;
do $$
declare
  p jsonb:=(select j from pg_temp.plan);
  at_ms bigint:=floor(extract(epoch from clock_timestamp())*1000);
begin
  if p is null or p->'releaseAllowed' is distinct from 'false'::jsonb
    or (p->>'expires')::bigint<=at_ms or (p->>'cutoff')::bigint>at_ms or (p->>'cutoff')::bigint<=at_ms-60000
    or p->>'cluster'=(select encode(sha256(convert_to(system_identifier::text,'UTF8')),'hex') from pg_control_system())
  then raise exception 'CHECKPOINT_ORDER'; end if;
end $$;
create schema recovery;
revoke all on schema recovery from public;
create table recovery.hold(
  singleton boolean primary key default true check(singleton),
  realm uuid not null, cursor_id bigint not null check(cursor_id>=0),
  head text not null check(head~'^[0-9a-f]{64}$'),
  expires bigint not null, release_allowed boolean not null default false check(not release_allowed),
  attempts integer not null, charged integer not null, observed_nano bigint not null, held_nano bigint not null,
  check(charged>=0 and attempts>=charged and observed_nano>=0 and held_nano=(attempts-charged)*12627875::bigint)
);
insert into recovery.hold(realm,cursor_id,head,expires,attempts,charged,observed_nano,held_nano)
  select (j->>'realm')::uuid,(j->>'cursor')::bigint,j->>'head',(j->>'expires')::bigint,
    (j#>>'{cost,attempts}')::int,(j#>>'{cost,charged}')::int,
    (j#>>'{cost,observed}')::bigint,(j#>>'{cost,held}')::bigint from pg_temp.plan;
create table recovery.owners(owner uuid primary key,paused boolean not null default true check(paused),
  consent boolean not null default false check(not consent));
insert into recovery.owners(owner)
  select jsonb_array_elements_text(j->'owners')::uuid from pg_temp.plan;
create table recovery.turns(
  owner uuid not null references recovery.owners,id uuid not null,thread uuid not null,
  mode text not null check(mode in ('MANUAL','NO_MEMORY')),created bigint not null,expires bigint not null,
  body text not null,reply text not null,blocked boolean not null default true check(blocked),
  primary key(owner,id),check(created<expires and expires-created<=2592000000)
);
insert into recovery.turns(owner,id,thread,mode,created,expires,body,reply)
  select t.* from pg_temp.plan cross join lateral jsonb_to_recordset(j->'turns')
    as t(owner uuid,id uuid,thread uuid,mode text,created bigint,expires bigint,body text,reply text);
create table recovery.assets(
  owner uuid not null,id uuid not null,source uuid not null,version integer not null,
  dimension text not null,value text not null,state text not null default 'PAUSED' check(state='PAUSED'),
  primary key(owner,id),foreign key(owner,source) references recovery.turns(owner,id)
);
insert into recovery.assets(owner,id,source,version,dimension,value)
  select a.* from pg_temp.plan cross join lateral jsonb_to_recordset(j->'assets')
    as a(owner uuid,id uuid,source uuid,version int,dimension text,value text);
revoke all on all tables in schema recovery from public;
do $$
declare
  p jsonb:=(select j from pg_temp.plan);
  at_ms bigint:=floor(extract(epoch from clock_timestamp())*1000);
begin
  if exists(select from recovery.turns where expires<=at_ms or not blocked)
    or exists(select from recovery.assets a join recovery.turns t on a.owner=t.owner and a.source=t.id where t.mode<>'MANUAL')
    or (select count(*) from recovery.owners)<>jsonb_array_length(p->'owners')
    or (select count(*) from recovery.turns)<>jsonb_array_length(p->'turns')
    or (select count(*) from recovery.assets)<>jsonb_array_length(p->'assets')
    or (p->>'cutoff')::bigint<=at_ms-60000 or (p->>'expires')::bigint<=at_ms
    or exists(select from pg_roles where rolname in ('sa_app','sa_identity','sa_ops','sa_worker')
         and has_schema_privilege(oid,'recovery','USAGE'))
  then raise exception 'RESTORE_CHECK'; end if;
end $$;
commit;
select 'MEMBER_QUARANTINE_HELD';
