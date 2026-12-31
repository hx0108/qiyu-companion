'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { RealtimeCallRegistry } = require('../src/domain/realtime-call');
const { DevelopmentStore } = require('../src/domain/store');
const { createRoom, acceptRoomInput } = require('../src/domain/room-service');
const { currentDailyChatUsage } = require('../src/domain/daily-chat-usage');
const { executeRoomTurn } = require('../src/domain/room-turn-runner');
const { createRuntime } = require('../src/domain/story-v2');
const { PostgresStore } = require('../src/persistence/postgres-store');
const { createApp } = require('../src/app');
const { emailInteractionPolicy } = require('../src/production/email-interaction-server');
const { emailBusinessPolicy } = require('../src/production/email-business-server');
const { startEmailDatabase } = require('./helpers/email-database');
const { consumeQuota, readUsage, reserveQuota, settleQuota, reserveVoice, settleVoice } = require('../src/domain/cn-membership-usage');

const exhausted = { code: 'CN_MEMBERSHIP_QUOTA_EXCEEDED', status: 409 };
const db = process.env.QIYU_ANALYTICS_PGLITE_MODULE;
const owner = '00000000-0000-7000-8000-0000000000a1';
function profile(tier, accountId = owner) {
  return { accountId, tier, periodStart: new Date(Date.now()-86400000).toISOString(),
    periodEnd: new Date(Date.now()+29*86400000).toISOString() };
}

test('unconfigured domestic services and protected trials do not start a second meter', async () => {
  assert.equal(await readUsage({}), null);
  assert.equal(await consumeQuota({cnMembership:null},'IMAGE'), null);
  assert.equal(await reserveVoice({},900000), null);
  await assert.rejects(consumeQuota({accountId:randomUUID(),cnMembership:profile('MEMBER')},'IMAGE'), {code:'CN_MEMBERSHIP_SCOPE_INVALID'});
});

test('real-time session caps are per call and cannot extend the provider maximum', async () => {
  const registry = new RealtimeCallRegistry({maxDurationMs:900000, provider:{},transact:async()=>{}});
  const first = registry.create({accountId:'a',maxDurationMs:120000});
  const second = registry.create({accountId:'b',maxDurationMs:1200000});
  try {
    assert.equal(first.maxDurationMs,120000);
    assert.equal(second.maxDurationMs,900000);
  } finally { registry.discardUncommitted(first); registry.discardUncommitted(second); }
});

