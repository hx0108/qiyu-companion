'use strict';
const {assessSafety,responseForExistingSafetyMode}=require('./safety-policy');
const {stopRoom}=require('./room-service');
// Account and room state are changed in the caller's account transaction.
// The fixed text is returned to the caller and must not be passed to a model.
function applyRoomSafety({store,accountId,roomId},{text}){
 const account=store.accounts.get(accountId),room=store.companionRooms.get(roomId);
 if(!account||!room||room.account_id!==accountId)throw Object.assign(Error('RESOURCE_NOT_FOUND'),{code:'RESOURCE_NOT_FOUND',status:404});
 if(typeof text!=='string'||!text.trim()||text.length>4000)throw Object.assign(Error('VALIDATION_ERROR'),{code:'VALIDATION_ERROR',status:400});
 const safety=responseForExistingSafetyMode(account.safety_mode)||assessSafety(text);
 if(!safety)return null;
 if(safety.safetyMode)account.safety_mode=safety.safetyMode;
 if(safety.ageReview){account.age_status='AGE_REVIEW';account.age_reason_codes=['SELF_REPORTED_MINOR'];}
 if(safety.pause)account.user_pause_state='PAUSED';
 stopRoom(store,{accountId,roomId});
 return {code:safety.code,mode:account.safety_mode,text:safety.text};
}
module.exports={applyRoomSafety};
