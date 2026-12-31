-- Local SA lab only. An input review holds capacity but has not contacted a provider.
-- Do not recognise possible provider spend if a RESERVED row was never dispatched.
begin;
do $$ begin
  if current_database()<>'qiyu_sa_lab' or
      not exists(select from sa.realm where revision=2 and market='SA' and stage='SYNTHETIC') or
      to_regclass('sa.usage_journal') is null or not exists(
        select from pg_trigger where tgrelid='sa.turns'::regclass and tgname='on_turn_usage' and tgenabled='O')
  then raise exception 'SA_LAB_USAGE_REQUIRED'; end if;
end $$;
create function sa.release_unsent() returns trigger language plpgsql security invoker
set search_path=pg_catalog as $$
begin
  if new.state in ('BLOCKED','CANCELLED') then
    new.reserve=0;
  elsif new.state not in ('RESERVED','DISPATCHED') then
    raise exception 'DISPATCH_REQUIRED';
  end if;
  return new;
end $$;
revoke all on function sa.release_unsent() from public;
create trigger on_unsent_hold before update of state on sa.turns
  for each row when (old.state='RESERVED') execute function sa.release_unsent();
commit;
