import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {sha} from '../release/manifest.mjs'
import {credentialFingerprint,localMaterial} from './public-binding.mjs'
const fake=()=>({modelKey:'sk-'+randomBytes(28).toString('hex'),resendKey:'re_'+randomBytes(15).toString('hex'),
  feedbackSecret:'whsec_'+randomBytes(32).toString('base64')})
test('Production fingerprint matches the exact bytes consumed by the 055 runtime',()=>{
  const values=localMaterial(),providers=fake()
  assert.deepEqual(Object.keys(values),['identitySecret','webSecret','identity','app','ops','worker'])
  assert.equal(new Set(Object.values(values)).size,6)
  const first=credentialFingerprint(values,providers)
  const {identitySecret,webSecret,...roles}=values
  assert.equal(first,sha(Buffer.from(JSON.stringify({identitySecret,webSecret,...providers,...roles}))))
  assert.equal(first,credentialFingerprint(Object.fromEntries(Object.entries(values).reverse()),providers))
  assert.notEqual(first,credentialFingerprint(values,{...providers,modelKey:fake().modelKey}))
  assert.notEqual(first,credentialFingerprint(localMaterial(),providers))
})
test('Missing, short, duplicate or undeclared credential fields refuse production binding without echoing input',()=>{
  const values=localMaterial(),providers=fake()
  for(const [left,right] of [[{...values,ops:values.app},providers],[{...values,app:undefined},providers],
    [values,{...providers,feedbackSecret:'short'}],[values,{...providers,unused:true}],
    [{...values,unexpected:'x'},providers],[{...values,identitySecret:'a'},providers]]){
    assert.throws(()=>credentialFingerprint(left,right),e=>e.message==='BINDING_REFUSED')
  }
})
