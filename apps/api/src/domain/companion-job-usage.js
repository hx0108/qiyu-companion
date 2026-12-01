'use strict';
const {reserveDailyChatUsage,commitDailyChatUsage,estimateInputTokens,inputTokensFromProviderUsage}=require('./daily-chat-usage');
function reserveJobUsage(store,job,token,input,expiresAt,now=new Date()){
 if(Object.values(job.usage_receipts||{}).some(r=>r.state==='RESERVED'))throw Object.assign(new Error('JOB_USAGE_RECONCILIATION_REQUIRED'),{code:'JOB_USAGE_RECONCILIATION_REQUIRED'});
 const reservation=reserveDailyChatUsage(store,{accountId:job.account_id,now,estimatedInputTokens:estimateInputTokens(JSON.stringify(input))});
 job.usage_receipts??={};job.usage_receipts[token]={state:'RESERVED',reservation,expires_at:expiresAt};job.version++;
}
function settleJobUsage(store,job,token,usage){
 const receipt=job.usage_receipts?.[token];if(!receipt||receipt.state!=='RESERVED')return receipt?.usage_discrepancy??null;
 const reported=inputTokensFromProviderUsage(usage,receipt.reservation.reservation_tokens);receipt.reported_input_tokens=reported;
 if(reported>receipt.reservation.reservation_tokens)receipt.usage_discrepancy='EXCEEDS_RESERVATION';
 commitDailyChatUsage(store,receipt.reservation,{billedInputTokens:Math.min(reported,receipt.reservation.reservation_tokens)});
 receipt.state='SETTLED';job.version++;return receipt.usage_discrepancy??null;
}
function reconcileJobUsage(store,job,now=Date.now()){
 let settled=0;for(const [token,receipt] of Object.entries(job.usage_receipts||{}))if(receipt.state==='RESERVED'&&Date.parse(receipt.expires_at)<=now){settleJobUsage(store,job,token);receipt.reconciled=true;settled++;}return settled;
}
module.exports={reserveJobUsage,settleJobUsage,reconcileJobUsage};
