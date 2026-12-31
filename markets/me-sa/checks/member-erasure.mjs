// All ordinary traffic is direct TLS to a new QA volume on loopback. Only one
// lost response is injected, after the real application accepts a synthetic DELETE.
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {chromium} from 'playwright-core'
import {saApplicationHost as host} from '../src/site-host.mjs'
import {one} from '../src/data.mjs'
import {memberHarness,enrollMember} from './member-harness.mjs'
import {testCertificate} from './member-cert.mjs'
import {withMemberVolume} from './member-storage.mjs'

const {key,cert,pin}=await testCertificate()
const origin='https://'+host,root=origin+'/me/v1'
const settings={key,cert,port:0,feedbackSecret:'whsec_'+randomBytes(32).toString('base64'),
  modelKey:'sk-'+randomBytes(32).toString('hex'),resendKey:'re_'+randomBytes(32).toString('hex')}
const sent=[],cold=[],preferences=[],generations=[],previewMs=[],acceptMs=[]
const {launch,request}=memberHarness({settings,sent,cold,preferences,generations})
const recall='What are my preferences?'
let browser

async function record(response,expected,times){
  assert.equal(response.status(),expected)
  const data=await response.json()
  const ms=response.request().timing().responseEnd
  assert.ok(Number.isFinite(ms)&&ms>=0)
  times.push(ms)
  return data
}
async function register(admin,ar){
  const email=ar?'member1@example.org':'member2@example.org',width=ar?390:320
  const {page,errors,context,view,by}=await enrollMember({browser,admin,settings,sent,width,email,ar})
  const privateLine=ar?'ودي أسولف شوي.':'I only want to talk a little.'
  const original=ar?'أفضل الردود القصيرة':'I prefer detailed replies'
  let display,csrf,deletes=0
  page.on('request',r=>{
    if(r.method()==='DELETE')deletes++
    if(r.url().endsWith('/state'))display=r.headers()['x-sa-display']
    if(r.url().endsWith('/messages'))csrf=r.headers()['x-csrf-token']
  })
  async function step(action,next){
    const target=typeof action==='string'?by(action):action
    await target.click()
    await page.locator('main[aria-busy=true]').waitFor({state:'hidden'})
    if(next)await view(next)
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1&&
      !document.cookie&&!localStorage.length&&!sessionStorage.length),'layout or storage')
  }
  async function get(path='/state',status=200){
    assert.ok(display)
    const response=await page.evaluate(async({path,display})=>{
      const r=await fetch('/me/v1'+path,{cache:'no-store',mode:'same-origin',headers:{'X-SA-Display':display}})
      return {status:r.status,body:await r.json()}
    },{path,display})
    assert.equal(response.status,status)
    if(status!==200)assert.ok(!response.body.id&&!response.body.version&&!response.body.scope&&!response.body.body)
    return response.body
  }
  async function send(text,expected='none'){
    const n=preferences.length
    const before=Date.now()
    const clock=await one(admin,'select floor(extract(epoch from clock_timestamp())*1000)::bigint as stamp')
    const end=Date.now()
    await page.locator('textarea[name=text]').fill(text)
    const [post]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/messages')),step('send','chat')])
    assert.equal(post.status(),200)
    const turn=await post.json()
    console.log('SEND',n+1,ar?'ar':'en','db_minus_node_ms',Number(clock.stamp)-end,'to',Number(clock.stamp)-before,
      'state',['COMMITTED','BLOCKED','CANCELLED','UNKNOWN'].includes(turn.state)?turn.state:'OTHER','provider_calls',preferences.length-n)
    if(turn.state!=='COMMITTED'){
      const details=await one(admin,`select t.state,
        j.started is not null as journal,c.attempt is not null as reserved,c.receipt_hash is not null as settled,
        floor(extract(epoch from clock_timestamp())*1000)-t.created as elapsed_at_probe
        from sa.turns t left join sa.usage_journal j on j.attempt=t.usage_key
        left join sa_luna.charges c on c.attempt=t.usage_key where t.id=$1`,[turn.id])
      console.log('Failure stage',details)
    }
    assert.equal(turn.state,'COMMITTED')
    assert.equal(preferences.length,n+1)
    assert.equal(preferences[n],expected)
    await page.getByText(text,{exact:true}).last().waitFor()
    return turn.id
  }
  async function prepare(){
    const kept=await send(privateLine)
    await step('memory','memory')
    await step('memory-on','memory-consent')
    await step('confirm-memory','memory')
    await step('new-manual','chat')
    const source=await send(original)
    await step('save','memory-pick')
    await page.locator('input[name=preference]').check()
    await step('candidate','memory')
    await step('confirm','memory')
    await step('memory-back','chat')
    const cited=await send(recall,ar?'REPLY_LENGTH=SHORT':'REPLY_LENGTH=DETAILED')
    const state=await get()
    assert.equal(state.turns.length,3)
    assert.equal(state.assets.length,1)
    assert.equal(state.threads.length,2)
    const thread=state.turns.find(t=>t.id===source).thread
    assert.ok((await get('/messages/'+cited+'/memory-references')).evidence_state==='RECORDED')
    return {kept,source,cited,thread,asset:state.assets[0]}
  }
  async function preview(path,control,count,saved,screen){
    const n=deletes
    const [res]=await Promise.all([page.waitForResponse(r=>r.url()===root+path+'/deletion-impact'),
      step(control,'chat-delete')])
    const data=await record(res,200,previewMs)
    assert.ok(data.id===path.split('/').at(-1)&&data.scope===(path.startsWith('/messages/')?'message':'thread'))
    assert.equal(data.count,count)
    assert.equal(data.preferences,saved)
    assert.ok(!data.body&&!data.reply&&!data.assets&&!data.sources)
    await page.locator('[data-impact-count="'+count+'"]').waitFor()
    await page.locator('[data-impact-preferences="'+saved+'"]').waitFor()
    assert.equal(deletes,n)
    if(screen&&process.argv[2]==='--evidence')await page.screenshot({
      path:'output/me-sa-validation-0338/'+screen+(ar?'-ar-SA':'-en')+'.png',fullPage:true})
    return data
  }
  async function confirm(path,preview,conflict=false){
    const n=deletes
    const [response]=await Promise.all([page.waitForResponse(r=>r.request().method()==='DELETE'&&r.url()===root+path),
      step('confirm-erase',conflict?'chat-delete-unknown':'chat-receipt')])
    const body=response.request().postDataJSON()
    assert.ok(body.confirmed===true&&body.id===preview.id&&body.scope===preview.scope&&
      body.count===preview.count&&body.preferences===preview.preferences&&body.version===preview.version)
    if(conflict){
      assert.equal(response.status(),409)
      assert.equal((await response.json()).code,'DELETION_IMPACT_CHANGED')
      await page.locator('[data-delete-state=CHANGED]').waitFor()
      await step('done','chat')
      assert.equal(deletes,n+1)
      return
    }
    const {job}=await record(response,202,acceptMs)
    await page.locator('[data-chat-receipt]').waitFor()
    const jobPath='/deletion-jobs/'+job
    const [refreshed]=await Promise.all([page.waitForResponse(r=>r.url()===root+jobPath),
      step('chat-progress','chat-receipt')])
    const receipt=await refreshed.json()
    assert.ok(receipt.id===job&&receipt.scope===preview.scope&&receipt.stage==='LOCAL_ERASED')
    assert.equal(receipt.downstream,'UNVERIFIED')
    assert.equal(receipt.backup,'UNVERIFIED')
    await page.locator('[data-chat-stage=LOCAL_ERASED]').waitFor()
    await step('language','chat-receipt')
    await page.locator('[data-chat-stage=LOCAL_ERASED]').waitFor()
    await step('language','chat-receipt')
    await step('done',preview.scope==='thread'?'rooms':'chat')
    assert.equal(await page.locator('[data-chat-receipt]').count(),0)
    assert.equal(deletes,n+1)
    return jobPath
  }
  async function eraseRound({source,asset,cited}){
    const path='/messages/'+source,control=by('erase-message')
    await preview(path,control,1,1,'remove-turn')
    await step('cancel','chat')
    assert.equal(deletes,0)
    assert.equal((await get()).turns.length,3)
    const stale=await preview(path,control,1,1)
    // A concurrent authenticated change after preview must invalidate the old confirmation.
    const changed=await page.evaluate(async({display,csrf,asset})=>{
      const r=await fetch('/me/v1/preferences/suspend',{method:'POST',mode:'same-origin',
        headers:{'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID(),
          'X-SA-Display':display,'X-CSRF-Token':csrf},
        body:JSON.stringify({id:asset.id,version:asset.version,paused:true})})
      return r.status
    },{display,csrf,asset})
    assert.equal(changed,200)
    await confirm(path,stale,true)
    assert.equal((await get()).turns.length,3)
    const fresh=await preview(path,control,1,1)
    assert.ok(fresh.version!==stale.version)
    const receipt=await confirm(path,fresh)
    assert.equal(await page.getByText(original,{exact:true}).count(),0)
    await page.getByText(recall,{exact:true}).first().waitFor()
    const state=await get()
    assert.ok(state.turns.length===2&&!state.turns.some(row=>row.id===source)&&state.assets.length===0)
    assert.equal((await get('/messages/'+cited+'/memory-references')).evidence_state,'UNAVAILABLE')
    await get('/relationship-assets/'+asset.id+'/source',404)
    await get(path+'/deletion-impact',404)
    await send(recall)
    assert.equal(generations.at(-1),1)
    console.log('PASS cancel without mutation, stale preview 409, fresh confirmation 202, retired reference, no stale context.')
    return receipt
  }
  async function eraseRoom({thread,source,kept}){
    await step('pause-room','chat')
    await step('rooms','rooms')
    const path='/conversations/'+thread
    const control=page.locator('[data-room-mode=MANUAL][data-room-paused=true] [data-do=erase-thread]')
    await preview(path,control,2,1,'remove-chat')
    await step('cancel','rooms')
    assert.equal(deletes,0)
    const fresh=await preview(path,control,2,1)
    const receipt=await confirm(path,fresh)
    const state=await get()
    assert.ok(state.assets.length===0&&state.threads.length===1&&state.turns.length===1&&state.turns[0].id===kept)
    assert.equal(await page.locator('textarea').count(),0)
    assert.equal(await page.locator('[data-room-mode=MANUAL]').count(),0)
    await get('/messages/'+source+'/deletion-impact',404)
    await get(path+'/deletion-impact',404)
    await step('room-0','chat')
    await page.getByText(privateLine,{exact:true}).waitFor()
    assert.equal(await page.getByText(original,{exact:true}).count(),0)
    console.log('PASS paused chat removed with linked preference. No automatic entry into a different room. Private chat retained.')
    return receipt
  }
  async function loseReply(){
    const item=await send('I am trying a new recipe.')
    const path='/messages/'+item
    await preview(path,page.locator('[data-do=erase-message]').last(),1,0)
    const n=deletes
    let accepted=0,failed=false
    // Pause the response of just this synthetic DELETE in the isolated Chrome target.
    // Chrome sends the request directly to our TLS listener, with no request reconstruction.
    const cdp=await context.newCDPSession(page)
    await cdp.send('Fetch.enable',{patterns:[{urlPattern:root+path,requestStage:'Response'}]})
    cdp.on('Fetch.requestPaused',async event=>{
      try{
        if(event.request.url===root+path&&event.request.method==='DELETE'&&event.responseStatusCode===202)accepted++
        else failed=true
        await cdp.send('Fetch.failRequest',{requestId:event.requestId,errorReason:'ConnectionReset'})
      }catch{failed=true}
    })
    try{await step('confirm-erase','chat-delete-unknown')}
    finally{await cdp.detach()}
    assert.ok(accepted===1&&!failed)
    await page.locator('[data-delete-state=UNKNOWN]').waitFor()
    assert.equal(await by('confirm-erase').count(),0)
    await step('done','chat')
    assert.ok(!(await get()).turns.some(row=>row.id===item))
    assert.equal(deletes,n+1)
    console.log('PASS simulated lost DELETE response after real local commit. No resubmission or false success.')
  }
  async function done(){
    await step('exit','login')
    assert.equal((await context.cookies()).length,0)
    assert.deepEqual(errors,[])
  }
  return {prepare,eraseRound,eraseRoom,loseReply,get,done}
}
const audit=async admin=>one(admin,`select
  (select count(*)::int from sa.deletion_jobs where scope='message') messages,
  (select count(*)::int from sa.deletion_jobs where scope='thread') conversations,
  (select count(*)::int from sa.erase_outbox where state='WAITING') tasks,
  (select count(*)::int from sa.turns where erased and body is null and reply is null
    and evidence is null and eligible is null and blocked) cleared,
  (select count(*)::int from sa.assets where state='DELETED' and value='') preferences,
  (select count(*)::int from sa.candidates) candidates,
  (select count(*)::int from sa.threads where erased and paused) rooms,
  (select count(*)::int from sa_luna.charges where receipt_hash is not null) settled`)
