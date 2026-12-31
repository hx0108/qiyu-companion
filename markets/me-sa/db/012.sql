-- C6 in a fresh synthetic realm. No session or account is returned by the receipt service.
begin;
do $$ begin
  if current_database()<>'qiyu_sa_lab' or to_regclass('sa.restart_cases') is null
    or not exists(select from sa.realm where market='SA' and stage='SYNTHETIC' and revision=2)
    or exists(select from sa.accounts) or exists(select from sa.members) or exists(select from sa.receipts)
  then raise exception 'EMPTY_SA_LAB_RECEIPT_REQUIRED'; end if;
end $$;
alter table sa.delete_checks add column display_epoch integer not null, add column notice text not null;
alter table sa.receipts add column submission_digest text check(submission_digest ~ '^[0-9a-f]{64}$');
create unique index receipt_exchange on sa.receipts(digest);
revoke select,update(digest) on sa.receipts from sa_identity;

-- All callers are loopback in this lab. Each bucket is shared across application processes,
-- stores only the last minute of request timestamps and never blocks the public help page.
create table sa.rights_limits(
  bucket text primary key check(bucket in ('RECEIPT','ASSIST','STATUS')),
  stamps timestamptz[] not null default '{}' check(cardinality(stamps)<=30)
);
create function sa.reserve_rights(kind text) returns boolean language plpgsql security definer
set search_path=pg_catalog as $$
declare items timestamptz[]; t timestamptz;
begin
  insert into sa.rights_limits(bucket) values(kind) on conflict do nothing;
  select stamps into strict items from sa.rights_limits where bucket=kind for update;
  t:=clock_timestamp();
  items:=array(select v from unnest(items) v where v>t-interval '60 seconds');
  if cardinality(items)>=(case when kind='ASSIST' then 10 else 30 end) then return false; end if;
  update sa.rights_limits set stamps=array_append(items,t) where bucket=kind;
  return true;
end $$;

create function sa.exchange_receipt(old_digest text,new_digest text,at_ms bigint)
returns table(stage text,deadline bigint,targets jsonb)
language sql security definer set search_path=pg_catalog as $$
  with exchanged as (
    update sa.receipts r set digest=new_digest
      where r.digest=old_digest and r.created<=at_ms and r.deadline>at_ms
        and old_digest<>new_digest and new_digest~'^[0-9a-f]{64}$'
      returning r.id,r.owner,r.stage,r.deadline
  )
  select e.stage,e.deadline,coalesce((select jsonb_agg(jsonb_build_object('destination',q.destination,'stage',q.state))
    from sa.erase_outbox q where q.request_id=e.id and q.owner=e.owner and q.scope='account'),'[]'::jsonb)
  from exchanged e
$$;
revoke all on function sa.exchange_receipt(text,text,bigint),sa.reserve_rights(text) from public;
grant execute on function sa.exchange_receipt(text,text,bigint),sa.reserve_rights(text) to sa_identity;

-- A request for independent verification has no link or grant to any former account.
create or replace function sa.submit_guest(kind text, proof text, at_ms bigint) returns uuid language plpgsql security definer set search_path=pg_catalog as $$
declare ref uuid;
begin
 if kind not in ('UNSAFE_MAIL','ACCESS_LOST','THIRD_PARTY','RECEIPT_LOST') then raise exception 'INVALID'; end if;
 insert into sa.tickets(owner,category,created) values(gen_random_uuid(),kind,at_ms) returning id into ref;
 insert into sa.guest_rights values(proof,ref,at_ms+3024000000);
 return ref;
end $$;
commit;
