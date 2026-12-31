// Offline SQL contract. Row semantics are exercised independently in the PG16 Linux run.
import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {sealMemberCohort} from './member-cohort.mjs'

const original={realm:randomUUID(),cohortDigest:'d'.repeat(64),count:5}
function client({sealed=false,valid=true,complete=true}={}){
  const calls=[]
  return {calls,query:async(sql,args=[])=>{
    calls.push({sql,args})
    if(sql.includes(' as cohort_target'))return {rows:[{cohort_target:true,sealed}]}
    if(sql.includes('insert into sa.member_cohort'))return {rowCount:complete?1:0}
    if(sql.includes(' as cohort_valid'))return {rows:[{cohort_valid:valid}]}
    return {rows:[]}
  }}
}

test('only the five-person commitment is accepted, without a second connection or transaction',async()=>{
  for(const patch of [{realm:'foreign'},{cohortDigest:'invalid'},{count:4},{count:6},{emails:[]}]){
    const db=client()
    await assert.rejects(sealMemberCohort(db,{...original,...patch}))
    assert.equal(db.calls.length,0)
  }
  const db=client()
  await sealMemberCohort(db,original)
  assert.equal(db.calls.filter(c=>c.sql.includes('insert into sa.member_cohort')).length,1)
  assert.ok(!db.calls.some(c=>/^(?:begin|commit|rollback)\b/i.test(c.sql)))
  const sql=db.calls.map(c=>c.sql).join('\n')
  const columns=sql.match(/create table sa\.member_cohort\(([\s\S]+?)\);/)[1]
  assert.doesNotMatch(columns,/owner|email|recipient|proof|batch|expires|member_id|uuid|time/i)
  assert.match(columns,/original_count/)
  assert.match(columns,/remaining_digest/)
  assert.match(sql,/revoke all on sa\.member_cohort from public/)
  assert.match(sql,/revoke all on function/)
  assert.doesNotMatch(sql,/grant |create temp |alter role |returning email_key/i)
  assert.match(sql,/before insert or update or delete on sa.invites/)
  assert.match(sql,/before truncate on sa.invites/)
  assert.match(sql,/session_user='sa_worker'/)
  assert.match(sql,/stage='ACCEPTED'/)
  assert.match(sql,/stage='LOCAL_ERASED'/)
  assert.match(sql,/after delete on sa\.members\s+deferrable initially deferred/)
  assert.match(sql,/after delete on sa\.invites\s+deferrable initially deferred/)
})

test('a preexisting seal is checked, never rewritten or repaired even when rows are missing',async()=>{
  for(const valid of [true,false]){
    const db=client({sealed:true,valid})
    const result=sealMemberCohort(db,original)
    if(valid)await result
    else await assert.rejects(result)
    assert.ok(!db.calls.some(c=>/create table|insert into|update sa\.|delete from/.test(c.sql)))
    const verify=db.calls.find(c=>c.sql.includes(' as cohort_valid'))
    assert.ok(verify.args.includes(original.cohortDigest))
    assert.match(verify.sql,/remaining_count/)
    assert.match(verify.sql,/remaining_digest/)
  }
  await assert.rejects(sealMemberCohort(client({complete:false}),original))
})
