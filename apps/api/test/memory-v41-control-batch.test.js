'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const adapter=require('../src/persistence/postgres-memory-v41');
const scope=require('../src/domain/memory-v41-scope');

function setup(t,n,miss=false){
  const id=randomUUID(),roles=[randomUUID(),randomUUID()],calls=[];
  for(const [key,value] of Object.entries({QIYU_MEMORY_V41_MODE:'isolated',QIYU_MEMORY_V41_ACCOUNTS:id})){
    const saved=process.env[key];
    t.after(()=>{if(saved===undefined)delete process.env[key];else process.env[key]=saved;});
    process.env[key]=value;
  }
  const s={memoryV41Loaded:true,accountId:id,memoryV41Lock:4,characters:new Map(roles.map(r=>[r,{account_id:id}])),
    client:{async query(q,v){
      calls.push({q,v});
      if(q.startsWith('UPDATE memory_v41_scope'))return {rowCount:1,rows:[{lock_version:5}]};
      return {rowCount:q.includes('jsonb_to_recordset')?n-Number(miss):1};
    }}};
  const p=scope.state(s,id);
  for(let i=0;i<n;i++){
    const k=randomUUID();
    p.controls.set(k,{control_id:k,character_id:roles[i%2],version:i+1,active:true,kind:'SUPPRESS'});
  }
  s.memoryV41Before=structuredClone(p);
  for (const c of p.controls.values()){c.active=false;c.version++;p.revision++;}
  return {s,id,calls,p};
}

test('W12 bulk control release takes a header lock and one conditional write for all 50 changes',async t=>{
  const {s,id,calls}=setup(t,50);
  await adapter.flush(s);
  assert.equal(calls.length,2);
  const {q,v}=calls[1];
  assert.match(q,/jsonb_to_recordset/);
  assert.equal(v[0],id);
  const batch=JSON.parse(v[1]);
  assert.equal(batch.length,50);
  assert.equal(new Set(batch.map(x=>x.id)).size,50);
  assert.equal(new Set(batch.map(x=>x.character_id)).size,2);
  assert.ok(batch.every(r=>r.before.active && !r.after.active && r.id===r.after.control_id && r.after.version===r.before.version+1));
  assert.equal(s.memoryV41Lock,5);
  await adapter.flush(s);
  assert.equal(calls.length,2);
});
test('W12 a missing or stale control aborts the entire release without advancing the local snapshot',async t=>{
  const {s}=setup(t,10,true);
  await assert.rejects(adapter.flush(s),{status:409,code:'MEMORY_CONTEXT_CHANGED'});
  assert.equal(s.memoryV41Lock,4);
  assert.ok([...s.memoryV41Before.controls.values()].every(c=>c.active));
});
test('W12 a foreign role must never enter a batch',async t=>{
  const {s,p,calls}=setup(t,4);
  [...p.controls.values()][1].character_id=randomUUID();
  await assert.rejects(adapter.flush(s),{status:409,code:'MEMORY_CONTEXT_CHANGED'});
  assert.ok(!calls.some(r=>r.q.includes('memory_v41_controls')));
});
