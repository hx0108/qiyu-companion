-- Synthetic only. No interactive service account can cast either vote.
begin;
do $$ begin
  if current_database()<>'qiyu_sa_lab' or to_regclass('sa.activity_windows') is null
     or not exists(select from sa.realm where market='SA' and stage='SYNTHETIC' and revision=2)
     or exists(select from sa.accounts) or exists(select from sa.members)
     or not exists(select from sa.switches where updated=0 and not service and not invitations)
  then raise exception 'EMPTY_SA_LAB_RESTART_REQUIRED'; end if;
end $$;
create role sa_safety_review nologin;
create role sa_release_review nologin;
grant usage on schema sa to sa_safety_review,sa_release_review;

-- Only the isolated test fixture provisions these short-lived assignments.
create table sa.restart_leases(
  role_name name primary key check(role_name in ('sa_safety_review','sa_release_review')),
  subject uuid not null unique,
  lease uuid not null unique default gen_random_uuid(),
  granted_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  check(expires_at<=granted_at+interval '1 hour')
);
create function sa.rotate_lease() returns trigger language plpgsql set search_path=pg_catalog as $$
begin
  new.lease:=gen_random_uuid();
  new.granted_at:=clock_timestamp();
  return new;
end $$;
create trigger rotate_lease before update on sa.restart_leases for each row execute function sa.rotate_lease();

create table sa.restart_cases(
  id uuid primary key default gen_random_uuid(),
  reason text not null check(reason in ('INCIDENT','COST','SAFETY','MONITOR')),
  digest text not null check(digest~'^[0-9a-f]{64}$'),
  state text not null default 'OPEN' check(state in ('OPEN','WAITING','EXPIRED','REJECTED','VOID','RESUMED')),
  created_at timestamptz not null, expires_at timestamptz not null, pulse_at timestamptz,
  first_role name, first_lease uuid, first_subject uuid, last_subject uuid,
  check(expires_at=created_at+interval '10 minutes'),
  check(state not in ('WAITING','RESUMED') or (first_role is not null and first_lease is not null and first_subject is not null)),
  check(state<>'RESUMED' or (last_subject is not null and last_subject<>first_subject))
);
create unique index single_restart on sa.restart_cases((true)) where state in ('OPEN','WAITING');
create function sa.restart_audit(kind text,ref uuid) returns void language sql
set search_path=pg_catalog as $$
  insert into sa.ops_audit(event,at_ms,actor,ticket)
    values(kind,floor(extract(epoch from clock_timestamp())*1000),session_user,ref)
$$;

-- The singleton is always locked first. A repeated halt invalidates any partial review.
create function sa.guard_switch() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare ref uuid;
begin
  if not new.service and not new.invitations then
    new.updated:=greatest(1,floor(extract(epoch from clock_timestamp())*1000));
    update sa.restart_cases set state='VOID' where state in ('OPEN','WAITING') returning id into ref;
    if found then perform sa.restart_audit('RESTART_VOID',ref); end if;
    perform sa.restart_audit('HALT',null);
  elsif old.updated=0 and new.updated=0 and new.service and new.invitations and session_user='sa_ops' then
    perform sa.restart_audit('SYNTHETIC_OPEN',null);
  elsif old.updated>0 and not old.service and new.service and not new.invitations and new.updated=old.updated
    and session_user in ('sa_safety_review','sa_release_review') then
    -- Reviewers have no table write grant. Require the decision made in this transaction as well.
    select id into strict ref from sa.restart_cases where state='RESUMED' and xmin=pg_current_xact_id()::xid;
    perform sa.restart_audit('RESTART_RESUMED',ref);
  else raise exception 'HALTED';
  end if;
  return new;
end $$;
create or replace trigger on_switch before update on sa.switches for each row execute function sa.guard_switch();

create function sa.restart_actor(who name) returns sa.restart_leases language plpgsql
set search_path=pg_catalog as $$
declare a sa.restart_leases;
begin
  select l.* into a from sa.restart_leases l join pg_roles r on r.rolname=l.role_name
    where l.role_name=who and r.rolcanlogin and not r.rolsuper and not r.rolbypassrls
      and (who<>session_user or l.granted_at<=(select backend_start from pg_stat_activity where pid=pg_backend_pid()))
      and (r.rolvaliduntil is null or clock_timestamp()<r.rolvaliduntil)
      and l.granted_at<=clock_timestamp() and clock_timestamp()<l.expires_at for share of l;
  return a;
end $$;
create function sa.restart_request(why text, proof text) returns uuid language plpgsql security definer
set search_path=pg_catalog as $$
declare ref uuid; stamp timestamptz;
begin
  if session_user<>'sa_ops' or current_database()<>'qiyu_sa_lab' or
     not exists(select from sa.switches where updated>0 and not service and not invitations for update)
    then raise exception 'NOT_HALTED'; end if;
  stamp:=clock_timestamp();
  update sa.restart_cases set state='EXPIRED' where state in ('OPEN','WAITING') and expires_at<=stamp returning id into ref;
  if found then perform sa.restart_audit('RESTART_EXPIRED',ref); end if;
  if exists(select from sa.restart_cases where state in ('OPEN','WAITING')) then raise exception 'PENDING'; end if;
  insert into sa.restart_cases(reason,digest,created_at,expires_at) values(why,proof,stamp,stamp+interval '10 minutes')
    returning id into ref;
  perform sa.restart_audit('RESTART_REQUEST',ref);
  return ref;
