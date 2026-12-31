-- Additive, lab only. Separate user quota from provider reconciliation.
begin;
do $$ begin
  if current_database()<>'qiyu_sa_lab' or to_regclass('sa.erase_outbox') is null or
      not exists(select from sa.realm where revision=2 and market='SA' and stage='SYNTHETIC') then
    raise exception 'SA_LAB_REVISION_REQUIRED';
  end if;
end $$;
alter table sa.turns add column reported_input bigint check(reported_input>=0);
alter table sa.turns add column usage_key uuid not null default gen_random_uuid();
create index turns_pending_time on sa.turns(created) where state in ('RESERVED','DISPATCHED','UNKNOWN');

-- The local hold lasts five minutes from admission. A late sweep must not prolong it.
-- Until then report the persisted state. Only a dispatch timeout or the recovery
-- worker may record uncertainty after a device has been locked.
create function sa.quota_state(stage text,start_ms bigint,at_ms bigint) returns text
  language sql immutable strict set search_path=pg_catalog as $$
  select case when stage in ('RESERVED','DISPATCHED','UNKNOWN') and start_ms<=at_ms-300000 then 'CANCELLED'
    else stage end
$$;
create function sa.release_holds(at_ms bigint) returns void
  language sql security definer set search_path=pg_catalog as $$
  update sa.turns set state='CANCELLED' where created<=at_ms-300000 and state in ('RESERVED','DISPATCHED','UNKNOWN')
$$;

-- A dispatched request may incur provider usage even if the reply was never delivered.
-- No user, conversation, message text, external price or credential is copied here.
create table sa.usage_journal (
  attempt uuid primary key default gen_random_uuid(), ordinal bigint unique not null,
  service_day date not null, started bigint not null, reserved int not null check(reserved>0),
  delivery text not null check(delivery in ('DISPATCHED','COMMITTED','UNKNOWN','CANCELLED','BLOCKED')),
  user_input int not null check(user_input>=0 and user_input<=reserved),
  reported bigint check(reported>=0), reconciled bigint check(reconciled>=0), receipt uuid unique,
  check((reconciled is null)=(receipt is null)), check(user_input=0 or delivery='COMMITTED')
);
create index usage_unresolved on sa.usage_journal(started) where receipt is null;
insert into sa.usage_journal(attempt,ordinal,service_day,started,reserved,delivery,user_input)
  select usage_key,ordinal,service_day,created,reserve,state,case when state='COMMITTED' then billed else 0 end
    from sa.turns where state<>'RESERVED' and reserve>0;
create function sa.track_usage() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
  if new.reserve>0 and new.state<>'RESERVED' then
    insert into sa.usage_journal as j(attempt,ordinal,service_day,started,reserved,delivery,user_input,reported)
      values(new.usage_key,new.ordinal,new.service_day,new.created,new.reserve,new.state,
        case when new.state='COMMITTED' then new.billed else 0 end,new.reported_input)
      on conflict(ordinal) do update set delivery=excluded.delivery,user_input=excluded.user_input,
        reported=coalesce(j.reported,excluded.reported);
  end if;
  return new;
end $$;
create trigger on_turn_usage after insert or update of state,reported_input on sa.turns
  for each row execute function sa.track_usage();

-- No automatic dispatch: an unresolved charge is a lookup task, never a new model request.
create function sa.usage_review(at_ms bigint)
returns table(attempt uuid,service_day date,reserved int,reported bigint)
language sql stable security definer set search_path=pg_catalog as $$
  select j.attempt,j.service_day,j.reserved,j.reported from sa.usage_journal j
    where j.receipt is null and j.started<=at_ms-300000 and
      (j.delivery<>'COMMITTED' or j.reported is null or j.reported<>j.user_input)
    order by j.started,j.ordinal
$$;
create function sa.match_usage(ref uuid,proof uuid,amount bigint) returns text
language plpgsql security definer set search_path=pg_catalog as $$
declare
  j sa.usage_journal%rowtype;
begin
  if ref is null or proof is null or amount is null or amount<0 then raise exception 'INVALID_USAGE'; end if;
  select * into j from sa.usage_journal where attempt=ref for update;
  if not found or j.delivery='DISPATCHED' then raise exception 'USAGE_NOT_READY'; end if;
  if j.receipt is not null and (proof<>j.receipt or j.reconciled<>amount) then raise exception 'RECEIPT_CONFLICT'; end if;
  if j.receipt is null then
    update sa.usage_journal set receipt=proof,reconciled=amount where attempt=ref;
  end if;
  if amount>j.reserved or (j.reported is not null and amount<>j.reported) or
     (j.delivery='COMMITTED' and amount<>j.user_input) then return 'VARIANCE'; end if;
  return 'LAB_MATCHED';
end $$;
create function sa.usage_alerts(at_ms bigint)
returns table(uncertain int,review int,variance int,potential bigint)
language sql stable security definer set search_path=pg_catalog as $$
  with items as (
    select j.*,receipt is null and (delivery<>'COMMITTED' or reported is null or reported<>user_input) as pending
    from sa.usage_journal j
  )
  select count(*) filter(where pending)::int,
    count(*) filter(where pending and started<=at_ms-300000)::int,
    count(*) filter(where reported>reserved or reconciled>reserved or reported<>reconciled or
      (delivery='COMMITTED' and (reconciled<>user_input or reported<>user_input)))::int,
    coalesce(sum(greatest(reserved,reported)) filter(where pending),0)::bigint
    from items
$$;
revoke all on function sa.quota_state(text,bigint,bigint),sa.release_holds(bigint),sa.track_usage(),
  sa.usage_review(bigint),sa.match_usage(uuid,uuid,bigint),sa.usage_alerts(bigint) from public;
grant execute on function sa.quota_state(text,bigint,bigint) to sa_app;
grant execute on function sa.release_holds(bigint),sa.usage_review(bigint),sa.match_usage(uuid,uuid,bigint) to sa_worker;
grant execute on function sa.usage_alerts(bigint) to sa_ops;
commit;
