'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const {PostgresStore}=require('../src/persistence/postgres-store');
const {processRoomInputRequest}=require('../src/persistence/postgres-room-input-service');
const {makeRoomInputRouteAdapter}=require('../src/domain/room-input-route-adapter');
const {executeRoomMessage,idempotent}=require('../src/app');
const {createIsolatedRoomInputHandler}=require('../src/development/isolated-room-input');
const url=process.env.QIYU_ROOM_MODERATION_PG_URL;
test('PG complete input service uses real message handler and safely replays',{skip:!url&&'isolated PostgreSQL required'},async()=>{
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.equal(parsed.port,'54381');assert.equal(parsed.pathname,'/qiyu_ledger_worker_synthetic2');
 const pool=new Pool({connectionString:url}),accountId='00000000-0000-7000-8000-0000000000a1',roomId=randomUUID(),chars=[randomUUID(),randomUUID()],clientActionId=randomUUID();
 try{
  await pool.query("INSERT INTO accounts(account_id,age_status) VALUES($1,'AGE_PASS') ON CONFLICT DO NOTHING",[accountId]);
  await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1) ON CONFLICT DO NOTHING',[accountId]);
  await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now()) ON CONFLICT DO NOTHING",[accountId]);
  const existing=(await pool.query('SELECT character_id FROM characters WHERE account_id=$1 LIMIT 2',[accountId])).rows; if(existing.length===2) chars.splice(0,2,...existing.map(x=>x.character_id)); else for(const id of chars)await pool.query('INSERT INTO characters(character_id,account_id) VALUES($1,$2)',[id,accountId]);
  const room={room_id:roomId,account_id:accountId,domain:'ROOM_REAL',state:'ACTIVE',epoch:1,version:1,next_seq:1,rotation:0,participant_ids:chars};
  await pool.query("INSERT INTO companion_rooms(room_id,account_id,domain,state,epoch,version,payload_json) VALUES($1,$2,'ROOM_REAL','ACTIVE',1,1,$3)",[roomId,accountId,room]);
  for(let i=0;i<chars.length;i++)await pool.query('INSERT INTO companion_room_members(room_id,account_id,character_id,slot) VALUES($1,$2,$3,$4)',[roomId,accountId,chars[i],i+1]);
  const store=new PostgresStore({pool});let account;
  await store.withAccountTransaction(accountId,s=>{account=s.accounts.get(accountId);},{roomScope:{roomId,clientActionId}});
  const body={client_message_id:clientActionId,text:'synthetic hello'},calls=[];
  const context={req:{method:'POST',headers:{}},url:{pathname:`/api/v1/rooms/${roomId}/messages`},interactionRuntime:{schedule:(...args)=>calls.push(args)}};
  const execute=makeRoomInputRouteAdapter({context,account,roomId,body,requestKey:'key',idempotent,executeRoomMessage});let moderated=0;
  const args={store,accountId,roomId,requestKey:'key',body,execute,authorizeReplay:async()=>{},moderate:async()=>{moderated++;return {decision:'REVIEW'};}};
  const envNames=['NODE_ENV','QIYU_ROOMS','QIYU_ROOM_INPUT_PREMODERATION'],previous=envNames.map(n=>process.env[n]);Object.assign(process.env,{NODE_ENV:'test',QIYU_ROOMS:'enabled',QIYU_ROOM_INPUT_PREMODERATION:'true'});
  const {createApp}=require('../src/app');
  process.env.NODE_ENV='development';
  const isolatedRoomInputHandler=createIsolatedRoomInputHandler({NODE_ENV:'development',QIYU_PERSISTENCE:'postgres',QIYU_ROOM_INPUT_SYNTHETIC:'true',DATABASE_URL:'postgresql://qiyu_app:synthetic@127.0.0.1:54381/qiyu_ledger_worker_synthetic2'},{store,moderate:async({text})=>{moderated++;if(text==='http unknown')throw Error('synthetic outage');return {decision:text==='http block'?'BLOCK':text==='http pass'?'PASS':'REVIEW'};},idempotent,executeRoomMessage});
  const server=createApp({store,isolatedRoomInputHandler,interactionProviders:{room:{generator:async()=>({text:'synthetic'}),moderator:async()=>({allowed:true})}}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let first;
  try{const response=await fetch(`http://127.0.0.1:${server.address().port}/api/v1/rooms/${roomId}/messages`,{method:'POST',headers:{authorization:'Bearer dev-alice-token','content-type':'application/json','idempotency-key':'key'},body:JSON.stringify(body)});assert.equal(response.status,202);first={status:response.status,body:await response.json()};
   const post=async(key,text,action=randomUUID())=>fetch(`http://127.0.0.1:${server.address().port}/api/v1/rooms/${roomId}/messages`,{method:'POST',headers:{authorization:'Bearer dev-alice-token','content-type':'application/json','idempotency-key':key},body:JSON.stringify({client_message_id:action,text})});
   assert.equal((await post('key',body.text,body.client_message_id)).status,202);
   assert.equal((await post('http-block','http block')).status,409);
   const unknownId=randomUUID();assert.equal((await post('http-unknown','http unknown',unknownId)).status,500);assert.equal((await post('http-unknown','http unknown',unknownId)).status,409);
   assert.equal((await post('http-pass','http pass')).status,202);
    }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));envNames.forEach((n,i)=>previous[i]===undefined?delete process.env[n]:process.env[n]=previous[i]);}
  assert.equal(first.status,202);assert.equal(moderated,4);
  assert.deepEqual(await processRoomInputRequest(args),first);assert.equal(moderated,4);
  assert.equal(Number((await pool.query('SELECT count(*) n FROM companion_room_messages WHERE account_id=$1 AND room_id=$2',[accountId,roomId])).rows[0].n),2);
  const blockedBody={client_message_id:randomUUID(),text:'blocked synthetic'};
  const blocked=await processRoomInputRequest({...args,requestKey:'blocked',body:blockedBody,moderate:async()=>({decision:'BLOCK'})});
  assert.equal(blocked.blocked,true);
  
  assert.equal((await pool.query("SELECT state FROM companion_room_input_moderation WHERE account_id=$1 AND request_key='blocked'",[accountId])).rows[0].state,'REJECTED');
  const unknownBody={client_message_id:randomUUID(),text:'unknown synthetic'};let attempts=0;
  const unknownArgs={...args,requestKey:'unknown',body:unknownBody,moderate:async()=>{attempts++;throw Error('synthetic outage');}};
  await assert.rejects(processRoomInputRequest(unknownArgs),/synthetic outage/);
  assert.equal((await pool.query("SELECT state FROM companion_room_input_moderation WHERE account_id=$1 AND request_key='unknown'",[accountId])).rows[0].state,'UNKNOWN');
  await assert.rejects(processRoomInputRequest(unknownArgs),/ROOM_MODERATION_OUTCOME_PENDING/);assert.equal(attempts,1);
  const passBody={client_message_id:randomUUID(),text:'pass synthetic'};
  const passExecute=makeRoomInputRouteAdapter({context,account,roomId,body:passBody,requestKey:'pass',idempotent,executeRoomMessage});
  assert.equal((await processRoomInputRequest({...args,requestKey:'pass',body:passBody,execute:passExecute,moderate:async()=>({decision:'PASS'})})).status,202);
  
  const rollbackBody={client_message_id:randomUUID(),text:'rollback synthetic'};
  const realRollback=makeRoomInputRouteAdapter({context,account,roomId,body:rollbackBody,requestKey:'rollback',idempotent,executeRoomMessage});
  await assert.rejects(processRoomInputRequest({...args,requestKey:'rollback',body:rollbackBody,execute:async s=>{await realRollback(s);throw Error('abort transaction');},moderate:async()=>({decision:'PASS'})}),/abort transaction/);
  
  assert.equal((await pool.query("SELECT state FROM companion_room_input_moderation WHERE account_id=$1 AND request_key='rollback'",[accountId])).rows[0].state,'RESERVED');
  assert.equal(Number((await pool.query("SELECT count(*) n FROM idempotency_keys WHERE account_id=$1 AND idempotency_key='rollback'",[accountId])).rows[0].n),0);
  const crisis=await processRoomInputRequest({...args,requestKey:'crisis',body:{client_message_id:randomUUID(),text:'我现在想自杀'},moderate:async()=>{throw Error('must not call');}});
  assert.equal(crisis.safety.code,'R2_SELF_HARM_IMMINENT');
 }finally{await pool.end();}
});
