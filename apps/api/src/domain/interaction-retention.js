'use strict';
const {createHash}=require('node:crypto');
const DAY=86400000;
function retentionFields(store,accountId,now=new Date()) {
 const account=store.accounts?.get(accountId);
 const days=Number.isInteger(account?.raw_interaction_retention_days)?account.raw_interaction_retention_days:90;
 return {created_at:now.toISOString(),retention_expires_at:new Date(now.getTime()+days*DAY).toISOString()};
}
function expired(item,account,now=Date.now()) {
 const stamp=Date.parse(item.retention_expires_at);
 const created=Date.parse(item.created_at);
 const days=Number.isInteger(account?.raw_interaction_retention_days)?account.raw_interaction_retention_days:90;
 const cutoff=Number.isFinite(created)?created+days*DAY:Infinity;
 return Math.min(Number.isFinite(stamp)?stamp:Infinity,cutoff)<=Number(now);
}
function expireActivity(activity,now=new Date()) {
 if(activity.retention_redacted_at)return;
 activity.state='EXPIRED';activity.version++;activity.epoch=(activity.epoch||0)+1;
 activity.checkpoint_json={node:0,choices:[],turns:[],content:[],round:0,attempts:0,locked_answers:[]};
 activity.result=null;activity.retention_redacted_at=now.toISOString();activity.updated_at=now.toISOString();
}
function redactAction(action,now) {
 // Preserve identity as a tombstone, never replay the old payload or compare raw fingerprints.
 action.fingerprint_hash=createHash('sha256').update(action.fingerprint||'').digest('hex');
 delete action.fingerprint;action.result=null;action.retention_redacted_at=now.toISOString();
}
function applyInteractionRetention(store,account,now=new Date()) {
 for(const item of store.companionRoomSummaries?.values()||[])if(item.account_id===account.account_id&&item.state==='ACTIVE'&&!require('./room-summary').validRoomSummary(store,item,now.getTime())){item.state='INVALIDATED';item.text=null;item.version++;}
 const keys=new Set(),activityIds=new Set();let activityCount=0,roomCount=0;
 for(const [map,type] of [['companionActivityMessages','ACTIVITY_MESSAGE'],['companionRoomMessages','ROOM_MESSAGE']]) {
  for(const message of store[map]?.values()||[]) {
   if(message.account_id!==account.account_id||message.retention_redacted_at||!expired(message,account,now.getTime()))continue;
   message.text=null;message.state='EXPIRED';message.version=(message.version||1)+1;message.retention_redacted_at=now.toISOString();
   keys.add(`${type}:${message.message_id}`);
   if(type==='ACTIVITY_MESSAGE'){activityCount++;activityIds.add(message.activity_id);}else roomCount++;
  }
 }
 for(const activity of store.companionActivities?.values()||[]) {
  if(activity.account_id!==account.account_id)continue;
  if(activityIds.has(activity.activity_id)||expired(activity,account,now.getTime())){
   activityIds.add(activity.activity_id);expireActivity(activity,now);
  }
 }
 for(const action of store.companionActivityActions?.values()||[])if(action.account_id===account.account_id&&activityIds.has(action.activity_id)&&!action.retention_redacted_at)redactAction(action,now);
 for(const action of store.companionRoomActions?.values()||[])if(action.account_id===account.account_id&&!action.retention_redacted_at&&(keys.has(`ROOM_MESSAGE:${action.result?.message?.message_id}`)||expired(action.result?.message||action,account,now.getTime())))redactAction(action,now);
 for(const turn of store.companionRoomTurns?.values()||[]) {
  if(turn.account_id!==account.account_id)continue;
  for(const commit of Object.values(turn.commits||{}))if(keys.has(`ROOM_MESSAGE:${commit.message?.message_id}`)||expired(commit.message||{},account,now.getTime())){commit.text=null;if(commit.message){commit.message.text=null;commit.message.state='EXPIRED';}commit.retention_redacted_at=now.toISOString();}
 }
 for(const job of store.companionJobs?.values()||[])if(job.account_id===account.account_id&&activityIds.has(job.activity_id)){
  job.result=null;if(['PENDING','RUNNING','LEASED'].includes(job.state)){job.state='CANCELLED';job.lease_owner=null;job.lease_token=null;job.lease_until=null;job.epoch=(job.epoch||0)+1;job.version=(job.version||1)+1;}
 }
 for(const entry of store.companionJournalEntries?.values()||[]) {
  if(entry.account_id!==account.account_id||entry.state==='DELETED')continue;
  let changed=false;
  for(const paragraph of entry.paragraphs||[])if((paragraph.source_keys||[]).some(key=>keys.has(key))){paragraph.text=null;paragraph.invalidated=true;changed=true;}
  if(changed){entry.state='NEEDS_REVIEW';entry.version++;entry.updated_at=now.toISOString();}
 }
 return {expired_activity_messages:activityCount,expired_room_messages:roomCount};
}
module.exports={retentionFields,expired,expireActivity,applyInteractionRetention};


