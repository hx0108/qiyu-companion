import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import * as erasure from '../src/erasure.mjs'
import {digest} from '../src/service.mjs'

const account={owner:randomUUID(),epoch:4},id=randomUUID(),time=1700000000000
const preview={scope:'thread',id,version:'a'.repeat(64),count:1,preferences:2}
const confirmed={...preview,confirmed:true}

test('member deletion requires confirmation and exactly the same typed preview and resource path',()=>{
  assert.deepEqual(erasure.confirmedImpact('thread',id,confirmed),preview)
  const message={...confirmed,scope:'message'}
  assert.equal(erasure.confirmedImpact('message',id,message).scope,'message')
  for(const body of [preview,{...confirmed,confirmed:false},{...confirmed,confirmed:'true'}])
    assert.throws(()=>erasure.confirmedImpact('thread',id,body),{message:'CONFIRM'})
  for(const patch of [{id:randomUUID()},{scope:'message'},{count:-1},{preferences:'1'},{version:null},{version:'short'},
    {count:1.5},{preferences:Number.MAX_SAFE_INTEGER+1},{request_id:randomUUID()},{owner:account.owner}]){
    assert.throws(()=>erasure.confirmedImpact('thread',id,{...confirmed,...patch}),{message:'INVALID'})
  }
  for(const key of Object.keys(preview)){
    const body={...confirmed}
    delete body[key]
    assert.throws(()=>erasure.confirmedImpact('thread',id,body),{message:'INVALID'})
  }
})

// A deterministic interleave at the storage boundary. The PG16 suite exercises
// actual row scopes, late provider completion and the transactional outbox.
function store(){
  const committed=[],pending=[],writes=[],job=randomUUID()
  const db={async query(sql,args){
    if(sql.startsWith('select id from sa.threads'))return {rows:[{id}]}
    if(sql.startsWith('select t.id,t.expires'))return {rows:committed}
    if(sql.startsWith('select')&&sql.includes('sa.turns'))return {rows:pending}
    writes.push({sql,args})
    if(sql.includes('insert into sa.deletion_jobs'))return {rows:[{job}]}
    return {rows:[],rowCount:1}
  }}
  const load=async()=> (await erasure.snapshot(db,account,'thread',id,time,digest)).preview
  const remove=body=>erasure.erase(db,account,body,time,digest)
  return {committed,pending,writes,job,load,remove}
}

test('an in-flight addition invalidates an old thread preview without exposing or counting the pending turn',async()=>{
  const {pending,committed,load,remove,writes}=store()
  assert.equal((await load()).count,0)
  committed.push({id:randomUUID(),readable:true,asset:null,version:null},
    {id:randomUUID(),readable:false,asset:randomUUID(),version:3})
  const previous=await load()
  pending.push({id:randomUUID(),state:'DISPATCHED'})
  const fresh=await load()
  assert.notEqual(previous.version,fresh.version)
  assert.deepEqual(fresh,{scope:'thread',id,count:1,preferences:1,version:fresh.version})
  assert.ok(!JSON.stringify(fresh).includes(pending[0].id))
  await assert.rejects(remove(previous),{message:'IMPACT'})
  assert.equal(writes.length,0)
})

test('an accepted empty thread cancels pending turns and creates exactly one job without rewriting provider spend',async()=>{
  const {pending,load,remove,writes,job}=store()
  pending.push({id:randomUUID(),state:'RESERVED'})
  const impact=await load()
  assert.equal(impact.count,0)
  assert.deepEqual(await remove(impact),{job})
  const cancel=writes.find(({sql})=>sql.includes("state='CANCELLED'"))
  assert.ok(cancel)
  assert.deepEqual(cancel.args,[id])
  assert.match(cancel.sql,/thread=\$1/)
  assert.match(cancel.sql,/owner=sa\.actor\(\)/)
  assert.equal(writes.filter(({sql})=>sql.includes('insert into sa.deletion_jobs')).length,1)
  assert.ok(!writes.some(({sql})=>/sa_luna|usage_journal|reported_input/.test(sql)))
})
