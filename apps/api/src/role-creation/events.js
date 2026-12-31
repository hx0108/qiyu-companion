'use strict';
const {DAY,iso,stableHash,keys,requireThat,output} = require('./core');
const paths=['official','adapted','generated','custom','oc'];
const allowed=new Set(['creation_eligible','creation_view','match_completed','candidate_ready','preview_opened',
  'rehearsal_turn_done','adjustment_applied','adjustment_undone','creation_committed','first_formal_turn']);

// This table records optional product analytics only. No text, free-form IDs,
// profile fields, reply or authorization contents reach the event payload.
async function record(store,aid,event,token,meta={},now=Date.now()) {
  if(!allowed.has(event)) throw TypeError('Unknown creation event');
  // A short creation transaction already loaded the consent rows. Avoid
  // an analytics write query altogether when the independent grant is absent.
  if(store.roleCreationMode==='session' && !store.roleCreation?.consent.get('analytics')?.enabled)return false;
  const id=stableHash(['v3',aid,event,token]);
  const fields={id,account_id:aid,event,version:1,occurred_at:iso(now)};
  if(paths.includes(meta.origin)) fields.origin=meta.origin;
  if(['direct','carry','fresh'].includes(meta.mode)) fields.mode=meta.mode;
  if(Number.isInteger(meta.count)) fields.count=Math.min(7,Math.max(0,meta.count));
  const expires=iso(now+30*DAY);
  if(store.client) {
    const result=await store.client.query(
      'INSERT INTO role_creation_events(account_id,id,payload,expires_at) SELECT account_id,$2,$3::jsonb,$4 FROM accounts '+
      "WHERE account_id=$1 AND account_status='OPEN' AND deleted_at IS NULL AND trial_behavior_enabled "+
      "AND EXISTS (SELECT 1 FROM role_creation_consent WHERE account_id=$1 AND id='analytics' "+
      "AND payload @> '{\"version\":\"role-analytics-v1\",\"enabled\":true}'::jsonb "+
      "AND (expires_at IS NULL OR expires_at>statement_timestamp())) ON CONFLICT DO NOTHING",
      [aid,id,fields,expires]);
    return result.rowCount===1;
  }
  const state=store.roleCreation || store.roleCreationAccounts?.get(aid);
  const grant=state?.consent?.get('analytics');
  if(grant?.version!=='role-analytics-v1'||grant.enabled!==true||grant.account_id!==aid||
     (grant.expires_at&&Date.parse(grant.expires_at)<=now)||!store.account(aid)?.trial_behavior_enabled||state.events.has(id))return false;
  state.events.set(id,{...fields,expires_at:expires});
  return true;
}
async function clientEvent(x,b) {
  keys(b,['event','exposure_id','origin']);
  requireThat(['creation_view','preview_opened'].includes(b.event) &&
    typeof b.exposure_id==='string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(b.exposure_id) &&
    (b.origin===undefined || paths.includes(b.origin)));
  return output({recorded:await record(x.store,x.aid,b.event,b.exposure_id,b,x.now)});
}
async function flushFormalEvents(store) {
  for(const item of store.roleFormalEvents||[]) await record(store,store.accountId,'first_formal_turn',item.characterId,item);
  store.roleFormalEvents=[];
}
module.exports={record,clientEvent,flushFormalEvents};
