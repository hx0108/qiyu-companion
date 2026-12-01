'use strict';
// Pure proposal: persistence and provider reconciliation are deliberately separate.
function transition(state,event,{attempt,evidence}={}){
 const table={PENDING:{CLAIM:'DISPATCHED'},DISPATCHED:{CONFIRMED:'COMPLETED',UNKNOWN:'NEEDS_RECONCILIATION'},NEEDS_RECONCILIATION:{VERIFIED_ABSENT:'COMPLETED',VERIFIED_PRESENT:'PENDING'}};
 const next=table[state]?.[event];if(!next)throw Object.assign(Error('CHARACTER_MEDIA_TRANSITION_INVALID'),{code:'CHARACTER_MEDIA_TRANSITION_INVALID'});
 if(state==='NEEDS_RECONCILIATION'){
  const nonempty=value=>typeof value==='string'&&value.trim().length>0;
  if(!attempt||!evidence||!nonempty(attempt.attempt_id)||!nonempty(attempt.object_identity)||!nonempty(attempt.object_version)||evidence.attempt_id!==attempt.attempt_id||evidence.object_identity!==attempt.object_identity||evidence.object_version!==attempt.object_version||evidence.request_status!=='SETTLED'||!nonempty(evidence.verification_receipt)||evidence.object_status!==(event==='VERIFIED_PRESENT'?'PRESENT':'ABSENT'))throw Object.assign(Error('CHARACTER_MEDIA_EVIDENCE_INVALID'),{code:'CHARACTER_MEDIA_EVIDENCE_INVALID'});
 }
 return next;
}
module.exports={transition};
