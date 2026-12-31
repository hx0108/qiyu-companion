// Driver fakes only; no local server, database or environment input.
import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {installMemberSchema,memberSchemaPlan} from '../src/member-schema.mjs'

const files=[...Array.from({length:14},(_,i)=>'db/'+String(i+1).padStart(3,'0')+'.sql'),
  'db/resend-feedback.sql','src/luna-runtime.sql','db/registered-identity.sql','src/member-schema.sql']
const read=file=>readFile(new URL('../'+file,import.meta.url),'utf8')
const realm=randomUUID()
function fixture({empty=true,breakAt,installed=true,rollbackFails=false}={}){
  const log=[],released=[]
  const client={
    async query(text){
      log.push(text)
      if(breakAt&&text.includes(breakAt)||rollbackFails&&text==='rollback')throw Error('omitted local diagnostic')
      if(text.includes('as empty_cluster'))return {rows:[{empty_cluster:empty}]}
      if(text.includes('as member_installed'))return {rows:[{member_installed:installed,realm}]}
      return {rows:[]}
    },
    release(discard){released.push(Boolean(discard))}
  }
  return {log,released,admin:{connect:async()=>client}}
}
test('the pinned 014 install plus three isolated extensions forms one transaction with no external input',async()=>{
  const {log,admin,released}=fixture()
  assert.deepEqual(await installMemberSchema(admin),{realm})
  assert.deepEqual(released,[false])
  assert.equal(log[0],'begin')
  assert.equal(log.at(-1),'commit')
  const sql=log.join('\n')
  assert.doesNotMatch(sql,/^(?:begin|commit|rollback);|\bqiyu_sa_lab\b|SYNTHETIC|LAB-01|insert into sa\.(login_site|registered_site|invites|member_release)\b/im)
  assert.equal((sql.match(/^create role sa_\w+ nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;/gm)??[]).length,6)
  assert.match(sql,/qiyu_sa_member/)
  assert.match(sql,/stage='PRODUCTION'/)
  assert.match(sql,/pg_database/)
  assert.match(sql,/pg_roles/)
  assert.match(sql,/pg_namespace/)
  assert.match(sql,/pg_class/)
  assert.match(sql,/pg_proc/)
  assert.match(sql,/server_version_num/)
})
test('a modified source or nested transaction is rejected, while CRLF and LF are equivalent',async()=>{
  const parts=await Promise.all(files.map(read))
  const plan=memberSchemaPlan(parts)
  assert.equal(plan.length,files.length)
  assert.deepEqual(memberSchemaPlan(parts.map(part=>part.replace(/\r?\n/g,'\r\n'))),plan)
  for(let i=0;i<parts.length;i++){
    const changed=parts.slice()
    changed[i]+='\ncommit;\nbegin;\n'
    assert.throws(()=>memberSchemaPlan(changed),/MEMBER_SCHEMA_SOURCE/)
  }
  assert.throws(()=>memberSchemaPlan(parts.slice().reverse()),/MEMBER_SCHEMA_SOURCE/)
  assert.throws(()=>memberSchemaPlan(parts.slice(1)),/MEMBER_SCHEMA_SOURCE/)
})
test('an existing cluster is rejected before DDL and no connection, proof, site or budget override is accepted',async()=>{
  const {log,admin,released}=fixture({empty:false})
  await assert.rejects(installMemberSchema(admin,{stage:'production'}),/MEMBER_SCHEMA_CONFIG/)
  await assert.rejects(installMemberSchema(null),/MEMBER_SCHEMA_CONFIG/)
  assert.equal(log.length,0)
  await assert.rejects(installMemberSchema(admin),/MEMBER_SCHEMA_TARGET/)
  assert.equal(log.at(-1),'rollback')
  assert.ok(!log.some(x=>x.includes('create role')))
  assert.deepEqual(released,[false])
})
test('mid-install errors and incomplete final checks roll back without retry or raw diagnostic leakage',async()=>{
  for(const options of [{breakAt:'create table sa.challenges'},{breakAt:'create table sa.registered_site'},
    {installed:false},{breakAt:'create table sa.usage_journal',rollbackFails:true}]){
    const {log,admin,released}=fixture(options)
    await assert.rejects(installMemberSchema(admin),/^Error: MEMBER_SCHEMA_[A-Z0-9_]+$/)
    assert.equal(log.at(-1),'rollback')
    assert.equal(log.filter(step=>step==='begin').length,1)
    assert.equal(log.includes('commit'),false)
    assert.deepEqual(released,[!!options.rollbackFails])
  }
})
test('member authorization is attached read-only, with no app bootstrap, sample activation or restart grant',async()=>{
  const sql=memberSchemaPlan(await Promise.all(files.map(read))).join('\n')
  assert.doesNotMatch(sql,/grant execute on function sa\.activate_login|return 'INITIALIZED'|update sa\.switches set (?:service|invitations)=true/i)
  assert.match(sql,/return 'ATTACHED'/i)
  assert.match(sql,/sa\.member_release_valid\(expected_digest text\)/)
  assert.match(sql,/sa\.member_authorized\(expected_digest text\)/)
  assert.match(sql,/expires_at>clock_timestamp\(\)/)
  assert.match(sql,/session_user='postgres'/)
  assert.match(sql,/xmin=pg_current_xact_id\(\)::xid/)
  assert.match(sql,/create trigger on_member_challenge/i)
  assert.match(sql,/create trigger on_member_claim/i)
  assert.match(sql,/create trigger on_member_signup/i)
  assert.match(sql,/sa\.member_ready\(\)/)
})
