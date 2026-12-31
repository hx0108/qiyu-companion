-- Synthetic lab only. Retired versions stay immutable. No imported role snapshots.
begin;
do $$ begin
  if current_database()<>'qiyu_sa_lab' or
     not exists(select from sa.realm where revision=2 and market='SA' and stage='SYNTHETIC') or
     to_regprocedure('sa.credential_floor(uuid)') is null or
     exists(select from sa.personas) or exists(select from sa.accounts where persona_version<>0)
  then raise exception 'EMPTY_SA_LAB_PERSONAS_REQUIRED'; end if;
end $$;
alter table sa.accounts add column character_id uuid unique;
alter table sa.accounts add constraint character_presence check((persona_version=0)=(character_id is null));
alter table sa.personas
  add column self_style text not null check(self_style in ('FEMININE','MASCULINE','NEUTRAL')),
  add column template_version int not null default 1 check(template_version>0),
  add column restored_from int,
  add column restore_reason text,
  add constraint restore_evidence check(
    (restored_from is null and restore_reason is null) or
    (restored_from is not null and restored_from>0 and restored_from<version-1 and
      restore_reason is not null and restore_reason in ('PREVIOUS_STYLE','UNDO_EDIT'))),
  add constraint restore_same_owner foreign key(owner,restored_from) references sa.personas(owner,version);
revoke update,delete on sa.personas from sa_app;
commit;
