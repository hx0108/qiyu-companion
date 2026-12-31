// No live switch. All provider responses originate here, and all stores are disposable.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {chromium} from 'playwright-core'
import {withPG} from './isolated-pg.mjs'
import {ownerPage} from './resend-owner.mjs'
import {ownerTrial,resendPost} from '../src/resend-owner.mjs'
import {startLab} from '../src/lab.mjs'
import {one} from '../src/data.mjs'
const recipient='operator+sa@example.org',other='someone@example.org'
const login='/auth/email-sessions',issue='/auth/email-challenges'
const fakeKey='re_'+randomUUID()
async function exercise(locale,width,fault){
  await withPG(async(stores,admin)=>{
    let lab,browser,count=0,claimed=0,code,valid=false
    const trial=ownerTrial({recipient,claim:async()=>++claimed===1,
      post:resendPost(fakeKey,async(url,options)=>{
        count++
        const {from,to,text,html}=JSON.parse(options.body)
        code=text.match(/\u2066(\d{6})\u2069/)?.[1]
        valid=url==='https://api.resend.com/emails'&&options.redirect==='error'&&
          options.headers.Authorization==='Bearer '+fakeKey&&options.signal instanceof AbortSignal&&
          from==='Qiyu <verify@auth.me.qualisense.top>'&&to.length===1&&to[0]===recipient&&
          !!code&&html.includes('lang="'+locale+'"')&&html.includes('<bdi dir="ltr">'+code+'</bdi>')
        if(fault==='REJECTED')return Response.json({message:recipient},{status:403})
        if(fault==='UNKNOWN')return new Promise((_,fail)=>options.signal.addEventListener('abort',()=>fail(Error('lost')),{once:true}))
        return Response.json({id:randomUUID()})
      })})
    try{
      await assert.rejects(startLab(stores,{ownerTrial:trial,mailbox:trial.mailbox}),/SYNTHETIC_ONLY/)
      await assert.rejects(startLab(stores,{ownerTrial:{ticket:'unsafe'}}),/SYNTHETIC_ONLY/)
      lab=await startLab(stores,{ownerTrial:trial})
      await assert.rejects(startLab(stores,{ownerTrial:trial}),/LOGIN_BINDING/)
      const base=lab.origin+'/me/v1'
      const headers={'x-sa-owner':trial.ticket}
      assert.equal((await fetch(base+'/bootstrap')).status,403)
      const config=await (await fetch(base+'/bootstrap',{headers})).json()
      assert.ok(config.mailMode==='OWNER_ONE_MAIL'&&!JSON.stringify(config).includes(recipient))
      const post=async(path,body,status)=>{
        const res=await fetch(base+path,{method:'POST',headers:{...headers,'content-type':'application/json',
          'x-csrf-token':config.csrf,origin:lab.origin,'idempotency-key':randomUUID()},body:JSON.stringify(body)})
        assert.equal(res.status,status)
        const data=await res.json()
        assert.ok(!JSON.stringify(data).includes(recipient)&&!JSON.stringify(data).includes(fakeKey)&&!data.labCode)
        return data
      }
      await post(issue,{email:'guest1@example.invalid'},422)
      await post(issue,{email:recipient,locale,to:other},422)
      await post(issue,{email:recipient,locale:'zh'},422)
      await post(issue,{email:other},422)
      assert.equal(count+claimed,0)
      if(fault){
        const [a,b]=await Promise.all([post(issue,{email:recipient,locale},503),post(issue,{email:recipient,locale},503)])
        assert.deepEqual(a,b)
        assert.equal(a.code,'OWNER_'+fault)
        const row=await one(admin,'select m.id,outcome,can_verify,consumed from sa.mail_attempts m join sa.challenges using(id)')
        assert.ok(valid&&row.outcome===fault&&!row.can_verify&&row.consumed)
        await post(login,{email:recipient,id:row.id,code},422)
        assert.equal((await one(admin,'select count(*)::int n from sa.members')).n,0)
        assert.equal(count,1)
        assert.equal(claimed,1)
        console.log('PASS offline',fault,'concurrent duplicates made one attempt, no member or usable OTP')
        return
      }
      browser=await chromium.launch({channel:'chrome',headless:true})
      const page=await ownerPage(browser,lab,trial,width)
      page.setDefaultTimeout(8000)
      let errors=0
      page.on('pageerror',()=>errors++)
      const by=k=>page.locator('[data-do="'+k+'"]').first()
      const click=async k=>{await by(k).click();await page.locator('[aria-busy="true"]').waitFor({state:'hidden'})}
      const view=k=>page.locator('main[data-view="'+k+'"]').waitFor()
      const input=page.locator('input[type="email"]')
      if(locale==='en')await click('locale')
      await click('start')
      assert.ok(!(await page.locator('main').innerText()).includes('@example.invalid'))
      assert.equal(await input.getAttribute('dir'),'ltr')
      await input.fill(other)
      await click('request')
      await view('invite')
      assert.equal(count+claimed,0)
      await input.fill(recipient.toUpperCase())
      const pending=page.waitForResponse(r=>r.url()===base+issue)
      const start=performance.now()
      await click('request')
      const result=await (await pending).json()
      assert.deepEqual(Object.keys(result).sort(),['expires','id'])
      await view('login')
      const elapsed=performance.now()-start
      assert.ok(valid)
      assert.equal(await by('fill').count()+await by('resend').count(),0)
      assert.ok(!(await page.locator('main').innerText()).includes(code))
      assert.deepEqual(await post(issue,{email:recipient,locale},200),result)
      await post(login,{email:'guest1@example.invalid',id:result.id,code},422)
      await post(login,{email:other,id:result.id,code},422)
      await page.locator('.code').fill('123')
      await page.evaluate(()=>{
        Object.defineProperty(document,'hidden',{configurable:true,value:true})
        document.dispatchEvent(new Event('visibilitychange'))
        delete document.hidden
      })
      await view('concealed')
      assert.equal(await page.locator('input').count(),0)
      await click('resume-code')
      const pin=page.locator('.code')
      assert.ok(await pin.inputValue()==='')
      await pin.fill(code==='111111'?'222222':'111111')
      await click('verify')
      await view('login')
      await pin.fill(locale==='en'?code:code.replace(/\d/g,d=>'٠١٢٣٤٥٦٧٨٩'[Number(d)]))
      const signed=page.waitForResponse(r=>r.url()===base+login)
      const verifyStart=performance.now()
      await click('verify')
      await view('age')
      const verifyTime=performance.now()-verifyStart
      assert.equal((await signed).status(),201)
      assert.ok((await page.context().cookies()).some(c=>c.httpOnly&&c.secure&&c.sameSite==='Strict'))
      assert.ok(await page.evaluate(()=>localStorage.length+sessionStorage.length===0))
      await post(login,{email:recipient,code,id:result.id},422)
      await post(issue,{email:recipient},409)
      assert.equal(count,1)
      assert.equal(claimed,1)
      for(const table of ['invites','mail_attempts','challenges','members','sessions']){
        const {rows}=await admin.query('select * from sa.'+table)
        assert.ok(!JSON.stringify(rows).includes(recipient)&&!JSON.stringify(rows).includes(fakeKey))
      }
      await click('exit')
      await view('start')
      assert.equal((await one(admin,'select count(*)::int n from sa.sessions where not revoked')).n,0)
      assert.equal(errors,0)
      console.log('PASS offline',locale,width,'email allowlist, receipt, cover, wrong code, login, no replay and logout',
        'request_ms='+elapsed.toFixed(1),'verify_ms='+verifyTime.toFixed(1),'over_1s='+[elapsed,verifyTime].filter(x=>x>1000).length)
    }finally{
      try{await browser?.close()}finally{await lab?.close()}
    }
  })
}
await exercise('ar-SA',390)
await exercise('en',320)
await exercise('ar-SA',390,'REJECTED')
await exercise('en',320,'UNKNOWN')
console.log('PASS four disposable stores. No external email or credential was used.')
