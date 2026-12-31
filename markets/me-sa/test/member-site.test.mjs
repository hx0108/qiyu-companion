import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {startMemberSite} from '../src/member-site.mjs'

function settings(){
  const bytes=()=>randomBytes(32)
  return {port:0,cert:bytes(),key:bytes(),realm:randomUUID(),identitySecret:bytes(),webSecret:bytes(),
    modelKey:'sk-'+bytes().toString('hex'),resendKey:'re_'+bytes().toString('hex'),
    feedbackSecret:'whsec_'+bytes().toString('base64'),send:async()=>{throw Error('NEVER')},
    stores:{identity:{},app:{},worker:{},ops:{}}}
}
test('member service never accepts a public bind, extra database, destination, approval or provider override',async()=>{
  const config=settings()
  for(const patch of [{host:'0.0.0.0'},{port:443},{port:65536},{port:'0'},{stage:'LIVE'},{review:async()=>{}},
    {endpoint:'https://example.org'},{ageSource:{}},{send:globalThis.fetch},{stores:{...config.stores,admin:{}}},
    {proxySecret:config.identitySecret},{webSecret:config.identitySecret},{feedbackSecret:'whsec_'+config.webSecret.toString('base64')}]){
    await assert.rejects(startMemberSite({...config,...patch}),/^Error: MEMBER_CONFIG$/)
  }
})
test('startup rejects malformed certificate material before any DB access and never echoes secrets',async()=>{
  const config=settings()
  let queries=0
  for(const pool of Object.values(config.stores))pool.query=async()=>{queries++;throw Error('NEVER')}
  await assert.rejects(startMemberSite(config),/^Error: MEMBER_TLS$/)
  assert.equal(queries,0)
})
