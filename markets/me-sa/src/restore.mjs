// Synthetic recovery probe only. The source data is held in temporary quarantine tables.
// Do not grant the app access to this client. Only an isolated lab admin can run this drill.
import {one} from './data.mjs'
import {requireThat as check} from './identity.mjs'
import {digest} from './service.mjs'

export async function ledger(c){
  const {market,stage,realm_id}=await one(c,'select market,stage,realm_id from sa.realm')
  check(market==='SA'&&stage==='SYNTHETIC','STORE_MISMATCH')
  const {rows}=await c.query(`select owner,scope,target from sa.deletion_jobs
    union all select owner,'account',owner from sa.receipts order by owner,scope,target`)
  return {realm:realm_id,rows}
}

export async function replay(c,input,expectedHash){
  check(digest(input)===expectedHash,'LEDGER_GAP')
  check(digest(await ledger(c))===expectedHash,'LEDGER_STALE')
  const tasks=JSON.stringify(input.rows)
  await c.query(`create temporary table if not exists deny_restore
    (owner uuid,scope text,target uuid,primary key(owner,scope,target)) on commit drop`)
  await c.query(`insert into pg_temp.deny_restore select * from jsonb_to_recordset($1)
    as m(owner uuid,scope text,target uuid) on conflict do nothing`,[tasks])
  await c.query(`delete from pg_temp.old_turns t using pg_temp.deny_restore d
    where t.owner=d.owner and (d.scope='account' or d.scope='message' and d.target=t.id
      or d.scope='thread' and d.target=t.thread)`)
  await c.query(`delete from pg_temp.old_assets a where
    not exists(select from pg_temp.old_turns t where t.id=a.source and t.owner=a.owner)
    or exists(select from pg_temp.deny_restore d where d.owner=a.owner and d.scope='preference' and d.target=a.id)`)
  // A restore cannot safely prove which old continuations depend on removed content.
  await c.query(`update pg_temp.old_turns set blocked=true,eligible=null,evidence=null
    where owner in(select owner from pg_temp.deny_restore)`)
  const remaining=await one(c,`select
    (select count(*)::int from pg_temp.old_turns t where not exists
      (select from sa.turns l where t.id=l.id and l.owner=t.owner and l.body=t.body and not l.erased)) as messages,
    (select count(*)::int from pg_temp.old_assets a where not exists
      (select from sa.assets l where a.id=l.id and l.owner=a.owner and l.value=a.value and l.state='ACTIVE')) as assets`)
  check(!remaining.messages&&!remaining.assets,'STALE_RECORDS')
  return {stale:0,releaseAllowed:false}
}
