import test from 'node:test'
import assert from 'node:assert/strict'
import {schedule,measurePair,validateDispatch,fixtures,quantiles} from '../checks/load-pairs.mjs'

test('the 2 hour load holds 10 active, pairs the same history in the same language and exercises all 50 users',()=>{
  const rows=Array.from({length:3600},(_,i)=>schedule(i,'soak','sequence'))
  assert.equal(new Set(rows.map(r=>r.user)).size,50)
  const orders={},pairs=new Set()
  for(let i=0;i<rows.length;i+=10){
    const block=rows.slice(i,i+10)
    assert.equal(new Set(block.map(r=>r.user)).size,10)
    assert.equal(block.filter(r=>r.manual).length,5)
  }
  for(const row of rows){
    if(row.second)continue
    const other=rows[row.i+10]
    assert.equal(other.user,row.user)
    assert.equal(other.depth,row.depth)
    assert.equal(other.lang,row.lang)
    assert.equal(other.pair,row.pair)
    assert.equal(other.profile,row.profile)
    assert.ok(other.second&&row.manual!==other.manual)
    const key=row.profile+'-'+row.lang
    orders[key]??=[0,0]
    orders[key][Number(row.manual)]++
    pairs.add(row.pair)
  }
  assert.equal(pairs.size,1800)
  assert.deepEqual(orders,{'ar-ar':[225,225],'en-en':[225,225],'mixed-ar':[225,225],'mixed-en':[225,225]})
  for(const k of ['ar','en','mixed']) {
    const sample=Array.from({length:600},(_,i)=>schedule(i,'burst',k))
    assert.equal(new Set(sample.map(x=>x.pair)).size,300)
    assert.equal(new Set(sample.map(x=>x.user)).size,10)
    assert.equal(sample.filter(x=>x.manual&&!x.second).length,150)
  }
})

test('adapter requires exact zero or three preferences and the scheduled history and language',()=>{
  const row=schedule(1,'burst','ar')
  const data={language:'ar',history:[],preferences:fixtures.map(({dimension,value})=>({dimension,value})).reverse()}
  const yes={...row,manual:true},no={...row,manual:false}
  validateDispatch(yes,data)
  validateDispatch(no,{...data,preferences:[]})
  for(const bad of [{language:'en'},{preferences:[]},{preferences:data.preferences.slice(1)},
    {preferences:[data.preferences[0],data.preferences[0],data.preferences[1]]},{history:[{},{}]}]){
    assert.throws(()=>validateDispatch(yes,{...data,...bad}))
  }
  assert.throws(()=>validateDispatch(no,data))
})

test('signed deltas are always manual minus zero and never cross mismatched requests',()=>{
  const a={...schedule(0,'burst','ar'),ms:68,fingerprint:'same',driver:50}
  const b={...schedule(10,'burst','ar'),ms:8,fingerprint:'same',driver:7}
  assert.equal(a.manual,false)
  assert.equal(measurePair(a,b).delta,-60)
  assert.equal(measurePair({...a,manual:true},{...b,manual:false}).delta,60)
  assert.equal(measurePair(a,b).driverDelta,-43)
  for(const other of [{manual:false},{user:11},{lang:'en'},{depth:3},{fingerprint:'different'},
    {ms:NaN},{second:false},{pair:99}])assert.throws(()=>measurePair(a,{...b,...other}))
  assert.deepEqual(quantiles([70,-1,0,1,2]),{n:5,p50:1,p95:70,p99:70})
})
