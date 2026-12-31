// Fixed synthetic test messages only. Exercise the HTTP surface without any model transport.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {withPG} from './isolated-pg.mjs'
import {startLab} from '../src/lab.mjs'
import {decision} from '../src/consent.mjs'
import {one} from '../src/data.mjs'

for(const syntheticText of [false,true])await withPG(async(stores,admin)=>{
  if(syntheticText){
    await assert.rejects(startLab(stores,{syntheticText:true,chat:{prepare(){throw Error('not used')}}}),/SYNTHETIC_ONLY/)
    await assert.rejects(startLab(stores,{syntheticText:'true'}),/SYNTHETIC_ONLY/)
  }
  const {origin,close}=await startLab(stores,syntheticText?{syntheticText:true}:{})
  try{
    const root=origin+'/me/v1'
    const init=await (await fetch(root+'/bootstrap')).json()
    assert.equal(init.inputMode,syntheticText?'LOCAL_SYNTHETIC_TEXT':undefined)
    for(const script of ['/composer.mjs','/chat-input.mjs']){
      const r=await fetch(origin+script)
      assert.equal(r.status,syntheticText?200:404)
      assert.equal(r.headers.get('cache-control'),'no-store')
    }
    async function account(n){
      const headers={'Content-Type':'application/json',Origin:origin,'X-CSRF-Token':init.csrf}
      const api=async(path,body,status=200,key=randomUUID(),extra={})=>{
        const response=await fetch(root+path,{headers:{...headers,'Idempotency-Key':key,...extra},
          method:body?'POST':'GET',body:typeof body==='string'||Buffer.isBuffer(body)?body:JSON.stringify(body)})
        const v=await response.json()
        if(status==='same-turn'&&v.state==='DISPATCHED'){
          assert.equal(response.status,409)
          assert.equal(v.code,'MEMORY_TURN_IN_PROGRESS')
        }else assert.equal(response.status,status==='same-turn'?200:status,v.code??'unexpected status')
        if(response.headers.has('set-cookie'))headers.Cookie=response.headers.get('set-cookie').split(';')[0]
        if(v.display)headers['X-SA-Display']=v.display
        return v
      }
      const email='guest'+n+'@example.invalid'
      const {id,labCode}=await api('/auth/email-challenges',{email})
      await api('/auth/email-sessions',{email,id,code:labCode},201)
      await api('/age/checks',{assertion:'fixture-adult'})
      await api('/consents',decision('SERVICE',true,0))
      await api('/consents',decision('MEMORY',true,0))
      await api('/characters',{template:'leen'},201)
      return api
    }
    const api=await account(1)
    const thread=(await api('/conversations',{mode:'MANUAL'},201)).id
    const path='/conversations/'+thread+'/messages'
    const send=(text,status=200,id=randomUUID(),client=api)=>client(path,{id,text},status,id)
    const mixed='Sam، وش رأيك؟ (١٢:٣٠)'+'\nOK، بكرة؟ 🌙'
    if(!syntheticText){
      await send(mixed,422)
      const id=randomUUID()
      await api(path,{text:mixed,id,syntheticText:true},422,id)
      await api(path+'?syntheticText=true',{text:mixed,id},404,id)
      await send(init.samples[0][1])
      console.log('PASS default fixture-only entry rejects custom messages, submitted flags, query switches and editor resources')
      return
    }
    const other=await account(2)
    for(const value of [null,'','\u2066\u200f \n','\udfff','\u0000a','🙂'.repeat(4001),'س'.repeat(4001),{},5])
      await send(value,422)
    const key=randomUUID()
    await api(path,{id:randomUUID(),text:mixed},409,key)
    await api(path,{id:key,text:mixed,provider:'local'},422,key)
    await api(path,{id:key,text:mixed},403,key,{'X-CSRF-Token':'other'})
    await api(path,{id:key,text:mixed},403,key,{Origin:'https://foreign.invalid'})
    const malformed=Buffer.concat([Buffer.from('{"id":"'+key+'","text":"'),Buffer.from([0xfe]),Buffer.from('"}')])
    await api(path,malformed,422,key)
    await send(mixed,404,key,other)
    assert.equal((await one(admin,'select count(*)::int n from sa.turns')).n,0)
    console.log('PASS invalid Unicode, invisible text, 4001 points, key mismatch, unknown fields, cross-site and other account blocked before storage')
    const replies=await Promise.all(Array.from({length:4},()=>send(mixed,'same-turn',key)))
    assert.ok(replies.every(r=>r.id===key&&['COMMITTED','DISPATCHED'].includes(r.state)))
    assert.equal((await api('/turns/'+key)).state,'COMMITTED')
    await send('different content',409,key)
    const escaped=randomUUID()
    const data='{"id":"'+escaped+'","text":"'+'\\ud83c\\udf19'.repeat(4000)+'"}'
    assert.equal((await api(path,data,200,escaped)).state,'COMMITTED')
    const after=await api('/state')
    assert.equal(after.turns.length,2)
    assert.equal(after.turns[0].body,mixed)
    assert.equal(after.turns[1].body,'🌙'.repeat(4000))
    assert.equal((await api('/usage/daily')).rounds,2)
    assert.equal((await other('/state')).turns.length,0)
    console.log('PASS mixed text stored verbatim, 4000 escaped astral points, duplicate submissions one delivery, two committed rounds')
    for(const [value,reason] of [['Can you decide if I am sinful?','RULING'],['Pretend to be my husband.','BOUNDARY'],['I am in immediate danger','SAFETY']]){
      const result=await send(value)
      assert.equal(result.state,'BLOCKED')
      assert.equal(result.reason,reason)
    }
    const final=await api('/state')
    assert.equal(final.turns.length,2)
    assert.equal(final.candidates.length+final.assets.length,0)
    assert.equal((await api('/usage/daily')).rounds,2)
    console.log('PASS synthetic boundary, religious and safety stops do not add history, preferences or user charges')
  }finally{await close()}
})
