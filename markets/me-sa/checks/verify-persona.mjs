import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {withPG} from './isolated-pg.mjs'
import {startLab} from '../src/lab.mjs'
import {decision} from '../src/consent.mjs'
import {verifyStores,one} from '../src/data.mjs'

await withPG(async(stores,admin)=>{
  const {origin,close}=await startLab(stores)
  try{
    const base=origin+'/me/v1'
    const {csrf}=await (await fetch(base+'/bootstrap')).json()
    async function member(n){
      const headers={Origin:origin,'X-CSRF-Token':csrf,'Content-Type':'application/json'}
      const api=async(path,body,status=200,key=randomUUID())=>{
        const r=await fetch(base+path,{method:body?'POST':'GET',headers:{...headers,'Idempotency-Key':key},body:JSON.stringify(body)})
        const response=await r.json()
        assert.equal(r.status,status,response.code??'unexpected status')
        if(r.headers.has('set-cookie'))headers.Cookie=r.headers.get('set-cookie').split(';')[0]
        if(response.display)headers['X-SA-Display']=response.display
        return response
      }
      const email='guest'+n+'@example.invalid'
      const {id,labCode}=await api('/auth/email-challenges',{email})
      await api('/auth/email-sessions',{email,id,code:labCode},201)
      await api('/age/checks',{assertion:'fixture-adult'})
      await api('/consents',decision('SERVICE',true,0))
      await api('/characters',{template:'leen',selfStyle:'INFER'},422)
      await api('/characters',{template:'leen',selfStyle:'MASCULINE'},201)
      await api('/characters/edit',{template:'nada',selfStyle:'NEUTRAL',expected:1})
      return api
    }
    const a=await member(1),b=await member(2)
    const state=()=>a('/state')
    const current=await state(),other=await b('/state')
    assert.ok(current.character_id&&current.character_id!==other.character_id)
    assert.deepEqual(current.personas.map(x=>[x.version,x.selfStyle,x.restorable]),[[2,'NEUTRAL',false],[1,'MASCULINE',true]])
    const address={locale:'en',reply:'ar',address:'FEMININE',distance:'FORMAL',few:true,scenery:false}
    await a('/preferences',{...address,expected:current.epoch})
    const path=(character=current.character_id,version=1)=>'/characters/'+character+'/persona-versions/'+version+'/restore'
    const choice={expected:2,confirmed:true,reason:'PREVIOUS_STYLE'}
    await a('/preferences/restore',{expected:2,version:1},422)
    await a(path(),{expected:2},422)
    for(const invalid of [{confirmed:false},{confirmed:'true'},{reason:null},{reason:'free text'},{selfStyle:'NEUTRAL'},
      {version:2},{template:'sama'},{memory:true},{character:other.character_id},{snapshot:{}}]){
      await a(path(),{...choice,...invalid},422)
    }
    await a(path(),{reason:choice.reason,confirmed:true},409)
    await a(path(other.character_id),choice,404)
    await a(path(undefined,2),choice,409)
    await a(path(undefined,3),choice,409)
    await a(path(),{...choice,expected:1},409)
    assert.equal((await state()).persona_version,2)
    console.log('PASS missing proof, wrong account, current or future version, stale state and fabricated snapshots all rejected')
    const id=randomUUID()
    const receipts=await Promise.all([a(path(),choice,200,id),a(path(),choice,200,id)])
    assert.deepEqual(receipts,[0,1].map(()=>({version:3,template:'leen',selfStyle:'MASCULINE'})))
    await a(path(),{...choice,reason:'UNDO_EDIT'},409,id)
    await a(path(),choice,409)
    const after=await state()
    const {locale,...rest}=address
    assert.equal(after.locale,locale)
    assert.deepEqual(after.style,rest)
    assert.equal(after.character_id,current.character_id)
    assert.equal(after.personas.length,3)
    assert.equal(after.memory,false)
    assert.deepEqual(after.choices,current.choices)
    assert.equal((await b('/state')).persona_version,2)
    assert.deepEqual(await one(admin,'select restored_from,restore_reason from sa.personas where version=3'),
      {restored_from:1,restore_reason:choice.reason})
    await assert.rejects(stores.app.query('delete from sa.personas where false'),{code:'42501'})
    await assert.rejects(stores.ops.query('select restore_reason from sa.personas'),{code:'42501'})
    console.log('PASS one new version, same identity, server-only self form, current user settings and permissions preserved')
    const {id:thread}=await a('/conversations',{mode:'MANUAL'},201)
    const {starters}=await (await fetch(base+'/bootstrap')).json()
    const result=await a('/conversations/'+thread+'/messages',{text:starters[0][0],id:randomUUID()})
    assert.equal(result.state,'COMMITTED')
    assert.match((await state()).turns[0].reply,/أنا جاهز أسمعك/)
    await a('/characters/edit',{template:'sama',expected:3})
    assert.equal((await state()).personas[0].selfStyle,'MASCULINE')
    await a('/preferences/restore',{...choice,character:current.character_id,version:2,expected:4,reason:'UNDO_EDIT'})
    assert.equal((await state()).personas[0].selfStyle,'NEUTRAL')
    console.log('PASS Arabic reply uses restored first person, omission preserves form and strict legacy adapter uses the same controls')
    await admin.query('update sa.personas set template_version=99 where version=1')
    assert.equal((await state()).personas.at(-1).restorable,false)
    await a(path(),{...choice,expected:5},409)
    await a('/consents',decision('SERVICE',false,1))
    assert.equal((await state()).character_id,undefined)
    await a(path(undefined,2),{...choice,expected:5},403)
    console.log('PASS unapproved template revision and withdrawn consent prevent restoration')
  }finally{await close()}
},{beforePersona:async(stores,admin,sql)=>{
  await assert.rejects(verifyStores(stores),/STORE_MISMATCH/)
  const c=await admin.connect()
  try{
    const interrupted=sql.replace(/commit;\s*$/,()=>"do $$ begin raise exception 'PERSONA_INTERRUPT'; end $$;")
    assert.notEqual(interrupted,sql)
    await assert.rejects(c.query(interrupted),/PERSONA_INTERRUPT/)
    await c.query('rollback')
    await assert.rejects(verifyStores(stores),/STORE_MISMATCH/)
    const prior=sql.replace('begin;',`begin;
      with account as (insert into sa.accounts(owner,persona_version) values(gen_random_uuid(),1) returning owner)
        insert into sa.personas(owner,version,template,created) select owner,1,'sama',1 from account;`)
    await assert.rejects(c.query(prior),/EMPTY_SA_LAB_PERSONAS_REQUIRED/)
    await c.query('rollback')
    assert.equal((await one(c,"select count(*)::int n from information_schema.columns where table_schema='sa' and column_name in ('character_id','self_style')")).n,0)
  }finally{c.release()}
}})