end $$;
create function sa.restart_report(ref uuid, proof text) returns void language plpgsql security definer
set search_path=pg_catalog as $$
begin
  if session_user<>'sa_worker' or current_database()<>'qiyu_sa_lab' then raise exception 'MONITOR'; end if;
  update sa.restart_cases set pulse_at=clock_timestamp()
    where id=ref and digest=proof and state in ('OPEN','WAITING') and created_at<=clock_timestamp() and expires_at>clock_timestamp();
  if not found then raise exception 'MONITOR'; end if;
end $$;
create function sa.restart_inspect(ref uuid)
returns table(id uuid,reason text,digest text,state text,expires_at timestamptz,first_role name)
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if current_database()<>'qiyu_sa_lab' or
     (session_user<>'sa_ops' and (sa.restart_actor(session_user)).lease is null) then raise exception 'REVIEW_ACCESS'; end if;
  return query select c.id,c.reason,c.digest,c.state,c.expires_at,c.first_role from sa.restart_cases c where c.id=ref;
end $$;

create function sa.restart_decide(ref uuid, proof text, choice text) returns text language plpgsql security definer
set search_path=pg_catalog as $$
declare c sa.restart_cases; voter sa.restart_leases; stamp timestamptz; result text;
begin
  if current_database()<>'qiyu_sa_lab' or current_setting('transaction_isolation')<>'read committed'
    or choice is null or choice not in ('APPROVE','REJECT') then raise exception 'REVIEW_ACCESS'; end if;
  perform from sa.switches where updated>0 and not service and not invitations for update;
  if not found then raise exception 'CLOSED'; end if;
  select * into c from sa.restart_cases where id=ref and state in ('OPEN','WAITING') for update;
  if not found then raise exception 'CLOSED'; end if;
  if proof is distinct from c.digest then raise exception 'MISMATCH'; end if;
  voter:=sa.restart_actor(session_user);
  if voter.lease is null then raise exception 'REVIEW_ACCESS'; end if;
  -- Refuse a busy checkpoint instead of waiting on in-flight writers while holding the stop lock.
  if choice='APPROVE' then
    lock table sa.tickets,sa.turns,sa.usage_journal,sa.erase_outbox,sa.receipts in share mode nowait;
    if exists(select from sa.tickets where category in ('SAFETY','SAFETY_REVIEW') and state<>'CLOSED')
       or exists(select from sa.turns where state in ('RESERVED','DISPATCHED','UNKNOWN'))
       or exists(select from sa.receipts where stage='ACCEPTED')
       or exists(select from sa.erase_outbox where state<>'LAB_CHECKED')
       or exists(select from sa.usage_alerts(0) where uncertain>0 or variance>0)
    then raise exception 'UNRESOLVED'; end if;
  end if;
  if c.first_role is not null and (sa.restart_actor(c.first_role)).lease is distinct from c.first_lease then
    result:='VOID';
  end if;
  stamp:=clock_timestamp();
  if stamp>=voter.expires_at then raise exception 'REVIEW_ACCESS'; end if;
  if stamp<c.created_at or stamp>=c.expires_at then result:='EXPIRED'; end if;
  if result is null then
    if choice='REJECT' then
      if c.first_role=session_user then raise exception 'ALREADY_REVIEWED'; end if;
      result:='REJECTED';
    else
      if c.pulse_at is null or c.pulse_at>stamp or c.pulse_at<=stamp-interval '30 seconds' then raise exception 'MONITOR'; end if;
      if c.first_role=session_user then return 'WAITING'; end if;
      if c.first_subject=voter.subject then raise exception 'REVIEW_ACCESS'; end if;
      perform sa.restart_audit('RESTART_APPROVE',ref);
      if c.first_role is null then
        update sa.restart_cases set state='WAITING',first_role=session_user,first_lease=voter.lease,
          first_subject=voter.subject where id=ref;
        return 'WAITING';
      end if;
      result:='RESUMED';
    end if;
  end if;
  update sa.restart_cases set state=result,last_subject=voter.subject where id=ref;
  if result='RESUMED' then
    update sa.switches set service=true where id;
  else perform sa.restart_audit('RESTART_'||result,ref);
  end if;
  return result;
end $$;
revoke all on function sa.guard_switch(),sa.rotate_lease(),sa.restart_audit(text,uuid),sa.restart_actor(name),
  sa.restart_request(text,text),sa.restart_report(uuid,text),sa.restart_inspect(uuid),sa.restart_decide(uuid,text,text) from public;
grant execute on function sa.restart_request(text,text) to sa_ops;
grant execute on function sa.restart_report(uuid,text) to sa_worker;
grant execute on function sa.restart_inspect(uuid) to sa_ops,sa_safety_review,sa_release_review;
grant execute on function sa.restart_decide(uuid,text,text) to sa_safety_review,sa_release_review;
commit;
