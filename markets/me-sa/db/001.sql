-- ME-SA integration schema. Apply once, only to an empty, isolated test database.
begin;
do $$ begin
  if current_database()<>'qiyu_sa_lab' or to_regnamespace('sa') is not null
    or exists(select from pg_tables where schemaname='public') then
    raise exception 'EMPTY_SA_LAB_REQUIRED';
  end if;
end $$;
revoke all on schema public from public;
create role sa_identity nologin;
create role sa_app nologin;
create role sa_ops nologin;
create role sa_worker nologin;
create schema sa;
revoke all on schema sa from public;
grant usage on schema sa to sa_identity,sa_app,sa_ops,sa_worker;
create table sa.realm (
 market text primary key check(market='SA'), stage text not null check(stage='SYNTHETIC'),
 revision integer not null check(revision=2), realm_id uuid not null default gen_random_uuid()
);
insert into sa.realm(market,stage,revision) values('SA','SYNTHETIC',2);
grant select on sa.realm to sa_identity,sa_app,sa_ops,sa_worker;

create table sa.invites (
 email_key text primary key, batch text not null, expires bigint not null, claimed boolean not null default false
);
create table sa.members (
 owner uuid primary key default gen_random_uuid(), email_key text unique not null,
 active boolean not null default true
);
create table sa.challenges (
 id uuid primary key, email_key text not null, digest text not null, created bigint not null,
 attempts int not null default 0 check(attempts between 0 and 5), consumed boolean not null default false,
 purpose text not null check(purpose in ('LOGIN','REAUTH')), family uuid
);
create index on sa.challenges(email_key,created);
create table sa.sessions (
 digest text primary key, owner uuid not null references sa.members, family uuid not null,
 issued bigint not null, expires bigint not null, absolute_end bigint not null,
 authenticated bigint not null, reauth_digest text, locked boolean not null default false, revoked boolean not null default false,
 shared boolean not null, display_epoch int not null default 1
);
create unique index session_active on sa.sessions(family) where not revoked;
create index on sa.sessions(owner);
grant select,insert,update on sa.invites,sa.members,sa.challenges,sa.sessions to sa_identity;

create table sa.accounts (
 owner uuid primary key, age text not null default 'PENDING' check(age in ('PENDING','VERIFIED','REVIEW','MINOR')),
 status text not null default 'OPEN' check(status in ('OPEN','CLOSING')),
 epoch int not null default 1, paused boolean not null default false,
 consent boolean not null default false, analytics boolean not null default false,
 memory boolean not null default false, locale text not null default 'ar-SA' check(locale in ('en','ar-SA')),
 style jsonb not null default '{}', first_success bigint, persona_version int not null default 0,
 history_floor bigint not null default 0, last_active bigint, active_ms int not null default 0,
 reminder_seq int not null default 0
);
create table sa.consents (
 owner uuid not null references sa.accounts, id uuid primary key default gen_random_uuid(),
 purpose text not null, allowed boolean not null, version text not null, locale text not null, changed bigint not null
);
create table sa.personas (
 owner uuid not null references sa.accounts, version int not null, template text not null check(template in ('leen','sama','nada')),
 created bigint not null, primary key(owner,version)
);
create table sa.threads (
 owner uuid not null references sa.accounts, id uuid default gen_random_uuid(),
 mode text not null check(mode in ('MANUAL','NO_MEMORY')), paused boolean not null default false,
 erased boolean not null default false, temp_instance uuid, temp_family uuid, temp_setting jsonb, temp_until bigint,
 primary key(owner,id)
);
create table sa.turns (
 ordinal bigint generated always as identity,
 owner uuid not null, id uuid not null, thread uuid not null, digest text not null,
 state text not null check(state in ('RESERVED','DISPATCHED','COMMITTED','CANCELLED','BLOCKED','UNKNOWN')),
 service_day date not null, epoch int not null, created bigint not null, expires bigint not null,
 reserve int not null, billed int not null default 0, body text, reply text, evidence jsonb,
 eligible jsonb, blocked boolean not null default false, erased boolean not null default false,
 transient boolean not null default false, primary key(owner,id),
 foreign key(owner,thread) references sa.threads(owner,id)
);
create index on sa.turns(owner,service_day,state);
create index on sa.turns(owner,thread,created);
create index on sa.turns(owner,thread,ordinal);
create index on sa.turns(expires) where body is not null;
create table sa.candidates (
 owner uuid not null references sa.accounts, id uuid default gen_random_uuid(), source uuid not null, dimension text not null,
 value text not null, state text not null check(state in ('PENDING','REJECTED','CONFIRMED','INVALIDATED','EXPIRED')),
 version int not null default 1, expires bigint not null, rejected bigint, primary key(owner,id),
 unique(owner,source),foreign key(owner,source) references sa.turns(owner,id)
);
create table sa.assets (
 owner uuid not null references sa.accounts, id uuid default gen_random_uuid(), source uuid not null, dimension text not null,
 value text not null, state text not null check(state in ('ACTIVE','PAUSED','CONFLICT','SUPERSEDED','DELETED')),
 version int not null default 1, primary key(owner,id), unique(owner,source)
);
create unique index one_active_preference on sa.assets(owner,dimension) where state='ACTIVE';
create table sa.commands (
 owner uuid not null references sa.accounts, id uuid not null, digest text not null, result jsonb not null,
 created bigint not null, primary key(owner,id)
);
create table sa.deletion_jobs (
 owner uuid not null references sa.accounts, id uuid default gen_random_uuid(), created bigint not null,
 scope text not null check(scope in ('message','thread','preference')), target uuid not null, primary key(owner,id)
);
create table sa.tickets (
 owner uuid not null, id uuid primary key default gen_random_uuid(), category text not null,
 state text not null default 'OPEN' check(state in ('OPEN','ACKNOWLEDGED','CLOSED','APPEAL','SUPPLEMENT')),
 created bigint not null, acknowledged bigint, resolved bigint,
 reason text check(reason in ('REVIEWED','NEEDS_VERIFICATION','ACTION_TAKEN')),
 detail text check(detail in ('NO_EMAIL','SHARED_DEVICE','UNABLE_SIGN_IN')),
 appealed boolean not null default false
);
create table sa.receipts (
 owner uuid primary key, id uuid not null unique, digest text not null unique, deadline bigint not null,
 created bigint not null, stage text not null default 'ACCEPTED', verified bigint
);
create table sa.delete_checks (
 owner uuid not null references sa.accounts, id uuid primary key default gen_random_uuid(), family uuid not null,
 locale text not null, epoch int not null, expires bigint not null
);
create table sa.exports (
 owner uuid not null references sa.accounts, digest text primary key, family uuid not null, epoch int not null,
 expires bigint not null, cutoff bigint not null
);
create table sa.switches (
 id boolean primary key default true check(id), invitations boolean not null default false,
 service boolean not null default false, updated bigint not null default 0
);
insert into sa.switches default values;
create table sa.ops_audit (
 seq bigint generated always as identity primary key, event text not null, at_ms bigint not null,
 actor text not null, ticket uuid
);
grant select on sa.ops_audit to sa_ops;
create function sa.record_change() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
 if tg_table_name='switches' then
   if old.updated<>0 and (new.service or new.invitations or new.updated=0) and session_user<>'postgres' then
     raise exception 'HALTED';
   end if;
   insert into sa.ops_audit(event,at_ms,actor)
     values(case when new.service or new.invitations then 'SYNTHETIC_OPEN' else 'HALT' end,
       floor(extract(epoch from clock_timestamp())*1000),session_user);
 else
   insert into sa.ops_audit(event,at_ms,actor,ticket)
     values(new.state,floor(extract(epoch from clock_timestamp())*1000),session_user,new.id);
 end if;
 return new;
