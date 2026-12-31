// Test process and direct loopback HTTPS only. Never load application environment files.
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {request as https} from 'node:https'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {one} from '../src/data.mjs'
import {saApplicationHost as host} from '../src/site-host.mjs'

const ip='127.0.0.1'
export function memberHarness({settings,sent=[],generations=[],contexts=[],cold=[],requests=[],preferences=[]}){
  const {cert}=settings
  const safeEnv=Object.fromEntries(['SystemRoot','WINDIR','TEMP','TMP','ProgramFiles','SystemDrive']
    .filter(name=>process.env[name]).map(name=>[name,process.env[name]]))
  async function launch(stores,options){
    const database={port:stores.app.options.port,passwords:{}}
    for(const role of ['identity','worker','app','ops']){
      const opts=stores[role].options
      assert.ok(opts.database==='qiyu_sa_lab'&&opts.port===database.port&&opts.user==='sa_'+role&&opts.host===ip)
      database.passwords[role]=opts.password
    }
    const t=performance.now()
    const child=fork(new URL('./member-node.mjs',import.meta.url),[],{env:safeEnv,execArgv:[],serialization:'advanced',
      stdio:['ignore','ignore','ignore','ipc'],windowsHide:true})
    const ready=Promise.withResolvers(),exited=once(child,'exit')
    let reason
    const timer=setTimeout(()=>ready.reject(Error('START_TIMEOUT')),35000)
    child.on('message',m=>{
      if(m.type==='mail')sent.push(m.event)
      if(m.type==='generation'){generations.push(m.length);contexts.push(m.context);preferences.push(m.preference)}
      if(m.type==='ready')ready.resolve(m.port)
      if(m.type==='end')reason=m.failed
    })
    child.once('exit',()=>ready.reject(Error(reason||'CHILD_EXIT')))
    child.once('error',()=>ready.reject(Error('CHILD_START')))
    try{
      child.send({database,settings:options})
      const port=await ready.promise
      assert.ok(Number.isInteger(port)&&port>=1024&&port<=65535)
      cold.push(performance.now()-t)
      return {port,stop:async()=>{
        if(child.connected)child.send('stop')
        const [code]=await exited
        assert.equal(code,0)
        assert.ok(!reason)
      }}
    }catch(err){
      if(child.connected)child.disconnect()
      if(err.message!=='START_TIMEOUT')await exited
      throw err
    }finally{clearTimeout(timer)}
  }
  function request(path,{method='GET',headers={},body}={}){
    const stamp=performance.now()
    return new Promise((resolve,reject)=>{
      const client=https({method,host:ip,port:settings.port,servername:host,path,headers:{host,...headers},
        ca:cert,agent:false,signal:AbortSignal.timeout(15000)},res=>{
        const parts=[],authorized=res.socket.authorized
        res.on('data',chunk=>parts.push(chunk))
        res.on('error',reject)
        res.on('end',()=>{
          if(!authorized)return reject(Error('TLS_UNVERIFIED'))
          requests.push(performance.now()-stamp)
          resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(parts)})
        })
      })
      client.on('error',reject)
      client.end(body)
    })
  }
  return {launch,request}
}

// Exercise the same email, self-declaration and onboarding flow for each browser.
export async function enrollMember({browser,admin,settings,sent,width,email,ar,socket=false}){
  const origin='https://'+host+(socket?':18443':''),count=sent.length
  const context=await browser.newContext({viewport:{width,height:844},locale:ar?'ar-SA':'en',isMobile:true,hasTouch:true,serviceWorkers:'block'})
  const page=await context.newPage(),by=key=>page.locator('[data-do="'+key+'"]').first()
  const view=name=>page.locator('main[data-view="'+name+'"]').waitFor()
  const click=key=>by(key).click()
  page.setDefaultTimeout(12000)
  const errors=[]
  page.on('pageerror',()=>errors.push('JS'))
  page.on('request',r=>{if(new URL(r.url()).origin!==origin)errors.push('ORIGIN')})
  const main=await page.goto(origin)
  const addr=await main.serverAddr()
  assert.ok(main.status()===200&&addr.ipAddress===ip&&addr.port===settings.port)
  assert.ok((await main.securityDetails()).protocol.startsWith('TLS'))
  await view('login')
  if((await page.locator('html').getAttribute('dir'))!==(ar?'rtl':'ltr'))await click('language')
  await page.locator('input[name=email]').fill(email)
  await click('request')
  await view('code')
  for(let n=0;n<100;n++){
    if(sent.length===count+1&&(await one(admin,'select count(*)::int n from sa.challenges where can_verify and not consumed')).n===1)break
    await wait(35)
  }
  assert.equal(sent.length,count+1)
  const event=sent.at(-1)?.data
  assert.ok(event?.to[0]===email)
  const code=event.text.match(/\u2066(\d{6})\u2069/)[1]
  await page.locator('input[name=code]').fill(ar?code.replace(/\d/g,d=>'٠١٢٣٤٥٦٧٨٩'[Number(d)]):code)
  await click('verify')
  await view('age')
  const cookies=await context.cookies()
  assert.ok(cookies.length===1&&cookies[0].name==='__Host-me_sa'&&cookies[0].domain===host&&
    cookies[0].sameSite==='Strict'&&cookies[0].secure&&cookies[0].httpOnly)
  assert.ok(await by('declare-age').isDisabled())
  await page.locator('input[name=adult][value=yes]').check()
  await click('declare-age')
  await view('consent')
  await click('accept')
  await view('choose')
  await click(ar?'leen':'nada')
  await click('create')
  await view('chat')
  return {page,context,errors,view,click,by}
}
