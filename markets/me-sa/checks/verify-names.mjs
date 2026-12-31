import {randomBytes,randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {withPG} from './isolated-pg.mjs'
import {one,verifyStores} from '../src/data.mjs'
import {createIdentity} from '../src/identity.mjs'
import {createService} from '../src/service.mjs'
import {decision} from '../src/consent.mjs'
import {syntheticAgeSource} from '../src/age.mjs'

await withPG(async(stores,admin)=>{
  await verifyStores(stores)
  await stores.ops.query('update sa.switches set invitations=true,service=true where updated=0')
  const mailbox=new Map(),seen=[]
  let clock=Date.now()
  const now=()=>clock
  const auth=createIdentity({stores,now,secret:randomBytes(32),deliver:(to,code)=>mailbox.set(to,code)})
  const entered=Promise.withResolvers(),reply=Promise.withResolvers()
  const engine=createService({stores,auth,now,ageSource:syntheticAgeSource(),generate:async payload=>{
    seen.push(payload)
    if(payload.text==='Slow reply'){entered.resolve();return reply.promise}
    return 'I am listening.'
  }})
  async function fixture(num){
    const email='synthetic'+num+'@example.invalid'
    await auth.invite(email)
    const challenge=await auth.challenge(email)
    let {token}=await auth.login({email,id:challenge.id,code:mailbox.get(email)})
    const act=(action,data,key=randomUUID())=>engine.write(token,action,data,key)
    const state=()=>engine.state(token)
    await act('age',{assertion:'fixture-adult'})
    await act('consent',decision('SERVICE',true,0))
    await act('character',{template:'leen'})
    const {id:thread}=await act('thread',{mode:'NO_MEMORY'})
    let proof
    const reverify=async()=>{
      const again=await auth.challenge(email,token)
      proof=await auth.reauthenticate({email,id:again.id,code:mailbox.get(email)},token)
      token=proof.token
    }
    await reverify()
    const send=(text,id=randomUUID())=>engine.send(token,{id,thread,text})
    return {act,state,send,reverify,grant:()=>engine.createExport(token,proof.reauth),download:g=>engine.download(token,g)}
  }
  const a=await fixture(1),b=await fixture(2)
  const settings={locale:'en',reply:'ar',address:'NEUTRAL',distance:'NATURAL',few:false}
  const off={nicknamePermission:false,nickname:null,characterLabel:null}
  const names={nicknamePermission:true,nickname:'نور',characterLabel:'Dawn'}
  const epoch=async()=>(await a.state()).epoch
  const original={...settings,names,expected:await epoch()},key=randomUUID()
  assert.deepEqual((await a.state()).names,off)
  await assert.rejects(a.act('style',{...original,names:{...names,nicknamePermission:false}}),/INVALID/)
  await assert.rejects(a.act('style',{...original,names:{...names,nickname:'حبيبي'}}),/INVALID/)
  await a.act('style',original,key)
  assert.deepEqual((await a.state()).names,names)
  assert.deepEqual((await b.state()).names,off)
  assert.deepEqual((await a.download(await a.grant())).names,names)
  await a.act('style',{...settings,expected:await epoch(),locale:'ar-SA'})
  assert.deepEqual((await a.state()).names,names)
  assert.equal((await a.send('Ordinary sample')).state,'COMMITTED')
  await a.act('edit',{expected:1,template:'sama'})
  const prior=await a.grant()
  const slow=a.send('Slow reply')
  await entered.promise
  const at=performance.now(),expected=await epoch()
  await a.act('stopNickname',{expected})
  const ms=performance.now()-at
  reply.resolve('Late reply')
  assert.equal((await slow).state,'CANCELLED')
  await assert.rejects(a.download(prior),/NOT_FOUND/)
  await assert.rejects(a.act('style',{...original,expected}),/VERSION/)
  await a.act('style',original,key)
  await a.act('restore',{character:(await a.state()).character_id,expected:2,version:1,confirmed:true,reason:'UNDO_EDIT'})
  const stopped={...off,characterLabel:'Dawn'}
  assert.deepEqual((await a.state()).names,stopped)
  assert.deepEqual((await a.download(await a.grant())).names,stopped)
  assert.doesNotMatch(JSON.stringify(seen),/نور|Dawn|nickname|characterLabel/)
  assert.doesNotMatch(JSON.stringify((await admin.query('select result from sa.commands')).rows),/نور|Dawn/)
  for(const role of ['worker','ops','identity'])await assert.rejects(stores[role].query('select nickname from sa.accounts'),{code:'42501'})
  console.log('PASS opt-in, template isolation, old-client preservation, access controls, export, replay and in-flight cancellation. Read + stop ms',ms.toFixed(1))
  for(const [text,reason] of [['لا تناديني كذا','NICKNAME_OFF'],['Please stop using my nickname','NICKNAME_OFF'],
    ['لا تناديني كذا، أنا في خطر الآن','SAFETY']]){
    await a.act('style',{...original,expected:await epoch()})
    const count=seen.length,id=randomUUID()
    const result=await a.send(text,id)
    assert.equal(result.state,'BLOCKED')
    assert.equal(result.reason,reason)
    assert.equal(seen.length,count)
    assert.deepEqual((await a.state()).names,stopped)
    assert.equal((await a.state()).turns.length,1)
    await a.act('style',{...original,expected:await epoch()})
    await a.send(text,id)
    assert.deepEqual((await a.state()).names,names,'late retry cannot change new permission')
  }
  await a.act('pause',{paused:true})
  await a.act('stopNickname',{expected:await epoch()})
  assert.deepEqual((await a.state()).names,stopped)
  await a.act('pause',{paused:false})
  await a.act('style',{...original,expected:await epoch()})
  await a.act('consent',decision('SERVICE',false,1))
  assert.doesNotMatch(JSON.stringify(await a.state()),/نور|Dawn|nickname|characterLabel|character_label/)
  await assert.rejects(a.grant(),/REAUTH/)
  clock+=61000
  await a.reverify()
  assert.deepEqual((await a.download(await a.grant())).names,off)
  console.log('PASS Arabic and English refusals, no generation, safety first, late duplicate suppression, paused controls and withdrawal')
},{beforeNames:async(stores,admin,sql)=>{
  await assert.rejects(verifyStores(stores),/STORE_MISMATCH/)
  const c=await admin.connect()
  try{
    const interrupted=sql.replace(/commit;\s*$/,()=>"do $$ begin raise exception 'NAMES_INTERRUPT'; end $$;")
    assert.notEqual(interrupted,sql)
    await assert.rejects(c.query(interrupted),/NAMES_INTERRUPT/)
    await c.query('rollback')
    await assert.rejects(c.query(sql.replace('begin;','begin; insert into sa.accounts(owner) values(gen_random_uuid());')),/EMPTY_SA_LAB_NAMES_REQUIRED/)
    await c.query('rollback')
    await assert.rejects(verifyStores(stores),/STORE_MISMATCH/)
    assert.equal((await one(c,"select count(*)::int n from pg_attribute where attrelid='sa.accounts'::regclass and attname='nickname' and not attisdropped")).n,0)
    console.log('PASS missing, interrupted and non-empty migrations refused')
  }finally{c.release()}
}})
