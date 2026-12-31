'use strict';
// Only call from a separately authenticated reviewer transaction. No route or
// application grant is created here; caller must enforce reviewer session/RBAC.
async function decidePresetEvidence(client,{reviewerId,evidenceId,decision}){
 if(!reviewerId||!evidenceId||!['APPROVED','REJECTED'].includes(decision))throw Object.assign(Error('VOICE_REVIEW_INVALID'),{code:'VOICE_REVIEW_INVALID'});
 const result=await client.query(`UPDATE voice_preset_review_evidence AS e SET state=$3,reviewed_by=$2,reviewed_at=now()
 WHERE e.evidence_id=$1 AND e.state='PENDING' AND EXISTS
 (SELECT 1 FROM reviewer_accounts r WHERE r.reviewer_id=$2 AND r.state='ACTIVE' AND 'REVIEWER'=ANY(r.roles))
 RETURNING e.evidence_id,e.voice_id,e.state`,[evidenceId,reviewerId,decision]);
 if(result.rowCount!==1)throw Object.assign(Error('VOICE_REVIEW_NOT_AVAILABLE'),{code:'VOICE_REVIEW_NOT_AVAILABLE'});
 return result.rows[0];
}
module.exports={decidePresetEvidence};
