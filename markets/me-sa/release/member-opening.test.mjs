import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {openingStatus} from './member-opening.mjs'

const plan={realm:'aaaaaaaa-1111-4123-a123-111111111111',releaseDigest:'d'.repeat(64),expiresAt:1999999999999,
  limitNano:149888888,proof:'b'.repeat(64),cohortDigest:'f'.repeat(64)}
function database(result){
  const calls=[]
  return {calls,async query(sql,args){
    calls.push({sql,args})
    if(sql.startsWith('select'))return {rows:[{committed:result}]}
    return {rows:[]}
  }}
}
test('first opening receipt is bound to the signed release, identity, cohort and budget under a read-only snapshot',async()=>{
  const db=database(true)
  assert.equal(await openingStatus(db,plan),'MEMBER_OPENING_COMMITTED')
  const [begin,select,end]=db.calls
  assert.match(begin.sql,/read only/)
  assert.equal(end.sql,'rollback')
  assert.deepEqual(select.args,[plan.realm,plan.releaseDigest,plan.expiresAt,plan.limitNano,plan.proof,plan.cohortDigest])
  for(const term of ['pg_authid','system_user','sa.registered_site','sa.member_release','sa.member_cohort','sa_luna.budget','sa.switches'])
    assert.ok(select.sql.includes(term),term)
  assert.ok(!select.sql.includes(plan.proof))
})
test('a partial or different release is never treated as a receipt and never causes another write',async()=>{
  for(const value of [false,null,'true']){
    const db=database(value)
    await assert.rejects(openingStatus(db,plan))
    assert.equal(db.calls.at(-1).sql,'rollback')
    assert.ok(db.calls.every(({sql})=>/^(begin|select|rollback)/.test(sql)))
  }
})
test('the admin command refuses the developer machine, unknown modes and extra inputs before fetching credentials',()=>{
  const program=fileURLToPath(new URL('member-opening.mjs',import.meta.url))
  for(const args of [[],['--apply'],['--force'],['--status','--apply'],['--check']]){
    const result=spawnSync(process.execPath,[program,...args],{encoding:'utf8',timeout:12000})
    assert.equal(result.status,2)
    assert.equal(result.stdout,'')
    assert.equal(result.stderr.trim(),'MEMBER_OPENING_REFUSED ENVIRONMENT')
  }
})
