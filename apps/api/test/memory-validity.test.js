'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { bindAssetClock, withinAssetWindow, activationDelay } = require('../src/domain/memory-validity');

const base = Date.parse('2026-12-20T12:00:00Z');
const time = offset => new Date(base + offset).toISOString();

test('candidate deadline survives a snapshot reload without affecting later or unrelated candidates', t => {
  const {bindRetentionClock,candidateExpired}=require('../src/domain/memory-validity');
  let tick=100;
  t.mock.method(performance,'now',()=>tick);
  const pool={};
  function read(at,until,owner=pool) {
    const row={expires_at:new Date(base+until)};
    bindRetentionClock({conversations:new Map(),messages:new Map(),conversationSummaries:new Map(),
      candidates:new Map([['c',row]])},owner,time(at));
    return candidateExpired(row,base);
  }
  assert.equal(read(1200,1200),true);
  tick+=80;
  assert.equal(read(0,1280),true);
  assert.equal(read(0,1281),false);
  assert.equal(read(0,1200,{}),false);
  assert.equal(candidateExpired({}),true);
  assert.equal(candidateExpired({expires_at:'invalid'}),true);
});

test('retention survives a database snapshot reload and a rollback without leaking a fast application clock', t => {
  const { bindRetentionClock, retentionExpired } = require('../src/domain/memory-validity');
  let tick = 0;
  t.mock.method(performance, 'now', () => tick);
  const owner = {};
  function load(at, until) {
    const row = { retention_expires_at: new Date(base + until) };
    const store = { conversations:new Map(), messages:new Map([['m',row]]), conversationSummaries:new Map() };
    bindRetentionClock(store, owner, time(at));
    return row;
  }
  assert.equal(retentionExpired(load(0, 1200), base + 4000), true);
  assert.equal(retentionExpired(load(0, 1200), base), false);
  assert.equal(retentionExpired(load(1200, 1200), base), true);
  tick += 300;
  assert.equal(retentionExpired(load(0, 1500), base), true);
  assert.equal(retentionExpired(load(0, 1501), base), false);
});

for (const source of ['conversation', 'recent', 'summary']) {
  test('a rolled back clock cannot revive a retained '+source+' on a provider retry', t => {
    const { createOutboundMemoryGuard, VERIFY_OUTBOUND } = require('../src/domain/memory-reference-service');
    let wall = base, tick = 10;
    t.mock.method(Date, 'now', () => wall);
    t.mock.method(performance, 'now', () => tick);
    const account = { account_id:'a', account_status:'OPEN', revocation_epoch:0 };
    const c = { account_id:'a', conversation_id:'c', character_id:'r', status:'OPEN' };
    const m = { conversation_id:'c', message_id:'m' };
    const s = { account_id:'a', conversation_id:'c', summary_id:'s', text:'合成摘要',
      revocation_epoch:0, state:'ACTIVE', source_from_id:'m', source_to_id:'m' };
    const target = { conversation:c, recent:m, summary:s }[source];
    target.retention_expires_at = time(600);
    const store = { accounts:new Map([['a',account]]), conversations:new Map([['c',c]]),
      characters:new Map([['r',{ account_id:'a', status:'ACTIVE', version:1 }]]),
      messages:new Map([['m',m]]), conversationSummaries:new Map([['s',s]]) };
    const pack = createOutboundMemoryGuard(store,account,c,null)({
      unsummarized_context:[], recent_context:[m], conversation_summary:source==='summary'?s:null
    },[],[m]);
    assert.doesNotThrow(() => pack[VERIFY_OUTBOUND]());
    wall -= 1000;
    tick += 599;
    assert.doesNotThrow(() => pack[VERIFY_OUTBOUND]());
    tick++;
    assert.throws(() => pack[VERIFY_OUTBOUND](), {code:'MEMORY_CONTEXT_CHANGED'});
  });
}
function loaded(start, end = null, immediate = true) {
  const asset = { state:'ACTIVE', character_id:'role', valid_from:time(start), valid_until:end == null ? null : time(end) };
  bindAssetClock(asset, { observed_at:time(0), started:start <= 0, immediate });
  return asset;
}

test('committed revisions survive application clock rollback without exposing a scheduled version', () => {
  for (const shift of [740,1120,60000]) {
    const revision = loaded(-10);
    assert.equal(withinAssetWindow(revision, base - shift), true);
    assert.equal(withinAssetWindow(loaded(1000,null,false), base + shift), false);
    assert.equal(withinAssetWindow(loaded(-2000,0),base-shift), false);
    assert.equal(withinAssetWindow(loaded(-2000,500),base+shift), false);
    assert.equal(Object.hasOwn(revision,'observed_at'),false);
    assert.equal(JSON.stringify(revision).includes('started'),false);
    revision.valid_from=time(1);
    assert.equal(withinAssetWindow(revision,base-shift),false);
  }
});

