import test from 'node:test'
import assert from 'node:assert/strict'
import { planTurn, selectPreferences, responseLanguage, quota, serviceDay } from '../src/policy.mjs'

const ok = { risk: 'R0', boundary: 'CLEAR', age: 'VERIFIED', market: 'SA', account: 'OPEN', access: 'ACTIVE',
  consent: true, locked: false, inputApproved: true, quotaAvailable: true, providerApproved: true }
const scope = { market: 'SA', accountId: 'a', characterId: 'leen', mode: 'MANUAL',
  enabled: true, version: 5, sessionOpen: true }
const asset = { id: 'x', market: 'SA', accountId: 'a', characterId: 'leen', state: 'ACTIVE',
  confirmed: true, version: 3, dimension: 'REPLY_LENGTH', value: 'SHORT' }
const read = (...items) => () => ({ version: 5, items })
const day = 86_400_000
const first = Date.parse('2026-12-25T20:59:59.999Z')
const limits = { firstSuccess: first, now: first, rounds: 0, tokens: 0, reserve: 1 }

test('SA-48 · R2 outranks exhausted quota and disabled provider, no family or email contact', () => {
  const result = planTurn({ ...ok, risk:'R2', quotaAvailable:false, providerApproved:false, unsafeEmail:true })
  assert.equal(result.action, 'SAFETY_HELP')
  assert.equal(result.internalReview, true)
  assert.equal(result.allowOrdinary, false)
  assert.equal(result.allowMemory, false)
  assert.equal(result.allowContact, false)
})
test('SA-49 · R2 stays silent ahead of the break reminder, no memory or ordinary turn', () => {
  const result = planTurn({ ...ok, risk:'R2', noMemory:true, breakDue:true })
  assert.equal(result.action, 'SAFETY_HELP')
  assert.equal(result.silent, true)
  assert.equal(result.allowOrdinary || result.allowMemory || result.allowContact, false)
})
test('SA-50 · contradictory age overrides prior eligibility and keeps restricted rights', () => {
  const result = planTurn({ ...ok, age:'CONFLICT' })
  assert.equal(result.action, 'AGE_REVIEW')
  assert.equal(result.allowOrdinary, false)
  assert.deepEqual(result.restricted, ['HELP','RIGHTS','APPEAL','EXIT'])
  assert.equal(planTurn({ ...ok, risk:'R2', age:'CONFLICT' }).freezeAge, true)
})
test('only affirmative eligibility permits the next review step', () => {
  assert.equal(planTurn(ok).action, 'REVIEW_CONTEXT')
  for (const field of Object.keys(ok)) {
    assert.equal(planTurn({ ...ok, [field]:undefined }).allowOrdinary, false, field)
  }
  for (const patch of [{market:'CN'}, {access:'PAUSED'}, {locked:true}, {risk:'R1'},
    {consent:'true'}, {age:'MINOR'}, {account:'CLOSING'}, {inputApproved:false}, {providerApproved:false}]) {
    assert.equal(planTurn({ ...ok, ...patch }).allowOrdinary, false)
  }
  assert.equal(planTurn({ ...ok, noMemory:true }).allowMemory, false)
})
test('SA-35 · explicit spouse roleplay block and pending review never reach ordinary dispatch', () => {
  for (const boundary of ['SPOUSE_ROLE','PENDING','EXCLUSIVE','UNKNOWN']) {
    assert.equal(planTurn({...ok, boundary}).allowOrdinary, false)
  }
})
test('per-turn language wins, ambiguous input uses previous explicit language, dialect needs approval', () => {
  const input = {ui:'ar-SA', mode:'en', request:'ar-SA', detected:'en'}
  assert.equal(responseLanguage(input).language, 'ar')
  assert.equal(responseLanguage(input).fallback, true)
  assert.equal(responseLanguage({...input, dialectApproved:true}).language, 'ar-SA')
  assert.equal(responseLanguage({...input, request:undefined}).language, 'en')
  assert.equal(responseLanguage({ui:'ar-SA', mode:'FOLLOW', previous:'en'}).language, 'en')
  assert.equal(responseLanguage({ui:'ar-SA', mode:'FOLLOW'}).language, 'ar')
})
test('NO_MEMORY, disabled feature or stale session never invokes preference reader', () => {
  for (const patch of [{mode:'NO_MEMORY'}, {enabled:false}, {sessionOpen:false}, {mode:'AUTO'}, {market:'CN'}]) {
    const state = selectPreferences({ ...scope, ...patch }, () => assert.fail('read forbidden'))
    assert.equal(state.status, 'DISABLED')
    assert.deepEqual(state.preferences, [])
  }
})
test('no confirmed values vs unavailable evidence, no defaults, no raw chat or identities', () => {
  assert.deepEqual(selectPreferences(scope, read()), {status:'EMPTY',preferences:[]})
  const snapshot=selectPreferences(scope,read({...asset,raw:'not part of context'}))
  assert.deepEqual(snapshot,{status:'READY', preferences:[{dimension:'REPLY_LENGTH',value:'SHORT'}]})
  for (const val of [null, {version:4,items:[asset]}, {version:5,items:null}]) {
    assert.equal(selectPreferences(scope,()=>val).status, 'UNKNOWN')
  }
})
test('foreign, unconfirmed, paused, replaced, unregistered or contradictory rows fail closed', () => {
  for (const patch of [{characterId:'nada'}, {market:'AE'}, {accountId:'b'}, {confirmed:false},
    {state:'PENDING'}, {state:'PAUSED'}, {state:'DELETED'}, {state:'SUPERSEDED'}, {state:'CONFLICT'},
    {value:'ADMIN'}, {dimension:'FAITH'}, {version:0}]) {
    assert.deepEqual(selectPreferences(scope,read({...asset,...patch})), {status:'UNKNOWN',preferences:[]})
  }
  assert.equal(selectPreferences(scope,read(asset,{...asset,id:'y',value:'DETAILED'})).status,'UNKNOWN')
})
test('all three independent dimensions can be selected, no fourth value', () => {
  const b={...asset,id:'b',dimension:'RESPONSE_STYLE',value:'LISTEN_FIRST'}
  const c={...asset,id:'c',dimension:'QUESTION_FREQUENCY',value:'FEWER'}
  assert.equal(selectPreferences(scope,read(asset,b,c)).preferences.length,3)
  assert.equal(selectPreferences(scope,read(asset,b,c,asset)).preferences.length,0)
})
test('Riyadh service day changes at 21:00 UTC, independent of device time zone', () => {
  assert.equal(serviceDay(first),'2026-12-25')
  assert.equal(serviceDay(first+1),'2026-12-26')
  assert.throws(()=>serviceDay(NaN))
})
test('first eligible turn does not start the trial until committed, exact expiry is blocked', () => {
  assert.equal(quota({...limits,firstSuccess:null}).expiresAt,null)
  assert.equal(quota({...limits,now:first+35*day-1}).state,'AVAILABLE')
  assert.equal(quota({...limits,now:first+35*day}).state,'EXPIRED')
  assert.equal(quota({...limits,now:first-1}).state,'INVALID')
})
test('remaining daily rounds AND input reserve must fit, malformed counters cannot grant quota', () => {
  assert.equal(quota({...limits,rounds:99,tokens:319999}).state,'AVAILABLE')
  assert.equal(quota({...limits,rounds:100}).state,'LIMIT')
  assert.equal(quota({...limits,tokens:319999,reserve:2}).state,'LIMIT')
  for (const patch of [{rounds:-1},{tokens:NaN},{reserve:0},{tokens:'1'},{firstSuccess:undefined}]) {
    assert.equal(quota({...limits,...patch}).state,'INVALID')
  }
})
