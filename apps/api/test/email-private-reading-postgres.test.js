'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {startNativeEmailDatabase}=require('./helpers/native-email-database');
const {PostgresStore}=require('../src/persistence/postgres-store');
const {createApp}=require('../src/app');
const {emailInteractionPolicy}=require('../src/production/email-interaction-server');

test('已合成的邮箱回复每次重播仍需有效原文，软删除后旧资源号和幂等键均失效', {
  skip:process.env.QIYU_EMAIL_NATIVE_PG_TEST!=='1' && 'requires isolated PostgreSQL',timeout:120000
},async t=>{
  const {admin,businessPool}=await startNativeEmailDatabase(t,{baseline:'upgrade-from-invite'});
  const owner=(await admin.query("INSERT INTO accounts(age_status) VALUES('AGE_PASS') RETURNING account_id")).rows[0].account_id;
  await admin.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[owner]);
  await admin.query("INSERT INTO required_notices(account_id,type,notice_version,state,displayed_at) VALUES($1,'AI_IDENTITY','test','DISPLAYED',now())",[owner]);
  const role=(await admin.query('INSERT INTO characters(account_id) VALUES($1) RETURNING character_id',[owner])).rows[0].character_id;
  const convo=(await admin.query("INSERT INTO conversations(account_id,character_id,retention_expires_at) VALUES($1,$2,now()+interval '1 day') RETURNING conversation_id",[owner,role])).rows[0].conversation_id;
  const message=(await admin.query("INSERT INTO messages(conversation_id,actor,ai_generated,content_ciphertext,retention_expires_at,world_state_id,world_state_version) VALUES($1,'ASSISTANT',true,$2,now()+interval '1 day',$3,1) RETURNING message_id",[convo,Buffer.from('测试。'),randomUUID()])).rows[0].message_id;
  const audio=Buffer.from('synthetic mp3');
  let synthesis=0,downloads=0;
  const generator=async({onAudioSegment})=>{synthesis++;onAudioSegment(audio);return {asset:{bytes:audio,mimeType:'audio/mpeg'},providerRequestId:'test'};};
  generator.voiceProfile={voice_id:'402000',voice_version:'private-reply-v1',authorization_record_id:'fixture',rights_review_id:randomUUID(),rights_review_state:'APPROVED'};
  const server=createApp({store:new PostgresStore({pool:businessPool}),publicRequestPolicy:emailInteractionPolicy,
    emailSessionReader:{resolveSession:async token=>token==='fixture'?{account_id:owner,has_trial_access:true}:null},
    emailPrivateReading:async()=>generator, mediaStore:{async createPendingJob(){},async updateJob(){},
      async putAudio({assetId}){return {objectKey:'qiyu/email/private-reading/tts/'+assetId+'.mp3',checksum:'a'.repeat(64),byteLength:audio.length,mimeType:'audio/mpeg'};},
      async readTtsAudio(){downloads++;return audio;}}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  const url='http://127.0.0.1:'+server.address().port+'/api/v1/messages/'+message+'/private-reading';
  const key=randomUUID();
  const play=(asset)=>fetch(url,{method:'POST',headers:{authorization:'Bearer fixture','content-type':'application/json','idempotency-key':key,...(asset?{'x-qiyu-reading-asset':asset}:{})},body:'{}'});
  // A historical notice is insufficient even if it was displayed. The
  // rejected request must leave synthesis and idempotency untouched.
  const rejected=await play();
  assert.equal(rejected.status,428);
  assert.equal((await rejected.json()).error.code,'REQUIRED_NOTICE_PENDING');
  assert.equal(synthesis,0);
  await admin.query("UPDATE required_notices SET notice_version='ai_identity_m1.0', displayed_at=now() WHERE account_id=$1 AND type='AI_IDENTITY'",[owner]);
  const first=await play();
  const events=await first.text();
  assert.match(events,/event: tts.audio/);
  const job=JSON.parse(events.match(/event: tts.completed\s+data: ([^\n]+)/)[1]).tts_job;
  assert.equal(job.state,'COMPLETED');
  assert.match(await (await play(job.result_asset_id)).text(),/event: tts.reuse/);
  await admin.query('UPDATE messages SET deleted_at=now() WHERE message_id=$1',[message]);
  assert.equal((await play(job.result_asset_id)).status,404);
  assert.equal((await play()).status,404);
  assert.deepEqual([synthesis,downloads],[1,0]);
});
