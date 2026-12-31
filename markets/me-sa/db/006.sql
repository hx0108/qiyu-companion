-- Local SA only. Bind verification to the withdrawal visible at challenge issuance.
begin;
do $$ begin
  if current_database()<>'qiyu_sa_lab' or
      not exists(select from sa.realm where revision=2 and market='SA' and stage='SYNTHETIC') or
      to_regclass('sa.consent_by_purpose') is null
  then raise exception 'SA_LAB_CONSENT_REQUIRED'; end if;
  if exists(select from sa.consents where purpose='SERVICE' and not allowed)
  then raise exception 'SA_LAB_LEGACY_WITHDRAWAL'; end if;
end $$;
alter table sa.accounts add column service_floor int not null default 0 check(service_floor>=0);
alter table sa.accounts add column credential_floor int not null default 0 check(credential_floor between 0 and service_floor);
alter table sa.challenges add column service_floor int not null default 0 check(service_floor>=0);
alter table sa.sessions add column service_floor int not null default 0 check(service_floor>=0);
alter table sa.consents add column reason text check(reason is null or
  (reason='SERVICE_WITHDRAWAL' and purpose='MEMORY' and not allowed));
grant select(reason) on sa.consents to sa_app;
create function sa.verification_floor(email_digest text) returns int
language sql stable security definer set search_path=pg_catalog as $$
 select coalesce((select a.service_floor from sa.accounts a join sa.members m using(owner)
   where m.email_key=email_digest and m.active),0)
$$;
revoke all on function sa.verification_floor(text) from public;
grant execute on function sa.verification_floor(text) to sa_identity;
-- Only explicit re-entry retires old device credentials. A later withdrawal
-- must not make those credentials usable for rights or device management again.
create function sa.credential_floor(member_id uuid) returns int
language sql stable security definer set search_path=pg_catalog as $$
 select coalesce((select a.credential_floor from sa.accounts a where a.owner=member_id),0)
$$;
revoke all on function sa.credential_floor(uuid) from public;
grant execute on function sa.credential_floor(uuid) to sa_identity;
-- While withdrawn, the user can still exercise data rights. On re-entry, a credential
-- predating the withdrawal cannot read the newly authorised chat or submit a turn.
create or replace function sa.session_valid(key text, expected int) returns boolean
language sql security definer set search_path=pg_catalog as $$
 select exists(select 1 from sa.sessions s join sa.accounts a using(owner)
   where s.digest=key and s.owner=sa.actor() and not s.locked and not s.revoked
   and s.service_floor>=a.credential_floor and (not a.consent or s.service_floor=a.service_floor)
   and s.display_epoch=expected and s.expires>floor(extract(epoch from clock_timestamp())*1000)
   for share of s)
$$;
commit;
