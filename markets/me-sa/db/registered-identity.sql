-- Executed inside provisionRegisteredIdentity's transaction after migration 013.
-- Only the isolated disposable fixture is allowed to bootstrap until C5 is approved.
lock table sa.switches,sa.login_site,sa.invites,sa.members,sa.sessions,sa.challenges,sa.mail_attempts in access exclusive mode;
do $$ begin
  if current_database()<>'qiyu_sa_lab' or to_regclass('sa.registered_site') is not null
    or not exists(select from sa.login_site join sa.realm using(realm_id)
      where market='SA' and stage='SYNTHETIC' and revision=2 and mode is null)
    or not exists(select from sa.switches where updated=0 and not invitations and not service)
    or exists(select from sa.invites) or exists(select from sa.members) or exists(select from sa.sessions)
    or exists(select from sa.challenges) or exists(select from sa.mail_attempts)
    or exists(select from sa.accounts) or exists(select from sa.receipts)
  then raise exception 'EMPTY_REGISTRATION_SITE_REQUIRED'; end if;
end $$;

-- The existing fixture binding is never replaced. Prevent fixed guest provisioning in this realm.
revoke execute on function sa.activate_login(text,text,text[]) from sa_ops;
revoke insert,update on sa.invites from sa_identity;
grant update(claimed) on sa.invites to sa_identity;

create table sa.registered_site(
  singleton boolean primary key default true check(singleton),
  realm_id uuid not null, proof text not null check(proof ~ '^[a-f0-9]{64}$'),
  initialized boolean not null default false
);
revoke all on sa.registered_site from public;

-- The runtime can attach but neither read nor change the commitment or reseed invitations.
create function sa.activate_registered(site_proof text) returns text
language plpgsql security definer set search_path=pg_catalog as $$
declare site sa.registered_site;
begin
  if current_database()<>'qiyu_sa_lab' or session_user<>'sa_ops'
  then raise exception 'REGISTRATION_BINDING'; end if;
  select s.* into site from sa.registered_site s join sa.realm r using(realm_id)
    where r.market='SA' and r.stage='SYNTHETIC' and r.revision=2 for update of s;
  if not found or site.proof is distinct from site_proof then raise exception 'REGISTRATION_BINDING'; end if;
  if site.initialized then return 'ATTACHED'; end if;
  update sa.switches set invitations=true,service=true where id and updated=0 and not invitations and not service;
  if not found then raise exception 'HALTED'; end if;
  update sa.registered_site set initialized=true where singleton;
  return 'INITIALIZED';
end $$;
revoke all on function sa.activate_registered(text) from public;
grant execute on function sa.activate_registered(text) to sa_ops;
