-- Optional extension of 013, only for a fresh disposable synthetic login site.
begin;
lock table sa.login_site,sa.mail_attempts in access exclusive mode;
do $$ begin
  if current_database()<>'qiyu_sa_lab' or not exists(
    select from sa.login_site join sa.realm using(realm_id)
    where market='SA' and stage='SYNTHETIC' and revision=2 and mode is null)
    or exists(select from sa.invites) or exists(select from sa.members)
    or exists(select from sa.challenges) or exists(select from sa.mail_attempts)
  then raise exception 'EMPTY_SA_FEEDBACK_REQUIRED'; end if;
end $$;
-- The existing one-day purge removes all three fields with the attempt.
alter table sa.mail_attempts
  add column delivery_tag text unique check(delivery_tag ~ '^[a-f0-9]{64}$'),
  add column delivery_message text unique check(delivery_message ~ '^[a-f0-9]{64}$'),
  add column delivery_state text check(delivery_state in ('DELIVERED','BOUNCED','FAILED','SUPPRESSED','COMPLAINED')),
  add constraint delivery_bound check((delivery_message is null or delivery_tag is not null)
    and (delivery_state is null or delivery_message is not null));
grant update(delivery_tag,delivery_message,delivery_state) on sa.mail_attempts to sa_identity;
commit;
