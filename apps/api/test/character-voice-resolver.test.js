'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {resolveCharacterVoice}=require('../src/domain/character-voice-resolver');
test('voice binding requires matching account, active approval and current version',()=>{
 const row={account_id:'a',character_id:'c',voice_id:'voice-1',authorization_version:3,authorization_record_id:'auth',rights_review_id:'review',state:'APPROVED',revoked_at:null};const scopedStore={characterVoiceBindings:new Map([['c',row]])};
 const query={scopedStore,accountId:'a',characterId:'c'};assert.equal(resolveCharacterVoice(query).voice_id,'voice-1');
 assert.equal(resolveCharacterVoice({...query,accountId:'other'}),null);assert.equal(resolveCharacterVoice({...query,characterId:'missing'}),null);assert.equal(resolveCharacterVoice({...query,voiceId:'other'}),null);assert.equal(resolveCharacterVoice({...query,authorizationVersion:2}),null);
 row.state='REVOKED';row.revoked_at=new Date();row.authorization_version=4;assert.equal(resolveCharacterVoice(query),null);row.state='APPROVED';row.revoked_at=null;row.rights_review_id='';assert.equal(resolveCharacterVoice(query),null);
});