test('membership metering on synthetic PostgreSQL', {skip:!db && 'local PGlite runtime required'}, async t => {
  const pool = await startEmailDatabase(t);
  const other = randomUUID();
  await pool.query('INSERT INTO accounts(account_id) VALUES ($1),($2)', [owner,other]);
  const client = await pool.connect();
  try {
  const store = new DevelopmentStore({accountIds:[owner]});
  Object.assign(store,{client,accountId:owner,cnMembership:profile('FREE')});
  await client.query('SET ROLE qiyu_app');
  await client.query("SELECT set_config('app.account_id',$1,false)",[owner]);
  await t.test('daily limits follow the account through upgrades, reservations settle exactly once', async () => {
    await consumeQuota(store,'IMAGE');
    await assert.rejects(consumeQuota(store,'IMAGE'),exhausted);
    const reading=await reserveQuota(store,'READING');
    assert.equal((await readUsage(store)).reading.used,1);
    await settleQuota(store,reading,0);
    await settleQuota(store,reading,0);
    assert.equal((await readUsage(store)).reading.used,0);
    await assert.rejects(settleQuota(store,reading,1),{code:'CN_MEMBERSHIP_RECEIPT_INVALID'});
    const free = store.cnMembership;
    store.cnMembership=profile('MEMBER');
    const usage = await readUsage(store);
    assert.deepEqual(usage.image,{used:1,limit:5});
    assert.deepEqual(usage.reading,{used:0,limit:20});
    assert.deepEqual(usage.story,{used:0,limit:20});
    assert.deepEqual(usage.room,{used:0,limit:90});
    assert.deepEqual(usage.voice_seconds,{used:0,limit:1200});
    store.cnMembership=free;
    await client.query("SELECT set_config('app.account_id',$1,false)",[other]);
    assert.equal((await client.query('SELECT * FROM cn_membership_usage')).rowCount,0);
    await client.query("SELECT set_config('app.account_id',$1,false)",[owner]);
  });
  await t.test('free call is once per account. Failed connections give back the preview. Member pays elapsed seconds', async () => {
    store.cnMembership.periodEnd=new Date(Date.now()+60000).toISOString();
    const first=await reserveVoice(store,900000);
    assert.equal(first.maxDurationMs,120000);
    await assert.rejects(reserveVoice(store,900000),exhausted);
    await settleVoice(store,first,0);
    await settleVoice(store,await reserveVoice(store,900000),400);
    store.cnMembership=profile('FREE');
    await assert.rejects(reserveVoice(store,900000),exhausted);
    store.cnMembership=profile('MEMBER');
    const reservation=await reserveVoice(store,900000);
    assert.equal(reservation.maxDurationMs,900000);
    await settleVoice(store,reservation,899100);
    assert.equal((await readUsage(store)).voice_seconds.used,900);
    assert.equal((await reserveVoice(store,900000)).maxDurationMs,300000);
    store.cnMembership=profile('FREE');
  });
  await t.test('each successful room speaker consumes one monthly reply. Failed moderation releases both quotas',async()=>{
    for(const id of ['a','b'])store.characters.set(id,{character_id:id,account_id:owner,name:id,status:'ACTIVE',version:1,active_persona_version:1,persona_history:[{version:1,state:'STABLE',persona:{personality:'calm'}}]});
    const room=createRoom(store,{accountId:owner,characterIds:['a','b']});
    const send=()=>acceptRoomInput(store,{accountId:owner,roomId:room.room_id,clientActionId:randomUUID(),text:'一起聊周末'});
    const options={store,accountId:owner,roomId:room.room_id,generator:async()=>({text:'一起去逛公园',usage:{input_tokens:12}}),moderator:async()=>({allowed:true})};
    send();
    await assert.rejects(executeRoomTurn({...options,moderator:async()=>({allowed:false})}),{code:'ROOM_OUTPUT_REJECTED'});
    assert.equal((await readUsage(store)).room.used,0);
    assert.equal(currentDailyChatUsage(store,owner).chat_rounds,0);
    send();
    await executeRoomTurn(options);
    await executeRoomTurn(options);
    assert.equal((await readUsage(store)).room.used,2);
    assert.equal(currentDailyChatUsage(store,owner).chat_rounds,2);
    for(let i=2;i<10;i++)await consumeQuota(store,'ROOM');
    send();
    let calls=0;
    await assert.rejects(executeRoomTurn({...options,generator:async()=>{calls++}}),{code:exhausted.code});
    assert.equal(calls,0);
    assert.equal(currentDailyChatUsage(store,owner).chat_rounds,2);
  });
  await t.test('story replay does not charge twice. Missing consent cannot consume a run', async()=>{
    const runtime=createRuntime(store,{});
    const actor=store.accounts.get(owner);
    actor.age_status='AGE_PASS';
    actor.required_notice.state='DISPLAYED';
    actor.required_notice.displayed_at=new Date().toISOString();
    const char=randomUUID();
    store.characters.set(char,{character_id:char,account_id:owner,name:'搭档',status:'ACTIVE',version:1,active_persona_version:1,persona:{}});
    const request=async(path,body,key=randomUUID())=>(await runtime.handle(owner,{url:new URL('https://localhost/api/v1/story-runs'+path),body,req:{method:body?'POST':'GET',headers:{'idempotency-key':key}}})).body;
    const cat=await request('/catalog?character_id='+char);
    const start={character_id:char,content_id:'ticket',content_version:1,player_role:cat.catalog.find(c=>c.content_id==='ticket').player_roles[0],play_mode:'FREE',grant_revision:1};
    await assert.rejects(request('',start),{code:'STORY_CONSENT_REQUIRED'});
    assert.equal((await readUsage(store)).story.used,0);
    await request('/grants',{expected_revision:0,notice_version:cat.notice_version,decision:'ACCEPT'});
    const key=randomUUID(),run=await request('',start,key);
    assert.equal((await request('',start,key)).run_id,run.run_id);
    assert.equal((await readUsage(store)).story.used,1);
    await runtime.shutdown();
  });
  await t.test('room reading is per delivered message, including split audio. Failed synthesis and cache replay are free', async()=>{
    const {readRoomMessage}=require('../src/domain/room-message-reading');
    const roomId=randomUUID(), messageId=randomUUID(), speaker=randomUUID();
    store.characters.set(speaker,{character_id:speaker,account_id:owner,name:'小雨',status:'ACTIVE',version:1});
    store.companionRooms.set(roomId,{room_id:roomId,account_id:owner,participant_ids:[speaker]});
    store.companionRoomMessages.set(messageId,{message_id:messageId,account_id:owner,room_id:roomId,domain:'ROOM_REAL',
      actor:'CHARACTER',speaker_character_id:speaker,state:'COMMITTED',text:'有风的日子'.repeat(39)});
    store.withAccountTransaction=(_,fn)=>fn(store);
    let fail=false;
    const deps={requireConsent:async()=>{},costBudget:{reserve:async()=>{},settle:async()=>{}},
      voiceResolver:()=>({voice_id:'fixture',authorized:true,review_status:'APPROVED'}),
      ttsGenerator:async()=>{if(fail)throw Error('offline');return {duration_seconds:3,asset:{bytes:Buffer.from('fixture'),mimeType:'audio/mpeg'}};}};
    const play=(part,cacheTag)=>readRoomMessage({store,accountId:owner,roomId,messageId,part,cacheTag,requestId:randomUUID(),deps});
    const first=await play(0);
    assert.equal(first.next_part,1);
    assert.equal((await play(0,first.cache_tag)).reuse,true);
    assert.equal((await play(1)).next_part,null);
    fail=true;
    await assert.rejects(play(0),{code:'ROOM_MEDIA_PROVIDER_FAILED'});
    assert.equal((await readUsage(store)).reading.used,1);
  });
  } finally { await client.query('RESET ROLE; RESET app.account_id'); client.release(); }
  await t.test('domestic HTTP routes use the metered account, including the deferred reading transaction', async t => {
    const id=randomUUID(), char=randomUUID(), convo=randomUUID(), msg=randomUUID();
    await pool.query("INSERT INTO accounts(account_id,age_status) VALUES($1,'AGE_PASS')",[id]);
    await pool.query("INSERT INTO account_interaction_controls(account_id) VALUES($1)",[id]);
    await pool.query("INSERT INTO required_notices(account_id,type,notice_version,state,displayed_at) VALUES($1,'AI_IDENTITY','ai_identity_m1.0','DISPLAYED',now())",[id]);
    await pool.query("INSERT INTO characters(account_id,character_id,active_persona_version) VALUES($1,$2,1)",[id,char]);
    await pool.query("INSERT INTO persona_versions(account_id,character_id,version,state,persona_json) VALUES($1,$2,1,'STABLE','{}')",[id,char]);
    await pool.query("INSERT INTO conversations(account_id,character_id,conversation_id,retention_expires_at) VALUES($1,$2,$3,now()+interval '1 day')",[id,char,convo]);
    await pool.query("INSERT INTO messages(message_id,conversation_id,actor,ai_generated,content_ciphertext,retention_expires_at,world_state_id,world_state_version) VALUES($1,$2,'ASSISTANT',true,$3,now()+interval '1 day',$4,1)",[msg,convo,Buffer.from('测试。'),randomUUID()]);
    const pg=new PostgresStore({pool,cnMembershipEnabled:true});
    const audio=Buffer.from('synthetic mp3');
    let synthesis=0;
    const generator=async({onAudioSegment})=>{synthesis++;onAudioSegment(audio);return {asset:{bytes:audio,mimeType:'audio/mpeg'},providerRequestId:'test'};};
    generator.voiceProfile={voice_id:'402000',voice_version:'private-reply-v1',authorization_record_id:'fixture',rights_review_id:randomUUID(),rights_review_state:'APPROVED'};
    const session={resolveSession:async token=>token==='fixture'?{account_id:id,has_trial_access:false}:null};
    const server=createApp({store:pg,publicRequestPolicy:emailInteractionPolicy,emailSessionReader:session,
      emailPrivateReading:async()=>generator,mediaStore:{async createPendingJob(){},async updateJob(){},
        async putAudio({assetId}){return {objectKey:'qiyu/email/private-reading/tts/'+assetId+'.mp3',checksum:'a'.repeat(64),byteLength:audio.length,mimeType:'audio/mpeg'};},
        async readTtsAudio(){return audio;}}});
    const launch=async server=>{
      await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
      t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
      return (path,key=randomUUID())=>fetch('http://127.0.0.1:'+server.address().port+'/api/v1/'+path,{
        method:'POST',headers:{authorization:'Bearer fixture','content-type':'application/json','idempotency-key':key},body:'{}'});
    };
    const post=await launch(server);
    const reading='messages/'+msg+'/private-reading';
    assert.match(await (await post(reading)).text(),/event: tts.audio/);
    assert.match(await (await post(reading)).text(),/event: tts.completed/);
    assert.equal(synthesis,1);
    const view=()=>pg.withAccountTransaction(id,readUsage,{lockDailyUsage:true});
    assert.equal((await view()).reading.used,1);
    const business=createApp({store:pg,publicProfile:'email-companion',publicRequestPolicy:emailBusinessPolicy,
      emailSessionReader:session,realtimeProvider:{createSession:async()=>assert.fail('unused provider')},
      realtimeCallEnabled:true,textModerator:async()=>({decision:'PASS'})});
    const call=await launch(business), path='conversations/'+convo+'/realtime-calls';
    assert.equal((await call(path)).status,403);
    await pool.query("INSERT INTO companion_feature_access(account_id,feature,notice_version,enabled) VALUES($1,'voice','volcengine-tencent-v1',true)",[id]);
    await pool.query("UPDATE daily_chat_usage SET chat_rounds=20 WHERE account_id=$1",[id]);
    const key=randomUUID();
    const admitted=await (await call(path,key)).json();
    assert.equal(admitted.max_duration_ms,120000,JSON.stringify(admitted.error));
    assert.equal((await (await call(path,key)).json()).session_id,admitted.session_id);
    assert.equal((await view()).voice_seconds.used,120);
    assert.equal((await call('realtime-calls/'+admitted.session_id+'/end')).status,200);
    for(let i=0;i<20&&(await view()).voice_seconds.used;i++)await new Promise(resolve=>setTimeout(resolve,10));
    assert.equal((await view()).voice_seconds.used,0);
    const {rows:[daily]}=await pool.query('SELECT chat_rounds,reserved_input_tokens FROM daily_chat_usage WHERE account_id=$1',[id]);
    assert.equal(Number(daily.chat_rounds),20);
    assert.equal(Number(daily.reserved_input_tokens),0);
  });
});
