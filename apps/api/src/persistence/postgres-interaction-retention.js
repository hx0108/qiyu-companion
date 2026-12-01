'use strict';
const {applyInteractionRetention}=require('../domain/interaction-retention');
const {invalidateJournalSources}=require('./postgres-journal-invalidation');
// Explicit interaction/retention paths only. Account lock is held by caller.
async function purgeExpiredInteractions(client,accountId,{now=new Date(),limit=200}={}) {
 if(!Number.isInteger(limit)||limit<1||limit>500)throw new TypeError('invalid retention batch');
 const exists=await client.query("SELECT to_regclass('public.companion_room_messages') AS rooms,to_regclass('public.companion_activities') AS activities");
 const accountRow=(await client.query('SELECT retention_policy_id FROM accounts WHERE account_id=$1',[accountId])).rows[0];
 if(!accountRow)return;
 const account={account_id:accountId,raw_interaction_retention_days:accountRow.retention_policy_id==='RETENTION_90D'?90:30};
 const store={accounts:new Map([[accountId,account]]),companionActivities:new Map(),companionActivityMessages:new Map(),companionActivityActions:new Map(),companionRoomMessages:new Map(),companionRoomActions:new Map(),companionRoomTurns:new Map()};
 const refs=[];
 if(exists.rows[0].activities){
  const activities=await client.query(`SELECT payload_json,version FROM companion_activities WHERE account_id=$1
   AND payload_json->>'retention_redacted_at' IS NULL AND LEAST(COALESCE((payload_json->>'retention_expires_at')::timestamptz,'infinity'::timestamptz),COALESCE((payload_json->>'created_at')::timestamptz,created_at)+make_interval(days=>$3))<=$2 LIMIT $4 FOR UPDATE`,[accountId,now,account.raw_interaction_retention_days,limit]);
  for(const row of activities.rows)store.companionActivities.set(row.payload_json.activity_id,{...row.payload_json,version:Number(row.version)});
  const messages=await client.query(`SELECT payload_json,version FROM companion_activity_messages WHERE account_id=$1 AND LEAST(retention_expires_at,created_at+make_interval(days=>$4))<=$2 AND payload_json->>'retention_redacted_at' IS NULL LIMIT $3 FOR UPDATE`,[accountId,now,limit,account.raw_interaction_retention_days]);
  for(const row of messages.rows){store.companionActivityMessages.set(row.payload_json.message_id,{...row.payload_json,version:Number(row.version)});refs.push({source_type:'ACTIVITY_MESSAGE',source_id:row.payload_json.message_id});}
  const ids=[...new Set([...store.companionActivities.keys(),...messages.rows.map(r=>r.payload_json.activity_id)])];
  if(ids.length){
   const parents=await client.query('SELECT payload_json,version FROM companion_activities WHERE account_id=$1 AND activity_id=ANY($2::uuid[]) FOR UPDATE',[accountId,ids]);
   for(const row of parents.rows)store.companionActivities.set(row.payload_json.activity_id,{...row.payload_json,version:Number(row.version)});
   const actions=await client.query('SELECT payload_json FROM companion_activity_actions WHERE account_id=$1 AND activity_id=ANY($2::uuid[])',[accountId,ids]);
   for(const row of actions.rows)store.companionActivityActions.set(row.payload_json.action_id,row.payload_json);
  }
 }
 if(exists.rows[0].rooms){
  const messages=await client.query(`SELECT payload_json FROM companion_room_messages WHERE account_id=$1 AND payload_json->>'retention_redacted_at' IS NULL
   AND LEAST(COALESCE((payload_json->>'retention_expires_at')::timestamptz,'-infinity'::timestamptz),COALESCE((payload_json->>'created_at')::timestamptz,'-infinity'::timestamptz)+make_interval(days=>$4))<=$2 LIMIT $3 FOR UPDATE`,[accountId,now,limit,account.raw_interaction_retention_days]);
  for(const row of messages.rows){const m=row.payload_json;if(!m.created_at)m.retention_expires_at=now.toISOString();store.companionRoomMessages.set(m.message_id,m);refs.push({source_type:'ROOM_MESSAGE',source_id:m.message_id});}
  const ids=[...new Set(messages.rows.map(r=>r.payload_json.room_id))];
  if(ids.length)for(const [table,map,id] of [['companion_room_actions','companionRoomActions','action_id'],['companion_room_turns','companionRoomTurns','turn_id']]){
   const rows=await client.query(`SELECT payload_json FROM ${table} WHERE account_id=$1 AND room_id=ANY($2::uuid[])`,[accountId,ids]);
   for(const row of rows.rows)store[map].set(row.payload_json[id],row.payload_json);
  }
 }
 const result=applyInteractionRetention(store,account,now);
 for(const [table,map,id] of [['companion_activities','companionActivities','activity_id'],['companion_activity_messages','companionActivityMessages','message_id'],['companion_activity_actions','companionActivityActions','action_id'],['companion_room_messages','companionRoomMessages','message_id'],['companion_room_actions','companionRoomActions','action_id'],['companion_room_turns','companionRoomTurns','turn_id']])for(const item of store[map].values()){
  const versioned=['companion_activities','companion_activity_messages'].includes(table);
  const stateful=table==='companion_activities';
  await client.query(`UPDATE ${table} SET payload_json=$3::jsonb${versioned?',version=$4':''}${stateful?',state=$5':''} WHERE account_id=$1 AND ${id}=$2`,[accountId,item[id],JSON.stringify(item),...(versioned?[item.version]:[]),...(stateful?[item.state]:[])]);
 }
 const expiredIds=[...store.companionActivities.values()].filter(a=>a.retention_redacted_at).map(a=>a.activity_id);
 const jobsExist=await client.query("SELECT to_regclass('public.companion_jobs') AS jobs");
 if(expiredIds.length&&jobsExist.rows[0].jobs)await client.query(`UPDATE companion_jobs SET state=CASE WHEN state IN ('PENDING','RUNNING') THEN 'CANCELLED' ELSE state END,
 version=version+1,epoch=epoch+1,lease_owner=NULL,lease_token=NULL,lease_until=NULL,
 payload_json=payload_json || jsonb_build_object('result',NULL,'state',CASE WHEN state IN ('PENDING','RUNNING') THEN 'CANCELLED' ELSE state END,'version',version+1,'epoch',epoch+1,'lease_owner',NULL,'lease_token',NULL,'lease_until',NULL)
 WHERE account_id=$1 AND kind='CHAIN_GENERATE' AND payload_json->>'activity_id'=ANY($2::text[])`,[accountId,expiredIds]);
 // HTTP idempotency retains a denial tombstone, so expiry cannot replay old text
 // and cannot recreate an old request as a fresh paid operation.
 await client.query(`UPDATE idempotency_keys SET response_status=410,response_body='{"error":{"code":"INTERACTION_CONTENT_EXPIRED","message":"内容已过保留期"}}'::jsonb,updated_at=now()
 WHERE account_id=$1 AND request_path ~ '^(/api/v1)?/(activities|rooms|room-calls|calls)/'
 AND (created_at+make_interval(days=>$2)<=$3 OR EXISTS(SELECT 1 FROM unnest($4::text[]) id WHERE position(id IN request_path)>0) OR EXISTS(SELECT 1 FROM unnest($5::text[]) source_id WHERE position(source_id IN response_body::text)>0))
 AND response_status IS DISTINCT FROM 410`,[accountId,account.raw_interaction_retention_days,now,expiredIds,refs.map(ref=>ref.source_id)]);
 const callColumns=await client.query("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='call_sessions' AND column_name='room_payload_json') AS available");
 if(callColumns.rows[0].available)await client.query(`UPDATE call_sessions SET room_payload_json=room_payload_json || jsonb_build_object('current',NULL,'heard_commits','{}'::jsonb)
 WHERE account_id=$1 AND kind='ROOM' AND COALESCE((room_payload_json->>'started_at')::timestamptz,'infinity'::timestamptz)+make_interval(days=>$2)<=$3`,[accountId,account.raw_interaction_retention_days,now]);
 const summaryTable=await client.query("SELECT to_regclass('public.companion_room_summaries') AS name");
 if(summaryTable.rows[0]?.name)await client.query("UPDATE companion_room_summaries SET state='INVALIDATED',version=version+1,payload_json=payload_json||jsonb_build_object('state','INVALIDATED','text',NULL,'version',version+1) WHERE summary_id IN (SELECT summary_id FROM companion_room_summaries WHERE account_id=$1 AND state='ACTIVE' AND ((payload_json->>'retention_expires_at')::timestamptz<=$2 OR payload_json->'source_ids' ?| $3::text[]) LIMIT $4)",[accountId,now,refs.filter(r=>r.source_type==='ROOM_MESSAGE').map(r=>r.source_id),limit]);
 await invalidateJournalSources(client,accountId,refs);
 return result;
}
module.exports={purgeExpiredInteractions};

