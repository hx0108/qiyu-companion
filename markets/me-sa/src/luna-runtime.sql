-- Optional, separately governed provider budget. Never installed by the login or app startup.
-- All amounts are integer nanoUSD. No allocation or spending authority is created by this script.
begin;
do $$ begin
  if current_database()<>'qiyu_sa_lab' or not exists(select from sa.realm
      where market='SA' and revision=2 and stage='SYNTHETIC') or
    not exists(select from sa.login_site where mode is null) or exists(select from sa.usage_journal) or
    exists(select from sa.invites) or exists(select from sa.members) or
    not exists(select from pg_trigger where tgrelid='sa.turns'::regclass and tgname='on_unsent_hold' and tgenabled='O')
  then raise exception 'EMPTY_SA_MODEL_REQUIRED'; end if;
end $$;
create schema sa_luna;
revoke all on schema sa_luna from public;
create table sa_luna.budget(
  singleton boolean primary key default true check(singleton),
  realm_id uuid not null,
  enabled boolean not null default false,
  limit_nano bigint not null default 0 check(limit_nano between 0 and 9007199254740991),
  held_nano bigint not null default 0 check(held_nano>=0),
  observed_nano bigint not null default 0 check(observed_nano>=0),
  check(held_nano+observed_nano<=limit_nano)
);
insert into sa_luna.budget(realm_id) select realm_id from sa.realm where market='SA';
create table sa_luna.charges(
  attempt uuid primary key references sa.usage_journal(attempt),
  started timestamptz not null default clock_timestamp(),
  rate text not null default 'LUNA_STD_SHORT_30M_V1' check(rate='LUNA_STD_SHORT_30M_V1'),
  receipt_hash text unique check(receipt_hash~'^[a-f0-9]{64}$'),
  inputs integer check(inputs between 1 and 99999),
  outputs integer check(outputs between 1 and 256),
  cached integer check(cached>=0), writes integer check(writes>=0),
  amount_nano bigint check(amount_nano between 1 and 12627875),
  check(num_nonnulls(receipt_hash,inputs,outputs,cached,writes,amount_nano) in (0,6)),
  check(cached+writes<=inputs),
  check(amount_nano=(inputs-cached-writes)*100+cached*10+writes*125+outputs*500)
);
revoke all on sa_luna.budget,sa_luna.charges from public;
create unique index turn_luna_attempt on sa.turns(usage_key);

create function sa_luna.available() returns boolean
language sql stable security definer set search_path=pg_catalog as $$
  select session_user='sa_worker' and exists(
    select from sa_luna.budget b join sa.realm r using(realm_id)
      where r.market='SA' and r.stage='SYNTHETIC' and b.enabled and
        b.held_nano+b.observed_nano+12627875<=b.limit_nano and
        exists(select from sa.switches where id and service))
$$;
-- Resolve the owner from the attempt, never from an HTTP field. The short local
-- transaction locks the budget first, then the same account/session/turn order
-- as turn_snapshot. No lock is retained while a provider request is in flight.
create function sa_luna.reserve(ref uuid,session_key text,display_version int) returns boolean
language plpgsql security definer set search_path=pg_catalog as $$
declare stamp bigint; actor_id uuid;
begin
  if session_user<>'sa_worker' or num_nonnulls(ref,session_key,display_version)<>3 then return false; end if;
  perform 1 from sa_luna.budget where singleton for update;
  if not sa_luna.available() then return false; end if;
  select t.owner into actor_id from sa.turns t where t.usage_key=ref;
  if not found then return false; end if;
  perform 1 from sa.accounts a where a.owner=actor_id and a.status='OPEN' and a.age in ('VERIFIED','DECLARED')
    and a.consent and not a.paused and a.persona_version>0 for share;
  if not found then return false; end if;
  perform 1 from sa.sessions s join sa.members m using(owner) join sa.accounts a using(owner)
    where s.owner=actor_id and s.digest=session_key and s.display_epoch=display_version
      and m.active and s.session_version=m.session_version and not s.locked and not s.revoked
      and s.service_floor=a.service_floor and s.service_floor>=a.credential_floor for share of s;
  if not found then return false; end if;
  perform 1 from sa.turns t where t.owner=actor_id and t.usage_key=ref and t.state='DISPATCHED' for share;
  if not found or sa.service_available() is not true then return false; end if;
  -- Re-read after any lock waits. A pause followed by resume still changes
  -- the account epoch, while a room pause or cancellation terminates this turn.
  stamp:=floor(extract(epoch from clock_timestamp())*1000);
  if not exists(select from sa.turns t join sa.accounts a using(owner)
    join sa.threads h on h.owner=t.owner and h.id=t.thread
    join sa.sessions s on s.owner=t.owner and s.digest=session_key
    join sa.usage_journal j on j.attempt=t.usage_key and j.ordinal=t.ordinal
    where t.owner=actor_id and t.usage_key=ref and t.epoch=a.epoch
      and not t.blocked and not t.erased and not h.paused and not h.erased
      and s.expires>stamp and s.absolute_end>stamp
      and (a.first_success is null or stamp<a.first_success+3024000000)
      and j.service_day=(to_timestamp(stamp/1000.0) at time zone 'Asia/Riyadh')::date
      and j.delivery='DISPATCHED' and j.started<=stamp and j.started>stamp-30000
      and j.receipt is null and j.reported is null)
  then return false; end if;
  insert into sa_luna.charges(attempt) values(ref) on conflict(attempt) do nothing;
  if not found then return false; end if;
  update sa_luna.budget set held_nano=held_nano+12627875 where singleton;
  return true;
end $$;

-- A held row survives process loss and blocks a second dispatch. Only an observed receipt can
-- convert it to measured usage. An observed amount is not proof of supplier invoicing.
create function sa_luna.settle(ref uuid,proof text,i int,o int,c int,w int,n bigint) returns boolean
language plpgsql security definer set search_path=pg_catalog as $$
declare previous sa_luna.charges;
begin
  if session_user<>'sa_worker' or num_nonnulls(ref,proof,i,o,c,w,n)<>7 then return false; end if;
  perform 1 from sa_luna.budget where singleton for update;
  select * into previous from sa_luna.charges where attempt=ref for update;
  if not found then return false; end if;
  if previous.receipt_hash is not null then
    return (previous.receipt_hash,previous.inputs,previous.outputs,previous.cached,previous.writes,previous.amount_nano)
      =(proof,i,o,c,w,n);
  end if;
  update sa_luna.charges set receipt_hash=proof,inputs=i,outputs=o,cached=c,writes=w,amount_nano=n where attempt=ref;
  update sa_luna.budget set held_nano=held_nano-12627875,observed_nano=observed_nano+n where singleton;
  return true;
end $$;
revoke all on function sa_luna.available(),sa_luna.reserve(uuid,text,int),sa_luna.settle(uuid,text,int,int,int,int,bigint) from public;
grant usage on schema sa_luna to sa_worker;
grant execute on function sa_luna.available(),sa_luna.reserve(uuid,text,int),sa_luna.settle(uuid,text,int,int,int,int,bigint) to sa_worker;
commit;
