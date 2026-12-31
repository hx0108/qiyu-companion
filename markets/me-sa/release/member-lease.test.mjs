import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {holdMemberRelease} from './member-start.mjs'

function harness(result){
  const events=[]
  const session=new EventEmitter()
  session.query=async sql=>{
    assert.equal(sql,'select pg_try_advisory_lock_shared(7182,42) as held')
    events.push('lock')
    if(result instanceof Error)throw result
    return {rows:[{held:result}]}
  }
  session.release=destroy=>{assert.equal(destroy,true);events.push('destroy')}
  const hold=()=>holdMemberRelease({connect:async()=>session},()=>events.push('stop'))
  return {session,events,hold}
}
test('maintenance blocks a fresh boot and a failed lock call does not return its session to the pool',async()=>{
  for(const response of [false,null,'true',new Error('SQL')]){
    const {events,hold}=harness(response)
    await assert.rejects(hold)
    assert.deepEqual(events,['lock','destroy'])
  }
})
test('idle member process retains the shared lease until drain and stops on database loss',async()=>{
  for(const error of [false,true]){
    const {events,hold,session}=harness(true)
    const close=await hold()
    assert.deepEqual(events,['lock'])
    if(error)session.emit('error',new Error('disconnected'))
    close()
    close()
    assert.deepEqual(events,error?['lock','stop','destroy']:['lock','destroy'])
  }
})
