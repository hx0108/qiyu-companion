-- Fresh local realm only. No user index, signing key or session may migrate between sites.
begin;
do $$ begin
  if current_database()<>'qiyu_sa_lab' or to_regclass('sa.rights_limits') is null
     or not exists(select from sa.realm where market='SA' and stage='SYNTHETIC' and revision=2)
     or exists(select from sa.members) or exists(select from sa.invites) or exists(select from sa.challenges)
     or exists(select from sa.accounts) or exists(select from sa.receipts)
     or not exists(select from sa.switches where updated=0 and not invitations and not service)
  then raise exception 'EMPTY_SA_LAB_LOGIN_REQUIRED'; end if;
end $$;
alter table sa.members add column session_version int not null default 0 check(session_version>=0);
alter table sa.challenges add column session_version int not null default 0 check(session_version>=0);
alter table sa.sessions
  add column session_version int not null default 0 check(session_version>=0),
  add column generation int not null default 0 check(generation>=0),
  add column logout_key text check(logout_key is null or (revoked and logout_key~'^[0-9a-f]{64}$'));
create unique index logout_once on sa.sessions(owner,logout_key) where logout_key is not null;
create unique index family_generation on sa.sessions(family,generation);

-- Only the provisioning harness can write the initial commitment. There is no key material here.
create table sa.login_site(
  singleton boolean primary key default true check(singleton),
  realm_id uuid not null, proof text not null check(proof~'^[0-9a-f]{64}$'),
  cohort_proof text not null check(cohort_proof~'^[0-9a-f]{64}$'),
  mode text check(mode in ('MAIL','SAMPLES','PROTOCOL','TEXT')),
  initialized bigint, check((mode is null)=(initialized is null))
);
revoke all on sa.login_site from public;
create function sa.activate_login(site_proof text,requested text,cohort text[]) returns text
language plpgsql security definer set search_path=pg_catalog as $$
declare site sa.login_site; flags sa.switches; stamp bigint;
begin
  if current_database()<>'qiyu_sa_lab' or session_user<>'sa_ops' or
     requested is null or requested not in ('SAMPLES','MAIL','TEXT','PROTOCOL') or
     cardinality(cohort) is distinct from 5 or (select count(distinct e) from unnest(cohort) e where e~'^[0-9a-f]{64}$')<>5
  then raise exception 'LOGIN_BINDING'; end if;
  select * into strict flags from sa.switches where id for update;
  select l.* into site from sa.login_site l join sa.realm r using(realm_id)
    where r.market='SA' and r.stage='SYNTHETIC' and r.revision=2 for update of l;
  if not found or site.proof is distinct from site_proof
     or site.cohort_proof is distinct from encode(sha256(convert_to(array_to_string(cohort,'|'),'UTF8')),'hex')
     or (site.mode is not null and site.mode<>requested)
  then raise exception 'LOGIN_BINDING'; end if;
  -- Only the isolated inbox service may reattach in rights-only mode. It cannot reopen either switch.
  if flags.updated<>0 and (site.mode is null or requested<>'MAIL') then raise exception 'HALTED'; end if;
  if site.mode is not null then return 'ATTACHED'; end if;
  stamp:=floor(extract(epoch from clock_timestamp())*1000);
  if exists(select from sa.invites where email_key=any(cohort))
     or exists(select from sa.members where email_key=any(cohort))
  then raise exception 'COHORT_COLLISION'; end if;
  update sa.switches set invitations=true,service=true where id and updated=0;
  if not found then raise exception 'HALTED'; end if;
  insert into sa.invites(email_key,batch,expires)
    select e,'LAB-01',stamp+604800000 from unnest(cohort) e;
  update sa.login_site set mode=requested,initialized=stamp where singleton;
  return 'INITIALIZED';
end $$;
revoke all on function sa.activate_login(text,text,text[]) from public;
grant execute on function sa.activate_login(text,text,text[]) to sa_ops;

-- A business write must also see the current generation of the account, even after an earlier read.
create or replace function sa.session_valid(key text,expected int) returns boolean
language sql security definer set search_path=pg_catalog as $$
 select exists(select 1 from sa.sessions s join sa.accounts a using(owner) join sa.members m using(owner)
   where s.digest=key and s.owner=sa.actor() and m.active and m.session_version=s.session_version
   and not s.locked and not s.revoked and s.service_floor>=a.credential_floor
   and (not a.consent or s.service_floor=a.service_floor)
   and s.display_epoch=expected and s.expires>floor(extract(epoch from clock_timestamp())*1000)
   for share of s)
$$;
commit;
