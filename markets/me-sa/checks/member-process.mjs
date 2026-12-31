// End-to-end exercise. A fresh service process has only four temporary DB roles.
// Real loopback TLS, HTTPS, HTML assets and signed webhook. No page route interception.
import {memberHarness,enrollMember} from './member-harness.mjs'
import {randomBytes} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {chromium} from 'playwright-core'
import assert from 'node:assert/strict'
import {withPG} from './isolated-pg.mjs'
import {saApplicationHost as host} from '../src/site-host.mjs'
import {provisionRegisteredIdentity} from '../src/registered-identity.mjs'
import {one} from '../src/data.mjs'
import {lunaReserveNanoUSD} from '../src/luna-runtime.mjs'
import {testCertificate} from './member-cert.mjs'
import {verifyMemberFeedback} from './member-feedback.mjs'

const ip='127.0.0.1',bytes=()=>randomBytes(32)
const emails=['member1@example.org','member2@example.org','member3@example.org']
const sent=[],generations=[],contexts=[],requests=[],chats=[],displayTimes=[],cold=[]
const {key,cert,pin}=await testCertificate()
const feedbackSecret='whsec_'+bytes().toString('base64')
const settings={key,cert,feedbackSecret,identitySecret:bytes(),webSecret:bytes(),
  modelKey:'sk-'+bytes().toString('hex'),resendKey:'re_'+bytes().toString('hex'),port:0}
const {launch,request}=memberHarness({settings,sent,generations,contexts,cold,requests})