let a,b,left,right,receiptA,receiptB,started
try{
  await withMemberVolume(async({open})=>{
    for(const expected of ['CREATE','ATTACH']){
      await open(async({stores,admin,mode,realm,identitySecret,webSecret,postmasterStartedAt})=>{
        assert.equal(mode,expected)
        assert.ok(postmasterStartedAt&&started!==postmasterStartedAt)
        started=postmasterStartedAt
        Object.assign(settings,{realm,identitySecret,webSecret})
        const server=await launch(stores,settings)
        try{
          if(mode==='CREATE'){
            settings.port=server.port
            browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking',
              '--no-proxy-server','--ignore-certificate-errors-spki-list='+pin,
              '--host-resolver-rules=MAP '+host+':443 127.0.0.1:'+settings.port+', MAP * ~NOTFOUND']})
            a=await register(admin,true)
            left=await a.prepare()
            b=await register(admin,false)
            right=await b.prepare()
            await a.get('/messages/'+right.source+'/deletion-impact',404)
            await b.get('/conversations/'+left.thread+'/deletion-impact',404)
            receiptA=await a.eraseRound(left)
            await b.get(receiptA,404)
            assert.equal((await b.get()).assets[0].state,'ACTIVE')
            receiptB=await b.eraseRoom(right)
            await a.get(receiptB,404)
            await b.loseReply()
          }else{
            assert.equal(server.port,settings.port)
            for(const [actor,receipt,kept,n] of [[a,receiptA,left.kept,3],[b,receiptB,right.kept,1]]){
              const state=await actor.get()
              assert.equal(state.turns.length,n)
              assert.equal(state.assets.length,0)
              assert.ok(state.turns.some(t=>t.id===kept))
              assert.equal((await actor.get(receipt)).stage,'LOCAL_ERASED')
              await actor.done()
            }
            console.log('PASS account isolation and selective deletion persist after service and database restart.')
          }
          assert.deepEqual(await audit(admin),{messages:2,conversations:1,tasks:15,cleared:4,
            preferences:2,candidates:0,rooms:1,settled:8})
        }finally{await server.stop()}
        await assert.rejects(request('/'),{code:'ECONNREFUSED'})
      })
    }
  })
}finally{await browser?.close()}
assert.equal(sent.length,2)
assert.equal(generations.length,8)
console.log('PASS 3 jobs, 15 downstream tasks still waiting, 4 cleared turns, 2 removed preferences, 2 synthetic OTP, 8 synthetic model receipts, no external calls.')
for(const [label,values] of [['Preview',previewMs],['Accepted DELETE',acceptMs]]){
  assert.equal(values.length,label==='Preview'?6:2)
  console.log(label,'direct TLS responses',values.length,'max_ms',Math.max(...values).toFixed(1),
    'over_1s',values.filter(n=>n>1000).length)
}
