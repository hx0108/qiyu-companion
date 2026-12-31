'use strict';
const {MediaEntitlementService}=require('./media-entitlement-service');
const {reserveDailyChatUsage,commitDailyChatUsage,releaseDailyChatUsage,estimateInputTokens,inputTokensFromProviderUsage}=require('./daily-chat-usage');
const fault=code=>Object.assign(Error(code),{code,status:409});
const {hasActiveUnlimitedVoiceTrial}=require('./active-voice-trial');
const speechReservationSeconds = {ASR:60,TTS:90};
function hasRoomSpeechMinutes(store,accountId) {
 if(hasActiveUnlimitedVoiceTrial(store,accountId))return true;
 const service=new MediaEntitlementService({store});
 return service.canReserve({accountId,capability:'TRANSCRIBE_ASR',quantity:1}) &&
        service.canReserve({accountId,capability:'SYNTHESIZE_TTS',quantity:1});
}
// A reservation must fit in one entitlement period. Keep the existing upper bound
// when available and allow shorter replies to use the balance left in a period.
function speechAllowance(service,accountId,kind='TTS'){
 let low=0,high=speechReservationSeconds[kind];
 const capability=kind==='ASR'?'TRANSCRIBE_ASR':'SYNTHESIZE_TTS';
 while(low<high){
  const quantity=Math.ceil((low+high)/2);
  if(service.canReserve({accountId,capability,quantity}))low=quantity;
  else high=quantity-1;
 }
 return low;
}
function createRoomCallUsage({clock=Date.now}={}){
 return {
  reserve(store,{accountId,callId,turnId,requestId,kind,input}){
   const call=store.callSessions.get(callId);
   if(!call||call.account_id!==accountId||call.kind!=='ROOM'||call.current?.turn_id!==turnId)throw fault('CALL_SEGMENT_STALE');
   const expires_at=new Date(clock()+60000).toISOString();
   if(kind==='REVIEW')return {kind,account_id:accountId,expires_at};
   if(kind==='LLM')return {...reserveDailyChatUsage(store,{accountId,now:new Date(clock()),estimatedInputTokens:estimateInputTokens(JSON.stringify(input))}),kind,expires_at};
   if(!['ASR','TTS'].includes(kind))throw fault('ROOM_USAGE_KIND_INVALID');
   const capability=kind==='ASR'?'TRANSCRIBE_ASR':'SYNTHESIZE_TTS';
   const service=new MediaEntitlementService({store,now:()=>new Date(clock())});
   const trial=hasActiveUnlimitedVoiceTrial(store,accountId,new Date(clock()));
   const quantity=trial?speechReservationSeconds[kind]:speechAllowance(service,accountId,kind);
   const minimum=kind==='ASR'&&Number.isInteger(input?.byteLength)?Math.max(1,Math.ceil((input.byteLength-44)/32000)):1;
   if(quantity<minimum)throw fault('ENTITLEMENT_QUOTA_EXCEEDED');
   const reservation=trial?null:service.reserve({accountId,jobId:requestId,capability,quantity});
   const speakerId=call.current.speaker_id;
   store.mediaJobs.set(requestId,{job_id:requestId,account_id:accountId,character_id:speakerId,character_version:store.characters.get(speakerId)?.version,conversation_id:null,source_message_id:null,input_asset_id:null,entitlement_id:reservation?.entitlement_id??null,type:kind,state:'RUNNING',attempts:1,provider:'room-call-adapter',created_at:new Date(clock()).toISOString()});
   return {kind,account_id:accountId,job_id:requestId,capability,reserved_quantity:quantity,unmetered_trial:trial,expires_at,...(kind==='TTS'&&typeof input?.text==='string'?{input_unicode_codepoints:Array.from(input.text).length}:{})};
  },
  settle(store,{accountId,reservation,usage,failed,notStarted=false}){
   if(reservation.account_id!==accountId)throw fault('ROOM_USAGE_ACCOUNT_MISMATCH');
   if(reservation.kind==='REVIEW')return {provider_billing_status:notStarted?'NOT_STARTED':failed?'UNKNOWN':'UNVERIFIED'};
   if(reservation.kind==='LLM'){
    if(notStarted){releaseDailyChatUsage(store,reservation);return {released:true};}
    const reported=inputTokensFromProviderUsage(usage,reservation.reservation_tokens),quantity=Math.min(reported,reservation.reservation_tokens);
    commitDailyChatUsage(store,reservation,{billedInputTokens:quantity});
    return {reported_quantity:reported,committed_quantity:quantity,...(reported>quantity?{usage_discrepancy:'EXCEEDS_RESERVATION'}:{})};
   }
   const service=new MediaEntitlementService({store,now:()=>new Date(clock())});
   const value=usage?.seconds;
   const reported=notStarted?0:(Number.isFinite(value)&&value>=0?Math.ceil(value):reservation.reserved_quantity);
   const quantity=Math.min(reported,reservation.reserved_quantity);
   if(!reservation.unmetered_trial){
    if(quantity===0)service.release({accountId,jobId:reservation.job_id,capability:reservation.capability});
   else service.commit({accountId,jobId:reservation.job_id,capability:reservation.capability,quantity});
   }
   const job=store.mediaJobs.get(reservation.job_id);
   if(job){job.state=failed||reported>quantity?'FAILED':'COMPLETED';job.failure_code=reported>quantity?'ROOM_USAGE_EXCEEDS_RESERVATION':failed?'ROOM_MEDIA_PROVIDER_FAILED':null;}
   return {reported_quantity:reported,committed_quantity:reservation.unmetered_trial?0:quantity,...(reservation.kind==='TTS'&&Number.isInteger(reservation.input_unicode_codepoints)?{input_unicode_codepoints:reservation.input_unicode_codepoints,provider_billing_status:notStarted?'NOT_STARTED':failed?'UNKNOWN':'UNVERIFIED'}:{}),...(reported>quantity?{usage_discrepancy:'EXCEEDS_RESERVATION'}:{})};
  }
 };
}
async function reconcileRoomCallUsage({store,accountId,callId,now=Date.now()}){
 const run=s=>{const call=s.callSessions.get(callId);if(!call||call.account_id!==accountId||call.kind!=='ROOM')throw fault('CALL_NOT_FOUND');const usage=createRoomCallUsage({clock:()=>now});let settled=0;
  for(const receipt of Object.values(call.media_usage_receipts||{})){if(receipt.state!=='RESERVED'||Date.parse(receipt.expires_at??receipt.reservation.expires_at)>now)continue;receipt.settlement=usage.settle(s,{accountId,reservation:receipt.reservation,failed:true});receipt.state='SETTLED';receipt.reconciled=true;settled++;}
  if(settled&&call.state==='ACTIVE'){call.epoch++;call.current=null;call.playback_state='PAUSED';}return {settled};};
 return store.withAccountTransaction?store.withAccountTransaction(accountId,run,{lockMemory:true,lockDailyUsage:true,roomCallScope:{callId}}):run(store);
}
module.exports={createRoomCallUsage,reconcileRoomCallUsage,hasRoomSpeechMinutes,speechAllowance};
