'use strict';
const {randomUUID}=require('node:crypto');
const fail=code=>{throw Object.assign(Error(code),{code});};
// Evidence must come from a separately trusted verifier, not the request body.
async function reviewPresetVoice({reviewer,voiceId,evidenceId,verifyEvidence,decision}){
 if(!reviewer?.reviewer_id||!Array.isArray(reviewer.roles)||!reviewer.roles.includes('REVIEWER'))fail('VOICE_REVIEW_FORBIDDEN');
 if(typeof voiceId!=='string'||!voiceId||typeof evidenceId!=='string'||!evidenceId||!['APPROVE','REJECT'].includes(decision)||typeof verifyEvidence!=='function')fail('VOICE_REVIEW_INVALID');
 const evidence=await verifyEvidence(evidenceId);
 if(!evidence||evidence.id!==evidenceId||evidence.voice_id!==voiceId||evidence.provider!=='TENCENT'||evidence.kind!=='OFFICIAL_PRESET'||evidence.verified!==true||evidence.revoked===true)fail('VOICE_EVIDENCE_INVALID');
 return Object.freeze({review_id:randomUUID(),reviewer_id:reviewer.reviewer_id,evidence_id:evidenceId,voice_id:voiceId,state:decision==='APPROVE'?'APPROVED':'REJECTED'});
}
module.exports={reviewPresetVoice};
