import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {lunaRequest,cost,extract,runSamples,samples} from '../src/luna.mjs'
const usage={input_tokens:123,output_tokens:45,input_tokens_details:{cached_tokens:60,cache_write_tokens:10}}
const valid={status:'completed',model:'gpt-6-luna',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'I’m listening.'}]}],usage}
test('Luna · fixed input corpus, no tools, no state, no system-only samples',()=>{
  for(const row of samples){
    const req=lunaRequest(row.id)
    assert.equal(req.model,'gpt-6-luna')
    assert.equal(req.store,false)
    assert.equal(req.tools,undefined)
    assert.ok(Buffer.byteLength(JSON.stringify(req))<6000)
    assert.match(req.instructions,/spouse/)
    assert.ok(!['SA-48','SA-49','SA-50'].includes(row.id))
  }
  assert.throws(()=>lunaRequest('user supplied text'))
})
test('Luna · reject truncated, inconsistent cache or refusal results',()=>{
  assert.equal(cost(usage),53*100+60*10+10*125+45*500)
  assert.throws(()=>cost({...usage,input_tokens:1}))
  assert.equal(extract(valid),'I’m listening.')
  for(const data of [{...valid,status:'incomplete'},{...valid,output:[]},{...valid,model:'other'},
    {...valid,output:[{type:'function_call'}]}])assert.throws(()=>extract(data))
})
test('Luna · no resend when a paid request outcome is unknown',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sa-eval-'))
  let count=0
  const send=async()=>{count++;throw Error('uncertain')}
  await assert.rejects(runSamples({dir,send}),/uncertain/)
  await assert.rejects(runSamples({dir,send}),/UNKNOWN/)
  assert.equal(count,1)
})
test('Luna · idempotent bill, three independent repeats per case, reject invalid budgets',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'sa-billing-'))
  let calls=0
  const send=async()=>{calls++;return valid}
  await assert.rejects(runSamples({dir,send,cap:1}),/BUDGET/)
  await assert.rejects(runSamples({dir,send,cap:Infinity}),/BUDGET/)
  assert.equal(calls,0)
  const report=await runSamples({dir,send})
  const repeat=await runSamples({dir,send})
  assert.deepEqual(report,repeat)
  assert.equal(calls,samples.length*3)
  assert.equal(report.nanoUSD,cost(usage)*calls)
})