end $$;
revoke all on function sa.record_change() from public;
create trigger on_switch before update on sa.switches for each row execute function sa.record_change();
create trigger on_ticket after insert or update on sa.tickets for each row execute function sa.record_change();
grant select on sa.switches to sa_identity,sa_app;
grant select,update on sa.switches to sa_ops;
create function sa.service_available() returns boolean language sql security definer set search_path=pg_catalog as $$
 select service from sa.switches where id for share
$$;
revoke all on function sa.service_available() from public;
grant execute on function sa.service_available() to sa_app;
grant select,insert on sa.tickets to sa_identity;
grant select(id,category,state,created,acknowledged,resolved,reason,detail,appealed),
 update(state,acknowledged,resolved,reason) on sa.tickets to sa_ops;
grant insert on sa.receipts to sa_app;
grant select,update(digest) on sa.receipts to sa_identity;
grant select,update(stage,verified),delete on sa.receipts to sa_worker;
grant select,delete on sa.sessions,sa.challenges,sa.members,sa.invites to sa_worker;

create function sa.actor() returns uuid language sql stable as $$
 select nullif(current_setting('sa.actor',true),'')::uuid
$$;
do $$ declare name text;
begin
  foreach name in array array['accounts','consents','personas','threads','turns','candidates','assets','commands','delete_checks','exports','deletion_jobs'] loop
    execute format('alter table sa.%I enable row level security', name);
    execute format('alter table sa.%I force row level security', name);
    execute format('create policy mine on sa.%I to sa_app using(owner=sa.actor()) with check(owner=sa.actor())',name);
    execute format('grant select,insert,update,delete on sa.%I to sa_app',name);
    execute format('create policy cleanup on sa.%I for delete to sa_worker using (exists (select 1 from sa.receipts r where r.owner=%I.owner))',name,name);
    execute format('grant delete,select(owner) on sa.%I to sa_worker',name);
    execute format('create policy jobs on sa.%I for select to sa_worker using (true)',name);
  end loop;
