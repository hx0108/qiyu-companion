import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {transaction,verifyStores} from '../src/data.mjs'
import {verifyIdentity} from './verify-auth.mjs'
import {verifyFlow} from './verify-flow.mjs'
import {verifyRights,verifyStop} from './verify-rights.mjs'
import {verifyWeb} from './verify-web.mjs'
import {verifyRaces} from './verify-races.mjs'
import {verifyRecovery} from './verify-recovery.mjs'
import {verifyPreferenceScope} from './verify-preference-scope.mjs'

export async function verify(stores,admin) {
  const {app,identity,ops}=stores
  await verifyStores(stores)
  assert.equal((await admin.query("select count(*)::int n from pg_roles where rolname in ('sa_release_review','sa_safety_review') and not rolcanlogin")).rows[0].n,2)
  assert.equal((await admin.query('select * from sa.restart_leases')).rowCount,0)
  const old={query:async sql=>{
    const {rows}=await app.query(sql)
    return {rows:rows.map(row=>({...row,revision:1}))}
  }}
  await assert.rejects(verifyStores({...stores,app:old}),/STORE_MISMATCH/)
  await assert.rejects(verifyStores({...stores,app:identity}),/STORE_MISMATCH/)
  const a=randomUUID(),b=randomUUID()
  for(const owner of [a,b]) {
    await transaction(app,owner,c=>c.query('insert into sa.accounts(owner) values($1)',[owner]))
  }
  assert.equal((await app.query('select owner from sa.accounts')).rowCount,0)
  await transaction(app,a,async c=>{
    assert.deepEqual((await c.query('select owner from sa.accounts')).rows,[{owner:a}])
    assert.equal((await c.query('update sa.accounts set epoch=100 where owner=$1',[b])).rowCount,0)
  })
  await assert.rejects(transaction(app,a,c=>c.query("insert into sa.threads(owner,mode) values($1,'MANUAL')",[b])),{code:'42501'})
  await assert.rejects(ops.query('select * from sa.turns'),{code:'42501'})
  await assert.rejects(ops.query('select owner from sa.tickets'),{code:'42501'})
  await assert.rejects(ops.query('select * from sa.guest_rights'),{code:'42501'})
  await assert.rejects(app.query('select sa.purge_expired(0)'),{code:'42501'})
  await assert.rejects(stores.worker.query('select body from sa.turns'),{code:'42501'})
  await assert.rejects(app.query('select * from sa.sessions'),{code:'42501'})
  await assert.rejects(identity.query('select * from sa.assets'),{code:'42501'})
  await assert.rejects(ops.query("update sa.realm set market='CN'"),{code:'42501'})
  assert.equal((await admin.query('select count(*)::int as n from sa.accounts')).rows[0].n,2)
  console.log('PG16 passed: store identity, wrong role, RLS read/write isolation, role separation')
  const lab=await verifyIdentity(stores)
  const flow=await verifyFlow(stores,lab)
  await verifyWeb(stores)
  await verifyRights(stores,lab,flow,admin)
  await verifyRaces(stores,lab,admin)
  await verifyPreferenceScope(stores,admin)
  await verifyRecovery(stores,lab,admin)
  await verifyStop(stores,lab,flow)
  await assert.rejects(verifyWeb(stores),/HALTED/)
  await assert.rejects(admin.query('update sa.switches set service=true,invitations=true'),/HALTED/)
  const evidence=(await admin.query(`select to_regclass('sa.erase_outbox') is not null as present`)).rows[0]
  assert.ok(evidence.present,'erasure must durably schedule independent downstream and backup checks')
  const obligations=(await admin.query(`select request_id,scope,count(distinct destination)::int as n
    from sa.erase_outbox group by request_id,scope`)).rows
  assert.deepEqual(new Set(obligations.map(r=>r.scope)),new Set(['thread','account','preference','message']))
  assert.ok(obligations.every(r=>r.n===5))
  assert.equal((await admin.query(`select * from sa.receipts r where not exists
    (select from sa.erase_outbox q where q.request_id=r.id and q.owner=r.owner and q.scope='account')`)).rowCount,0)
  console.log('Deletion scheduling passed: four scopes, five obligations each, account cleanup preserves tasks')
}
