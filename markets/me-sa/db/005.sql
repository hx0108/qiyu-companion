-- Synthetic SA decisions only. Old choices remain exportable without inventing evidence.
begin;
do $$ begin
  if current_database()<>'qiyu_sa_lab' or
      not exists(select from sa.realm where revision=2 and market='SA' and stage='SYNTHETIC') or
      not exists(select from pg_trigger where tgrelid='sa.turns'::regclass and tgname='on_unsent_hold' and tgenabled='O')
  then raise exception 'SA_LAB_REVIEW_REQUIRED'; end if;
  -- Do not carry any unverified positive permissions into the new lab.
  if exists(select from sa.accounts where consent or analytics or memory)
  then raise exception 'SA_LAB_ACTIVE_LEGACY_CHOICES'; end if;
end $$;
alter table sa.consents add column revision int, add column access_epoch int, add column notice_digest text;
alter table sa.consents add constraint consent_evidence check (
  purpose in ('SERVICE','MEMORY','ANALYTICS') and locale in ('ar-SA','en') and
  revision is not null and revision>0 and access_epoch is not null and access_epoch>0 and
  notice_digest is not null and notice_digest ~ '^[a-f0-9]{64}$'
) not valid;
create unique index consent_by_purpose on sa.consents(owner,purpose,revision desc) where revision is not null;
revoke select,update,delete on sa.consents from sa_app;
grant select(owner,purpose,allowed,version,locale,changed,revision,access_epoch) on sa.consents to sa_app;
commit;
