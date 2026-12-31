-- Additive in the synthetic SA realm only. Keep 001 readers compatible during a rollback.
begin;
do $$ begin
  if current_database()<>'qiyu_sa_lab' or not exists(select from sa.realm
    where revision=2 and market='SA' and stage='SYNTHETIC') then
    raise exception 'SA_LAB_REVISION_REQUIRED';
  end if;
end $$;
lock table sa.deletion_jobs,sa.receipts in share row exclusive mode;
create table sa.erase_outbox (
  item uuid primary key default gen_random_uuid(),
  owner uuid not null, request_id uuid not null, scope text not null,
  subject uuid not null, destination text not null,
  created bigint not null, deadline bigint not null, due bigint not null,
  state text not null default 'WAITING', lease uuid, lease_until bigint,
  attempts int not null default 0, failures int not null default 0,
  changed bigint not null, proof uuid unique,
  unique(owner,request_id,destination),
  check(scope in ('account','message','thread','preference')),
  check(destination in ('QUEUE','OBJECT','EXPORT','PROVIDER','BACKUP')),
  check(state in ('WAITING','LEASED','RETRY','RECONCILE','REVIEW','LAB_CHECKED')),
  check((state='LEASED')=(lease is not null) and (lease is null)=(lease_until is null)),
  check((state='LAB_CHECKED')=(proof is not null))
);
create index erase_due on sa.erase_outbox(destination,due) where state in ('WAITING','RETRY','RECONCILE','LEASED');
create table sa.erase_events (
  seq bigint generated always as identity primary key,
  item uuid not null references sa.erase_outbox, stage text not null,
  at_ms bigint not null, actor text not null
);
create function sa.track_erasure() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
  insert into sa.erase_events(item,stage,at_ms,actor) values(new.item,new.state,new.changed,session_user);
  return new;
end $$;
create trigger erase_trace after insert or update on sa.erase_outbox for each row execute function sa.track_erasure();

-- Capture the obligation in the original transaction. No FK to business rows that are about to disappear.
create function sa.queue_erasure(uid uuid,job uuid,kind text,subject_id uuid,at_ms bigint)
returns void language sql security definer set search_path=pg_catalog as $$
  insert into sa.erase_outbox(owner,request_id,scope,subject,destination,created,deadline,due,changed)
    select uid,job,kind,subject_id,d,at_ms,at_ms+case when d='BACKUP' then 2592000000 else 86400000 end,at_ms,at_ms
    from unnest(array['QUEUE','OBJECT','EXPORT','PROVIDER','BACKUP']) as d
$$;
create function sa.schedule_erasure() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
  if tg_table_name='receipts' then
    perform sa.queue_erasure(new.owner,new.id,'account',new.owner,new.created);
  else
    perform sa.queue_erasure(new.owner,new.id,new.scope,new.target,new.created);
  end if;
  return new;
end $$;
create trigger on_delete_job after insert on sa.deletion_jobs for each row execute function sa.schedule_erasure();
create trigger on_close_receipt after insert on sa.receipts for each row execute function sa.schedule_erasure();
select sa.queue_erasure(owner,id,scope,target,created) from sa.deletion_jobs;
select sa.queue_erasure(owner,id,'account',owner,created) from sa.receipts;

-- A worker is given only opaque item/request references. Each takeover starts with receipt lookup.
create function sa.lease_erasure(dest text,at_ms bigint)
returns table(item uuid,request_id uuid,destination text,lease uuid,lease_until bigint,lookup_only boolean)
language sql security definer set search_path=pg_catalog as $$
  with pending as (
    select q.item as ref,q.state in ('LEASED','RECONCILE') as reconcile from sa.erase_outbox q
     where q.destination=dest and q.state in ('WAITING','RETRY','LEASED','RECONCILE')
       and q.due<=at_ms and q.changed<=at_ms and (q.lease_until is null or q.lease_until<=at_ms)
       and (q.scope<>'account' or exists(select from sa.receipts r where r.owner=q.owner
         and r.id=q.request_id and r.stage='LOCAL_ERASED'))
     order by q.due,q.item limit 1 for update skip locked
  )
  update sa.erase_outbox q set state='LEASED',lease=gen_random_uuid(),lease_until=at_ms+60000,
    due=at_ms+60000,attempts=attempts+1,changed=at_ms
    from pending p where q.item=p.ref
    returning q.item,q.request_id,q.destination,q.lease,q.lease_until,p.reconcile
$$;
create function sa.settle_erasure(ref uuid,token uuid,outcome text,receipt uuid,at_ms bigint)
returns table(stage text,retry_at bigint) language plpgsql security definer set search_path=pg_catalog as $$
declare
  next_stage text;
  delay_ms integer;
  bad integer;
begin
  select failures into bad from sa.erase_outbox where item=ref and lease=token and state='LEASED'
    and changed<=at_ms and lease_until>at_ms for update;
  if not found then raise exception 'LEASE_LOST'; end if;
  if outcome='LAB_CHECKED' and receipt is not null then
    next_stage:='LAB_CHECKED';
  elsif outcome in ('UNKNOWN','RETRYABLE') and receipt is null and bad<3 then
    next_stage:=case when outcome='UNKNOWN' then 'RECONCILE' else 'RETRY' end;
    delay_ms:=(array[60000,300000,1800000])[bad+1];
  elsif outcome in ('UNKNOWN','RETRYABLE','REVIEW') and receipt is null then
    next_stage:='REVIEW';
  else raise exception 'BAD_ERASURE_RESULT';
  end if;
  update sa.erase_outbox set lease=null,lease_until=null,state=next_stage,changed=at_ms,proof=receipt,
    failures=bad+case when next_stage='LAB_CHECKED' then 0 else 1 end,due=at_ms+coalesce(delay_ms,0) where item=ref;
  return query select next_stage,at_ms+delay_ms;
end $$;

-- No destination credentials, subjects, user IDs, proofs or leases in either consumer view.
create function sa.erasure_summary(job uuid)
returns table(destination text,stage text) language sql stable security definer set search_path=pg_catalog as $$
  select q.destination,q.state from sa.erase_outbox q where q.owner=sa.actor() and q.request_id=job and q.scope<>'account'
$$;
create function sa.erasure_alerts(at_ms bigint)
returns table(outstanding int,reconciliation int,manual int,approaching int,overdue int)
language sql stable security definer set search_path=pg_catalog as $$
  select count(*)::int,count(*) filter(where state='RECONCILE' or (state='LEASED' and lease_until<=at_ms))::int,
    count(*) filter(where state='REVIEW')::int,
    count(*) filter(where deadline>at_ms and deadline<=at_ms+3600000)::int,
    count(*) filter(where deadline<=at_ms)::int
  from sa.erase_outbox where state<>'LAB_CHECKED'
$$;
revoke all on function sa.track_erasure(),sa.queue_erasure(uuid,uuid,text,uuid,bigint),sa.schedule_erasure(),
  sa.lease_erasure(text,bigint),sa.settle_erasure(uuid,uuid,text,uuid,bigint),
  sa.erasure_summary(uuid),sa.erasure_alerts(bigint) from public;
grant execute on function sa.lease_erasure(text,bigint),sa.settle_erasure(uuid,uuid,text,uuid,bigint) to sa_worker;
grant execute on function sa.erasure_summary(uuid) to sa_app;
grant execute on function sa.erasure_alerts(bigint) to sa_ops;
commit;
