-- Local, disposable, invitation-only mail exercise. Never apply to a public or staging cluster.
begin;
do $$ begin
  if current_database()<>'qiyu_sa_lab' or
    not exists(select from sa.realm where revision=2 and market='SA' and stage='SYNTHETIC') or
    not exists(select from pg_constraint where conrelid='sa.personas'::regclass and conname='restore_same_owner') or
    exists(select from sa.challenges) or exists(select from sa.members) or exists(select from sa.invites)
  then raise exception 'EMPTY_SA_LAB_MAIL_REQUIRED'; end if;
end $$;
alter table sa.challenges add column invite_batch text, add column can_verify boolean not null default false;
create table sa.mail_attempts(
  id uuid primary key,
  request_key text unique not null check(request_key ~ '^[a-f0-9]{64}$'),
  payload_key text not null check(payload_key ~ '^[a-f0-9]{64}$'),
  source_key text not null check(source_key ~ '^[a-f0-9]{64}$'),
  recipient_key text not null check(recipient_key ~ '^[a-f0-9]{64}$'),
  created bigint not null check(created>0),
  outcome text not null default 'SUPPRESSED' check(outcome in
    ('SUPPRESSED','PENDING','ACCEPTED','REJECTED','BOUNCED','UNKNOWN'))
);
create index mail_by_time on sa.mail_attempts(created);
create index mail_by_source on sa.mail_attempts(source_key,created);
create index mail_by_address on sa.mail_attempts(recipient_key,created);
revoke all on sa.mail_attempts from public;
grant select,insert,update(outcome) on sa.mail_attempts to sa_identity;
create function sa.purge_mail_attempts(at_ms bigint) returns void
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if not exists(select from sa.realm where market='SA' and stage='SYNTHETIC') then raise exception 'LAB_ONLY'; end if;
  update sa.mail_attempts set outcome='UNKNOWN' where outcome='PENDING' and created<=at_ms-10000;
  delete from sa.mail_attempts where created<=at_ms-86400000;
end $$;
revoke all on function sa.purge_mail_attempts(bigint) from public;
grant execute on function sa.purge_mail_attempts(bigint) to sa_identity,sa_worker;
commit;
