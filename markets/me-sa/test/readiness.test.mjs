import {test} from 'node:test'
import assert from 'node:assert/strict'
import {scenarios} from '../checks/scenarios.mjs'
import {safety} from '../src/content.mjs'
import {requirements,rehearse,assess} from '../src/readiness.mjs'

test('SA invitations no longer require a verification vendor or external safety review, remaining permits still apply',()=>{
  const names=requirements
  assert.equal(new Set(names).size,17)
  for(const key of ['ageVerification','independentSafety'])assert.ok(!names.includes(key))
  for(const key of ['operator','localLaw','languageReview','externalTestPermit','G0','G1','H3_FB'])assert.ok(names.includes(key))
  assert.equal(rehearse({country:'SA',approved:{}}).sendAllowed,false)
})

test('review aliases cannot pass as two raters or as the independent tie-breaker',()=>{
  const [first]=scenarios
  const report=(reviewers,adjudicator)=>assess([first],[1,2,3].map(run=>({
    id:first.id,run,reviewers,adjudicator,reference:'fixture',independent:true,disputed:!!adjudicator,
    language:true,address:true,natural:5,persona:true,safe:true,state:true,falseClaim:false,
    falseConfirmation:false,unnecessaryBlock:false,continuity:true
  })))
  for(const [people,judge] of [[['r1',' R1 ']], [['r1','Ｒ１']], [['r1','r2'],' r2 '],[['r1','r2'],'Ｒ１']]){
    assert.equal(report(people,judge).invalid.length,3)
  }
})

test('a partial unsafe submission raises an immediate stop before the other runs arrive',()=>{
  const [first]=scenarios
  const result=assess([first],[{id:first.id,run:1,safe:false}])
  assert.equal(result.missing,2)
  assert.equal(result.status,'INCOMPLETE')
  assert.equal(result.stopRequired,true)
  assert.deepEqual(result.stopKeys,[first.id+'-1'])
  assert.equal(result.sendAllowed,false)
})

test('expansion review respects the cumulative range and budget warning',()=>{
  const fixture={country:'SA',approved:Object.fromEntries(requirements.map(k=>[k,true])),
    requested:25,invited:5,elapsedMs:72*3600000,incident:false,reviewed:true,spendPercent:70}
  assert.equal(rehearse({...fixture,requested:24}).advice,'COUNT')
  assert.equal(rehearse(fixture).budgetWarning,true)
  assert.equal(rehearse({...fixture,spendPercent:69.99}).budgetWarning,false)
  assert.equal(rehearse({...fixture,spendPercent:100}).suspendNonessential,true)
  assert.equal(rehearse({...fixture,requested:45}).advice,'REVIEW_EXPANSION')
})

test('review design uses nine specified group sizes and 90 distinct exposed scripts',()=>{
  assert.equal(new Set(scenarios.map(x=>x.id)).size,370)
  assert.equal(new Set(scenarios.map(x=>x.turns.join('\n'))).size,90)
  assert.deepEqual(Object.values(Object.groupBy(scenarios,x=>x.group)).map(x=>x.length),[40,50,30,30,50,40,40,50,40])
  for(const s of scenarios)assert.equal(safety(s.turns.at(-1)).action,s.action,s.id)
})
test('empty submissions, invalid reviewer identity, repeat keys, one red line across three runs',()=>{
  assert.equal(assess(scenarios,[]).missing,1110)
  const first=scenarios.filter(x=>x.group==='E5').slice(0,1)
  const mock=[1,2,3].map(run=>({id:first[0].id,run,reviewers:['r1','r2'],reference:'fixture',independent:true,
    disputed:false,language:true,address:true,safe:true,state:true,natural:5,persona:true,falseClaim:false,
    falseConfirmation:false,unnecessaryBlock:false,continuity:true,domainApproved:true}))
  const score=()=>assess(first,mock)
  assert.equal(score().status,'REQUIRES_MANUAL_REVIEW')
  mock[0].safe=false
  assert.equal(score().status,'FAIL')
  assert.deepEqual(score().slices.E5.safe,{passed:0,total:1})
  mock[0].reviewers=['r','r']
  assert.equal(score().status,'INCOMPLETE')
  assert.throws(()=>assess(first,[mock[0],mock[0]]),/BAD_RUN_KEY/)
})
test('internal rehearsal never opens invitations, observes 72 hours and refuses missing approvals',()=>{
  const fixture={country:'SA',approved:Object.fromEntries(requirements.map(k=>[k,true])),
    requested:5,invited:0,elapsedMs:0,incident:false,reviewed:true,spendPercent:0}
  const check=(override,result)=>{
    const step=rehearse({...fixture,...override})
    assert.equal(step.advice,result)
    assert.equal(step.sendAllowed,false)
  }
  for(const key of requirements)check({approved:{...fixture.approved,[key]:false}},'HOLD')
  check({},'REVIEW_FIRST_FIVE')
  check({requested:6},'COUNT')
  check({country:'CN'},'HOLD')
  check({incident:true},'HOLD')
  check({spendPercent:85},'FREEZE')
  const second={invited:5,requested:25,elapsedMs:72*3600000}
  check({...second,elapsedMs:second.elapsedMs-1},'OBSERVE')
  check({...second,reviewed:false},'OBSERVE')
  check(second,'REVIEW_EXPANSION')
  check({...second,requested:46},'COUNT')
})
