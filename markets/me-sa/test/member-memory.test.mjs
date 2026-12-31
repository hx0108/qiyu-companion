import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createService} from '../src/service.mjs'
import {evidenceFor,transition} from '../src/preferences.mjs'

const time=100000,owner=randomUUID(),id=randomUUID(),message=randomUUID()
const short={dimension:'REPLY_LENGTH',value:'SHORT'}
const present={id,version:2,body:'I prefer short replies.',...short,expires:time+10}
// Service boundaries only. The HTTPS integration exercises PostgreSQL joins and row policies.
function fixture({account={},valid=true,source=present,candidates=[],now=()=>time}={}){
  const reads=[]
  const session={owner,digest:'synthetic',display_epoch:3,shared:false}
  const auth={session:async token=>token==='current'?session:null}
  const db={release(){},async query(sql,args){
    if(sql.startsWith('select * from sa.accounts'))return {rows:[{
      status:'OPEN',age:'DECLARED',consent:true,memory:true,persona_version:1,
      nickname_permission:false,nickname:null,character_label:null,...account
    }]}
    if(sql.startsWith('select sa.session_valid'))return {rows:[{ok:valid}]}
    if(sql.startsWith('select sa.service_available'))return {rows:[{service:true}]}
    if(sql.startsWith('insert into sa.threads'))return {rows:[{id,mode:args[0]}]}
    if(sql.includes('from sa.assets')&&sql.includes('t.body')){
      reads.push(args)
      return {rows:source?[source]:[]}
    }
    if(sql.includes('from sa.candidates where expires'))return {rows:candidates}
    return {rows:[]}
  }}
  return {engine:createService({stores:{app:{connect:async()=>db}},auth,now,requireManualOptIn:true}),reads}
}

test('creating a manual member chat requires current opt-in even with a stale client',async()=>{
  for(const memory of [false,true]){
    const {engine}=fixture({account:{memory}})
    const open=mode=>engine.write('current','thread',{mode},randomUUID())
    assert.equal((await open('NO_MEMORY')).mode,'NO_MEMORY')
    if(memory)assert.equal((await open('MANUAL')).mode,'MANUAL')
    else await assert.rejects(open('MANUAL'),{message:'ELIGIBILITY'})
  }
})

test('member source requires a live display and an open, adult, consenting account before reading text',async()=>{
  for(const [options,code] of [[{valid:false},'AUTH'],[{account:{status:'CLOSING'}},'AUTH'],
    [{account:{age:'MINOR'}},'ELIGIBILITY'],[{account:{age:'PENDING'}},'ELIGIBILITY'],
    [{account:{consent:false}},'ELIGIBILITY'],[{account:{memory:false}},'ELIGIBILITY']]){
    const {engine,reads}=fixture(options)
    await assert.rejects(engine.source('current',id),{message:code})
    assert.equal(reads.length,0)
  }
  const {engine,reads}=fixture()
  await assert.rejects(engine.source('old',id),{message:'AUTH'})
  await assert.rejects(engine.source('current','invalid'),{message:'NOT_FOUND'})
  assert.equal(reads.length,0)
})

test('source projects only the current asset id, version and eligible original line, with no late or unrelated text',async()=>{
  const {engine,reads}=fixture()
  assert.deepEqual(await engine.source('current',id),{id,version:2,body:present.body})
  assert.deepEqual(reads,[[id,time]])
  for(const source of [null,{...present,id:randomUUID()},{...present,body:null},{...present,version:0},
    {...present,body:'I prefer detailed replies.'},{...present,body:'An unrelated private line.'},{...present,expires:time}]){
    await assert.rejects(fixture({source}).engine.source('current',id),{message:'NOT_FOUND'})
  }
  let clock=time
  const slow=fixture({now:()=>{const at=clock;clock+=10;return at}})
  await assert.rejects(slow.engine.source('current',id),{message:'NOT_FOUND'})
})

test('server-side undo countdown stops at source expiry or 30 seconds and never exposes internal timestamps',async()=>{
  const pending={id,source:message,...short,state:'PENDING',version:1}
  const rejected={...pending,state:'REJECTED',version:2}
  const raw={...rejected,rejected:String(time-500),expires:String(time+50000)}
  const candidates=[{...pending,rejected:null,expires:time+80000},raw,
    {...raw,expires:time+300},{...raw,rejected:time+1},{...raw,rejected:time-30000},{...raw,expires:time}]
  const {engine}=fixture({candidates})
  const state=await engine.state('current')
  assert.deepEqual(state.candidates,[pending,{...rejected,undoRemainingMs:29500},{...rejected,undoRemainingMs:300}])
})

test('undo checks the stored candidate version and deadline again, then only returns it to pending',async()=>{
  let updates=0
  const candidate={id,source:message,...short,state:'REJECTED',version:2,rejected:time,expires:time+60000}
  const db={async query(sql){
    if(sql.startsWith('select * from sa.candidates'))return {rows:[candidate]}
    if(sql.startsWith('select eligible from sa.turns'))return {rows:[{eligible:short}]}
    assert.ok(sql.startsWith("update sa.candidates set state='PENDING'"))
    updates++
    return {rows:[{id,version:3}]}
  }}
  const undo=(at,version=2)=>transition(db,{memory:true},'undo',{id,version},at)
  await assert.rejects(undo(time,1),{message:'VERSION'})
  await assert.rejects(undo(time-1),{message:'EXPIRED'})
  await assert.rejects(undo(time+30000),{message:'EXPIRED'})
  assert.equal(updates,0)
  assert.deepEqual(await undo(time+29999),{id,version:3})
  assert.equal(updates,1)
})

test('member references keep missing, empty, retired and partially visible dispatches distinct',async()=>{
  const second={id:randomUUID(),version:3},current={id,version:2}
  const query=async(evidence,rows=[])=>{
    let turn=true
    return evidenceFor({query:async()=>{if(turn){turn=false;return {rows:[{evidence}]}}return {rows}}},message,time)
  }
  const state=(evidence_state,references)=>({message_id:message,evidence_state,references})
  assert.deepEqual(await query(null),state('UNKNOWN',null))
  assert.deepEqual(await query({complete:true,references:[]}),state('VERIFIED_EMPTY',[]))
  assert.deepEqual(await query({complete:true,references:[current]},[{...present,version:3}]),state('UNAVAILABLE',null))
  assert.deepEqual(await query({complete:true,references:[current,second]},[present]),
    state('RECORDED',[{...current,...short},{unavailable:true}]))
  assert.deepEqual(await query({complete:true,references:[current,current]},[present]),state('UNKNOWN',null))
  assert.deepEqual(await query({complete:true,references:[current]},[{...present,value:'not-an-enum'}]),state('UNKNOWN',null))
})
