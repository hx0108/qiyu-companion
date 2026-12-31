'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {AsyncLocalStorage}=require('node:async_hooks');
const {createShardPlan,resolveShardAccount,createSyntheticAuth}=require('../scripts/write-benchmark-shards');
test('measurement accounts stay within quota and are separate from warmup',()=>{
 const plan=createShardPlan({requests:200,warmup:20,limit:100});
 const counts=new Map(); for(const shard of plan.measurement) counts.set(shard,(counts.get(shard)||0)+1);
 assert.deepEqual([...counts.values()],[100,100]);
 assert.ok(plan.warmup.every(shard=>!counts.has(shard)));
});
test('synthetic authentication maps each token to exactly its own account',async()=>{
 const auth=createSyntheticAuth([['synthetic-bench-a','account-a'],['synthetic-bench-b','account-b']]);
 assert.equal(await auth.resolveAccessToken('synthetic-bench-a'),'account-a');
 assert.equal(await auth.resolveAccessToken('synthetic-bench-b'),'account-b');
 assert.equal(await auth.resolveAccessToken('other'),null);
 assert.throws(()=>createSyntheticAuth([['synthetic-bench-a','a'],['synthetic-bench-a','b']]),/INVALID_BENCHMARK_IDENTITIES/);
});
test('overlapping requests keep their own account and reject unknown identities',async()=>{
 const als=new AsyncLocalStorage(),allowed=new Set(['a','b']);
 const request=accountId=>als.run({accountId},async()=>{await new Promise(resolve=>setImmediate(resolve));return resolveShardAccount(als.getStore(),allowed);});
 assert.deepEqual(await Promise.all([request('a'),request('b')]),['a','b']);
 assert.throws(()=>resolveShardAccount({accountId:'other'},allowed),/UNKNOWN_BENCHMARK_ACCOUNT/);
});
test('synthetic HTTP tokens cannot read another account conversation',async t=>{
 const {createApp}=require('../src/app'),{DevelopmentStore}=require('../src/domain/store');
 const store=new DevelopmentStore();
 const alice=store.accounts.get('acct_dev_alice'),bob=store.accounts.get('acct_dev_bob');
 for(const account of [alice,bob]){account.age_status='AGE_PASS';account.required_notice.displayed_at=new Date().toISOString();}
 store.conversations.set('benchmark-alice',{conversation_id:'benchmark-alice',account_id:'acct_dev_alice',character_id:alice.active_character_id});
 const auth=createSyntheticAuth([['synthetic-bench-a','acct_dev_alice'],['synthetic-bench-b','acct_dev_bob']]);
 const server=createApp({store,trialAuth:auth});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const request=token=>fetch(`http://127.0.0.1:${server.address().port}/api/v1/conversations/benchmark-alice/messages`,{headers:{authorization:`Bearer ${token}`}});
 const [own,other]=await Promise.all([request('synthetic-bench-a'),request('synthetic-bench-b')]);
 assert.equal(own.status,200);assert.equal(other.status,404);
});
