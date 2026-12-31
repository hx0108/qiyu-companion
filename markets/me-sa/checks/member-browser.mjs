// Browser origin is intercepted in full. The proxy-to-app hop goes only to the disposable loopback server.
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {readFile} from 'node:fs/promises'
import {randomBytes,randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {request} from 'node:http'
import {setTimeout as wait} from 'node:timers/promises'
import {createSaudiApplication} from '../src/sa-application.mjs'
import {saApplicationHost as host} from '../src/site-host.mjs'
import {startResendFeedback} from '../src/resend-feedback.mjs'
import {createRegisteredMailbox} from '../src/registered-mail.mjs'
import {provisionRegisteredIdentity} from '../src/registered-identity.mjs'
import {lunaReserveNanoUSD} from '../src/luna-runtime.mjs'
import {withPG} from './isolated-pg.mjs'
import {one} from '../src/data.mjs'
import {verifyMemberRights} from './member-rights.mjs'
const origin='https://'+host,trustedProxy='127.0.0.1',secret=()=>randomBytes(32)
const proxySecret=secret(),identitySecret=secret(),webSecret=secret()
const emails=['first@example.org','second@example.org','third@example.org']
const inbox=new Map()
const deliveries=new Map()
const traffic=[],failures=[]
let modelCalls=0,waitingOn
const model={config:{QIYU_ME_SA_OPENAI_API_KEY:'sk-'+secret().toString('hex')},
  transport:async(_url,init)=>{
    const data=JSON.parse(init.body)
    assert.ok(!emails.some(email=>init.body.includes(email)))
    modelCalls++
    const text=modelCalls===1?'أنا هنا وأسمعك.':'I am here and listening.'
    return Response.json({id:'resp_'+randomUUID(),model:data.model,status:'completed',
      usage:{input_tokens:110,output_tokens:12,total_tokens:122,input_tokens_details:{cached_tokens:20,cache_write_tokens:10}},
      output:[{type:'message',role:'assistant',content:[{type:'output_text',text}]}]})
  }}

async function proxy(route,port,fault){
  const req=route.request(),url=new URL(req.url())
  if(url.origin!==origin||url.search||url.username||url.password){
    failures.push('EXTERNAL_OR_QUERY')
    return route.abort()
  }
  if(fault.loseBootstrap&&url.pathname==='/me/v1/bootstrap'){
    fault.loseBootstrap=false
    return route.abort('connectionreset')
  }
  const headers={host,'X-SA-Proxy':proxySecret.toString('base64url'),'X-Forwarded-Proto':'https','X-Forwarded-For':'192.0.2.66'}
  for(const [name,v] of Object.entries(await req.allHeaders()))if(['content-type','x-sa-display','cookie','origin',
    'sec-fetch-site','x-csrf-token','idempotency-key'].includes(name))headers[name]=v
  const payload=req.postDataBuffer()
  if(payload)headers['content-length']=payload.length
  const start=performance.now()
  const response=await new Promise((resolve,reject)=>{
    const r=request({host:trustedProxy,port,path:url.pathname,method:req.method(),headers,agent:false},res=>{
      const parts=[]
      res.on('data',data=>parts.push(data))
      res.on('error',reject)
      res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(parts),headers:res.headers}))
    })
    r.on('error',reject)
    r.end(payload??undefined)
  })
  traffic.push({method:req.method(),path:url.pathname,status:response.status,elapsed:performance.now()-start})
  // Lose only the response, after the local server actually committed its work.
  if(fault.code && url.pathname==='/me/v1/auth/email-challenges'&&response.status===200){
    const id=JSON.parse(response.body.toString()).id
    if(!fault.code.id){
      fault.code.id=id
      return route.abort('connectionreset')
    }
    fault.code.match=!!id&&id===fault.code.id
  }
  if(fault.lose===url.pathname&&response.status===202){
    fault.lose=null
    fault.accepted++
    return route.abort('connectionreset')
  }
  const sent={}
  for(const [k,v] of Object.entries(response.headers)){
    if(!['connection','content-length','transfer-encoding','date','keep-alive'].includes(k))sent[k]=Array.isArray(v)?v[0]:v
  }
  return route.fulfill({status:response.status,headers:sent,body:response.body})
}

