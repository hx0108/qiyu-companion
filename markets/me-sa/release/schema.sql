-- A single empty STAGING database only. The operator binds its identity before this script.
begin;
set local search_path=pg_catalog;
do $$
declare
  target text := current_setting('qiyu.target_realm',true);
  identity_tag text;
begin
  select shobj_description(oid,'pg_database') into identity_tag
    from pg_database where datname=current_database();
  if current_database()<>'qiyu_sa_stage' or current_setting('server_version_num')::int not between 160000 and 169999
    or target is null or target !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    or identity_tag is distinct from 'qiyu:SA:STAGING:'||target
    or exists(select from pg_database where not datistemplate and datname not in (current_database(),'postgres'))
    or exists(select from pg_namespace where nspname not in ('pg_catalog','public','information_schema') and nspname !~ '^pg_')
    or exists(select from pg_class where relnamespace='public'::regnamespace)
    or exists(select from pg_proc where pronamespace='public'::regnamespace)
    or exists(select from pg_roles where rolname='sa_stage_probe')
  then raise exception 'EMPTY_BOUND_SA_STAGE_REQUIRED'; end if;
end $$;
revoke all on database qiyu_sa_stage from public;
revoke all on schema public from public;
create role sa_stage_probe nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
grant connect on database qiyu_sa_stage to sa_stage_probe;
create schema sa_release;
revoke all on schema sa_release from public;
grant usage on schema sa_release to sa_stage_probe;
create table sa_release.boundary (
  market text primary key check(market='SA'),
  environment text not null check(environment='STAGING'),
  realm_id uuid unique not null,
  revision int not null check(revision=1),
  manifest_hash text check(manifest_hash ~ '^[a-f0-9]{64}$'),
  enabled boolean not null default false,
  check(not enabled or manifest_hash is not null)
);
insert into sa_release.boundary (market,environment,realm_id,revision)
  values ('SA','STAGING',current_setting('qiyu.target_realm')::uuid,1);
grant select on sa_release.boundary to sa_stage_probe;
alter role sa_stage_probe set default_transaction_read_only=on;
alter role sa_stage_probe set search_path=pg_catalog;
commit;
