'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg'),{PostgresStore}=require('../src/persistence/postgres-store'),{createRoom}=require('../src/domain/room-service'),{recordRoomEvent,readRoomEvents}=require('../src/domain/room-events');
const url=process.env.QIYU_ROOMS_PG_URL;
test('097 summary provider executes outside transaction and reloads source dependencies',{skip:!url},async()=>{
 assert.equal(new URL(url).pathname,'/qiyu_activities_test_rooms');const pool=new Pool({connectionString:url}),store=new PostgresStore({pool}),accountId=randomUUID(),ids=[randomUUID(),randomUUID()],types=['accepted','speaker.selected','reply.committed','turn.cancelled','turn.failed','turn.completed'];
 try{await pool.query('INSERT INTO accounts(account_id) VALUES($1)',[accountId]);await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[accountId]);await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[accountId]);for(const id of ids)await pool.query('INSERT INTO characters(character_id,account_id) VALUES($1,$2)',[id,accountId]);
 const room=await store.withAccountTransaction(accountId,s=>createRoom(s,{accountId,characterIds:ids}),{lockMemory:true});
 const message=await store.withAccountTransaction(accountId,s=>require('../src/domain/room-service').acceptRoomInput(s,{accountId,roomId:room.room_id,clientActionId:'summary',text:'synthetic evidence'}).message,{roomScope:{roomId:room.room_id}});
 const {executeRoomSummary,validRoomSummary}=require('../src/domain/room-summary');
 const summary=await executeRoomSummary({store,accountId,roomId:room.room_id,sourceIds:[message.message_id],generator:async()=>{const c=await pool.connect();try{await c.query('BEGIN');await c.query('SELECT account_id FROM accounts WHERE account_id=$1 FOR UPDATE NOWAIT',[accountId]);await c.query('ROLLBACK');}finally{c.release();}return{text:'synthetic summary',usage:{input_tokens:4}};},moderator:async()=>({allowed:true})});
 await store.withAccountTransaction(accountId,s=>assert.equal(validRoomSummary(s,s.companionRoomSummaries.get(summary.summary_id)),true),{roomScope:{roomId:room.room_id}});
 const recentRows=Array.from({length:55},(_,i)=>({...message,message_id:randomUUID(),seq:i+2,text:`recent-${i}`}));
 await pool.query("INSERT INTO companion_room_messages(message_id,room_id,account_id,seq,domain,payload_json) SELECT (x->>'message_id')::uuid,$1,$2,(x->>'seq')::bigint,'ROOM_REAL',x FROM jsonb_array_elements($3::jsonb) x",[room.room_id,accountId,JSON.stringify(recentRows)]);
 await store.withAccountTransaction(accountId,s=>{const context=require('../src/domain/room-context').roomContext(s,{accountId,roomId:room.room_id,speakerId:ids[0]});assert.ok(context.some(x=>x.summary_id===summary.summary_id));assert.ok(!context.some(x=>x.message_id===message.message_id));assert.ok(context.some(x=>x.message_id===recentRows.at(-1).message_id));assert.ok(Buffer.byteLength(JSON.stringify(context),'utf8')<=48000);},{roomScope:{roomId:room.room_id}});
 const {runInteractionWorkerOnce}=require('../src/domain/interaction-worker');
 const orphanId=randomUUID();await store.withAccountTransaction(accountId,s=>{const reservation=require('../src/domain/daily-chat-usage').reserveDailyChatUsage(s,{accountId});s.companionRoomSummaries.set(orphanId,{...summary,summary_id:orphanId,state:'RUNNING',version:1,text:null,lease_until:new Date(0).toISOString(),created_at:new Date().toISOString(),usage_receipt:{state:'RESERVED',reservation}});},{lockMemory:true,lockDailyUsage:true,roomSummaryScope:{roomId:room.room_id}});
 const config={enabled:true,environment:'development',accountIds:[accountId],batch:5,reconcileRoomSummaries:true};
 const recovered=await runInteractionWorkerOnce({pool,store,config});assert.equal(recovered.receipts.length,1);assert.equal(recovered.receipts[0].settled,1);
 assert.equal((await runInteractionWorkerOnce({pool,store,config})).receipts.length,0);
 assert.equal(Number((await pool.query('SELECT reserved_input_tokens FROM daily_chat_usage WHERE account_id=$1',[accountId])).rows[0].reserved_input_tokens),0);
 await pool.query('DELETE FROM companion_room_messages WHERE message_id=$1',[message.message_id]);
 await store.withAccountTransaction(accountId,s=>assert.equal(s.companionRoomSummaries.size,0),{roomScope:{roomId:room.room_id}});
 assert.equal((await pool.query('SELECT payload_json FROM companion_room_summaries WHERE summary_id=$1',[summary.summary_id])).rows[0].payload_json.text,null); const c=await pool.connect();try{await c.query('BEGIN');await c.query('SET LOCAL ROLE qiyu_app');await c.query("SELECT set_config('app.account_id',$1,true)",[randomUUID()]);assert.equal((await c.query('SELECT * FROM companion_room_summaries WHERE room_id=$1',[room.room_id])).rowCount,0);await c.query('ROLLBACK');}finally{c.release();}
 }finally{await pool.end();}
});



