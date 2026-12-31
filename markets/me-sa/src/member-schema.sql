-- Only the approved installer can create this schema. This file never provisions a site or enables access.
revoke all on database qiyu_sa_member from public;
grant connect on database qiyu_sa_member to sa_identity,sa_app,sa_worker,sa_ops;

create table sa.member_release(
  singleton boolean primary key default true check(singleton),
  realm_id uuid not null,
  digest text not null check(digest~'^[0-9a-f]{64}$'),
  expires_at timestamptz not null check(isfinite(expires_at))
);
revoke all on sa.member_release from public;

-- Do not export release details or credentials. Re-check the application-independent deadline in PG.
create function sa.release_current() returns boolean language sql security definer set search_path=pg_catalog as $$
  select current_database()='qiyu_sa_member' and exists(
    select from sa.realm r join sa.registered_site s using(realm_id) join sa.member_release p using(realm_id)
    where r.market='SA' and r.stage='PRODUCTION' and r.revision=2 and s.initialized and p.expires_at>clock_timestamp())
$$;
create function sa.member_ready() returns boolean language sql security definer set search_path=pg_catalog as $$
  select sa.release_current() and exists(select from sa.switches where id and service)
$$;
create function sa.member_release_valid(expected_digest text) returns boolean
language sql security definer set search_path=pg_catalog as $$
  select session_user='sa_ops' and sa.release_current() and exists(
    select from sa.member_release where singleton and digest=expected_digest)
$$;
create function sa.member_authorized(expected_digest text) returns boolean
language sql security definer set search_path=pg_catalog as $$
  select sa.member_release_valid(expected_digest) and exists(select from sa.switches where id and service)
$$;
revoke all on function sa.release_current(),sa.member_ready(),sa.member_release_valid(text),sa.member_authorized(text) from public;
grant execute on function sa.member_ready() to sa_identity,sa_app,sa_worker,sa_ops;
grant execute on function sa.member_release_valid(text),sa.member_authorized(text) to sa_ops;

-- Reattachment is safe in a READ ONLY transaction. A halted or expired site is never reopened here.
create function sa.activate_registered(site_proof text) returns text
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if session_user<>'sa_ops' or not sa.member_ready() or
      not exists(select from sa.registered_site where initialized and proof=site_proof)
    then raise exception 'REGISTRATION_BINDING'; end if;
  return 'ATTACHED';
end $$;
revoke all on function sa.activate_registered(text) from public;
grant execute on function sa.activate_registered(text) to sa_ops;

-- Keep the switch lock from the original dispatch path and check approval again after obtaining it.
create or replace function sa.service_available() returns boolean
language plpgsql security definer set search_path=pg_catalog as $$
begin
  perform 1 from sa.switches where id and service for share;
  if not found then return false; end if;
  return sa.release_current();
end $$;
revoke all on function sa.service_available() from public;
grant execute on function sa.service_available() to sa_app;
create or replace function sa_luna.available() returns boolean
language sql security definer set search_path=pg_catalog as $$
  select session_user='sa_worker' and sa.member_ready() and exists(
    select from sa_luna.budget b join sa.realm r using(realm_id)
      where r.market='SA' and r.stage='PRODUCTION' and b.enabled and
        b.held_nano+b.observed_nano+12627875<=b.limit_nano)
$$;
revoke all on function sa_luna.available() from public;
grant execute on function sa_luna.available() to sa_worker;

-- Reuse the original synchronous halt and audit. Only a separately authorized offline transaction can
-- open a brand new, inactive site. Neither service restart nor reviewer votes may bootstrap this realm.
create or replace function sa.guard_switch() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare ref uuid;
begin
  if not new.service and not new.invitations then
    new.updated:=greatest(1,floor(extract(epoch from clock_timestamp())*1000));
    update sa.restart_cases set state='VOID' where state in ('OPEN','WAITING') returning id into ref;
    if found then perform sa.restart_audit('RESTART_VOID',ref); end if;
    perform sa.restart_audit('HALT',null);
  elsif session_user='postgres' and current_setting('role') in ('none','postgres')
    and not old.service and not old.invitations and old.updated=0
    and new.service and new.invitations and new.updated=0
    and sa.release_current()
    and exists(select from sa.registered_site where initialized and xmin=pg_current_xact_id()::xid)
    and exists(select from sa.member_release where xmin=pg_current_xact_id()::xid)
    and exists(select from sa_luna.budget b join sa.realm r using(realm_id)
      where b.enabled and b.limit_nano>=12627875 and b.held_nano=0 and b.observed_nano=0
        and b.xmin=pg_current_xact_id()::xid)
    and (select count(*) between 1 and 5 and bool_and(xmin=pg_current_xact_id()::xid
      and not claimed and email_key~'^[0-9a-f]{64}$' and batch~'^SA-[A-Z0-9-]{1,40}$'
      and expires>floor(extract(epoch from clock_timestamp())*1000)) from sa.invites)
    and not exists(select from sa.login_site) and not exists(select from sa.members)
    and not exists(select from sa.accounts) and not exists(select from sa.sessions)
    and not exists(select from sa.challenges) and not exists(select from sa.mail_attempts)
    and not exists(select from sa.receipts) and not exists(select from sa.usage_journal)
  then
    perform sa.restart_audit('MEMBER_OPEN',null);
  else raise exception 'HALTED';
  end if;
  return new;
end $$;
revoke all on function sa.guard_switch() from public;

-- No new membership may outlive a halt. Existing active members retain reauthentication
-- during a halt while the independent release remains valid. Expiry stops all new codes.
create function sa.guard_member_enrollment() returns trigger language plpgsql security definer
set search_path=pg_catalog as $$
begin
  if tg_table_name='challenges' and exists(select from sa.members where email_key=new.email_key and active) then
    if not sa.release_current() then raise exception 'MEMBER_CLOSED'; end if;
    return new;
  end if;
  perform 1 from sa.switches where id and service and invitations for share;
  if not found or not sa.release_current() then raise exception 'MEMBER_CLOSED'; end if;
  if tg_table_name='invites' then
    if old.claimed or not new.claimed or new.expires<=floor(extract(epoch from clock_timestamp())*1000)
    then raise exception 'MEMBER_CLOSED'; end if;
  elsif tg_table_name='members' then
    if not exists(select from sa.invites where email_key=new.email_key and claimed and xmin=pg_current_xact_id()::xid)
    then raise exception 'MEMBER_CLOSED'; end if;
  elsif not exists(select from sa.invites where email_key=new.email_key and not claimed and batch=new.invite_batch
      and expires>floor(extract(epoch from clock_timestamp())*1000))
    then raise exception 'MEMBER_CLOSED';
  end if;
  return new;
end $$;
revoke all on function sa.guard_member_enrollment() from public;
create trigger on_member_challenge before insert on sa.challenges for each row execute function sa.guard_member_enrollment();
create trigger on_member_claim before update of claimed on sa.invites for each row execute function sa.guard_member_enrollment();
create trigger on_member_signup before insert on sa.members for each row execute function sa.guard_member_enrollment();
