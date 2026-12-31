-- Synthetic fixtures only. Personal names are independent of the persona history and model style.
begin;
do $$ begin
  if current_database()<>'qiyu_sa_lab' or
     not exists(select from sa.realm where revision=2 and market='SA' and stage='SYNTHETIC') or
     to_regclass('sa.mail_attempts') is null or exists(select from sa.accounts) or exists(select from sa.members)
  then raise exception 'EMPTY_SA_LAB_NAMES_REQUIRED'; end if;
end $$;
alter table sa.accounts
  add column nickname_permission boolean not null default false,
  add column nickname text,
  add column character_label text,
  add constraint explicit_nickname check (
    nickname_permission=(nickname is not null) and
    (nickname is null or nickname in ('نور','نسيم','غيم','Noor','Naseem','Sky')) and
    (character_label is null or character_label in ('فجر','أفق','ندى الصباح','Dawn','Horizon','Morning Dew')) and
    ((consent and age='VERIFIED' and status='OPEN') or (nickname is null and character_label is null))
  );
commit;
