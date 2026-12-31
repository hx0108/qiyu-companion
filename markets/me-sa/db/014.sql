-- New, isolated SA database only. A declaration and a signed verification remain distinct.
begin;
do $$ begin
  if current_database()<>'qiyu_sa_lab' or to_regclass('sa.login_site') is null
     or not exists(select from sa.realm where market='SA' and stage='SYNTHETIC' and revision=2)
     or not exists(select from pg_trigger where tgrelid='sa.accounts'::regclass and tgname='on_activity_stop'
       and tgfoid='sa.clear_activity()'::regprocedure and tgenabled='O')
     or exists(select from sa.login_site) or exists(select from sa.members) or exists(select from sa.invites)
     or exists(select from sa.challenges) or exists(select from sa.accounts) or exists(select from sa.receipts)
     or not exists(select from sa.switches where updated=0 and not invitations and not service)
  then raise exception 'EMPTY_SA_LAB_DECLARATION_REQUIRED'; end if;
end $$;

-- The existing owner row already has forced RLS, the account lock, and receipt-based erasure.
alter table sa.accounts
  drop constraint accounts_age_check,
  drop constraint explicit_nickname,
  add column declared_at bigint,
  add column declaration_version text,
  add column declaration_locale text,
  add column declaration_purpose text,
  add constraint accounts_age_check check(age in ('PENDING','VERIFIED','DECLARED','REVIEW','MINOR')),
  add constraint age_declaration_evidence check(
    (age<>'DECLARED' and num_nonnulls(declared_at,declaration_version,declaration_locale,declaration_purpose)=0)
    or (age in ('DECLARED','MINOR','REVIEW') and
      num_nonnulls(declared_at,declaration_version,declaration_locale,declaration_purpose)=4
      and declared_at between 0 and 9007199254740991 and declaration_version='SA-18-v1'
      and declaration_locale in ('ar-SA','en') and declaration_purpose='AGE_ELIGIBILITY')
  ),
  add constraint explicit_nickname check (
    nickname_permission=(nickname is not null) and
    (nickname is null or nickname in ('نور','نسيم','غيم','Noor','Naseem','Sky')) and
    (character_label is null or character_label in ('فجر','أفق','ندى الصباح','Dawn','Horizon','Morning Dew')) and
    ((consent and age in ('VERIFIED','DECLARED') and status='OPEN') or (nickname is null and character_label is null))
  );

-- First declaration is a transition from PENDING only. A later safety hold cannot be reversed by replay.
create function sa.guard_age_declaration() returns trigger language plpgsql set search_path=pg_catalog as $$
begin
  if tg_op='INSERT' then
    if new.declared_at is not null then raise exception 'AGE_DECLARATION_LOCKED'; end if;
  elsif old.declared_at is not null then
    if row(old.declared_at,old.declaration_version,old.declaration_locale,old.declaration_purpose)
       is distinct from row(new.declared_at,new.declaration_version,new.declaration_locale,new.declaration_purpose)
       or (new.age<>old.age and new.age<>'REVIEW')
    then raise exception 'AGE_DECLARATION_LOCKED'; end if;
  elsif new.declared_at is not null and (old.age<>'PENDING' or new.age not in ('DECLARED','MINOR')) then
    raise exception 'AGE_DECLARATION_LOCKED';
  end if;
  return new;
end $$;
revoke all on function sa.guard_age_declaration() from public;
create trigger on_age_declaration before insert or update of age,declared_at,declaration_version,declaration_locale,declaration_purpose
  on sa.accounts for each row execute function sa.guard_age_declaration();

create or replace function sa.clear_activity() returns trigger language plpgsql security definer
set search_path=pg_catalog as $$
begin
  if new.paused or not new.consent or new.status<>'OPEN' or new.age not in ('VERIFIED','DECLARED') then
    delete from sa.activity_windows where owner=new.owner;
    if not new.consent or new.status<>'OPEN' or new.age not in ('VERIFIED','DECLARED') then
      new.active_ms=0;
      new.last_active=null;
    end if;
  end if;
  return new;
end $$;
revoke all on function sa.clear_activity() from public;
commit;
