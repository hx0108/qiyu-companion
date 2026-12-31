import test from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { startPreview, localConfig } from '../src/server.mjs'

async function setup(t) {
  const server = await startPreview(localConfig,0)
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  assert.equal(server.address().address,'127.0.0.1')
  return 'http://127.0.0.1:'+server.address().port
}
test('T01 · startup requires exact local SA profile and fails on unknown feature keys', async () => {
  for (const input of [null,{}, {...localConfig,market:'AE'}, {...localConfig,environment:'production'},
    {...localConfig,voice:true}, {...localConfig,provider:'CN'}, {...localConfig,external:true}]) {
    await assert.rejects(startPreview(input,0),/LOCAL_CONFIG_REQUIRED/)
  }
})
test('T01 · bootstrap is anonymous, no store, no sensitive fields or interactive capabilities',async t=>{
  const base=await setup(t)
  const res=await fetch(base+'/me/v1/bootstrap')
  assert.equal(res.status,200)
  assert.equal(res.headers.get('cache-control'),'no-store')
  assert.equal(res.headers.get('set-cookie'),null)
  assert.deepEqual(await res.json(),{market:'SA',environment:'LOCAL_SYNTHETIC',locales:['ar-SA','en'],
    timeZone:'Asia/Riyadh',capabilities:{preview:true,registration:false,chat:false,memory:false,voice:false,payment:false}})
})
test('T01 · reject unregistered host, cross-site and legacy credentials',async t=>{
  const url=(await setup(t))+'/me/v1/bootstrap'
  for(const headers of [{Host:'other.invalid'},{Authorization:'Bearer synthetic'},{Cookie:'cn=synthetic'},
    {'x-forwarded-host':'foreign.invalid'},{'x-market':'CN'},{Origin:'https://foreign.invalid'},
    {'x-user-id':'synthetic'}, {'x-tenant':'foreign'}, {'x-account-id':'synthetic'}, {'x-internal-token':'synthetic'}]) {
    const status=await new Promise((resolve,reject)=>{
      request(url,{headers},res=>{res.resume();resolve(res.statusCode)}).on('error',reject).end()
    })
    assert.equal(status,403)
  }
})
test('T10 · no domestic, real auth, deletion, chat, event, story, media or billing routes',async t=>{
  const base=await setup(t)
  for (const path of ['/api/v1/auth/email-sessions','/me/v1/auth/email-challenges','/me/v1/account-deletions',
    '/me/v1/life-events','/me/v1/stories','/me/v1/automatic-memory','/me/v1/realtime-calls','/me/v1/payments',
    '/me/v1/conversations','/me/v1/bootstrap?market=CN','/.env','/src/server.mjs','/%2e%2e%2f.env']) {
    assert.equal((await fetch(base+path)).status,404,path)
    assert.equal((await fetch(base+path,{method:'POST'})).status,405,path)
  }
})
test('T03 · only explicit local assets, CSP prevents external resources, microphone and camera off',async t=>{
  const base=await setup(t)
  const page=await fetch(base)
  assert.match(page.headers.get('content-security-policy'),/default-src 'none'/)
  assert.match(page.headers.get('permissions-policy'),/microphone=\(\)/)
  assert.match(await page.text(),/lang="ar-SA" dir="rtl"/)
  for(const key of ['app.mjs','style.css','samarna.png','scenes.webp','oasis.webp']){
    const res=await fetch(base+'/'+key)
    assert.equal(res.status,200)
    assert.ok((await res.arrayBuffer()).byteLength>10)
  }
})
