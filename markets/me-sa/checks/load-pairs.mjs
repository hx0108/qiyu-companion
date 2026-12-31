// Synthetic-only benchmark. Rotation and language changes happen between complete pairs.
import assert from 'node:assert/strict'

export const fixtures=[
  {dimension:'REPLY_LENGTH',value:'SHORT',text:'I prefer short replies.'},
  {dimension:'RESPONSE_STYLE',value:'LISTEN_FIRST',text:'I prefer listening first.'},
  {dimension:'QUESTION_FREQUENCY',value:'FEWER',text:'I prefer fewer questions.'}
]
const values=fixtures.map(({dimension,value})=>({dimension,value}))
const ordered=xs=>xs.toSorted((a,b)=>a.dimension.localeCompare(b.dimension))
const expected=ordered(values)
export function schedule(i,mode,language){
  const slot=i%10,p=Math.floor(i/20),second=i%20>=10
  const user=slot+(mode==='soak'?Math.floor(i/720)*10:0)
  const profile=language==='sequence'?(i<900?'ar':i<1800?'en':'mixed'):language
  const lang=profile==='mixed'?((slot+p)%2?'ar':'en'):profile
  const manual=([1,2].includes(slot%4)!==!!(Math.floor(p/2)%2))!==second
  return {i,user,profile,lang,manual,second,depth:Math.min(6,mode==='soak'?p%36:p)*2,pair:p*10+slot}
}

export function validateDispatch(row,data){
  assert.equal(data.language,row.lang)
  assert.equal(data.history.length,row.depth)
  assert.deepEqual(ordered(data.preferences),row.manual?expected:[])
}

export function measurePair(a,b){
  assert.ok(!a.second&&b.second&&a.manual!==b.manual&&a.i+10===b.i)
  for(const key of ['pair','user','lang','depth','profile','fingerprint'])assert.equal(a[key],b[key])
  assert.ok(a.fingerprint&&[a.ms,b.ms,a.driver,b.driver].every(n=>Number.isFinite(n)&&n>=0))
  const [manual,zero]=a.manual?[a,b]:[b,a]
  return {profile:a.profile,lang:a.lang,manualFirst:a.manual,pair:a.pair,
    delta:manual.ms-zero.ms,driverDelta:manual.driver-zero.driver}
}

export function quantiles(list){
  assert.ok(list.length&&list.every(Number.isFinite))
  const a=list.toSorted((a,b)=>a-b)
  const p=q=>Number(a[Math.ceil(q*a.length)-1].toFixed(3))
  return {n:a.length,p50:p(.5),p95:p(.95),p99:p(.99)}
}
