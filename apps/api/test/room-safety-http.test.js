'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createApp}=require('../src/app'),{DevelopmentStore}=require('../src/domain/store');
test('synthetic handler is reachable through actual room HTTP route only in test mode',async t=>{
 const names=['QIYU_ROOMS','QIYU_ROOM_INPUT_PREMODERATION','NODE_ENV'],old=names.map(n=>process.env[n]);Object.assign(process.env,{QIYU_ROOMS:'enabled',QIYU_ROOM_INPUT_PREMODERATION:'true',NODE_ENV:'test'});t.after(()=>names.forEach((n,i)=>old[i]===undefined?delete process.env[n]:process.env[n]=old[i]));
 const store=new DevelopmentStore(),account=store.accounts.get('acct_dev_alice');account.age_status='AGE_PASS';account.required_notice.state='DISPLAYED'; account.required_notice.displayed_at=new Date().toISOString();for(const id of ['a','b'])store.characters.set(id,{character_id:id,account_id:'acct_dev_alice',status:'ACTIVE',version:1});
 let called=0;const server=createApp({store,syntheticRoomInputHandler:async()=>{called++;return {status:202,body:{synthetic:true}};}});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));});
 const send=async(path,body)=>fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`,{method:'POST',headers:{authorization:'Bearer dev-alice-token','content-type':'application/json','idempotency-key':'synthetic'},body:JSON.stringify(body)});
 const made=await send('/rooms',{member_character_ids:['a','b']});assert.equal(made.status,201);const room=(await made.json()).room.room_id;
 assert.equal((await send(`/rooms/${room}/messages`,{client_message_id:'x',text:'hello'})).status,202);assert.equal(called,1);
 process.env.NODE_ENV='development';assert.equal((await send(`/rooms/${room}/messages`,{client_message_id:'y',text:'hello'})).status,503);assert.equal(called,1);
});
test('room crisis interrupts prior turn and returns fixed response without model call',async t=>{
 const names=['QIYU_ROOMS','QIYU_ROOM_INPUT_PREMODERATION','NODE_ENV'],prior=names.map(n=>process.env[n]);Object.assign(process.env,{QIYU_ROOMS:'enabled',QIYU_ROOM_INPUT_PREMODERATION:'true',NODE_ENV:'development'});t.after(()=>names.forEach((n,i)=>{if(prior[i]===undefined)delete process.env[n];else process.env[n]=prior[i];}));
 const store=new DevelopmentStore(),accountId='acct_dev_alice',account=store.accounts.get(accountId);account.age_status='AGE_PASS';account.required_notice.state='DISPLAYED'; account.required_notice.displayed_at=new Date().toISOString();
 for(const id of ['a','b'])store.characters.set(id,{character_id:id,account_id:accountId,status:'ACTIVE',version:1});let modelCalls=0;
 const server=createApp({store,interactionProviders:{room:{generator:async()=>{modelCalls++;return{text:'unexpected'};},moderator:async()=>({allowed:true})}}});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(async()=>{await server.interactionRuntime.drain();server.closeAllConnections();await new Promise(r=>server.close(r));});
 let seq=0;const request=async(path,body,key=`k-${++seq}`,token='dev-alice-token')=>{const response=await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`,{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json','idempotency-key':key},body:JSON.stringify(body)});return{status:response.status,body:await response.json()};};
 const made=await request('/rooms',{member_character_ids:['a','b']});assert.equal(made.status,201);const id=made.body.room.room_id;
 assert.equal((await request(`/rooms/${id}/messages`,{client_message_id:'ordinary',text:'你好'})).status,503);
 const requestBody={client_message_id:'crisis',text:'我现在想自杀',mode:'NATURAL'},result=await request(`/rooms/${id}/messages`,requestBody,'crisis-key');
 assert.equal(result.status,200);assert.equal(result.body.safety.code,'R2_SELF_HARM_IMMINENT');assert.match(result.body.safety.text,/紧急/);assert.equal(account.safety_mode,'R2_CRISIS');assert.equal(store.companionRoomMessages.size,0);assert.equal(modelCalls,0);
 assert.deepEqual(await request(`/rooms/${id}/messages`,requestBody,'crisis-key'),result);assert.equal(modelCalls,0);
 assert.equal((await request(`/rooms/${id}/messages`,requestBody,'other','dev-bob-token')).status,404);
});
test('PG room crisis persists account mode without creating model work',{skip:!process.env.QIYU_ROOM_SAFETY_PG_URL&&'dedicated PG required'},async t=>{
 const {Pool}=require('pg'),{PostgresStore}=require('../src/persistence/postgres-store'),url=process.env.QIYU_ROOM_SAFETY_PG_URL,parsed=new URL(url);
 assert.equal(parsed.hostname,'127.0.0.1');assert.equal(parsed.pathname,'/qiyu_room_safety_test');
 const names=['QIYU_ROOMS','QIYU_THREE_CHARACTERS','QIYU_THREE_CHARACTER_ACCOUNTS','QIYU_ROOM_INPUT_PREMODERATION','NODE_ENV'],old=names.map(n=>process.env[n]);process.env.QIYU_ROOMS='enabled';process.env.QIYU_THREE_CHARACTERS='enabled';process.env.QIYU_THREE_CHARACTER_ACCOUNTS='00000000-0000-7000-8000-0000000000a1';process.env.QIYU_ROOM_INPUT_PREMODERATION='true';process.env.NODE_ENV='development';t.after(()=>names.forEach((n,i)=>{if(old[i]===undefined)delete process.env[n];else process.env[n]=old[i];}));
 const pool=new Pool({connectionString:url}),store=new PostgresStore({pool});let calls=0;const server=createApp({store,interactionProviders:{room:{generator:async()=>{calls++;},moderator:async()=>({allowed:true})}}});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(async()=>{await server.interactionRuntime.drain();server.closeAllConnections();await new Promise(r=>server.close(r));await pool.end();});
 const {randomUUID}=require('node:crypto');const request=async(path,body)=>{const response=await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`,{method:body?'POST':'GET',headers:{authorization:'Bearer dev-alice-token','content-type':'application/json','idempotency-key':randomUUID()},body:body?JSON.stringify(body):undefined});return{status:response.status,body:await response.json()};};
 for(const n of (await request('/required-notices')).body.notices)await request(`/required-notices/${n.notice_id}/displayed`,{notice_version:n.notice_version});await request('/age/declarations',{date_of_birth:'1990-01-01',confirmed_18_plus:true});
 const a=await request('/characters',{name:'安全合成一'}),b=await request('/characters',{name:'安全合成二'});assert.equal(a.status,201);assert.equal(b.status,201);const room=await request('/rooms',{member_character_ids:[a.body.character.character_id,b.body.character.character_id]});assert.equal(room.status,201);
 assert.equal((await request(`/rooms/${room.body.room.room_id}/messages`,{client_message_id:randomUUID(),text:'你好'})).status,503);
 const result=await request(`/rooms/${room.body.room.room_id}/messages`,{client_message_id:randomUUID(),text:'我现在想自杀',mode:'NATURAL'});assert.equal(result.status,200,JSON.stringify(result));assert.equal(result.body.safety.code,'R2_SELF_HARM_IMMINENT');
 const accountId=store.resolveAccountId('acct_dev_alice'),control=(await pool.query('SELECT safety_mode FROM account_interaction_controls WHERE account_id=$1',[accountId])).rows[0];assert.equal(control.safety_mode,'R2_CRISIS');assert.equal(calls,0);assert.equal((await pool.query('SELECT count(*) FROM companion_room_messages WHERE room_id=$1',[room.body.room.room_id])).rows[0].count,'0');
});
