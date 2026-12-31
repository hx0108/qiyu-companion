// Operator-only preview. Fetch six fixed GET responses once through the pinned SSH identity.
// No TCP listener or port forwarding is created. No browser input ever reaches the shell.
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {readFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join,resolve} from 'node:path'
import {chromium} from 'playwright-core'
import assert from 'node:assert/strict'
import {sha,insist} from './manifest.mjs'

const remote=String.raw`import {request} from 'node:http'
import {once} from 'node:events'
const responses={}
for(const path of ['/','/me/v1/bootstrap','/style.css','/app.mjs','/scenes.webp','/oasis.webp']){
  const r=request({host:'127.0.0.1',port:17081,headers:{host:'stage.sa-qiyu.test'},path,agent:false,signal:AbortSignal.timeout(6000)})
  const listener=once(r,'response')
  r.end()
  const [res]=await listener
  if(res.statusCode!==200)throw Error('STAGE_UNAVAILABLE')
  const chunks=[]
  for await (const chunk of res)chunks.push(chunk)
  responses[path]={type:res.headers['content-type'],csp:res.headers['content-security-policy'],body:Buffer.concat(chunks).toString('base64')}
}
console.log(JSON.stringify(responses))`
const origin='http://127.0.0.1:17081'
const executable=join(process.env.SystemRoot,'System32','OpenSSH','ssh.exe')
const ssh=join(homedir(),'.ssh')
const pin=join(ssh,'qiyu_sa_stage_hosts')
const release=resolve(import.meta.dirname,'../../../output/me-sa-validation-0319-final')
const paths=['/','/me/v1/bootstrap','/style.css','/app.mjs','/scenes.webp','/oasis.webp']
async function download(){
  const record=(await readFile(pin,'ascii')).trim()
  const parts=record.match(/^\[([0-9.]+)\]:(\d+) ssh-ed25519 [A-Za-z0-9+/]+=*$/)
  insist(parts&&sha(record)==='c6662e23d895bcacef55eafe9060e7897262881b1acf43a74f4cbcd2dc664b2e','HOST')
  const args=['-F','NUL','-T','-o','UserKnownHostsFile='+pin,'-o','GlobalKnownHostsFile=NUL',
    '-o','HostKeyAlgorithms=ssh-ed25519','-o','StrictHostKeyChecking=yes','-o','BatchMode=yes',
    '-o','IdentityAgent=none','-o','IdentitiesOnly=yes','-o','ForwardAgent=no','-o','ConnectTimeout=12',
    '-o','PreferredAuthentications=publickey','-i',join(ssh,'qiyu_sa_stage_ed25519'),'-p',parts[2],
    'root@'+parts[1],'docker --host unix:///var/run/docker.sock exec -i qiyu-sa-stage-web node --input-type=module -']
  const result=promisify(execFile)(executable,args,{windowsHide:true,maxBuffer:3*1024*1024,encoding:'utf8',timeout:45000})
  result.child.stdin.on('error',()=>result.child.kill())
  result.child.stdin.end(remote)
  const {stdout}=await result
  const responses=JSON.parse(stdout)
  const inventory=JSON.parse(await readFile(join(release,'inventory.json'),'utf8'))
  insist(sha(JSON.stringify(inventory.entries))==='5f66206cdaed1dc7a8ecaef60174bcea8da311f92863ca4a7ad769adef09127d','INVENTORY')
  const files=new Map(inventory.entries)
  for(const path of paths){
    const row=responses[path]
    row.body=Buffer.from(row.body,'base64')
    if(path==='/me/v1/bootstrap'){
      const config=JSON.parse(row.body)
      assert.equal(config.environment,'STAGING')
      assert.equal(config.market,'SA')
      assert.deepEqual(config.capabilities,{preview:true,registration:false,chat:false,memory:false,voice:false,payment:false})
    }else insist(files.get('preview'+(path==='/'?'/index.html':path))===sha(row.body),'CONTENT')
  }
  console.log('PASS VPS GET x6, build digests and private-only capabilities')
  return responses
}
async function preview(){
  const mode=process.argv[2]
  insist(['--operator','--check'].includes(mode),'MODE')
  const test=mode==='--check'
  const responses=await download()
  const browser=await chromium.launch({channel:'chrome',headless:test,...(!test?{args:['--window-size=460,946']}: {})})
  try{
    const ctx=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block',isMobile:true,hasTouch:true})
    const blocked=[]
    await ctx.route('**/*',route=>{
      const req=route.request(),url=new URL(req.url())
      if(req.method()!=='GET'||url.origin!==origin||url.search||!paths.includes(url.pathname)){
        blocked.push(url.origin)
        return route.abort()
      }
      const {type,csp,body}=responses[url.pathname]
      return route.fulfill({status:200,contentType:type,body,headers:{'Content-Security-Policy':csp,
        'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
        'Permissions-Policy':'camera=(), microphone=(), geolocation=()','Cross-Origin-Resource-Policy':'same-origin'}})
    })
    const page=await ctx.newPage()
    const errors=[]
    page.on('pageerror',error=>errors.push(error.name))
    await page.goto(origin)
    await page.locator('.welcome h1').waitFor({timeout:10000})
    if(!test){
      console.log('Private preview loaded. Close the preview window to exit.')
      await page.waitForEvent('close',{timeout:0})
      return
    }
    const click=id=>page.locator('[data-action="'+id+'"]').first().click({timeout:4000})
    const dir=async value=>assert.equal(await page.locator('html').getAttribute('dir'),value)
    const shot=async name=>{
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
      await page.screenshot({path:join(release,'vps-'+name+'.png'),animations:'disabled'})
    }
    await dir('rtl')
    assert.equal(await page.locator('.print').count(),2)
    await shot('ar')
    await click('language')
    await dir('ltr')
    await shot('en')
    await click('browse')
    assert.equal(await page.locator('.person').count(),3)
    for(const id of ['nada','leen','sama']){
      await click(id)
      assert.equal(await page.locator('h1').innerText(),id[0].toUpperCase()+id.slice(1))
    }
    await click('language')
    await dir('rtl')
    assert.equal(await page.locator('.choices [aria-pressed=true]').getAttribute('data-action'),'sama')
    await shot('sample')
    await click('cover')
    assert.equal(await page.locator('.messages').count(),0)
    await click('welcome')
    assert.equal(await page.locator('.print').count(),2)
    assert.equal(await page.locator('input,textarea,[contenteditable]').count(),0)
    assert.deepEqual(errors,[])
    assert.deepEqual(blocked,[])
    console.log('PASS Chrome 390x844 RTL/LTR, 3 characters, selection, concealment, return, zero page errors or unexpected requests')
  }finally{await browser.close()}
}
preview().catch(error=>{
  console.error('PREVIEW_FAILED',error.name,/^[A-Z0-9_]+$/.test(error.message)?error.message:'Check the dedicated SSH access and deployed version.')
  process.exitCode=1
})
