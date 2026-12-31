'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createPrivateReading,preference,readingSpeed}=require('../src/production/email-private-reading');
const {emailInteractionPolicy}=require('../src/production/email-interaction-server');
const owner='owner', character={character_id:'character',account_id:owner,persona:{expression_style:'语速慢'}};
const uuid='00000000-0000-4000-8000-000000000001';
const review={voice_id:'402001',evidence_id:uuid};
function fixture(enabled,approved,onRequest) {
  const store={client:{query:async sql=>sql.includes('companion_feature_access') ? {rowCount:Number(enabled)} : {rows:approved?[review]:[]}}};
  const env={TENCENT_SECRET_ID:'fixture',TENCENT_SECRET_KEY:'fixture',TENCENT_TTS_APP_ID:1};
  const factory=createPrivateReading(env,{wsFactory:url=>{
    onRequest(new URL(url).searchParams);
    const socket={close(){}};
    queueMicrotask(()=>{socket.onmessage({data:Buffer.from('fixture')});socket.onmessage({data:JSON.stringify({code:0,final:1})});});
    return socket;
  }});
  return {store,factory};
}
test('private reading accepts only a message UUID and the separate preference route',()=>{
  const policy=(method,path)=>emailInteractionPolicy({method,pathname:'/api/v1/'+path});
  assert.equal(policy('POST','messages/'+uuid+'/private-reading'),true);
  for(const path of ['messages/'+uuid+'/tts-stream','messages/plain/private-reading','messages/'+uuid+'/private-reading/more'])assert.equal(policy('POST',path),false);
  assert.equal(policy('GET','messages/'+uuid+'/private-reading'),false);
  assert.equal(policy('GET','privacy/private-reading'),true);
});
test('a missing grant, foreign role, outdated notice or unreviewed preset cannot request synthesis',async()=>{
  for(const [enabled,approved,account,code] of [[false,true,owner,'PRIVATE_READING_CONSENT_REQUIRED'],[true,false,owner,'PRIVATE_READING_VOICE_UNAVAILABLE'],[true,true,'other','RESOURCE_NOT_FOUND']]){
    const {store,factory}=fixture(enabled,approved,assert.fail);
    await assert.rejects(factory(store,account,character),{code});
    await assert.rejects(preference(store,owner,{version:'obsolete',enabled:true}),{code:'FEATURE_NOTICE_INVALID'});
  }
});
test('streamed neutral preset receives reviewed voice and local pace, with no persona or user text',async()=>{
  let params;
  const {store,factory}=fixture(true,true,p=>{params=p;});
  const generate=await factory(store,owner,character);
  const chunks=[];
  await generate({text:'慢慢来。',speed:0,sessionId:uuid,onAudioSegment:buf=>chunks.push(buf)});
  assert.equal(chunks.length,1);
  assert.equal(params.get('Text'),'慢慢来。');
  assert.equal(params.get('VoiceType'),'402001');
  assert.equal(params.get('Speed'),'-0.6');
  assert.equal(params.has('EmotionCategory'),false);
  assert.equal(params.toString().includes(encodeURIComponent(character.persona.expression_style)),false);
  assert.ok(readingSpeed('轻快','恭喜！')>readingSpeed('舒缓','慢慢来。'));
});
