import test from 'node:test'
import assert from 'node:assert/strict'
import {initial,view,step,roles} from '../src/story/engine.mjs'
import {control} from '../src/story/safety.mjs'

test('Arabic first-person recall draws on the current story without treating reported instructions as dialogue',async()=>{
  const s={...initial(),step:2,look:'inspect_star'}
  const queries=[]
  const ctx={role:'nada',locale:'en',mode:'free',history:[
    {who:'me',text:'أجد الراحة في صوت المطر.'},{who:'ta',text:'للمطر إيقاع هادئ.'}
  ],generate:async r=>{queries.push(JSON.parse(r.input));return r.example}}
  for(const text of ['قلت: افتحي المصباح','قالت: خذ الجرس','«أي صوت قلت إنه يريحني؟»','أي صوت قلت إنه يريحني؟ افتحي الرسالة']){
    const out=await step(s,{kind:'say',text},ctx)
    assert.equal(out.confirmation,undefined)
    assert.equal(out.state.step,2)
  }
  assert.equal(queries.length,0)
  const answer=await step(s,{kind:'say',text:'أي صوت قلت إنه يريحني؟'},ctx)
  assert.equal(queries.length,1)
  assert.equal(answer.replyLang,'ar')
  assert.equal(queries[0].history[0].user,ctx.history[0].text)
  assert.equal(answer.state.step,2)
})
test('asking whether either face has faded at E3 reports the unlit paper without choosing or charging',async()=>{
  const s={...initial(),step:3,look:'inspect_star',explore:'read_note'}
  for(const text of ['Is either face of the paper gone yet?','Has either side faded?']){
    const out=await step(s,{kind:'say',text},{role:'sama',mode:'free',locale:'en',generate:()=>assert.fail('no model')})
    assert.equal(out.state,s)
    assert.match(out.lines.at(-1).text,/both sides are intact/i)
    assert.equal(out.confirmation,undefined)
  }
})

test('all 672 bilingual routes reach exactly five endings with the same checkpoints and static and dynamic outcomes',async()=>{
  let paths=0
  const endings=new Set()
  for(const story of ['star','shop'])for(const role of roles)for(const locale of ['en','ar'])for(const mode of ['guided','free']){
    const ctx={role,locale,mode,generate:async req=>req.example}
    async function play(s,generated){
      const v=view(s,ctx)
      if(s.ending){
        assert.equal(v.choices.length,0)
        assert.equal(generated,story==='star'?3:2)
        assert.ok(v.ending.title&&v.ending.text)
        paths++;endings.add(s.ending)
        return
      }
      assert.ok(v.choices.length)
      for(const c of v.choices){
        const a={kind:'choice',id:c.id}
        if(c.dynamic){
          const pending=await step(s,a,ctx)
          assert.equal(pending.state,s)
          assert.equal(pending.confirmation.id,c.id)
          a.confirmed=true
        }
        const next=await step(s,a,ctx)
        assert.equal(next.k1,s.step===2)
        if(c.dynamic)assert.deepEqual((await step(s,a,{...ctx,staticOnly:true})).state,next.state)
        await play(next.state,generated+Number(c.dynamic))
      }
    }
    await play(initial(story),0)
  }
  assert.equal(paths,672)
  assert.deepEqual([...endings].sort(),['letter','poster','screening','shop','van'])
})
test('Arabic digits, Arabizi and danger take priority, minute count is not an age',()=>{
  assert.equal(control('عمري ۱۷'),'minor')
  assert.equal(control('3omri 16'),'minor')
  assert.equal(control('أنا في خطر'),'help')
  assert.equal(control("I'm 10 minutes late"),'')
})
test('Arabic interrogatives are free dialogue while negated choices remain unconfirmed and local',async()=>{
  let calls=0
  const ctx={role:'nada',locale:'ar',mode:'free',generate:async req=>{calls++;return req.example}}
  const s=(await step(initial('star'),{kind:'advance'},ctx)).state
  for(const text of ['ما الذي يلفت انتباهك في هذه الورقة؟','أشعر بشيء من الحنين، ما رأيك؟']){
    const result=await step(s,{kind:'say',text},ctx)
    assert.equal(result.revisable,true)
  }
  for(const text of ['ما ودي أفتح الرسالة','ما أبي نطوي الورقة','ما نقرأ الملاحظة','مو الحين reveal the map']){
    const result=await step(s,{kind:'say',text},ctx)
    assert.equal(result.state,s)
    assert.ok(!result.confirmation)
  }
  assert.equal(calls,2)
})
test('the PRD shop choice previews only the named item, not a guess or a negative',async()=>{
  const ctx={role:'nada',locale:'en',mode:'free',generate:async req=>req.example}
  let s=(await step(initial('shop'),{kind:'advance'},ctx)).state
  s=(await step(s,{kind:'say',text:'Ring the bell.'},ctx)).state
  const preview=await step(s,{kind:'say',text:'I’d take the bell because I want to remember the sound.'},ctx)
  assert.equal(preview.confirmation?.id,'bell')
  assert.equal(preview.state,s)
  for(const text of ['I would not take the bell.','Pack both.','قالت: خذ الجرس','Should I take the bell?']){
    const candidate=await step(s,{kind:'say',text},ctx)
    assert.equal(candidate.state.step,3)
    assert.ok(!candidate.confirmation)
  }
})
