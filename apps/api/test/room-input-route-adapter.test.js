'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {makeRoomInputRouteAdapter}=require('../src/domain/room-input-route-adapter');
const {executeRoomMessage,idempotent}=require('../src/app');
const {createRoom}=require('../src/domain/room-service');
test('real room handler and idempotency defer scheduling until commit',async()=>{
 const account={account_id:'owner',account_status:'OPEN',age_status:'AGE_PASS',user_pause_state:'ACTIVE',safety_mode:'R0_NORMAL',service_mode:'FULL',revocation_epoch:0};
 const base={accounts:new Map([['owner',account]]),characters:new Map(['a','b'].map(id=>[id,{account_id:'owner',status:'ACTIVE'}])),companionRooms:new Map(),companionRoomTurns:new Map(),companionRoomMessages:new Map(),companionRoomActions:new Map(),idempotency:new Map(),idempotencyKey:(...v)=>v.join(':'),noticeFor:()=>({state:'DISPLAYED',notice_version:'ai_identity_m1.0',displayed_at:'2026-01-01'})};
 const room=createRoom(base,{accountId:'owner',characterIds:['a','b']}),hooks=[],scheduled=[];
 const scoped={...base,onCommit:fn=>hooks.push(fn)};
 const body={client_message_id:'one',text:'hello'};
 const context={req:{method:'POST',headers:{}},url:{pathname:`/api/v1/rooms/${room.room_id}/messages`},interactionRuntime:{schedule:(...args)=>scheduled.push(args)}};
 const run=makeRoomInputRouteAdapter({context,account,roomId:room.room_id,body,requestKey:'key',idempotent,executeRoomMessage});
 const first=await run(scoped);assert.equal(first.status,202);assert.equal(scheduled.length,0);assert.equal(hooks.length,1);
 assert.deepEqual(await run(scoped),first);assert.equal(hooks.length,1);hooks.forEach(fn=>fn());assert.equal(scheduled.length,1);
});
test('transaction adapter schedules only after commit and does not repeat on replay',async()=>{
 const committed=new Map(), scheduled=[];
 const idempotent=async(ctx,account,operation)=>{const key=ctx.req.headers['idempotency-key'];if(ctx.store.records.has(key))return ctx.store.records.get(key);const result=await operation();ctx.store.records.set(key,result);return result;};
 const executeRoomMessage=async(ctx)=>{ctx.store.onCommit(()=>scheduled.push('turn'));return {status:202};};
 const run=async fail=>{const hooks=[], records=new Map(committed),scoped={records,accounts:new Map([['owner',{account_id:'owner'}]]),onCommit:fn=>hooks.push(fn)};const adapter=makeRoomInputRouteAdapter({context:{req:{headers:{}}},account:{account_id:'owner'},roomId:'room',body:{},requestKey:'canonical',idempotent,executeRoomMessage});const result=await adapter(scoped);if(fail)throw Error('rollback');committed.clear();for(const [k,v] of records)committed.set(k,v);hooks.forEach(fn=>fn());return result;};
 await assert.rejects(run(true),/rollback/);assert.deepEqual(scheduled,[]);assert.equal(committed.size,0);
 assert.deepEqual(await run(false),{status:202});assert.deepEqual(scheduled,['turn']);
 await run(false);assert.deepEqual(scheduled,['turn']);
});
test('adapter uses transaction account and rejects missing account',async()=>{
 const old={account_id:'owner',safety_mode:'R0_NORMAL'},fresh={account_id:'owner',safety_mode:'R2_CRISIS'},seen=[];
 const adapter=makeRoomInputRouteAdapter({context:{req:{headers:{}}},account:old,roomId:'room',body:{},requestKey:'key',idempotent:async(c,a,fn)=>{seen.push(a);return fn();},executeRoomMessage:async(c,a)=>{seen.push(a);return {status:200};}});
 await adapter({accounts:new Map([['owner',fresh]]),onCommit(){}});assert.deepEqual(seen,[fresh,fresh]);
 await assert.rejects(adapter({accounts:new Map(),onCommit(){}}),/ROOM_ROUTE_ACCOUNT_REQUIRED/);
});
test('adapter refuses stores without commit hooks',async()=>{
 const adapter=makeRoomInputRouteAdapter({context:{req:{headers:{}}},account:{},roomId:'room',body:{},requestKey:'key',idempotent:()=>{},executeRoomMessage:()=>{}});
 await assert.rejects(adapter({}),/ROOM_ROUTE_TRANSACTION_REQUIRED/);
});
test('real handler returns crisis response without scheduling or creating a message',async()=>{
 const {DevelopmentStore}=require('../src/domain/store');const store=new DevelopmentStore(),account=store.accounts.get('acct_dev_alice');account.age_status='AGE_PASS';
 for(const id of ['a','b'])store.characters.set(id,{character_id:id,account_id:account.account_id,status:'ACTIVE'});
 const room=createRoom(store,{accountId:account.account_id,characterIds:['a','b']}),hooks=[],calls=[];store.onCommit=fn=>hooks.push(fn);
 const body={client_message_id:'crisis',text:'我现在想自杀'},context={req:{method:'POST',headers:{}},url:{pathname:`/api/v1/rooms/${room.room_id}/messages`},interactionRuntime:{schedule:(...v)=>calls.push(v)}};
 const run=makeRoomInputRouteAdapter({context,account,roomId:room.room_id,body,requestKey:'crisis-key',idempotent,executeRoomMessage});
 const result=await run(store);assert.equal(result.body.safety.code,'R2_SELF_HARM_IMMINENT');assert.equal(store.companionRoomMessages.size,0);assert.equal(hooks.length,0);assert.equal(calls.length,0);
});
