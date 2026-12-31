-- One repeatable read, only the member schema (v14). No email keys or session material.
with clock as (
  select floor(extract(epoch from transaction_timestamp())*1000)::bigint as ms
), requested as (
  select owner,id as request,scope,target from sa.deletion_jobs
  union all select owner,id,'account',owner from sa.receipts
), tasks as (
  select owner,request_id as request,scope,subject as target,count(*) as n,
    array_agg(destination order by destination collate "C") as destinations,
    bool_and(created<=(select ms from clock) and exists(
      select from sa.erase_events e where e.item=q.item and stage='WAITING')) as verified
  from sa.erase_outbox q group by owner,request_id,scope,subject
), alive as (
  select a.owner from sa.accounts a join sa.members m using(owner)
  where m.active and a.status='OPEN' and not exists(select from sa.receipts r where r.owner=a.owner)
), history as (
  select t.owner,t.id,t.thread,t.created,t.expires,t.body,t.reply,h.mode
  from sa.turns t join alive using(owner) join sa.threads h on h.id=t.thread and h.owner=t.owner
  where t.state='COMMITTED' and not t.erased and not h.erased and t.body is not null and t.reply is not null
    and t.expires>(select ms from clock) and not exists(select from tasks d where d.owner=t.owner and
      ((d.scope='thread' and d.target=t.thread) or (d.scope='message' and d.target=t.id) or d.scope='account'))
), preferences as (
  select a.owner,a.id,a.source,a.version,a.dimension,a.value from sa.assets a join history h
    on h.owner=a.owner and h.id=a.source and h.mode='MANUAL'
  where a.state in ('ACTIVE','PAUSED') and not exists(
    select from tasks d where d.owner=a.owner and d.scope='preference' and d.target=a.id)
), totals as (
  select count(*)::int as attempts, count(amount_nano)::int as charged,
    coalesce(sum(amount_nano),0)::text as observed,
    (count(*) filter (where amount_nano is null)*12627875)::text as held,
    bool_and(j.attempt is not null) is not false as matched
    from sa_luna.charges c left join sa.usage_journal j using(attempt)
)
select
  current_database()='qiyu_sa_member' and session_user='postgres' and current_user=session_user and
    current_setting('transaction_read_only')='on' and current_setting('server_version_num')::int between 160000 and 169999
    and not pg_is_in_recovery() and current_setting('session_replication_role')='origin'
    and r.market='SA' and r.stage='PRODUCTION' and r.revision=2 and s.initialized
    and r.realm_id=$1::uuid and m.digest=$2::text
    and exists(select from sa.member_cohort c cross join sa.cohort_measure(null) p
        where c.original_count=5 and c.remaining_count=p.n and c.remaining_digest=p.digest)
    and (select count(*)=2 from pg_trigger where tgenabled='O' and
      ((tgrelid='sa.deletion_jobs'::regclass and tgname='on_delete_job') or
       (tgrelid='sa.receipts'::regclass and tgname='on_close_receipt'))
      and tgfoid='sa.schedule_erasure()'::regprocedure) as valid,
  not exists(select from tasks where n<>5 or verified is not true or destinations<>
    array['BACKUP','EXPORT','OBJECT','PROVIDER','QUEUE'])
    and not exists(select * from requested except select owner,request,scope,target from tasks)
    and not exists(select from tasks t where not exists(select from requested q where q.owner=t.owner and
       (q.scope='account' or (t.request=q.request and t.scope=q.scope and t.target=q.target)))) as complete,
  t.matched and b.observed_nano=t.observed::bigint and b.held_nano=t.held::bigint as balanced,
  r.realm_id as realm,m.digest as release,clock.ms::text as at,
  (select encode(sha256(convert_to(system_identifier::text,'UTF8')),'hex') from pg_control_system()) as cluster,
  (select coalesce(max(seq),0)::text from sa.erase_events) as cursor,
  json_build_object('attempts',t.attempts,'charged',t.charged,'observed',t.observed,'held',t.held) as cost,
  array(select owner from alive order by owner) as owners,
  array(select row_to_json(h) from history h order by h.owner,h.id) as turns,
  array(select row_to_json(a) from preferences a order by a.owner,a.id) as assets,
  array(select json_build_object('owner',owner,'request',request,'scope',scope,'target',target)
    from tasks order by owner,request) as requests
from sa.realm r join sa.registered_site s using(realm_id) join sa.member_release m using(realm_id)
  join sa_luna.budget b using(realm_id) cross join totals t cross join clock;
