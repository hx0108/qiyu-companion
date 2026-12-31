'use strict';
const {applyGameAction}=require('./interaction-games');
function fail(code,status=409){throw Object.assign(new Error(code),{code,status});}
// Internal worker boundary. Never expose CHARACTER_LINE to the user action route.
// Caller must persist accepted USER_LINE before invoking, and commit this result
// in a fresh account-locked transaction after provider work.
async function prepareChainLine(store,{accountId,activityId,generateLine,moderateLine}) {
 const activity=store.companionActivities.get(activityId);
 if(!activity||activity.account_id!==accountId||activity.type!=='CHAIN')fail('RESOURCE_NOT_FOUND',404);
 if(activity.state!=='ACTIVE'||activity.checkpoint_json.turns.length%2!==1)fail('CHAIN_NOT_WAITING');
 if(typeof generateLine!=='function'||typeof moderateLine!=='function')fail('CHAIN_PROVIDER_UNAVAILABLE',503);
 const version=activity.version,round=activity.checkpoint_json.round;
 // Only explicit activity text is supplied; no private real-life memory lookup.
 const input={domain:'ACTIVITY',activity_id:activityId,character_id:activity.character_id,persona_version:activity.persona_version,opening:activity.checkpoint_json.content[0],turns:structuredClone(activity.checkpoint_json.turns)};
 const candidate=await generateLine(input);
 if(!candidate||typeof candidate.text!=='string'||!candidate.text.trim()||candidate.text.length>500)fail('CHAIN_OUTPUT_INVALID',502);
 const decision=await moderateLine(candidate.text,{accountId,direction:'OUTPUT'});
 if(decision?.allowed!==true)fail('CHAIN_OUTPUT_REJECTED',422);
 return {accountId,activityId,expectedVersion:version,idempotencyKey:`chain-character-${round}`,action:'CHARACTER_LINE',payload:{round,text:candidate.text.trim()}};
}
function commitChainLine(store,command){return applyGameAction(store,command);}
module.exports={prepareChainLine,commitChainLine};
