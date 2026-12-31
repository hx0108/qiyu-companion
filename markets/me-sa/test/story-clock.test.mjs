import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createStories,emptyProfile} from '../src/story/service.mjs'
import {serviceDay} from '../src/policy.mjs'

const start=Date.parse('2026-12-28T23:59:59.900+03:00')
async function scenario(change){
  const profile=emptyProfile()
  const user={display:'fixture',eligible:true,personaVersion:1,privateUsage:{rounds:0,tokens:0},epoch:1,role:'nada'}
  let at=start,calls=0,attempt=false
  const service=createStories({
    now:()=>at,
    async transact(_,work){
      const reserved=profile.lines.some(x=>x.pending)
      const result=await work(profile,user)
      if(attempt&&result.deferred)at=start+20
      // Simulate the interval after the eligibility query but before COMMIT returns.
      if(attempt&&reserved&&typeof result==='boolean')at=start+change.before
      return result
    },
    channel:{market:'sa',live:false,async generate(_,request){
      calls++
      if(attempt)at=start+change.after
      return request.example
    }}
  })
  const invoke=(path,body)=>service({session:'test',method:body?'POST':'GET',path,
    key:body?.id??randomUUID(),body,locale:'en'})
  const {version,notice}=(await invoke('/stories')).body.consent
  assert.equal((await invoke('/story-consents',{allowed:true,expected:0,version,notice,locale:'en'})).status,200)
  const root=await invoke('/story-roots',{storyKey:'star',revision:1,storyConsentRevision:1,personaVersion:1})
  assert.equal(root.status,201)
  const path='/story-lines/'+root.body.lineId
  const text=()=>({id:randomUUID(),kind:'TEXT',expectedVersion:1,settingsRevision:1,uiLocale:'en',text:'A small kite.'})
  const body=text()
  attempt=true
  const result=await invoke(path+'/turns',body)
  // Capture the charge before the next service-day read prunes the in-memory day view.
  const charges=structuredClone(profile.usage)
  attempt=false
  assert.equal(calls,change.sends,'dispatch count')
  at=start+60000
  assert.equal((await invoke(path+'/turns',body)).body.state,result.body.state)
  assert.equal(calls,change.sends,'no dispatch on replay')
  const view=(await invoke(path)).body
  assert.ok(!view.pendingTurnId)
  assert.equal(view.remaining,100)
  if(change.commit){
    assert.equal(result.body.state,'COMMITTED')
    assert.equal(charges.length,1)
    assert.equal(charges[0].day,serviceDay(start))
    assert.ok(charges[0].committed)
    return
  }
  assert.equal(result.body.state,'CANCELLED')
  assert.equal(charges.length,0)
  assert.equal(profile.usage.length,0)
  assert.equal(view.version,1)
  assert.ok(!view.lines.some(x=>x.turnId===body.id))
  assert.equal((await invoke(path+'/turns',text())).body.state,'COMMITTED')
  assert.equal(calls,change.sends+1,'fresh request after recovery')
  assert.equal((await invoke(path)).body.remaining,99)
}
test('story stops dispatch if the clock rolls back 9ms during the final transaction even within the service day',
  ()=>scenario({before:11,after:40,sends:0}))
test('story stops dispatch if the Riyadh day changes while the final guard transaction commits',
  ()=>scenario({before:105,after:125,sends:0}))
test('story does not send an expired reservation after a delayed transaction commit',
  ()=>scenario({before:30001,after:30020,sends:0}))
test('story rejects a late candidate when the clock goes behind the dispatch instant, without charging or resending',
  ()=>scenario({before:30,after:21,sends:1}))
test('a story dispatched before midnight is charged only against the original service day',
  ()=>scenario({before:30,after:125,sends:1,commit:true}))