test('only the affected role waits for the database to catch up, never a future schedule or deleted item', () => {
  const pending = loaded(740);
  const store = { assets:new Map([['pending',pending],['scheduled',loaded(60000,null,false)],['current',loaded(-2)]]) };
  assert.equal(activationDelay(store, 'role'),740);
  assert.equal(activationDelay(store, 'other'),0);
  assert.equal(withinAssetWindow(pending, base+1200),false);
  pending.state = 'DELETED';
  assert.equal(activationDelay(store, 'role'),0);
  assert.equal(withinAssetWindow({valid_from:time(1)},base),false);
  assert.equal(withinAssetWindow({valid_from:'bad'},base),false);
  assert.equal(withinAssetWindow({valid_until:time(0)},base),false);
});

test('expired assets stay out after database reload and joint clock rollback without mixing pools',t=>{
  let tick=1;
  t.mock.method(performance,'now',()=>tick);
  const pool={};
  function reload(owner,at,until=5000) {
    const asset={valid_from:time(-1000),valid_until:time(until)};
    bindAssetClock(asset,{observed_at:time(at),started:true,immediate:true},owner);
    return asset;
  }
  assert.equal(withinAssetWindow(reload(pool,0),base),true);
  assert.equal(withinAssetWindow(reload(pool,5000),base+5000),false);
  assert.equal(withinAssetWindow(reload(pool,3500),base+3500),false);
  assert.equal(withinAssetWindow(reload(pool,3500,8000),base+3500),true);
  assert.equal(withinAssetWindow(reload({},3500),base+3500),true);
  const stillOpen=reload(pool,3500,8000);
  tick+=3000;
  assert.equal(withinAssetWindow(stillOpen,base+3500),false);
  assert.equal(withinAssetWindow(reload(pool,3500,8000),base+3500),false);
});

test('a local asset deadline retains milliseconds and elapsed time even without an intermediate read',t=>{
  let tick=100;
  t.mock.method(performance,'now',()=>tick);
  const asset={valid_until:new Date(base+739)};
  assert.equal(withinAssetWindow(asset,base),true);
  tick+=738;
  assert.equal(withinAssetWindow(asset,base-2000),true);
  tick++;
  assert.equal(withinAssetWindow(asset,base-2000),false);
});

test('a single application read cannot advance the shared database clock for unrelated assets',t=>{
  t.mock.method(performance,'now',()=>1);
  const pool={};
  function read(id) {
    const asset={asset_id:id,valid_until:time(5000)};
    bindAssetClock(asset,{observed_at:time(0),started:true},pool);
    return asset;
  }
  const a=read('a');
  assert.equal(withinAssetWindow(a,base+8000),false);
  assert.equal(withinAssetWindow(a,base),false);
  assert.equal(withinAssetWindow(read('b'),base),true);
});

test('a database clock rollback releases the account lock before one retry and never repeats provider work', async t => {
  const { PostgresStore, PostgresRequestStore } = require('../src/persistence/postgres-store');
  const events = [];
  const store = new PostgresStore({pool:{
    async connect() {
      events.push('connect');
      return {
        async query(sql) { if (['ROLLBACK','COMMIT'].includes(sql)) events.push(sql); return {rows:[]}; },
        release() { events.push('release'); }
      };
    }
  }});
  let snapshots;
  t.mock.method(PostgresRequestStore, 'load', async () => ({
    conversations:new Map([['chat',{character_id:'role'}]]),
    assets:new Map([['item',loaded(snapshots.shift())]]),
    entitlementLedgers:new Map(), subscriptions:new Map(), next() { throw new Error('unexpected write'); },
    mediaJobs:new Map(), async flush() { events.push('flush'); }
  }));
  const send = (scope = {shareGrantScope:{conversationId:'chat'}}) => store.withAccountTransaction('5430fb19-0353-4fef-b885-1042ca0afbc4',
    async () => { events.push('send'); return 'ok'; }, scope);
  const rollback = ['connect','ROLLBACK','release'];
  snapshots = [2,-1];
  assert.equal(await send(),'ok');
  assert.deepEqual(events.splice(0),[...rollback,'connect','send','flush','COMMIT','release']);
  snapshots = [2,-1];
  assert.equal(await send({memoryReadScope:{characterId:null}}),'ok');
  assert.deepEqual(events.splice(0),[...rollback,'connect','send','flush','COMMIT','release']);
  for (const offsets of [[2,2],[2100]]) {
    const expected = offsets.flatMap(() => rollback);
    snapshots = offsets;
    await assert.rejects(send,{code:'MEMORY_CONTEXT_CHANGED',status:409});
    assert.deepEqual(events.splice(0),expected);
  }
});

