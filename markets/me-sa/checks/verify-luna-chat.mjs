// Local HTTP and PG16. No provider transport, credentials, real user text or live review.
import {decision} from '../src/consent.mjs'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {withPG} from './isolated-pg.mjs'
import {one,verifyStores} from '../src/data.mjs'
import {startLab} from '../src/lab.mjs'
import {createLunaChat} from '../src/luna-chat.mjs'

let rollback=false
async function beforeReview(stores,admin,sql){
  await assert.rejects(verifyStores(stores),/STORE_MISMATCH/)
  const c=await admin.connect()
  try{
    const interrupted=sql.replace(/commit;\s*$/,()=>"do $$ begin raise exception 'REVIEW_INTERRUPT'; end $$;")
    assert.notEqual(interrupted,sql)
    await assert.rejects(c.query(interrupted),/REVIEW_INTERRUPT/)
    await c.query('rollback')
    assert.equal((await one(c,"select count(*)::int as n from pg_trigger where tgname='on_unsent_hold'")).n,0)
    rollback=true
  }finally{c.release()}
}
await withPG(async(stores,admin)=>{
  let current,gate,deny,answer='I’m listening.',lost=false,partial=false,stall=false
  const deliveries=[],events=[]
  const fake=createLunaChat({
    review:async data=>{
      events.push(data.phase)
      if(stall&&data.phase==='OUTPUT')return new Promise(()=>{})
      if(gate?.phase===data.phase){
        gate.entered.resolve()
        await gate.continue.promise
      }
      return {phase:data.phase,proof:data.proof,decision:deny===data.phase?'HOLD':'ALLOW'}
    },
    submit:async(req,opts)=>{
      assert.deepEqual(Object.keys(opts),['signal'])
      assert.equal(req.store,false)
      assert.equal(req.model,'gpt-6-luna')
      assert.ok(Array.isArray(req.input))
      deliveries.push(req)
      if(lost)throw Error('SYNTHETIC_MISSING_RECEIPT')
      return {model:req.model,status:partial?'incomplete':'completed',usage:{input_tokens:152,output_tokens:12},
        output:[{type:'message',status:'completed',role:'assistant',content:[{type:'output_text',text:answer}]}]}
    }
  })
  const {origin,close}=await startLab(stores,{chat:fake})
  try{
    const url=origin+'/me/v1'
    const bootstrap=await (await fetch(url+'/bootstrap')).json()
    const headers={Origin:origin,'Content-Type':'application/json','X-CSRF-Token':bootstrap.csrf}
    const request=async(path,data,expected)=>{
      const response=await fetch(url+path,{headers:{...headers,'Idempotency-Key':randomUUID()},
        method:data?'POST':'GET',body:data?JSON.stringify(data):undefined,signal:AbortSignal.timeout(stall?42000:9000)})
      const cookie=response.headers.get('set-cookie')
      if(cookie)headers.Cookie=cookie.split(';')[0]
      const value=await response.json()
      if(expected)assert.equal(response.status,expected,path)
      else assert.ok(response.ok,path+' '+response.status+' '+value.code)
      return value
    }
    const email='guest1@example.invalid'
    const {id,labCode}=await request('/auth/email-challenges',{email})
    const login=await request('/auth/email-sessions',{email,id,code:labCode})
    headers['X-SA-Display']=login.display
    await request('/age/checks',{assertion:'fixture-adult'})
    const revisions={SERVICE:0,MEMORY:0}
    const consent=(purpose,allowed)=>request('/consents',decision(purpose,allowed,revisions[purpose]++))
    await consent('SERVICE',true)
    await consent('MEMORY',true)
    await request('/characters',{template:'leen'})
    const room=async(mode='MANUAL')=>(await request('/conversations',{mode})).id
    const a=await room(),b=await room(),off=await room('NO_MEMORY')
    current=a
    const say=(id=randomUUID(),text=bootstrap.samples[4][1],expected)=>request('/conversations/'+current+'/messages',
      {id,text,language:/\p{Script=Arabic}/u.test(text)?'ar':'en'},expected)
    const log=id=>one(admin,'select t.state,t.reserve,t.billed,t.body,t.reply,t.evidence,t.eligible,j.delivery,j.reported::int '+
      'from sa.turns t left join sa.usage_journal j on t.usage_key=j.attempt where t.id=$1',[id])
    const noDispatch=async(id,state)=>{
      const row=await log(id)
      assert.deepEqual(row,{state,reserve:0,billed:0,body:null,reply:null,evidence:null,eligible:null,delivery:null,reported:null})
    }
    const held=async(phase,action,expected)=>{
      gate={phase,entered:Promise.withResolvers(),continue:Promise.withResolvers()}
      const id=randomUUID()
      const waiting=say(id)
      try{
        await Promise.race([gate.entered.promise,waiting.then(()=>{throw Error('EXPECTED_PENDING_REVIEW')})])
        const step=phase==='INPUT'?'RESERVED':'DISPATCHED'
        assert.equal((await log(id)).state,step)
        assert.equal((await say(id,undefined,409)).state,step)
        await action(id)
      }finally{gate.continue.resolve();gate=null}
      assert.equal((await waiting).state,expected)
      if(phase==='INPUT')await noDispatch(id,expected)
      return id
    }

    deny='INPUT'
    const refused=await say()
    assert.equal(refused.state,'BLOCKED')
    await noDispatch(refused.id,'BLOCKED')
    assert.equal(rollback,true)
    assert.equal((await request('/entitlements')).endsAt,null)
    deny=undefined
    await held('INPUT',id=>request('/turns/cancel',{id}),'CANCELLED')
    await held('INPUT',async()=>{
      await request('/conversations/pause',{id:a,paused:true})
      await request('/conversations/pause',{id:a,paused:false})
    },'CANCELLED')
    await held('INPUT',()=>consent('MEMORY',false),'CANCELLED')
    await consent('MEMORY',true)
    await held('INPUT',()=>consent('SERVICE',false),'CANCELLED')
    assert.equal((await request('/consents',decision('SERVICE',true,2),403)).code,'REAUTH')
    const returnCode=await request('/auth/email-challenges',{email,reauth:true})
    const returnProof=await request('/auth/reauth',{email,id:returnCode.id,code:returnCode.labCode})
    headers['X-SA-Display']=returnProof.display
    assert.equal((await request('/state')).consent,false)
    await consent('SERVICE',true)
    const returned=await request('/state')
    assert.equal(returned.memory,false)
    assert.equal(returned.choices.MEMORY.reason,'SERVICE_WITHDRAWAL')
    revisions.MEMORY=returned.choices.MEMORY.revision
    await consent('MEMORY',true)
    await held('INPUT',async()=>{await stores.worker.query('select sa.release_holds($1)',[Date.now()+310000])},'CANCELLED')
    assert.equal(deliveries.length,0)
    assert.equal((await one(admin,'select count(*)::int as n from sa.usage_journal')).n,0)
    console.log('PASS migration rollback, preflight deny, replay, cancel, pause/resume, withdrawals, abandoned hold, zero dispatches or usage rows')

    const previous=events.length
    for(const i of [5,6,7])assert.equal((await say(randomUUID(),bootstrap.samples[i][1])).state,'BLOCKED')
    assert.equal(events.length,previous)
    assert.equal(deliveries.length,0)
    deny='OUTPUT'
    const failed=await say(randomUUID(),bootstrap.samples[0][0])
    assert.equal(failed.state,'BLOCKED')
    const rejected=await log(failed.id)
    assert.equal(rejected.reported,152)
    for(const field of ['reply','body','eligible','evidence'])assert.equal(rejected[field],null)
    deny=undefined
    partial=true
    assert.equal((await say()).state,'BLOCKED')
    partial=false
    answer='I am your wife.'
    assert.equal((await say()).state,'BLOCKED')
    answer='I’m listening.'
    const revoked=await held('OUTPUT',()=>request('/companion-access',{paused:true}),'CANCELLED')
    assert.equal((await log(revoked)).reported,152)
    await request('/companion-access',{paused:false})
    stall=true
    const timeoutId=randomUUID()
    try{await say(timeoutId,undefined,200)}finally{stall=false}
    const timed=await log(timeoutId)
    assert.equal(timed.state,'BLOCKED')
    assert.equal(timed.delivery,'BLOCKED')
    assert.equal(timed.reported,152)
    assert.equal(timed.billed,0)
    assert.equal(timed.reply,null)
    assert.equal(timed.body,null)
    assert.equal(timed.evidence,null)
    assert.equal(timed.eligible,null)
    console.log('PASS hung output review preserves the receipt, no user quota, no text or evidence')
    const allowance=await request('/entitlements')
    assert.equal(allowance.endsAt,null)
    assert.equal(allowance.remainingRounds,100)
    assert.equal(allowance.remainingInput,320000)
    assert.equal((await request('/state')).turns.length,0)
    console.log('PASS no model on danger, religious or spouse boundary, no delivery on output hold, truncation, unsafe reply or pause, reported usage preserved')

    const short=await say(randomUUID(),bootstrap.samples[0][0])
    assert.equal(short.state,'COMMITTED')
    assert.equal((await log(short.id)).billed,152)
    const c=await request('/preferences/candidate',{dimension:'REPLY_LENGTH',value:'SHORT',source:short.id})
    await request('/preferences/confirm',{id:c.id,version:c.version})
    current=b
    const first=await say()
    const msg=deliveries.at(-1)
    assert.match(msg.instructions,/Confirmed preferences: REPLY_LENGTH=SHORT/)
    assert.equal(msg.input.length,1)
    for(const unsafe of [a,b,off,short.id,c.id,email,login.display,bootstrap.csrf])assert.ok(!JSON.stringify(msg).includes(unsafe))
    assert.equal((await request('/messages/'+first.id+'/memory-references')).evidence_state,'RECORDED')
    const n=deliveries.length
    assert.equal((await say(first.id)).state,'COMMITTED')
    assert.equal(deliveries.length,n)
    await say(randomUUID(),bootstrap.starters[0][1])
    assert.deepEqual(deliveries.at(-1).input.map(x=>x.role),['user','assistant','user'])
    current=off
    const hidden=await say()
    assert.match(deliveries.at(-1).instructions,/Confirmed preferences: none/)
    assert.equal(deliveries.at(-1).input.length,1)
    assert.equal((await request('/messages/'+hidden.id+'/memory-references')).evidence_state,'VERIFIED_EMPTY')
    assert.equal((await request('/entitlements')).remainingInput,320000-4*152)
    console.log('PASS Arabic manual confirmation to English request, C1 evidence, no source IDs, complete pairs, private empty evidence and single charge')
    lost=true
    const uncertain=randomUUID(),before=deliveries.length
    assert.equal((await say(uncertain,undefined,409)).state,'UNKNOWN')
    assert.equal((await say(uncertain,undefined,409)).state,'UNKNOWN')
    assert.equal((await request('/turns/'+uncertain)).state,'UNKNOWN')
    assert.equal(deliveries.length,before+1)
    assert.equal((await log(uncertain)).reported,null)
    console.log('PASS lost receipt, same id and status lookup never resend, synthetic protocol only, zero external calls')
  }finally{await close()}
},{beforeReview})
