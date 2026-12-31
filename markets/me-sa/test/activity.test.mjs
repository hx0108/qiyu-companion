import test from 'node:test'
import assert from 'node:assert/strict'
import {advanceActivity} from '../src/activity.mjs'

function createAccount(){
  let row={last_active:null,active_ms:0,reminder_seq:0}
  let data
  const seq=new Map()
  return (time,key,continuous=true,tick=(seq.get(key)??0)+1)=>{
    seq.set(key,tick)
    const result=advanceActivity(row,data,{key,tick,continuous},time)
    if(result){
      data=result.data
      row={last_active:time,active_ms:result.active,reminder_seq:result.sequence}
    }
    return row.active_ms
  }
}
test('A later span may fill holes behind the high water mark without double counting',()=>{
  const beat=createAccount()
  assert.equal(beat(0,'a'),0)
  assert.equal(beat(1000,'b'),0)
  assert.equal(beat(2000,'b'),1000)
  assert.equal(beat(3000,'b',false),1000)
  assert.equal(beat(4000,'b'),2000)
  assert.equal(beat(5000,'a'),5000)
  assert.equal(beat(5500,'b'),5500)
  assert.equal(beat(5555,'b',true,4),5500)
})
test('Time from concurrent pages matches an independent millisecond coverage oracle',()=>{
  const beat=createAccount()
  const filled=new Set(),prev=new Map()
  let time=0
  for(let i=0;i<2500;i++){
    const key='p'+((i*i+3*i+1)%13)
    const continuous=i%7!==2
    if(continuous&&prev.has(key))for(let p=prev.get(key);p<time;p++)filled.add(p)
    prev.set(key,time)
    assert.equal(beat(time,key,continuous),filled.size)
    time+=i%17
  }
})
test('Only the same active page may extend a span, after five minutes a new interval starts',()=>{
  const beat=createAccount()
  assert.equal(beat(100,'a'),0)
  assert.equal(beat(300100,'a'),300000)
  assert.equal(beat(599999,'b'),300000)
  assert.equal(beat(600101,'a'),300000)
  assert.equal(beat(900102,'a'),0)
  assert.throws(()=>beat(900101,'a'),/CLOCK/)
})
