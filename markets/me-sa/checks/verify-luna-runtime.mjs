// Local SA HTTP, disposable PG16, synthetic reviewer and synthetic provider only.
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {withPG} from './isolated-pg.mjs'
import {createLunaRuntime,createLunaLedger,lunaReserveNanoUSD} from '../src/luna-runtime.mjs'
import {one} from '../src/data.mjs'
import {startLab} from '../src/lab.mjs'
import {decision} from '../src/consent.mjs'

const extension=await readFile(new URL('../src/luna-runtime.sql',import.meta.url),'utf8')
const max=lunaReserveNanoUSD,unit=15450
await withPG(async(stores,admin)=>{
  await admin.query(extension)
  for(const name of ['app','identity','ops']){
    await assert.rejects(createLunaLedger(stores[name]).available(),{code:'42501'})
  }
  await assert.rejects(stores.worker.query('update sa_luna.budget set enabled=true'),{code:'42501'})
  await assert.rejects(stores.worker.query('select * from sa_luna.charges'),{code:'42501'})
  const ledger=createLunaLedger(stores.worker)
  const balance=()=>one(admin,'select held_nano::int held,observed_nano::int observed from sa_luna.budget')
  assert.equal(await ledger.available(),false)
  let deny,lost=false,calls=0,exact=true,waiting,beforeReserve
  const config={QIYU_ME_SA_OPENAI_API_KEY:'sk-'+randomBytes(24).toString('hex')}
  const chat=createLunaRuntime({config,ledger:{...ledger,reserve:async(...args)=>{
    if(beforeReserve){
      const interleave=beforeReserve
      beforeReserve=null
      await interleave(...args)
    }
    return ledger.reserve(...args)
  }},
    review:async({phase,proof})=>({phase,proof,decision:phase===deny?'HOLD':'ALLOW'}),
    transport:async(url,options)=>{
      calls++
      const data=JSON.parse(options.body)
      exact=exact&&url==='https://api.openai.com/v1/responses'&&options.redirect==='error'&&
        options.headers.Authorization==='Bearer '+config.QIYU_ME_SA_OPENAI_API_KEY&&data.model==='gpt-6-luna'&&
        data.store===false&&!options.body.includes('@example.invalid')
      if(lost)throw Error('SIMULATED_OUTCOME_UNKNOWN')
      if(waiting){waiting.started.resolve();await waiting.finish.promise}
      return Response.json({id:'resp_'+randomUUID(),model:data.model,status:'completed',
        usage:{input_tokens:110,output_tokens:12,total_tokens:122,input_tokens_details:{cached_tokens:20,cache_write_tokens:10}},
        output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'I am listening.'}]}]})
    }
  })
  const lab=await startLab(stores,{chat})
  try{
    const url=lab.origin+'/me/v1'
    const boot=await (await fetch(url+'/bootstrap')).json()
    const headers={origin:lab.origin,'content-type':'application/json','x-csrf-token':boot.csrf}
    const post=async(path,data)=>{
      const res=await fetch(url+path,{method:'POST',headers:{...headers,'idempotency-key':randomUUID()},
        body:JSON.stringify(data),signal:AbortSignal.timeout(20000)})
      const cookie=res.headers.get('set-cookie')
      if(cookie)headers.Cookie=cookie.split(';')[0]
      const reply=await res.json()
      assert.ok([200,201,409].includes(res.status),path+' '+res.status)
      return reply
    }
    // A different valid local device is never authority for this account's turn.
    const peerEmail='guest2@example.invalid'
    const peerTicket=await post('/auth/email-challenges',{email:peerEmail})
    await post('/auth/email-sessions',{email:peerEmail,id:peerTicket.id,code:peerTicket.labCode})
    const peer=await one(admin,'select digest as session,display_epoch as display from sa.sessions where not revoked')
    assert.ok(peer?.session&&Number.isInteger(peer.display))
    delete headers.Cookie
    const email='guest1@example.invalid'
    const ticket=await post('/auth/email-challenges',{email})
    const login=await post('/auth/email-sessions',{email,id:ticket.id,code:ticket.labCode})
    headers['x-sa-display']=login.display
    await post('/age/checks',{assertion:'fixture-adult'})
    await post('/consents',decision('SERVICE',true,0))
    await post('/characters',{template:'leen'})
    const thread=async()=>(await post('/conversations',{mode:'NO_MEMORY'})).id
    const a=await thread(),b=await thread()
    const say=(room,id=randomUUID())=>post('/conversations/'+room+'/messages',{id,text:boot.samples[4][1],language:'en'})
    assert.equal((await say(a)).state,'BLOCKED')
    assert.equal(calls,0)
    await admin.query('update sa_luna.budget set enabled=true,limit_nano=$1',[max+2*unit])
    assert.equal(await ledger.reserve(randomUUID()),false)
    deny='INPUT'
    assert.equal((await say(a)).state,'BLOCKED')
    assert.equal(calls,0)
    console.log('PASS initial zero budget, worker-only functions, unknown attempts and input review denied before dispatch')
    deny=null
    // The other conversation remains available when an unrelated pause commits
    // after local review but before the paid reservation.
    let admission,probes
    beforeReserve=async(attempt,access)=>{
      admission=access
      probes={
        otherAccount:await ledger.reserve(attempt,peer),
        missingBinding:await ledger.reserve(attempt),
        staleDisplay:await ledger.reserve(attempt,{...access,display:access.display-1}),
        unknownAttempt:await ledger.reserve(randomUUID(),access)
      }
      await post('/conversations/pause',{id:b,paused:true})
      await post('/conversations/pause',{id:b,paused:false})
    }
    waiting={started:Promise.withResolvers(),finish:Promise.withResolvers()}
    const id=randomUUID(),first=say(a,id)
    try{
      await Promise.race([waiting.started.promise,first.then(()=>{throw Error('NO_PROVIDER_WAIT')})])
      assert.deepEqual(probes,{otherAccount:false,missingBinding:false,staleDisplay:false,unknownAttempt:false})
      assert.deepEqual(await balance(),{held:max,observed:0})
      assert.equal((await say(b)).state,'BLOCKED')
      const charge=await one(admin,'select attempt from sa_luna.charges')
      assert.equal(await createLunaLedger(stores.worker).reserve(charge.attempt),false)
      assert.equal(await createLunaLedger(stores.worker).reserve(charge.attempt,admission),false)
      assert.equal(calls,1)
    }finally{waiting.finish.resolve();waiting=null}
    assert.equal((await first).state,'COMMITTED')
    assert.equal((await say(a,id)).state,'COMMITTED')
    assert.equal(calls,1)
    assert.deepEqual(await balance(),{held:0,observed:unit})
    console.log('PASS wrong account, missing or stale display rejected, one in-flight reservation across two rooms, replay denied, one valid receipt settled')
    deny='OUTPUT'
    const withheld=await say(b)
    assert.equal(withheld.state,'BLOCKED')
    const row=await one(admin,'select reported_input::int reported,billed,reply from sa.turns where id=$1',[withheld.id])
    assert.deepEqual(row,{reported:110,billed:0,reply:null})
    assert.deepEqual(await balance(),{held:0,observed:2*unit})
    deny=null
    lost=true
    const missing=await say(a)
    assert.equal(missing.state,'UNKNOWN')
    assert.equal((await say(a,missing.id)).state,'UNKNOWN')
    assert.deepEqual(await balance(),{held:max,observed:2*unit})
    assert.equal(await createLunaLedger(stores.worker).available(),false)
    assert.equal(calls,3)
    assert.ok(exact)
    console.log('PASS output rejection keeps supplier usage without user debit, uncertain outcome blocks retries and survives reconnect. External calls 0')
    lost=false
    await admin.query('update sa_luna.budget set limit_nano=$1',[2*max+2*unit])
    const interrupted=async(name,change)=>{
      const turn=randomUUID(),count=calls,prior=await balance()
      beforeReserve=()=>change(turn)
      const result=await say(a,turn)
      assert.equal(beforeReserve,null,name+' reached the final reservation')
      assert.equal(calls,count,name+' must stop the provider request')
      assert.equal(result.state,'CANCELLED',name)
      assert.deepEqual(await balance(),prior,name+' must preserve only previous holds')
      const row=await one(admin,`select billed,body,reply,eligible,exists(
        select from sa_luna.charges h where h.attempt=t.usage_key) as charged
        from sa.turns t where t.id=$1`,[turn])
      assert.deepEqual(row,{billed:0,body:null,reply:null,eligible:null,charged:false},name)
      assert.equal((await say(a,turn)).state,'CANCELLED',name+' must not revive on replay')
      assert.equal(calls,count)
    }
    await interrupted('account pause and resume',async()=>{
      await post('/companion-access',{paused:true})
      await post('/companion-access',{paused:false})
    })
    await interrupted('turn cancelled',id=>post('/turns/cancel',{id}))
    await interrupted('thread pause and resume',async()=>{
      await post('/conversations/pause',{id:a,paused:true})
      await post('/conversations/pause',{id:a,paused:false})
    })
    await interrupted('service withdrawn',()=>post('/consents',decision('SERVICE',false,1)))
    console.log('PASS final reservation after account or room pause/resume, turn cancellation and withdrawal, no dispatch or new charge')
  }finally{await lab.close()}
})