await withPG(async(stores,admin)=>{
  for(const name of ['db/resend-feedback.sql','src/luna-runtime.sql'])await admin.query(await readFile(new URL('../'+name,import.meta.url),'utf8'))
  const {realm}=await provisionRegisteredIdentity({admin,secret:identitySecret,emails,batch:'SA-01',expires:Date.now()+86400000})
  const hook=await startResendFeedback(stores.identity,'whsec_'+secret().toString('base64'))
  let browser,app
  try{
    await admin.query('update sa_luna.budget set enabled=true,limit_nano=$1',[lunaReserveNanoUSD*3])
    const mailbox=createRegisteredMailbox({feedback:hook.feedback,post:async(url,request)=>{
      const data=JSON.parse(request.body)
      assert.equal(url,'https://api.resend.com/emails')
      assert.ok(data.to.length===1&&emails.includes(data.to[0]))
      deliveries.set(data.to[0],(deliveries.get(data.to[0])??0)+1)
      inbox.set(data.to[0],data.text.match(/\u2066(\d{6})\u2069/)[1])
      return Response.json({id:randomUUID()})
    }})
    // Advance the injected clock only between separate test operations; keep production rate limits intact.
    let offset=0
    const advance=(ms=61000)=>{offset+=ms}
    const worker=Object.create(stores.worker)
    worker.query=async(sql,...args)=>{
      const hold=waitingOn
      if(hold&&sql.includes('sa_luna.reserve(')){
        hold.entered.resolve()
        await hold.release.promise
      }
      return stores.worker.query(sql,...args)
    }
    app=await createSaudiApplication({stores:{...stores,worker},realm,identitySecret,webSecret,host,trustedProxy,proxySecret,model,mailbox,now:()=>Date.now()+offset})
    app.server.listen(0,trustedProxy)
    await once(app.server,'listening')
    const port=app.server.address().port
    browser=await chromium.launch({channel:'chrome',headless:true,args:['--host-resolver-rules=MAP * ~NOTFOUND','--disable-background-networking']})
    const rights=[]
    for(const [i,width] of [390,320,360].entries()){
      const email=emails[i],locale=i?'en':'ar-SA'
      const context=await browser.newContext({viewport:{width,height:844},locale,serviceWorkers:'block',hasTouch:true,isMobile:true})
      const fault={accepted:0}
      await context.route('**/*',r=>proxy(r,port,fault))
      const page=await context.newPage()
      page.setDefaultTimeout(10000)
      page.on('pageerror',()=>failures.push('PAGE_ERROR'))
      const by=k=>page.locator('[data-do="'+k+'"]').first()
      const click=k=>by(k).click()
      const view=k=>page.locator('main[data-view="'+k+'"]').waitFor()
      const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
      try{
        await page.goto(origin)
        await view('login')
        if((await page.locator('html').getAttribute('dir'))!==(i?'ltr':'rtl'))await click('language')
        await fits()
        if(i<2&&process.argv[2]==='--evidence')await page.screenshot({path:'output/me-sa-validation-0335/member-'+locale+'.png',fullPage:true})
        const verify=async shared=>{
          inbox.delete(email)
          const drop=i<2&&!deliveries.has(email)
          if(drop)fault.code={}
          await page.locator('input[name=email]').fill(email)
          if(shared)await page.locator('input[name=shared]').check()
          await click('request')
          await view('code')
          if(drop){
            await by('retry-code').waitFor()
            await fits()
            await click('retry-code')
            await page.locator('input[name=code]').waitFor()
            assert.equal(fault.code.match,true)
            fault.code=null
          }
          for(let n=0;n<80;n++){
            if(inbox.has(email)&&(await one(admin,'select count(*)::int as n from sa.challenges where can_verify and not consumed')).n>0)break
            await wait(30)
          }
          const code=inbox.get(email)
          assert.ok(code)
          if(drop){
            assert.equal(deliveries.get(email),1)
            console.log('PASS',locale,'lost response, original challenge and one synthetic delivery')
          }
          await page.locator('input[name=code]').fill(i?code:code.replace(/\d/g,d=>'٠١٢٣٤٥٦٧٨٩'[Number(d)]))
          await click('verify')
        }
        await verify(!i)
        await view('age')
        await fits()
        assert.ok(!/fixture-|Simulate verified adult|Simulate below minimum/.test(await page.locator('main').innerText()))
        const cookies=await context.cookies()
        assert.ok(cookies.length===1&&cookies[0].name==='__Host-me_sa'&&cookies[0].secure&&cookies[0].httpOnly&&cookies[0].domain===host)
        assert.equal(await page.locator('input[name=adult]:checked,[data-do=check-age]').count(),0)
        assert.ok(await by('declare-age').isDisabled())
        if(i<2&&process.argv[2]==='--evidence')await page.screenshot({path:'output/me-sa-validation-0335/age-'+locale+'.png',fullPage:true})
        await page.locator('input[name=adult][value='+(i===2?'no':'yes')+']').check()
        await click('declare-age')
        if(i===2){
          await page.getByText('Chat unavailable',{exact:true}).waitFor()
          await view('age')
          await fits()
          assert.equal(await page.locator('input[name=adult],[data-do=declare-age],textarea,[data-do=accept]').count(),0)
          if(process.argv[2]==='--evidence')await page.screenshot({path:'output/me-sa-validation-0335/minor-en.png',fullPage:true})
          await click('exit')
          await view('login')
          assert.equal((await context.cookies()).length,0)
          await context.close()
          console.log('PASS under 18 cannot redeclare, accept or chat, sign-out clears session')
          continue
        }
        await view('consent')
        await click('defer')
        await view('settings')
        assert.equal(await page.locator('textarea').count(),0)
        await click('review')
        await view('consent')
        await click('accept')
        await view('choose')
        await click(i?'nada':'leen')
        await click('create')
        await view('chat')
        await fits()
        const input=page.locator('textarea[name=text]')
        const line=i?'I only want to talk a little.':'ودي أسولف شوي.'
        const before=traffic.length
        await input.fill('🪴'.repeat(4001))
        await click('send')
        await page.locator('main[aria-busy=true]').waitFor({state:'hidden'})
        assert.equal(await input.inputValue().then(v=>Array.from(v).length),4001)
        assert.ok(!traffic.slice(before).some(x=>x.path.endsWith('/messages')))
        if(process.argv[2]==='--evidence'){
          await input.fill('')
          await click('language')
          await click('language')
          await page.screenshot({path:'output/me-sa-validation-0335/chat-'+locale+'.png'})
        }
        await input.fill(line)
        const [message]=await Promise.all([page.waitForResponse(r=>r.request().method()==='POST'&&
          r.url().endsWith('/messages')),click('send')])
        const {state}=await message.json()
        console.log('CHECK',locale,'message HTTP',message.status(),'state',
          ['COMMITTED','CANCELLED','UNKNOWN','RESERVED','DISPATCHED','BLOCKED'].includes(state)?state:'UNEXPECTED')
        assert.ok(message.status()===200&&state==='COMMITTED')
        await page.getByText(i?'I am here and listening.':'أنا هنا وأسمعك.',{exact:true}).first().waitFor()
        assert.equal(modelCalls,i+1)
        // Hold local budget reservation, then operate the page before any supplier dispatch.
        const interrupt=async(key,endpoint)=>{
          const start=traffic.length
          const hold=waitingOn={entered:Promise.withResolvers(),release:Promise.withResolvers()}
          try{
            await input.fill(i?'I am trying a new recipe.':'أجرب وصفة جديدة.')
            await click('send')
            await Promise.race([hold.entered.promise,wait(5000,null,{ref:false}).then(()=>{throw Error('NO_RESERVATION')})])
            await by(key).click({timeout:3000})
            await page.locator('main[aria-busy=true]').waitFor({state:'hidden',timeout:4000})
            assert.ok(traffic.slice(start).some(r=>r.path==='/me/v1/'+endpoint&&r.status===200))
            assert.ok(!traffic.slice(start).some(r=>r.path.endsWith('/messages')))
          }finally{
            waitingOn=undefined
            hold.release.resolve()
          }
          for(let n=0;n<100&&!traffic.slice(start).some(r=>r.path.endsWith('/messages'));n++)await wait(30)
          const late=traffic.slice(start).filter(r=>r.path.endsWith('/messages'))
          assert.equal(late.length,1)
          assert.equal(late[0].status,200)
          late[0].deliberatelyHeld=true
          assert.equal(modelCalls,i+1)
          assert.equal((await one(admin,"select count(*)::int as n from sa.turns where state='COMMITTED'")).n,i+1)
          await fits()
        }
        await interrupt('cancel-turn','turns/cancel')
        await input.waitFor()
        await interrupt('pause-room','conversations/pause')
        assert.equal(await input.count(),0)
        await click('resume-room')
        await input.waitFor()
        await interrupt('pause-all','companion-access')
        assert.equal(await input.count(),0)
        await click('resume-all')
        await input.waitFor()
        await click('rooms')
        await view('rooms')
        await click('room-0')
        await view('chat')
        console.log('PASS',locale,'cancel one, pause room, pause all while reservation pending, no late dispatch')
        assert.ok(await page.evaluate(()=>!document.cookie&&!localStorage.length&&!sessionStorage.length))
        await input.fill('unsent')
        await click('usage')
        await page.locator('.allowance').waitFor()
        await fits()
        assert.equal(await input.inputValue(),'unsent')
        await click('hide')
        await view('concealed')
        assert.ok(!(await page.locator('body').innerText()).includes(line))
        assert.equal(await page.locator('textarea').count(),0)
        await click('resume')
        await view('login')
        assert.ok(!(await page.locator('body').innerText()).includes(line))
        await verify(false)
        await view('chat')
        await page.getByText(line,{exact:true}).first().waitFor()
        assert.equal(await input.inputValue(),'')
        assert.equal(modelCalls,i+1)
        await click('exit')
        await view('login')
        assert.equal((await context.cookies()).length,0)
        assert.ok(!(await page.locator('body').innerText()).includes(line))
        console.log('PASS',locale,width,'mobile invitation, email, self declaration, consent, character, chat, usage, hide, reverify, original thread, logout')
        rights.push({page,context,locale,by,click,view,verify,advance,fits,traffic,admin,line,fault,email})
      }catch(error){
        console.log('failed step',locale,await page.locator('main').getAttribute('data-view',{timeout:1000}).catch(()=>null),
          error.stack?.match(/member-(?:browser|rights)\.mjs:\d+/)?.[0]??'check',
          traffic.slice(-4).map(x=>[x.method,x.path.replace(/[0-9a-f-]{36}/gi,'id'),x.status]),error.name)
        // Do not include controller errors, HTML, cookie values or mailbox contents.
        throw Error('BROWSER_FLOW')
      }
    }
    // All sends above ran against the real test database clock. Only now simulate
    // the passage of time between separate email rechecks; no further sends are permitted.
    for(const actor of rights){
      try{await verifyMemberRights(actor)}
      catch(error){
        console.log('failed rights step',actor.locale,await actor.page.locator('main').getAttribute('data-view',{timeout:1000}).catch(()=>null),
          error.stack?.match(/member-(?:browser|rights)\.mjs:\d+/)?.[0]??'check',error.name,
          traffic.slice(-4).map(x=>[x.method,x.path.replace(/[0-9a-f-]{36}/gi,'id'),x.status]))
        throw Error('BROWSER_RIGHTS')
      }finally{await actor.context.close()}
    }
    assert.equal(failures.length,0)
    assert.equal(modelCalls,2)
    assert.equal(traffic.filter(x=>x.path.endsWith('/age/declarations')&&x.status===200).length,3)
    assert.ok(!traffic.some(x=>/\/age\/(verify|checks)$/.test(x.path)))
    assert.equal((await one(admin,"select count(*)::int as n from sa.accounts where age='MINOR'")).n,1)
    assert.equal((await one(admin,"select count(*)::int as n from sa.accounts where status='CLOSING'")).n,2)
    assert.equal((await one(admin,"select count(*)::int as n from sa.turns where state='CANCELLED'")).n,6)
    assert.equal((await one(admin,'select count(*)::int as n from sa.receipts')).n,2)
    assert.equal((await one(admin,'select count(*)::int as n from sa.sessions where not revoked')).n,0)
    console.log('PASS both acceptances persisted exactly once, 0 active sessions, 2 synthetic model calls total')
    const ms=traffic.map(x=>x.elapsed).sort((a,b)=>a-b)
    for(const r of traffic.filter(x=>x.elapsed>1000))console.log('slow',r.method,r.path.replace(/[0-9a-f-]{36}/gi,'id'),r.status,r.elapsed.toFixed(1),'held',!!r.deliberatelyHeld)
    console.log('local relay requests',ms.length,'p95_ms',ms[Math.ceil(ms.length*.95)-1].toFixed(1),
      'max_ms',ms.at(-1).toFixed(1),'over_1s',ms.filter(x=>x>1000).length,'external requests 0')
    for(const held of [true,false]){
      const group=traffic.filter(x=>!!x.deliberatelyHeld===held)
      console.log(held?'held by test':'other requests',group.length,'max_ms',Math.max(...group.map(x=>x.elapsed)).toFixed(1),
        'over_1s',group.filter(x=>x.elapsed>1000).length)
    }
  }finally{
    try{await browser?.close()}finally{try{await app?.close()}finally{await hook.close()}}
  }
})
