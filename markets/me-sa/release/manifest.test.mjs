import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,sign} from 'node:crypto'
import {authenticate,sha,verifyPeriod,seal,bindings} from './manifest.mjs'

const realm='03bfdf15-72bf-4e67-b91d-c983da84b940'
const base={market:'SA',environment:'STAGING',project:'sa-stg-platform',domain:'pre.qiyu-example.test',
  realm,bucket:'sa-stg-public',keyDomain:'sa-stg-vault',issuer:'https://pre.qiyu-example.test',
  dbPort:5432,assetPort:9443,listenPort:8080,dbCA:sha('ca'),assetCA:sha('asset')}
const at=1800000000000
const digest=sha('artifact')
const {privateKey,publicKey}=generateKeyPairSync('ed25519')
const trust=publicKey.export({format:'pem',type:'spki'})
const release={market:'SA',environment:'STAGING',releaseId:'sa-stg-first',sourceRevision:sha('source'),
  buildDigest:digest,schemaVersion:1,policyVersion:'restricted-1',providerSet:[],contentPack:'disabled',
  evalReport:'incomplete',bindingDigest:seal(base),issuedAt:at,expiresAt:at+900000}
const verify=(override={},binding=base,installed=digest,key=trust,change=false)=>{
  const data=Buffer.from(JSON.stringify({...release,...override}))
  const signature=sign(null,data,privateKey)
  if(change)signature[0]^=1
  return authenticate({data,signature,key,binding,installed,now:at})
}
test('T01-B · release is bound to exact artifact, deployment identity, signer and validity interval',()=>{
  const manifest=verify()
  assert.equal(manifest.releaseId,release.releaseId)
  assert.throws(()=>verify({},base,sha('other')),/ARTIFACT/)
  assert.throws(()=>verify({},base,digest,trust,true),/SIGNATURE/)
  const other=generateKeyPairSync('ed25519').publicKey.export({format:'pem',type:'spki'})
  assert.throws(()=>verify({},base,digest,other),/SIGNATURE/)
  for(const attr of ['project','keyDomain','bucket','dbCA','assetCA','realm','listenPort']){
    const value=attr==='realm'?realm.replace('03bf','93bf'):attr.endsWith('CA')?sha('wrong'):attr==='listenPort'?7070:base[attr]+'2'
    assert.throws(()=>verify({},{...base,[attr]:value}),/BINDING/)
  }
  assert.doesNotThrow(()=>verifyPeriod(manifest,release.expiresAt-1))
  assert.throws(()=>verifyPeriod(manifest,release.expiresAt),/PERIOD/)
  assert.throws(()=>verifyPeriod(manifest,at-1),/PERIOD/)
})
test('T01-B · even a signed override cannot change market, enable a provider or open registration',()=>{
  for(const patch of [{market:'CN'},{environment:'PRODUCTION'},{environment:'SYNTHETIC'},
    {providerSet:['external']},{registration:true},{schemaVersion:2},{contentPack:'enabled'},{policyVersion:'free'}]){
    assert.throws(()=>verify(patch))
  }
})
test('T01-B · protect domestic namespace, forbid ambient credentials and arbitrary targets',()=>{
  for(const domain of ['qualisense.top','qiyu.qualisense.top','new.qiyu.qualisense.top','127.0.0.1',
    'pre.example.org:8000','a..example.test','a@my.example.test','not.localhost','pre.example.cn']){
    assert.throws(()=>bindings({...base,domain,issuer:'https://'+domain}))
  }
  for(const patch of [{dbHost:'external.invalid'},{issuer:'https://cn.invalid'},{assetPort:5432},
    {dbPort:-1},{market:'AE'},{environment:'DEV'},{project:'cn-release'},{password:'never'}]){
    assert.throws(()=>bindings({...base,...patch}))
  }
  assert.doesNotThrow(()=>bindings(base))
})
test('T01-B · the single approved Saudi hostname still requires its exact issuer and a new signed binding',()=>{
  const site={...base,domain:'me.qualisense.top',issuer:'https://me.qualisense.top'}
  assert.doesNotThrow(()=>bindings(site))
  assert.throws(()=>verify({},site),/BINDING/)
  assert.equal(verify({bindingDigest:seal(site)},site).bindingDigest,seal(site))
  for(const domain of ['qualisense.top','auth.me.qualisense.top','assets.me.qualisense.top','www.me.qualisense.top',
    'qiyu.qualisense.top','www.qualisense.top','me2.qualisense.top','me.qualisense.top.','ME.qualisense.top',
    'me.qualisense.top:443','me.qualisense.top/','me.qualisense.top\n','me.qualisense.top.evil.test']){
    assert.throws(()=>bindings({...base,domain,issuer:'https://'+domain}),/DOMAIN/)
  }
  assert.throws(()=>bindings({...site,issuer:'https://qualisense.top'}),/DOMAIN/)
  assert.throws(()=>verify({bindingDigest:seal(site),registration:true},site))
})
