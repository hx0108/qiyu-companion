'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {reviewPresetVoice}=require('../src/domain/voice-rights-review');
test('preset approval requires reviewer and independently verified matching evidence',async()=>{
 const reviewer={reviewer_id:'reviewer',roles:['REVIEWER']}, evidence={id:'evidence',voice_id:'v1',provider:'TENCENT',kind:'OFFICIAL_PRESET',verified:true,revoked:false};
 const args={reviewer,voiceId:'v1',evidenceId:'evidence',decision:'APPROVE',verifyEvidence:async()=>evidence};
 assert.equal((await reviewPresetVoice(args)).state,'APPROVED');
 await assert.rejects(reviewPresetVoice({...args,reviewer:{reviewer_id:'x',roles:[]}}),{code:'VOICE_REVIEW_FORBIDDEN'});
 await assert.rejects(reviewPresetVoice({...args,verifyEvidence:async()=>({...evidence,voice_id:'v2'})}),{code:'VOICE_EVIDENCE_INVALID'});
 await assert.rejects(reviewPresetVoice({...args,verifyEvidence:async()=>({...evidence,revoked:true})}),{code:'VOICE_EVIDENCE_INVALID'});
});
