// Member UI on real loopback HTTPS, across three different PostgreSQL servers.
// Only generated keys, reserved email addresses and simulated provider responses.
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {chromium} from 'playwright-core'
import {saApplicationHost as host} from '../src/site-host.mjs'
import {one} from '../src/data.mjs'
import {memberHarness,enrollMember} from './member-harness.mjs'
import {testCertificate} from './member-cert.mjs'
import {withMemberVolume} from './member-storage.mjs'

const {key,cert,pin}=await testCertificate()
const settings={key,cert,port:0,feedbackSecret:'whsec_'+randomBytes(32).toString('base64'),
  modelKey:'sk-'+randomBytes(32).toString('hex'),resendKey:'re_'+randomBytes(32).toString('hex')}
const sent=[],cold=[],preferences=[],paints=[],generations=[]
const {launch,request}=memberHarness({settings,sent,cold,preferences,generations})
const recall='What are my preferences?',short='REPLY_LENGTH=SHORT',detail='REPLY_LENGTH=DETAILED'
const narrow='أفضل الردود القصيرة',long='I prefer detailed replies'

async function member(admin,ar){
  const width=ar?390:320,email=ar?'member1@example.org':'member2@example.org'
  const {page,errors,context,view,by}=await enrollMember({browser,settings,admin,sent,width,ar,email})
  let display,csrf,deletes=0
  page.on('request',r=>{
    if(r.url().endsWith('/state'))display=r.headers()['x-sa-display']
    if(r.url().endsWith('/messages'))csrf=r.headers()['x-csrf-token']
    if(r.url().endsWith('/preferences/delete'))deletes++
  })
  const get=async(path,status=200)=>{
    assert.ok(display)
    const result=await page.evaluate(async({path,display})=>{
      const res=await fetch('/me/v1'+path,{headers:{'X-SA-Display':display},cache:'no-store',mode:'same-origin'})
      return {status:res.status,data:await res.json()}
    },{path,display})
    assert.equal(result.status,status)
    if(status!==200)assert.ok(!result.data.body&&!result.data.references&&!result.data.value)
    return result.data
  }
  const state=()=>get('/state')
  async function staleManual(){
    assert.ok(display&&csrf)
    const before=await state()
    assert.equal(before.memory,false)
    const status=await page.evaluate(async({display,csrf})=>{
      const res=await fetch('/me/v1/conversations',{method:'POST',mode:'same-origin',
        headers:{'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID(),
          'X-SA-Display':display,'X-CSRF-Token':csrf},body:JSON.stringify({mode:'MANUAL'})})
      return res.status
    },{display,csrf})
    assert.equal(status,403)
    assert.equal((await state()).threads.length,before.threads.length)
  }
  const step=async(action,next)=>{
    await page.locator('[data-do="'+action+'"]').last().click()
    await page.locator('main[aria-busy=true]').waitFor({state:'hidden'})
    if(next)await view(next)
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1&&
      !localStorage.length&&!sessionStorage.length&&!document.cookie),'overflow or browser storage')
  }
  async function capture(name){
    if(process.argv[2]==='--evidence')await page.screenshot({
      path:'output/me-sa-validation-0337/'+name+(ar?'-ar-SA':'-en')+'.png',fullPage:true})
  }
  async function send(text,expected='none'){
    const n=preferences.length
    const reply=text===recall?(expected===short?'You prefer short replies.':expected===detail?
      'You prefer detailed replies.':'There is no confirmed preference for this chat.'):
      (/\p{Script=Arabic}/u.test(text)?'أنا هنا وأسمعك.':'I am here and listening.')
    const answers=page.getByText(reply,{exact:true}),before=await answers.count()
    await page.locator('textarea[name=text]').fill(text)
    await page.evaluate(()=>document.addEventListener('click',()=>{window.sendTime=performance.now()},{once:true,capture:true}))
    const [res]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/messages')),step('send','chat')])
    assert.equal(res.status(),200)
    const result=await res.json()
    assert.equal(result.state,'COMMITTED')
    assert.equal(preferences.length,n+1)
    assert.equal(preferences[n],expected)
    await answers.nth(before).waitFor()
    const elapsed=await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(
      ()=>resolve(performance.now()-window.sendTime)))))
    paints.push(elapsed)
    console.log('TURN',paints.length,ar?'ar':'en',expected,'click through visible assertion ms',elapsed.toFixed(1))
    return result.id
  }
  async function refs(name){
    await step('refs','memory-refs')
    await page.locator('[data-evidence="'+name+'"]').waitFor()
    if(name==='RECORDED')await capture('citations')
    await step('memory-back','chat')
  }
  async function toggle(enabled){
    await step(enabled?'memory-on':'memory-off','memory-consent')
    await step('confirm-memory','memory')
    assert.equal((await state()).memory,enabled)
  }
  async function propose(){
    await step('save','memory-pick')
    const choice=page.locator('input[name=preference]')
    assert.equal(await choice.count(),1)
    await choice.check()
    await step('candidate','memory')
    const s=await state()
    assert.equal(s.candidates.length,1)
    assert.equal(s.candidates[0].state,'PENDING')
  }
  async function prepare(){
    const text=ar?narrow:long,preference=ar?short:detail
    await send(text)
    assert.equal(await by('save').count(),0)
    await refs('VERIFIED_EMPTY')
    await staleManual()
    await step('memory','memory')
    await toggle(true)
    await step('new-manual','chat')
    await send(text)
    await propose()
    assert.equal((await state()).assets.length,0)
    await step('reject','memory')
    assert.equal((await state()).candidates[0].state,'REJECTED')
    await step('undo','memory')
    assert.equal((await state()).candidates[0].state,'PENDING')
    await step('memory-back','chat')
    await send(recall)
    await refs('VERIFIED_EMPTY')
    await step('memory','memory')
    await step('confirm','memory')
    const {assets}=await state()
    assert.equal(assets.length,1)
    const [asset]=assets
    assert.equal(asset.state,'ACTIVE')
    assert.equal(asset.dimension+'='+asset.value,preference)
    await capture('preferences')
    await step('source','memory-source')
    await page.getByText(text,{exact:true}).first().waitFor()
    await step('memory-back','memory')
    await step('new-manual','chat')
    const turn=await send(recall,preference)
    assert.equal(generations.at(-1),1)
    await refs('RECORDED')
    const trace='/messages/'+turn+'/memory-references',resource='/relationship-assets/'+asset.id
    assert.deepEqual((await get(trace)).references,[{id:asset.id,version:asset.version,dimension:asset.dimension,value:asset.value}])
    if(!ar){
      await step('memory','memory')
      await toggle(false)
      await staleManual()
      assert.equal((await state()).assets[0].state,'PAUSED')
      await get(resource+'/source',403)
      await step('memory-back','chat')
      await refs('UNAVAILABLE')
    }
    return {trace,resource}
  }
  async function done(){
    await step('exit','login')
    assert.equal((await context.cookies()).length,0)
    assert.deepEqual(errors,[])
  }
  async function receipt(){
    const panel=page.locator('[data-memory-receipt]')
    await panel.waitFor()
    const [response]=await Promise.all([page.waitForResponse(r=>r.url().includes('/deletion-jobs/')),
      step('memory-progress','memory')])
    assert.equal(response.status(),200)
    const job=await response.json()
    assert.ok(job.scope==='preference'&&job.stage==='LOCAL_ERASED'&&job.id&&
      job.backup==='UNVERIFIED'&&job.downstream==='UNVERIFIED')
    await page.locator('[data-memory-stage=LOCAL_ERASED]').waitFor()
    await step('language','memory')
    await panel.waitFor()
    await step('language','memory')
    assert.equal(deletes,1)
    return '/deletion-jobs/'+job.id
  }
  return {state,get,step,refs,capture,toggle,propose,prepare,send,done,by,receipt}
}

