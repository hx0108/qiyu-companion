'use strict';
// Each persistence callback owns its own short transaction. The moderation
// provider is deliberately invoked only between those transactions.
async function moderateRoomInput({reserve,moderate,markUnknown,finalize}){
 const reservation=await reserve();
 if(!reservation.created){
  if(reservation.record.state==='APPROVED')return finalize({record:reservation.record,result:null});
  if(reservation.record.state==='STALE')throw Object.assign(Error('ROOM_MODERATION_CONTEXT_CHANGED'),{status:409});
  throw Object.assign(Error(reservation.record.state==='REJECTED'?'ROOM_INPUT_REJECTED':'ROOM_MODERATION_OUTCOME_PENDING'),{status:409});
 }
 let result;
 try{result=await moderate();}catch(error){await markUnknown();throw error;}
 if(!result||!['PASS','REVIEW','BLOCK'].includes(result.decision)||
   (result.providerRequestId!=null&&(typeof result.providerRequestId!=='string'||result.providerRequestId.length>256))||
   (result.policyVersion!=null&&(typeof result.policyVersion!=='string'||result.policyVersion.length>128))){await markUnknown();throw Object.assign(Error('ROOM_MODERATION_RESULT_INVALID'),{status:502});}
 // finalize must perform state revalidation, ledger transition, message write,
 // and idempotent response in one transaction. It returns BLOCK as a value so
 // that a rejection record is committed instead of rolled back by a throw.
 return finalize({record:reservation.record,result});
}
module.exports={moderateRoomInput};
