-- Run only inside a disconnected temporary PG16 restore target. Never open this database to the app.
begin;
set local search_path=pg_catalog;
set local statement_timeout='10s';
create temporary table plan on commit drop as
  select convert_from(decode('__PLAN_BASE64__','base64'),'UTF8')::jsonb as j;
do $$
declare
  p jsonb:=(select j from pg_temp.plan);
  names text[];
begin
  if current_database()<>'qiyu_sa_quarantine' or current_user<>'postgres'
    or current_setting('listen_addresses')<>'' or inet_server_addr() is not null
    or current_setting('server_version_num')::int not between 160000 and 169999
    or (p->>'releaseAllowed')::boolean is distinct from false
    or (select count(*) from sa.realm)<>1 or not exists(
      select from sa.realm where market='SA' and stage='SYNTHETIC' and revision=2 and realm_id::text=p#>>'{inventory,realm}')
    or (select count(*) from pg_roles where rolname in ('sa_app','sa_identity','sa_worker','sa_ops')
        and not rolcanlogin and not has_database_privilege(oid,current_database(),'CONNECT')
        and not has_schema_privilege(oid,'sa','USAGE'))<>4
    then raise exception 'RESTORE_TARGET'; end if;
  select array_agg(tablename::text order by tablename::text collate "C") into names from pg_tables where schemaname='sa';
  if names is distinct from array['accounts','activity_windows','assets','candidates','challenges','commands','consents','delete_checks',
    'deletion_jobs','erase_events','erase_outbox','exports','guest_rights','invites','login_site','mail_attempts','members',
    'ops_audit','personas','realm','receipts','restart_cases','restart_leases','rights_limits','sessions','switches','threads','tickets','turns','usage_journal']
    then raise exception 'UNEXPECTED_TABLE'; end if;
  if exists(select from sa.login_site) or exists(select from sa.restart_cases) or exists(select from sa.restart_leases) or exists(select from sa.rights_limits)
    or exists(select from pg_roles where rolname in ('sa_safety_review','sa_release_review'))
    then raise exception 'RESTORE_REVIEW_AUTHORITY'; end if;
end $$;
create schema if not exists recovery;
revoke all on schema recovery from public;
create table if not exists recovery.hold(
  singleton boolean primary key default true check(singleton),
  realm uuid not null, cursor_id bigint not null, cutoff bigint not null, proof text not null,
  release_allowed boolean not null check(not release_allowed)
);
lock table recovery.hold in exclusive mode;
do $$ begin
  if exists(select from recovery.hold h cross join pg_temp.plan p
    where h.realm::text<>p.j#>>'{inventory,realm}' or h.cursor_id>(p.j#>>'{inventory,cursor}')::bigint
      or h.cutoff>(p.j->>'at')::bigint
      or (h.cutoff=(p.j->>'at')::bigint and h.cursor_id=(p.j#>>'{inventory,cursor}')::bigint and
          h.proof<>encode(sha256(convert_to((p.j->'inventory')::text,'UTF8')),'hex')))
    or (select coalesce(max(seq),0) from sa.erase_events)>(select (j#>>'{inventory,cursor}')::bigint from pg_temp.plan)
  then raise exception 'CHECKPOINT_ORDER'; end if;
end $$;
create temp table denied on commit drop as
  select r.* from pg_temp.plan p cross join lateral jsonb_to_recordset(p.j#>'{inventory,requests}')
  as r(owner uuid,request uuid,scope text,target uuid);
create temp table retained on commit drop as
  select a.owner from pg_temp.plan p cross join lateral jsonb_to_recordset(p.j#>'{inventory,accounts}') as a(owner uuid)
  where not exists(select from pg_temp.denied d where d.owner=a.owner and d.scope='account');
create unique index on retained(owner);
create temp table live_turns on commit drop as
  select t.* from pg_temp.plan p cross join lateral jsonb_to_recordset(p.j#>'{inventory,turns}') as t(owner uuid,id uuid,hash text);
create unique index on live_turns(owner,id);
create temp table live_assets on commit drop as
  select a.* from pg_temp.plan p cross join lateral jsonb_to_recordset(p.j#>'{inventory,assets}') as a(owner uuid,id uuid,source uuid,hash text);
create unique index on live_assets(owner,id);

-- Restore no authorization, pending user action, guest credential, export or pending work from a snapshot.
update sa.switches set invitations=false,service=false,updated=(select (j->>'at')::bigint from pg_temp.plan)
  where invitations or service or updated=0;
delete from sa.sessions;
delete from sa.activity_windows;
delete from sa.challenges;
delete from sa.invites;
delete from sa.mail_attempts;
delete from sa.delete_checks;
delete from sa.exports;
delete from sa.commands;
delete from sa.candidates;
delete from sa.guest_rights;
-- These are stale copies in quarantine only. The authoritative audit and rights ledgers remain independent.
delete from sa.receipts;
delete from sa.deletion_jobs;
delete from sa.erase_events;
delete from sa.erase_outbox;
delete from sa.tickets;
delete from sa.ops_audit;
delete from sa.consents;
delete from sa.personas p where not exists(select from pg_temp.retained a where a.owner=p.owner);

create temp table remove_turns on commit drop as
  select t.owner,t.id from sa.turns t where t.erased or not exists(select from pg_temp.retained a where a.owner=t.owner)
  or exists(select from sa.threads x where x.owner=t.owner and x.id=t.thread and x.erased)
  or exists(select from pg_temp.denied d where d.owner=t.owner and
    ((d.scope='message' and d.target=t.id) or (d.scope='thread' and d.target=t.thread)));
create unique index on remove_turns(owner,id);
-- Normalize before checking the retained version. A retry must see the same paused projection.
update sa.assets set state='PAUSED' where state='ACTIVE';
delete from sa.assets a where
  exists(select from pg_temp.denied d where d.owner=a.owner and d.scope='preference' and d.target=a.id)
  or exists(select from pg_temp.remove_turns r where r.owner=a.owner and r.id=a.source)
  or not exists(select from sa.turns t where t.owner=a.owner and t.id=a.source)
  or not exists(select from pg_temp.live_assets l where l.owner=a.owner and l.id=a.id and l.source=a.source
    and l.hash=encode(sha256(convert_to(jsonb_build_array(a.dimension,a.value,a.state,a.version)::text,'UTF8')),'hex'));
delete from sa.turns t using pg_temp.remove_turns r where t.owner=r.owner and t.id=r.id;
delete from sa.threads x where x.erased or not exists(select from pg_temp.retained a where a.owner=x.owner)
  or exists(select from pg_temp.denied d where d.owner=x.owner and d.scope='thread' and d.target=x.id);
delete from sa.accounts a where not exists(select from pg_temp.retained r where r.owner=a.owner);
delete from sa.members m where not exists(select from pg_temp.retained r where r.owner=m.owner);
update sa.accounts set paused=true,consent=false,memory=false,analytics=false,style='{}',last_active=null,active_ms=0,
  nickname_permission=false,nickname=null,character_label=null;
update sa.threads set paused=true,temp_instance=null,temp_family=null,temp_setting=null,temp_until=null;
-- Keep the source ID of a confirmed preference after natural text expiry. Never keep stale text or inference inputs.
update sa.turns t set body=null,reply=null where t.state<>'COMMITTED' or
  t.expires<=(select (j->>'at')::bigint from pg_temp.plan) or
  not exists(select from pg_temp.live_turns l where l.owner=t.owner and l.id=t.id and
    l.hash=encode(sha256(convert_to(jsonb_build_array(t.thread,t.created,t.expires,t.body,t.reply)::text,'UTF8')),'hex'));
update sa.turns set blocked=true,eligible=null,evidence=null,digest='';
update sa.members set active=false;

do $$ begin
  if exists(select from sa.switches where service or invitations) or exists(select from sa.sessions)
    or exists(select from sa.activity_windows) or exists(select from sa.accounts where last_active is not null or active_ms<>0)
    or exists(select from sa.challenges) or exists(select from sa.invites) or exists(select from sa.exports)
    or exists(select from sa.commands) or exists(select from sa.candidates) or exists(select from sa.receipts)
    or exists(select from sa.mail_attempts) or exists(select from sa.delete_checks) or exists(select from sa.guest_rights)
    or exists(select from sa.members where active) or exists(select from sa.erase_outbox)
    or exists(select from sa.accounts where not paused or consent or memory or analytics or
      nickname_permission or nickname is not null or character_label is not null)
    or exists(select from sa.threads where not paused or temp_instance is not null or temp_setting is not null)
    or exists(select from sa.turns where not blocked or evidence is not null or eligible is not null or digest<>'')
    or exists(select from sa.assets a where a.state='ACTIVE' or not exists(select from pg_temp.live_assets l
      where l.owner=a.owner and l.id=a.id and l.source=a.source and
      l.hash=encode(sha256(convert_to(jsonb_build_array(a.dimension,a.value,a.state,a.version)::text,'UTF8')),'hex')))
    or exists(select from pg_temp.denied d join sa.accounts a using(owner) where d.scope='account')
    or exists(select from pg_temp.denied d join sa.threads r using(owner) where d.scope='thread' and d.target=r.id)
    or exists(select from pg_temp.denied d join sa.turns t using(owner) where
      (d.scope='message' and t.id=d.target) or (d.scope='thread' and t.thread=d.target))
    or exists(select from pg_temp.denied d join sa.assets a using(owner) where d.scope='preference' and a.id=d.target)
    or exists(select from sa.turns t where (t.body is not null or t.reply is not null) and
      (t.expires<=(select (j->>'at')::bigint from pg_temp.plan) or not exists(
        select from pg_temp.live_turns l where l.owner=t.owner and l.id=t.id and
          l.hash=encode(sha256(convert_to(jsonb_build_array(t.thread,t.created,t.expires,t.body,t.reply)::text,'UTF8')),'hex'))))
    then raise exception 'RESTORE_CHECK'; end if;
end $$;
insert into recovery.hold(realm,cursor_id,cutoff,proof,release_allowed)
  select (j#>>'{inventory,realm}')::uuid,(j#>>'{inventory,cursor}')::bigint,(j->>'at')::bigint,
    encode(sha256(convert_to((j->'inventory')::text,'UTF8')),'hex'),false from pg_temp.plan
  on conflict(singleton) do update set cursor_id=excluded.cursor_id,cutoff=excluded.cutoff,proof=excluded.proof;
commit;