const snapshot=async admin=>one(admin,`select
  (select count(*)::int from sa.members) members,
  (select count(*)::int from sa.invites) invitations,
  (select count(*)::int from sa.sessions where not revoked) sessions,
  (select count(*)::int from sa.accounts where memory) enabled,
  (select count(*)::int from sa.threads) rooms,
  (select count(*)::int from sa.turns where state='COMMITTED') turns,
  (select count(*)::int from sa.assets where state='ACTIVE') active,
  (select count(*)::int from sa.assets where state='PAUSED') paused,
  (select count(*)::int from sa.assets where state='DELETED' and value='') erased,
  (select count(*)::int from sa_luna.charges where receipt_hash is not null) settled,
  limit_nano,held_nano,observed_nano from sa_luna.budget`)
let browser,a,b,left,right,saved,oldRealm
const boots=new Set()
async function install(admin){
  browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--no-proxy-server',
    '--ignore-certificate-errors-spki-list='+pin,'--host-resolver-rules=MAP '+host+':443 127.0.0.1:'+settings.port+', MAP * ~NOTFOUND']})
  a=await member(admin,true)
  left=await a.prepare()
  b=await member(admin,false)
  right=await b.prepare()
  for(const target of [right.trace,right.resource+'/deletion-impact',right.resource+'/source'])await a.get(target,404)
  for(const target of [left.trace,left.resource+'/deletion-impact'])await b.get(target,404)
  console.log('PASS two isolated accounts, default no memory, opt-in, reject/undo, pending excluded, explicit save, source and citations.')
  console.log('PASS Arabic preference used in separate English turn. Five cross-account reads denied. Second member opted out.')
}
async function reopen(){
  assert.equal((await a.state()).assets[0].state,'ACTIVE')
  assert.equal((await b.state()).memory,false)
  assert.equal((await b.state()).assets[0].state,'PAUSED')
  await a.send(recall,short)
  await a.refs('RECORDED')
  await b.send(recall)
  await b.refs('VERIFIED_EMPTY')
  await b.step('memory','memory')
  await b.toggle(true)
  assert.equal((await b.state()).assets[0].state,'PAUSED')
  await b.step('memory-back','chat')
  await b.send(recall)
  await b.step('memory','memory')
  await b.step('restore','memory')
  await b.step('memory-back','chat')
  await b.send(recall,detail)
  await b.refs('RECORDED')
  assert.equal((await b.get(right.trace)).evidence_state,'UNAVAILABLE')
  console.log('PASS opt-out survived PostgreSQL and service restart. Opt-in did not resume. Explicit restore does not rewrite old references.')
  await a.send(long)
  assert.equal((await a.state()).assets[0].state,'CONFLICT')
  await a.propose()
  assert.equal(await a.by('restore').count(),0)
  await a.step('confirm','memory-replace')
  await a.capture('replace')
  await a.step('replace','memory')
  const [item]=(await a.state()).assets
  assert.equal(item.state,'ACTIVE')
  assert.equal(item.value,'DETAILED')
  await a.step('memory-back','chat')
  await a.send(recall,detail)
  await a.step('memory','memory')
  await a.step('suspend','memory')
  await a.step('memory-back','chat')
  await a.refs('UNAVAILABLE')
  await a.send(recall)
  await a.step('memory','memory')
  await a.step('restore','memory')
  await a.step('erase','memory-delete')
  await a.capture('delete')
  assert.equal((await a.state()).assets.length,1)
  await a.step('erase-ok','memory')
  const progress=await a.receipt()
  await b.get(progress,404)
  assert.equal((await a.state()).assets.length,0)
  await a.step('memory-back','chat')
  assert.equal(await a.by('memory-progress').count(),0)
  console.log('PASS private deletion receipt, pending provider and backup, refresh and language switch without resubmission.')
  await a.get('/relationship-assets/'+item.id+'/source',404)
  await a.send(recall)
  assert.equal((await a.get(left.trace)).evidence_state,'UNAVAILABLE')
  console.log('PASS conflict withheld, confirmed replacement, pause invalidates old citations. Preview preserved asset, delete disabled it.')
}
async function verify(){
  await a.send(recall)
  await a.refs('VERIFIED_EMPTY')
  const state=await a.state()
  assert.equal(state.assets.length,0)
  assert.ok(state.turns.some(row=>row.body===long&&!row.eligible))
  assert.equal(await a.by('save').count(),0)
  await b.send(recall,detail)
  await b.refs('RECORDED')
  await b.step('rooms','rooms')
  await b.step('new','chat')
  await b.send(recall)
  await b.refs('VERIFIED_EMPTY')
  assert.equal(generations.at(-1),1)
  await a.done()
  await b.done()
  console.log('PASS deletion and original chat survived second restart. Other account retained its preference, excluded in a new private chat.')
}
try{
  await withMemberVolume(async({open})=>{
    for(const [i,phase] of [install,reopen,verify].entries()){
      await open(async({mode,stores,admin,realm,identitySecret,webSecret,startupMs,postmasterStartedAt})=>{
        assert.equal(mode,i?'ATTACH':'CREATE')
        assert.ok(postmasterStartedAt&&!boots.has(postmasterStartedAt))
        boots.add(postmasterStartedAt)
        console.log('PG16',mode,'number',boots.size,'startup ms',startupMs)
        if(i){
          assert.ok(realm===oldRealm)
          assert.deepEqual(await snapshot(admin),saved)
        }
        oldRealm=realm
        Object.assign(settings,{realm,identitySecret,webSecret})
        const server=await launch(stores,settings)
        try{
          if(i)assert.equal(server.port,settings.port)
          settings.port=server.port
          assert.equal((await request('/')).status,200)
          await phase(admin)
          saved=await snapshot(admin)
          assert.equal(saved.invitations,3)
          assert.equal(saved.members,2)
          assert.equal(saved.turns,preferences.length)
          assert.equal(saved.settled,saved.turns)
          assert.equal(saved.held_nano,'0')
          assert.ok(Number(saved.observed_nano)>0)
          assert.equal(saved.sessions,i===2?0:2)
          assert.equal(saved.enabled,i?2:1)
          assert.equal(saved.active,1)
          assert.equal(saved.paused,i?0:1)
          assert.equal(saved.erased,i?1:0)
          assert.equal(sent.length,2)
          console.log('PASS ledger matched',saved.turns,'turns. Invitations unchanged. Active sessions',saved.sessions)
        }finally{await server.stop()}
        await assert.rejects(request('/'),{code:'ECONNREFUSED'})
      })
    }
  })
}finally{await browser?.close()}
console.log('PASS three PostgreSQL instances, same QA volume and realm. Temporary volume removed. 2 synthetic OTP, 0 external requests.')
console.log('Application start ms',cold.map(n=>n.toFixed(1)).join(', '))
paints.sort((a,b)=>a-b)
console.log('Click through visible assertion n',paints.length,'p95_ms',paints[Math.ceil(.95*paints.length)-1].toFixed(1),
  'max_ms',paints.at(-1).toFixed(1),'over_1s',paints.filter(n=>n>1000).length)