await withPG(async(stores,admin)=>{
  for(const file of ['db/resend-feedback.sql','src/luna-runtime.sql'])await admin.query(await readFile(new URL('../'+file,import.meta.url),'utf8'))
  const site=await provisionRegisteredIdentity({admin,secret:settings.identitySecret,emails,batch:'SA-01',expires:Date.now()+86400000})
  settings.realm=site.realm
  let server,browser
  try{
    await assert.rejects(launch(stores,{...settings,identitySecret:bytes()}),/MEMBER_START/)
    const initial=await one(admin,'select service,invitations from sa.switches')
    assert.deepEqual(initial,{service:false,invitations:false})
    await admin.query('update sa_luna.budget set enabled=true,limit_nano=$1',[lunaReserveNanoUSD*8])
    server=await launch(stores,settings)
    settings.port=server.port
    const home=await request('/')
    assert.ok(home.status===200&&home.headers['content-security-policy']&&home.body.toString().includes('member.mjs'))
    assert.equal((await request('/.env')).status,404)
    console.log('PASS wrong identity secret keeps switches closed. Dedicated process, validated TLS and application assets.')
    await verifyMemberFeedback({request,mail:{events:sent,secret:feedbackSecret,email:emails[0]},admin})
    browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--no-proxy-server',
      '--ignore-certificate-errors-spki-list='+pin,'--host-resolver-rules=MAP '+host+':443 '+ip+':'+server.port+', MAP * ~NOTFOUND']})
    const pages=[]
    for(const [i,width] of [390,320].entries()){
      const email=emails[i+1],ar=i===0
      const {page,context,errors,click,view}=await enrollMember({browser,admin,settings,sent,width,email,ar})
      const speak=async(text,count)=>{
        const answerText=ar?'أنا هنا وأسمعك.':'I am here and listening.'
        // Keep automation time separate from browser click-to-paint. A new turn must add
        // one more matching message. No request interception or changes to application state.
        await page.evaluate(({answerText,count})=>{
          window.chatPaint=new Promise(resolve=>{
            document.addEventListener('click',()=>{
              const start=performance.now()
              const monitor=new MutationObserver(()=>{
                if(document.querySelector('main')?.innerText.split(answerText).length-1!==count)return
                monitor.disconnect()
                requestAnimationFrame(()=>requestAnimationFrame(()=>{
                  const paint=performance.now()-start
                  const durations=performance.getEntriesByType('resource').filter(r=>r.startTime>=start)
                  const elapsed=path=>durations.filter(r=>r.name.endsWith(path)).reduce((n,r)=>n+r.duration,0)
                  resolve({paint,post:elapsed('/messages'),state:elapsed('/state')})
                }))
              })
              monitor.observe(document.body,{subtree:true,childList:true,characterData:true})
            },{capture:true,once:true})
          })
        },{answerText,count})
        const stamp=performance.now()
        await page.locator('textarea[name=text]').fill(text)
        await click('send')
        const answer=page.getByText(answerText,{exact:true})
        await answer.nth(count-1).waitFor()
        chats.push(performance.now()-stamp)
        const measured=await page.evaluate(()=>Promise.race([window.chatPaint,
          new Promise(resolve=>setTimeout(()=>resolve(null),4000))]))
        const {paint,post,state}=measured??{}
        assert.ok(Number.isFinite(paint)&&paint>0)
        displayTimes.push(paint)
        console.log('TIMING',ar?'ar':'en','turn',count,'post_ms',post.toFixed(1),'state_ms',state.toFixed(1),
          'browser_ms',paint.toFixed(1),'automation_ms',chats.at(-1).toFixed(1))
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1&&!document.cookie&&!localStorage.length&&!sessionStorage.length))
      }
      await speak(ar?'ودي أسولف شوي.':'I only want to talk a little.',1)
      if(process.argv[2]==='--evidence')await page.screenshot({path:'output/me-sa-validation-0337/tls-'+(ar?'ar-SA':'en')+'.png',fullPage:true})
      pages.push({speak,click,view,errors,context})
      console.log('PASS direct Chrome HTTPS',width,'email, declaration, consent, character and chat. No intercepted routes.')
    }
    assert.deepEqual(generations,[1,1])
    assert.equal(sent.length,3)
    await server.stop();server=undefined
    await assert.rejects(request('/'),{code:'ECONNREFUSED'})
    server=await launch(stores,settings)
    assert.equal(server.port,settings.port)
    await pages[0].speak('اليوم كان طويل.',2)
    await pages[1].speak('Today was a very long day.',2)
    assert.deepEqual(generations,[1,1,3,3])
    assert.deepEqual(contexts,['none','none','ar','en'])
    console.log('PASS after restart an ordinary account of today kept each member’s own previous pair, both languages.')
    await pages[0].speak('اليوم فقط، أبيك تسمعني.',3)
    await pages[1].speak('Just for today, listen.',3)
    await pages[0].speak('أحب القراءة.',4)
    await pages[1].speak('I like reading.',4)
    assert.deepEqual(generations,[1,1,3,3,1,1,1,1])
    assert.deepEqual(contexts.slice(4),['none','none','none','none'])
    assert.equal((await one(admin,'select count(*)::int n from sa.turns where transient')).n,2)
    console.log('PASS explicit temporary instructions still isolate the current request and do not re-enter history.')
    assert.equal(sent.length,3)
    for(const actor of pages){
      assert.equal(actor.errors.length,0)
      await actor.click('exit')
      await actor.view('login')
      assert.equal((await actor.context.cookies()).length,0)
    }
    const stored=await one(admin,`select (select count(*)::int from sa.members) members,
      (select count(*)::int from sa.turns where state='COMMITTED') turns,
      (select count(*)::int from sa.sessions where not revoked) active,
      (select count(*)::int from sa_luna.charges where receipt_hash is not null) charges`)
    assert.deepEqual(stored,{members:2,turns:8,active:0,charges:8})
    console.log('PASS process terminated and rebound. Two isolated member histories, eight synthetic receipts, zero active sessions.')
    console.log('PASS 3 synthetic OTP, 8 synthetic replies, 0 real provider requests. No DNS or VPS change.')
    console.log('process startup ms',cold.map(n=>n.toFixed(1)).join(', '))
    for(const [label,times] of [['HTTPS probes',requests],['Chrome fill through assertion',chats],['Click to visible reply',displayTimes]]){
      times.sort((a,b)=>a-b)
      console.log(label,'sample n',times.length,'p95_ms',times[Math.ceil(.95*times.length)-1].toFixed(1),
        'max_ms',times.at(-1).toFixed(1),'over_1s',times.filter(n=>n>1000).length)
    }
  }finally{
    try{await browser?.close()}finally{await server?.stop()}
  }
})
