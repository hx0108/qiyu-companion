import test from 'node:test'
import assert from 'node:assert/strict'
import {initial,view,step} from '../src/story/engine.mjs'
import {guardCandidate} from '../src/story/model.mjs'

for(const locale of ['ar','en'])for(const ending of ['van','shop']){
  test(locale+' '+ending+' notebook recap keeps the first line and retires the blank-page state',async()=>{
    const ctx={locale,role:'nada',usual:'auto',mode:'guided'}
    let state=initial('shop')
    for(const id of ['look_notebook','imagine','notebook','sea',ending]){
      const frame=view(state,ctx)
      const option=frame.choices.find(x=>x.id===id)
      assert.ok(option)
      state=(await step(state,{kind:'choice',id,confirmed:option.dynamic},{...ctx,staticOnly:option.dynamic})).state
    }
    const replay=view(state,ctx)
    assert.ok(replay.ending)
    assert.doesNotMatch([...replay.items,...replay.facts].join(' '),/blank|فارغ/i)
    assert.match([...replay.items,...replay.facts].join(' '),/first line|السطر الأول/i)
  })
}
for(const lang of ['ar','en'])for(const side of ['bell','notebook']){
  test(lang+' provider cannot contradict what was packed on '+side+' route',()=>{
    const state={...initial('shop'),step:5,look:'look_bell',explore:'imagine',side,detail:'sea',ending:'van'}
    const line=side==='bell'?(lang==='en'?'I love the word Tidepool.':'أحب كلمة بركة المد.') :
      (lang==='en'?'The first page is still blank.':'الصفحة الأولى ما زالت فارغة.')
    assert.throws(()=>guardCandidate({language:lang,line,proposal:null,schema:1},
      {state,role:'nada',lang,allowed:[]}),/FACT/)
  })
}
