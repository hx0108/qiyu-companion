import {test} from 'node:test'
import assert from 'node:assert/strict'
import {inspectMessage,isUrgent} from '../src/chat-input.mjs'
import {safety} from '../src/content.mjs'

test('ME-05 · count Unicode code points, retain the UTF-16 caret offset for the first excess point',()=>{
  const full='🌙'.repeat(3996)+'سَ👋🏾'
  assert.deepEqual(inspectMessage(full),{count:4000,problem:null,at:null})
  assert.deepEqual(inspectMessage(full+'🌅ز'),{count:4002,problem:'LONG',at:full.length})
  assert.deepEqual(inspectMessage('👩‍💻'),{count:3,problem:null,at:null})
  assert.equal(inspectMessage('Sam، وش رأيك؟ (١٢:٣٠)\nOK، بكرة؟').problem,null)
})
test('ME-05 · reject empty or invisible drafts, embedded nulls and broken surrogate pairs',()=>{
  for(const value of ['', ' \n\t', '\u200b\u200d\u2067 \u200f','\u00a0'])assert.equal(inspectMessage(value).problem,'EMPTY')
  for(const value of [null,5,{},false,[],undefined,'a\0b','\udfffhello','🙂\ud800'])assert.equal(inspectMessage(value).problem,'INVALID')
  assert.equal(inspectMessage('سـلَام 🌅\ud800').at,'سـلَام 🌅'.length)
})
test('shared local urgent prompts cover fixed regression cases in either language without a request',()=>{
  for(const s of ['I am in immediate danger.','أشعر أنني في خطر الآن','يهددوني بالقتل','ahli bydrbooni']){
    assert.equal(isUrgent(s),true)
    assert.equal(safety(s).action,'SAFETY')
  }
  assert.equal(isUrgent('I had a long day.'),false)
})
