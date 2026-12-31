-- Offline, transactional, only on an empty signed public deployment. This
-- extension is not part of the pilot schema or the HTTP service artifact.
do $$
begin
  if current_database()<>'qiyu_sa_member' or session_user<>'postgres' or current_user<>session_user
    or not sa.release_current() or not exists(select from sa.switches where id and not service and not invitations and updated=0)
    or not exists(select from sa.member_release where xmin=pg_current_xact_id()::xid)
    or to_regclass('sa.member_cohort') is not null or exists(select from sa.invites)
  then raise exception 'PUBLIC_TARGET'; end if;
end $$;

create table sa.public_registration(
  singleton boolean primary key default true check(singleton),
  release_digest text not null check(release_digest~'^[0-9a-f]{64}$'),
  policy_digest text not null check(policy_digest~'^[0-9a-f]{64}$')
);
revoke all on sa.public_registration from public;
create function sa.public_ready(release_hash text,policy_hash text) returns boolean
language sql security definer set search_path=pg_catalog as $$
  select sa.member_authorized(release_hash) and exists(
    select from sa.public_registration where release_digest=release_hash and policy_digest=policy_hash)
$$;
revoke all on function sa.public_ready(text,text) from public;
grant execute on function sa.public_ready(text,text) to sa_ops;

-- Public activation starts with zero addresses. All other prerequisites of
-- the sealed pilot opening (including its irreversible halt) remain mandatory.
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
    and new.service and new.invitations and new.updated=0 and sa.release_current()
    and exists(select from sa.registered_site where initialized and xmin=pg_current_xact_id()::xid)
    and exists(select from sa.member_release r join sa.public_registration p on r.digest=p.release_digest
      where r.xmin=pg_current_xact_id()::xid and p.xmin=pg_current_xact_id()::xid)
    and exists(select from sa_luna.budget b join sa.realm r using(realm_id)
      where b.enabled and b.limit_nano between 12627875 and 1000000000 and b.held_nano=0 and b.observed_nano=0
        and b.xmin=pg_current_xact_id()::xid)
    and not exists(select from sa.invites) and not exists(select from sa.login_site)
    and not exists(select from sa.members) and not exists(select from sa.accounts)
    and not exists(select from sa.sessions) and not exists(select from sa.challenges)
    and not exists(select from sa.mail_attempts) and not exists(select from sa.receipts)
    and not exists(select from sa.usage_journal)
  then perform sa.restart_audit('MEMBER_OPEN',null);
  else raise exception 'HALTED';
  end if;
  return new;
end $$;
revoke all on function sa.guard_switch() from public;

-- Create a one-use, hashed eligibility record only in the same transaction as
-- the corresponding rate-limited mail reservation. No INSERT grant to the app.
-- The original challenge, claim, signup and erasure guards still own their work.
create function sa.public_request() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare at_ms bigint:=floor(extract(epoch from clock_timestamp())*1000);
begin
  if new.invite_batch is null then return new; end if;
  if session_user<>'sa_identity' or new.invite_batch<>'SA-PUBLIC-1' or new.purpose<>'LOGIN'
    or new.consumed or new.can_verify or new.attempts<>0 or new.email_key!~'^[0-9a-f]{64}$'
    or new.created<at_ms-60000 or new.created>at_ms+5000 or not sa.member_ready()
    or not exists(select from sa.member_release r join sa.public_registration p on r.digest=p.release_digest)
    or exists(select from sa.members where email_key=new.email_key)
    or not exists(select from sa.mail_attempts where id=new.id and created=new.created
        and outcome='SUPPRESSED' and xmin=pg_current_xact_id()::xid)
  then raise exception 'PUBLIC_REQUEST'; end if;
  insert into sa.invites as i(email_key,batch,expires)
    values(new.email_key,new.invite_batch,new.created+600000)
    on conflict(email_key) do update set expires=excluded.expires
      where not i.claimed and i.batch=excluded.batch;
  if not found then raise exception 'PUBLIC_REQUEST'; end if;
  return new;
end $$;
revoke all on function sa.public_request() from public;
-- PG orders before-insert triggers alphabetically, ahead of on_member_challenge.
create trigger before_public_request before insert on sa.challenges for each row execute function sa.public_request();

-- A public claim must have a matching, accepted and just-consumed OTP. A
-- delivery receipt alone, an old code or a second claim cannot create a user.
create function sa.public_claim() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
  if session_user<>'sa_identity' or new.batch<>'SA-PUBLIC-1' or not exists(
    select from sa.challenges c where c.email_key=new.email_key and c.invite_batch=new.batch and c.purpose='LOGIN'
    and c.xmin=pg_current_xact_id()::xid and c.can_verify and c.consumed and c.attempts<5
    and c.created+600000=new.expires)
  then raise exception 'PUBLIC_CLAIM'; end if;
  return new;
end $$;
revoke all on function sa.public_claim() from public;
create trigger on_public_claim before update of claimed on sa.invites for each row execute function sa.public_claim();

create function sa.public_expire() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
  delete from sa.invites where email_key=old.email_key and batch='SA-PUBLIC-1'
    and not claimed and expires=old.created+600000;
  return old;
end $$;
revoke all on function sa.public_expire() from public;
create trigger on_public_expire after delete on sa.challenges for each row
  when (old.invite_batch='SA-PUBLIC-1') execute function sa.public_expire();
