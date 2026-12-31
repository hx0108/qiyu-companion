// Optional in-memory PostgreSQL smoke. Pass the path to a locally available PGlite ESM module.
// Only loopback and synthetic data. Use the original SQL guards unmodified.
import {readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {pathToFileURL} from 'node:url'
import {memberStories,storyReady,storyExport} from '../src/story/store.mjs'
import {digest} from '../src/service.mjs'
import {sharedCounters} from '../src/turns.mjs'
import {serviceDay} from '../src/policy.mjs'
import {one} from '../src/data.mjs'
import {verifyMemberStories,storyMemberPools} from './story-member-contract.mjs'

const {PGlite}=await import(pathToFileURL(process.argv[2]))
const init=await PGlite.create()
await init.exec('create database qiyu_sa_lab')
const loadDataDir=await init.dumpDataDir()
await init.close()
const pg=await PGlite.create({database:'qiyu_sa_lab',loadDataDir})
const now=Date.now,owners=[randomUUID(),randomUUID()]
let stage
try{
  for(let i=1;i<=15;i++){
    stage='migration '+i
    await pg.exec(await readFile(new URL('../db/'+String(i).padStart(3,'0')+'.sql',import.meta.url),'utf8'))
  }
  stage='B1 and B2 member HTTP composition'
  await verifyMemberStories(pg)
  stage='synthetic accounts'
  for(const owner of owners){
    await pg.query(`insert into sa.accounts(owner,age,consent,persona_version,character_id)
      values($1,'VERIFIED',true,1,gen_random_uuid())`,[owner])
    await pg.query(`insert into sa.personas(owner,version,template,self_style,created) values($1,1,'nada','FEMININE',$2)`,[owner,now()])
  }
  await pg.exec('set role sa_app')
  await storyReady(pg)
  let sqlError
  const inside=async(owner,work)=>{
    await pg.exec('begin')
    try{
      await pg.query("select set_config('sa.actor',$1,true)",[owner])
      const a=await one(pg,'select * from sa.accounts where owner=sa.actor() for update')
      const result=await work(pg,a,{display_epoch:1,digest:'synthetic'})
      await pg.exec('commit')
      return result
    }catch(e){await pg.exec('rollback');sqlError=e;throw e}
  }
  stage='story dispatch under sa_app RLS'
  const channel={market:'sa',live:false,generate:async(id,req)=>req.example}
  const service=memberStories({inside,channel,now,digest})
  const api=async(path,body,status=200,session=owners[0])=>{
    sqlError=null
    const result=await service({path,body,session,key:body?.id??randomUUID(),method:body?'POST':'GET',locale:'en'})
    if(result.status!==status&&sqlError)throw sqlError
    assert.equal(result.status,status)
    return result.body
  }
  const {version,notice}=(await api('/stories')).consent
  await api('/story-consents',{version,notice,expected:0,allowed:true,locale:'en'})
  const {lineId}=await api('/story-roots',{storyKey:'star',revision:1,storyConsentRevision:1,personaVersion:1},201)
  const path='/story-lines/'+lineId
  await api(path,undefined,404,owners[1])
  const turn=await api(path+'/turns',{id:randomUUID(),expectedVersion:1,settingsRevision:1,kind:'TEXT',uiLocale:'en',text:'What do you hear?'})
  assert.equal(turn.chargedRounds,1)
  stage='export and shared counters'
  await inside(owners[0],async(c,a)=>{
    assert.ok(Number(a.first_success)>0)
    assert.equal((await storyExport(c,now(),now())).length,1)
    const counters=await one(c,sharedCounters,[serviceDay(now()),now()])
    assert.equal(counters.rounds,1)
    assert.ok(counters.tokens>0)
    assert.equal((await one(c,'select count(*)::int as total from sa.turns')).total,0)
  })
  await inside(owners[1],async c=>{
    assert.equal((await storyExport(c,now(),now())).length,0)
    assert.equal((await one(c,sharedCounters,[serviceDay(now()),now()])).rounds,0)
  })
  console.log('15 migrations, RLS, opening, dialogue, private isolation, export, shared quota passed')
  stage='interrupted generation, exclusive recovery and inactive profile retention'
  const {sweepProfile}=await import('../src/story/store.mjs')
  const {stores}=storyMemberPools(pg)
  const active=Promise.withResolvers(),resume=Promise.withResolvers()
  let calls=0
  channel.generate=async(_,req)=>{calls++;active.resolve();await resume.promise;return req.example}
  const body={id:randomUUID(),expectedVersion:2,settingsRevision:1,kind:'TEXT',uiLocale:'en',text:'How would the wind feel?'}
  const pending=api(path+'/turns',body)
  try{
    await Promise.race([active.promise,pending.then(()=>{throw Error('MISSING_HOLD')})])
    const held=async()=>inside(owners[0],async c=>(await one(c,sharedCounters,[serviceDay(now()),now()])).rounds)
    assert.equal(await held(),2)
    await sweepProfile(stores.app,owners[1],now(),true)
    await sweepProfile(stores.app,owners[0],now())
    assert.equal(await held(),2)
    await sweepProfile(stores.app,owners[0],now(),true)
    await sweepProfile(stores.app,owners[0],now(),true)
    assert.equal(await held(),1)
  }finally{resume.resolve()}
  assert.equal((await pending).state,'CANCELLED')
  assert.equal((await api(path+'/turns',body)).state,'CANCELLED')
  assert.equal(calls,1)
  stage='story consent withdrawal, export and regrant'
  const line=await api(path)
  const setName=await service({session:owners[0],path:path+'/alias',key:randomUUID(),method:'PUT',locale:'en',
    body:{source:'LIST',objectKey:'sheet',labelKey:'Raindrop',expectedVersion:line.version,
      expectedAliasRevision:line.aliasRevision,confirmed:true}})
  assert.equal(setName.status,200)
  const exported=()=>inside(owners[0],async c=>(await storyExport(c,now(),now()))[0])
  const named=await exported()
  assert.equal(named.alias,'Raindrop')
  await api('/story-consents',{version,notice,expected:1,allowed:false,locale:'en'})
  const withdrawn=await exported()
  assert.equal(withdrawn.alias,undefined)
  assert.deepEqual(withdrawn.lines,named.lines)
  await api('/story-consents',{version,notice,expected:2,allowed:true,locale:'en'})
  const regranted=await api(path)
  assert.equal(regranted.status,'paused')
  assert.equal(regranted.ui.alias,undefined)
  assert.equal((await exported()).alias,undefined)
  assert.equal(regranted.remaining,99)
  console.log('PASS alias retirement in export and no automatic resume after renewed consent')
  stage='expiry without page visit'
  const future=now()+31*86400000
  await sweepProfile(stores.app,owners[0],future)
  await inside(owners[0],async c=>{
    assert.equal((await one(c,'select payload from sa.story_profiles where owner=sa.actor()')).payload.lines.length,0)
    assert.equal((await storyExport(c,future,future)).length,0)
    assert.equal((await one(c,'select count(*)::int as n from sa.story_quota where charged')).n,1)
  })
  console.log('PASS interrupted hold, owner isolation, no replay or late commit, expiry without page visit')
}catch(e){
  console.error(stage,e.code??'',e.message)
  process.exitCode=1
}finally{await pg.close()}
