import {decision} from '../src/consent.mjs'
import assert from 'node:assert/strict'
import {syntheticAgeSource} from '../src/age.mjs'
import {randomUUID} from 'node:crypto'
import {one} from '../src/data.mjs'
import {createService,digest} from '../src/service.mjs'
import {ledger,replay} from '../src/restore.mjs'

export async function verifyRecovery(stores,lab,admin){
  const {auth,now}=lab
  const email='restore@example.invalid'
  await auth.invite(email)
  const {token}=await lab.issue(email)
  const owner=(await auth.session(token)).owner
  const engine=createService({stores,auth,now,ageSource:syntheticAgeSource(),generate:async()=>({text:'Understood.',inputTokens:40})})
  const act=(action,b)=>engine.write(token,action,b,randomUUID())
  await act('age',{assertion:'fixture-adult'})
  for(const purpose of ['SERVICE','MEMORY'])await act('consent',decision(purpose,true,0))
  await act('character',{template:'leen'})
  const a=await act('thread',{mode:'MANUAL'}), b=await act('thread',{mode:'MANUAL'})
  const send=(thread,text)=>engine.send(token,{id:randomUUID(),thread:thread.id,text})
  const pref=await send(a,'I prefer short replies.')
  const candidate=await act('candidate',{source:pref.id,dimension:'REPLY_LENGTH',value:'SHORT'})
  const asset=await act('confirm',{id:candidate.id,version:1})
  const removed=await send(a,'Remove this message.')
  await send(b,'Remove this whole thread.')
  const client=await admin.connect()
  try{
    await client.query('begin')
    for(const name of ['turns','assets']){
      await client.query('create temporary table old_'+name+' on commit drop as select * from sa.'+name+' where owner=$1',[owner])
    }
    const count=async()=>one(client,`select (select count(*)::int from pg_temp.old_turns) as chats,
      (select count(*)::int from pg_temp.old_assets) as assets`)
    assert.deepEqual(await count(),{chats:3,assets:1})
    const prior=await ledger(client)
    const view=await engine.impact(token,asset.id)
    await act('delete',{id:asset.id,epoch:view.epoch})
    await act('erase',await engine.previewErase(token,'message',removed.id))
    await act('erase',await engine.previewErase(token,'thread',b.id))
    const next=await ledger(client)
    assert.ok(next.rows.some(r=>r.scope==='account'))
    // A synthetic old copy belonging to a closed account must also stay quarantined.
    await client.query(`insert into pg_temp.old_turns(owner,id,thread,body)
      select $1,id,thread,body from pg_temp.old_turns where id=$2`,[next.rows.find(r=>r.scope==='account').owner,removed.id])
    assert.deepEqual(await count(),{chats:4,assets:1})
    const hash=digest(next)
    await assert.rejects(replay(client,prior,digest(prior)),/LEDGER_STALE/)
    await assert.rejects(replay(client,{...next,rows:next.rows.slice(1)},hash),/LEDGER_GAP/)
    for(let i=0;i<2;i++){
      const result=await replay(client,next,hash)
      assert.deepEqual(result,{stale:0,releaseAllowed:false})
      assert.deepEqual(await count(),{chats:1,assets:0})
      assert.deepEqual(await one(client,'select id,blocked from pg_temp.old_turns'),{id:pref.id,blocked:true})
    }
    console.log('Recovery passed: quarantined snapshots, stale and missing ledger, twice replayed, no release')
  }finally{
    try{await client.query('rollback')}finally{client.release()}
  }
}
