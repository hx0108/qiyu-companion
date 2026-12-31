-- Apply after the additive member-story upgrade. Never recreate the lifetime budget.
begin;
set local lock_timeout='4s';
create table sa_luna.story_testing(
 singleton boolean primary key default true check(singleton), tester uuid unique,
 calls int not null default 0 check(calls between 0 and 6)
);
insert into sa_luna.story_testing default values;
-- Protected association only until the delivery decision. No user content in charges.
create table sa_luna.story_pending(
 owner uuid not null,id uuid not null,attempt uuid unique not null references sa_luna.charges,
 primary key(owner,id)
);
revoke all on sa_luna.story_testing,sa_luna.story_pending from public,sa_app,sa_worker;
create function sa_luna.reserve_story(ref uuid,session_key text,display_version integer,expected_epoch integer,grant_revision integer)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare actor_id uuid; stamp bigint; token_hold integer; command_id uuid; test boolean; today date;
begin
 if session_user<>'sa_worker' or current_database()<>'qiyu_sa_member'
   or num_nonnulls(ref,session_key,display_version,expected_epoch,grant_revision)<>5 then return false; end if;
 perform 1 from sa_luna.budget where singleton for update;
 if not sa_luna.available() or not sa.member_ready() or not sa.service_available()
   or exists(select from sa_luna.charges where attempt=ref) then return false; end if;
 select owner into actor_id from sa.sessions where digest=session_key;
 if not found then return false; end if;
 perform 1 from sa.accounts a where a.owner=actor_id and a.status='OPEN' and a.age in ('VERIFIED','DECLARED')
   and a.consent and not a.paused and a.persona_version>0 and a.epoch=expected_epoch for share;
 if not found then return false; end if;
 perform 1 from sa.sessions s join sa.members m using(owner) join sa.accounts a using(owner)
   where s.owner=actor_id and s.digest=session_key and s.display_epoch=display_version
     and m.active and s.session_version=m.session_version and not s.locked and not s.revoked
     and s.service_floor=a.service_floor and s.service_floor>=a.credential_floor for share of s,m;
 if not found then return false; end if;
 stamp:=floor(extract(epoch from clock_timestamp())*1000);
 today:=(to_timestamp(stamp/1000.0) at time zone 'Asia/Riyadh')::date;
 select q.input,q.id into token_hold,command_id from sa.story_profiles p
   join sa.story_quota q using(owner) join sa.accounts a using(owner) join sa.sessions s using(owner)
   cross join lateral jsonb_array_elements(p.payload->'lines') r
   where p.owner=actor_id and s.digest=session_key and s.expires>stamp and s.absolute_end>stamp
   and (a.first_success is null or stamp<a.first_success+3024000000)
   and p.payload->'consent' @> '{"allowed":true,"live":true,"version":"SA-STORY-PUBLIC-1"}'
   and p.payload#>>'{consent,revision}'=grant_revision::text and (p.payload->>'minor') is distinct from 'true'
   and r->>'status'='active' and r->>'personaVersion'=a.persona_version::text and (r->>'expires')::bigint>stamp
   and r#>>'{pending,dispatchKey}'=ref::text and r#>>'{pending,id}'=q.id::text
   and r#>>'{pending,until}'=q.deadline::text and q.deadline>stamp and q.deadline<=stamp+31000
   and not q.charged and q.service_day=today::text and q.input>0 for share of p,q nowait;
 if not found then return false; end if;
 select coalesce(tester=actor_id,false) into test from sa_luna.story_testing where singleton for update;
 if test then
   update sa_luna.story_testing set calls=calls+1 where singleton and calls<6;
   if not found then return false; end if;
 end if;
 insert into sa.usage_journal(attempt,ordinal,service_day,started,reserved,delivery,user_input)
   values(ref,nextval(pg_get_serial_sequence('sa.turns','ordinal')),today,stamp,token_hold,'DISPATCHED',0);
 insert into sa_luna.charges(attempt) values(ref);
 insert into sa_luna.story_pending values(actor_id,command_id,ref);
 update sa_luna.budget set held_nano=held_nano+12627875 where singleton;
 return true;
end $$;
create function sa_luna.close_story() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare ref uuid;
begin
 if old.charged or (tg_op='UPDATE' and not new.charged) then return null; end if;
 delete from sa_luna.story_pending where owner=old.owner and id=old.id returning attempt into ref;
 if found then
   if tg_op='UPDATE' then
     update sa.usage_journal set delivery='COMMITTED',user_input=new.input where attempt=ref and delivery='DISPATCHED';
   else
     update sa.usage_journal set delivery='CANCELLED' where attempt=ref and delivery='DISPATCHED';
   end if;
 end if;
 return null;
end $$;
create trigger story_delivery after update of charged or delete on sa.story_quota
 for each row execute function sa_luna.close_story();
revoke all on function sa_luna.reserve_story(uuid,text,int,int,int),sa_luna.close_story() from public;
grant execute on function sa_luna.reserve_story(uuid,text,int,int,int) to sa_worker;
commit;