end $$;
alter table sa.tickets enable row level security;
create policy support_owner on sa.tickets to sa_app using(owner=sa.actor()) with check(owner=sa.actor());
create policy support_ops on sa.tickets to sa_ops using(true);
grant select,insert on sa.tickets to sa_app;
grant update(state,reason,acknowledged,resolved,detail,appealed) on sa.tickets to sa_app;
create table sa.guest_rights (
 digest text primary key, ticket uuid unique references sa.tickets, deadline bigint not null
);
create function sa.submit_guest(kind text, proof text, at_ms bigint) returns uuid language plpgsql security definer set search_path=pg_catalog as $$
declare ref uuid;
begin
 if kind not in ('UNSAFE_MAIL','ACCESS_LOST','THIRD_PARTY') then raise exception 'INVALID'; end if;
 insert into sa.tickets(owner,category,created) values(gen_random_uuid(),kind,at_ms) returning id into ref;
 insert into sa.guest_rights values(proof,ref,at_ms+3024000000);
 return ref;
end $$;
create function sa.guest_status(prev text, next_key text, at_ms bigint) returns table(state text,reason text)
 language sql security definer set search_path=pg_catalog as $$
 with exchanged as (update sa.guest_rights set digest=next_key where digest=prev and deadline>at_ms returning ticket)
 select t.state,t.reason from exchanged e join sa.tickets t on t.id=e.ticket;
$$;
revoke all on function sa.submit_guest(text,text,bigint),sa.guest_status(text,text,bigint) from public;
grant execute on function sa.submit_guest(text,text,bigint),sa.guest_status(text,text,bigint) to sa_identity;
revoke all on sa.tickets from sa_identity;
alter table sa.receipts enable row level security;
create policy receipt_write on sa.receipts for insert to sa_app with check(owner=sa.actor());
create policy receipt_lookup on sa.receipts to sa_identity,sa_worker using(true);

create function sa.session_valid(key text, expected int) returns boolean language sql security definer set search_path=pg_catalog as $$
 select exists(select 1 from sa.sessions where digest=key and owner=sa.actor() and not locked and not revoked
   and display_epoch=expected and expires>floor(extract(epoch from clock_timestamp())*1000) for share)
$$;
create function sa.retire() returns void language plpgsql security definer set search_path=pg_catalog as $$
begin
 if not exists(select from sa.accounts where owner=sa.actor() and status='CLOSING') then raise exception 'Not closing'; end if;
 update sa.members set active=false where owner=sa.actor();
 update sa.sessions set revoked=true where owner=sa.actor();
end $$;
revoke all on function sa.retire(),sa.session_valid(text,int) from public;
grant execute on function sa.retire(),sa.session_valid(text,int) to sa_app;
create function sa.purge_expired(at_ms bigint) returns void language plpgsql security definer set search_path=pg_catalog as $$
begin
 if not exists(select from sa.realm where stage='SYNTHETIC' and market='SA') then raise exception 'LAB_ONLY'; end if;
 update sa.turns set state='UNKNOWN' where state='DISPATCHED' and created<=at_ms-30000;
 delete from sa.candidates where expires<=at_ms;
 update sa.turns set body=null,reply=null,evidence=null,eligible=null,digest='',blocked=true
   where expires<=at_ms and digest<>'';
 delete from sa.exports where expires<=at_ms;
 update sa.threads set temp_instance=null,temp_setting=null,temp_until=null,temp_family=null where temp_until<=at_ms;
 delete from sa.delete_checks where expires<=at_ms;
 delete from sa.challenges where created<=at_ms-3600000;
 delete from sa.guest_rights where deadline<=at_ms;
 delete from sa.commands where created<=at_ms-2592000000;
end $$;
revoke all on function sa.purge_expired(bigint) from public;
grant execute on function sa.purge_expired(bigint) to sa_worker;
-- A turn takes a fresh locked snapshot in EACH of the two short transactions.
-- The caller keeps RLS and the actor setting is local to the current transaction.
create function sa.turn_snapshot(uid uuid,session_key text,display_version int,thread_id uuid,turn_id uuid)
returns jsonb language plpgsql security invoker as $$
declare
 a sa.accounts%rowtype;
 room jsonb;
 sent jsonb;
begin
 perform pg_catalog.set_config('sa.actor',uid::text,true);
 select * into a from sa.accounts where owner=uid for update;
 if not found or a.status<>'OPEN' or not sa.session_valid(session_key,display_version) then
   perform pg_catalog.set_config('sa.actor','',true);
   return null;
 end if;
 select pg_catalog.to_jsonb(h) into room from sa.threads h where h.owner=uid and h.id=thread_id and not h.erased;
 select pg_catalog.jsonb_build_object('state',t.state,'digest',t.digest)
   into sent from sa.turns t where t.owner=uid and t.id=turn_id for update;
 return pg_catalog.jsonb_build_object('account',pg_catalog.to_jsonb(a) ||
   pg_catalog.jsonb_build_object('history_floor',a.history_floor::text),
   'room',room,'turn',sent,'service',sa.service_available());
end $$;
revoke all on function sa.turn_snapshot(uuid,text,int,uuid,uuid) from public;
grant execute on function sa.turn_snapshot(uuid,text,int,uuid,uuid) to sa_app;
commit;