test('empty roles avoid the recall join while indexed roles still use the full eligibility query', async t => {
  const { PostgresRequestStore } = require('../src/persistence/postgres-store');
  const id = '5430fb19-0353-4fef-b885-1042ca0afbc4';
  const characterId = 'a291b9a4-90b1-40aa-a7bd-386c00bb7e9c';
  const previous = process.env;
  process.env = { ...previous, QIYU_MEMORY_V3_MODE:'active', QIYU_MEMORY_V3_ACCOUNTS:id, QIYU_MEMORY_V3_RECALL:'on' };
  t.after(() => { process.env = previous; });
  let present = false;
  const calls = [];
  const store = new PostgresRequestStore({async query({name,values}) {
    calls.push(name);
    assert.deepEqual(values.slice(0,2),[id,characterId]);
    return {rows:[name==='qiyu-memory-evidence-v1' ? {present} : {topicAssets:[],threads:[{asset_id:'verified'}]}]};
  }}, id);
  const read = () => store.loadMemoryV3Recall({accountId:id,characterId});
  assert.deepEqual(await read(),{topicAssets:[],threads:[]});
  assert.deepEqual(calls.splice(0),['qiyu-memory-evidence-v1']);
  present=true;
  assert.equal((await read()).threads[0].asset_id,'verified');
  assert.deepEqual(calls,['qiyu-memory-evidence-v1','qiyu-memory-v3-recall-v5']);
});

test('message chronology cannot run backwards inside one conversation', () => {
  const { nextTurnTime } = require('../src/domain/memory-validity');
  const messages = new Map([
    ['foreign',{conversation_id:'other',created_at:time(80000)}],
    ['newer',{conversation_id:'chat',created_at:time(1120)}],
    ['older',{conversation_id:'chat',created_at:time(-20)}]
  ]);
  assert.equal(nextTurnTime({messages},'chat',base),time(1121));
  messages.get('newer').created_at=new Date(time(740));
  assert.equal(nextTurnTime({messages},'chat',base),time(741));
  messages.get('newer').created_at=time(1120);
  assert.equal(nextTurnTime({messages},'chat',base + 1200),time(1200));
  assert.equal(nextTurnTime({messages},'chat',base + 1120),time(1121));
  assert.throws(() => nextTurnTime({messages},'other',base),{code:'MEMORY_CONTEXT_CHANGED'});
});

test('initial extraction after clock rollback releases the lock, revalidates, and never accelerates leases', async () => {
  const { runAutomaticMemoryBatch } = require('../src/domain/automatic-memory-v2');
  let reads=0, claims=0, released=0;
  const store = { async withAutomaticMemoryTransaction(id, callback) {
    assert.equal(reads,released);
    const result=await callback({client:{async query(sql) {
      if(sql.includes('pg_try_advisory_xact_lock')) {
        reads++;
        return {rows:[{acquired:true,delay_ms:reads===1 ? 3 : 0}]};
      }
      if(sql.includes('WITH head')) claims++;
      return {rows:[]};
    }}});
    released++;
    return result;
  }};
  const result=await runAutomaticMemoryBatch({store,accountId:'local',mode:'active',extract:()=>assert.fail('no work')});
  assert.deepEqual(result,[]);
  assert.deepEqual({reads,claims,released},{reads:2,claims:1,released:2});
});

test('a clock step while the provider runs reopens only finalization and preserves revocation checks', async t => {
  const { PostgresStore, PostgresRequestStore } = require('../src/persistence/postgres-store');
  const dispatch = require('../src/persistence/postgres-turn-dispatch');
  const events=[];
  const store = new PostgresStore({pool:{async connect() {
    return { async query(sql) {
      if (['ROLLBACK','COMMIT'].includes(sql)) events.push(sql);
      return {rows:[]};
    }, release() { events.push('release'); }};
  }}});
  const steps=[-1,1,-1];
  t.mock.method(PostgresRequestStore,'load',async()=>({
    conversations:new Map([['chat',{character_id:'role'}]]),
    assets:new Map([['item',loaded(steps.shift())]]),
    entitlementLedgers:new Map(),subscriptions:new Map(),mediaJobs:new Map(),
    next() { throw new Error('unexpected write'); }, async flush() {}
  }));
  t.mock.method(dispatch,'reserve',async()=>{events.push('reserve');return {};});
  t.mock.method(dispatch,'scoped',async(pool,id,callback)=>callback({}));
  t.mock.method(dispatch,'verify',async()=>{events.push('verify');});
  t.mock.method(dispatch,'settle',async()=>{events.push('settle');});
  t.mock.method(dispatch,'abandon',async()=>{events.push('abandon');});
  const visible=await store.withAccountTransaction('5430fb19-0353-4fef-b885-1042ca0afbc4',async scoped=>{
    await scoped.runMemoryProvider({reservation:{}},async()=>{events.push('provider');});
    return withinAssetWindow(scoped.assets.get('item'),base);
  },{lockDailyUsage:true,shareGrantScope:{conversationId:'chat'}});
  assert.equal(visible,true);
  assert.deepEqual(events,['reserve','COMMIT','release','verify','provider','ROLLBACK','release','verify','settle','COMMIT','release']);
});
