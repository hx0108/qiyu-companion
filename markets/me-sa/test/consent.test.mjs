import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {notices,decision,validateDecision} from '../src/consent.mjs'

test('every displayed purpose and language has a distinct reproducible notice reference',()=>{
  const refs=new Set()
  for(const purpose of ['SERVICE','MEMORY','ANALYTICS']){
    for(const locale of ['ar-SA','en']){
      const n=notices[purpose][locale]
      assert.ok(n.text.length>50)
      assert.equal(/\p{Script=Arabic}/u.test(n.text),locale==='ar-SA')
      assert.equal(n.notice,createHash('sha256').update(JSON.stringify([purpose,n.version,locale,n.text])).digest('hex'))
      refs.add(n.notice)
      for(const allowed of [true,false])validateDecision(decision(purpose,allowed,0,locale))
    }
  }
  assert.equal(refs.size,6)
})
test('a decision cannot change language, scope or revision behind an old notice',()=>{
  const request=decision('MEMORY',false,1,'en')
  for(const patch of [{purpose:'__proto__'},{purpose:'ANALYTICS'},{locale:'ar-SA'},{locale:'toString'},
    {version:'lab-1'},{notice:null},{expected:-1},{expected:undefined},{expected:'1'},{expected:1.5},{allowed:0}]){
    assert.throws(()=>validateDecision({...request,...patch}),/INVALID|VERSION/)
  }
})
