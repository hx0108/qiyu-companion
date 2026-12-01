'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg'),{PostgresStore}=require('../src/persistence/postgres-store');
const url=process.env.QIYU_ROOMS_PG_URL;
test('095 private message dependency reload and plain/ref/job insertion paths',{skip:!url},async()=>{
 assert.equal(new URL(url).pathname,'/qiyu_activities_test_rooms');const pool=new Pool({connectionString:url}),store=new PostgresStore({pool}),accountId=randomUUID(),characterId=randomUUID(),conversationId=randomUUID(),ids=[randomUUID(),randomUUID(),randomUUID()],deps=[{grant_id:randomUUID(),grant_version:1,source_type:'ROOM_MESSAGE',source_id:randomUUID(),source_version:1}];
 try{
 await pool.query('INSERT INTO accounts(account_id) VALUES($1)',[accountId]);await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[accountId]);await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[accountId]);await pool.query('INSERT INTO characters(character_id,account_id) VALUES($1,$2)',[characterId,accountId]);
 await store.withAccountTransaction(accountId,s=>{s.conversations.set(conversationId,{conversation_id:conversationId,account_id:accountId,character_id:characterId,status:'OPEN'});for(const [i,id]of ids.entries())s.messages.set(id,{message_id:id,conversation_id:conversationId,actor:i===2?'USER':'ASSISTANT',text:'synthetic dependency',shared_dependencies:deps});const refId=randomUUID();s.messageMemoryRefs.set(refId,{ref_id:refId,message_id:ids[1],account_id:accountId,character_id:characterId,conversation_id:conversationId,refs_json:{refs:[]},context_bundle_version:'test',created_at:new Date().toISOString()});s.automaticMemoryJobs.push({messageId:ids[2],preferenceVersion:1,revocationEpoch:0,mode:'active',sourceUtcOffsetMinutes:480});},{lockMemory:true});
 await store.withAccountTransaction(accountId,s=>{for(const id of ids)assert.deepEqual(s.messages.get(id).shared_dependencies,deps);assert.equal(s.companionShareGrants.size,0);});
 const grantId=randomUUID(),otherCharacter=randomUUID();await pool.query('INSERT INTO characters(character_id,account_id) VALUES($1,$2)',[otherCharacter,accountId]);
 await pool.query("INSERT INTO companion_share_grants(grant_id,account_id,source_type,source_id,source_version,origin_character_id,target_character_id,revocation_epoch,state,version,granted_at) VALUES($1,$2,'MESSAGE',$3,1,$4,$5,0,'ACTIVE',1,now())",[grantId,accountId,ids[2],otherCharacter,characterId]);
 await store.withAccountTransaction(accountId,s=>assert.equal(s.companionShareGrants.has(grantId),true),{shareGrantScope:{conversationId}});
 await store.withAccountTransaction(accountId,s=>assert.equal(s.companionShareGrants.size,0),{shareGrantScope:{conversationId:randomUUID()}});
 assert.equal((await pool.query('SELECT count(*) FROM message_memory_refs WHERE message_id=$1',[ids[1]])).rows[0].count,'1');assert.equal((await pool.query('SELECT count(*) FROM automatic_memory_jobs WHERE message_id=$1',[ids[2]])).rows[0].count,'1');
 const projection=require('../src/domain/shared-history-projection').sharedHistoryProjection;
 const derivedId=randomUUID(),sourceId=ids[2];
 await store.withAccountTransaction(accountId,s=>s.messages.set(derivedId,{message_id:derivedId,conversation_id:conversationId,actor:'ASSISTANT',text:'derived history',shared_dependencies:[{grant_id:grantId,grant_version:1,source_type:'MESSAGE',source_id:sourceId,source_version:1}]}),{lockMemory:true});
 await store.withAccountTransaction(accountId,async s=>{assert.equal((await s.client.query('SHOW transaction_read_only')).rows[0].transaction_read_only,'on');assert.equal((await s.client.query('SELECT account_id FROM accounts WHERE account_id<>$1',[accountId])).rowCount,0);assert.equal((await s.client.query('SHOW transaction_isolation')).rows[0].transaction_isolation,'repeatable read');assert.equal(projection(s,accountId,s.messages.get(derivedId)).text,'derived history');await pool.query('UPDATE messages SET deleted_at=now() WHERE message_id=$1',[sourceId]);assert.equal(projection(s,accountId,s.messages.get(derivedId)).text,'derived history');},{historyReadScope:{conversationId}});
 await store.withAccountTransaction(accountId,s=>assert.equal(projection(s,accountId,s.messages.get(derivedId)).text,null),{historyReadScope:{conversationId}});
 await assert.rejects(store.withAccountTransaction(accountId,s=>s.client.query('UPDATE accounts SET age_status=age_status WHERE account_id=$1',[accountId]),{historyReadScope:{conversationId}}),{code:'25006'});
 }finally{await pool.end();}
});





