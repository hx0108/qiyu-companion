'use strict';

// Only activity endpoints load these bounded rows; ordinary chat pays no extra query cost.
async function loadActivityState(client, store, accountId, { activityId, characterId, clientActionId, includeMessages=false, afterSeq=0, limit=50 } = {}) {
  const result = activityId
    ? await client.query('SELECT payload_json,version FROM companion_activities WHERE account_id=$1 AND activity_id::text=$2', [accountId,activityId])
    : await client.query("SELECT payload_json,version FROM companion_activities WHERE account_id=$1 AND character_id::text=$2 AND state IN ('READY','ACTIVE','PAUSED') LIMIT 1", [accountId,characterId]);
  for (const row of result.rows) {
    const activity = {...row.payload_json,version:Number(row.version)};
    store.companionActivities.set(activity.activity_id, activity);
  }
  if (activityId && result.rows.length && includeMessages) for (const message of await listActivityMessages(client,accountId,{activityId,afterSeq,limit})) store.companionActivityMessages.set(message.message_id,message);
  if (activityId && result.rows.length && typeof clientActionId === 'string' && clientActionId.length > 0) {
    const actions = await client.query('SELECT payload_json FROM companion_activity_actions WHERE account_id=$1 AND activity_id::text=$2 AND client_action_id=$3', [accountId,activityId,clientActionId]);
    for (const row of actions.rows) {
      const action=row.payload_json;
      store.companionActivityActions.set(`${action.activity_id}:${action.client_action_id}`,action);
    }
  }
}

async function persistActivity(client, item, previous) {
  if (!previous) {
    await client.query(`INSERT INTO companion_activities(activity_id,account_id,character_id,type,domain,state,version,payload_json)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,[item.activity_id,item.account_id,item.character_id,item.type,item.domain,item.state,item.version,JSON.stringify(item)]);
    return;
  }
  const result=await client.query(`UPDATE companion_activities SET state=$3,version=$4,payload_json=$5::jsonb,updated_at=now()
    WHERE account_id=$1 AND activity_id=$2 AND version=$6 RETURNING activity_id`,[item.account_id,item.activity_id,item.state,item.version,JSON.stringify(item),previous.version]);
  if(result.rowCount!==1)throw Object.assign(new Error('活动版本冲突'),{status:409,code:'VERSION_CONFLICT'});
}

async function persistActivityAction(client,item) {
  await client.query(`INSERT INTO companion_activity_actions(action_id,activity_id,account_id,client_action_id,payload_json)
    VALUES($1,$2,$3,$4,$5::jsonb)`,[item.action_id,item.activity_id,item.account_id,item.client_action_id,JSON.stringify(item)]);
}
module.exports={loadActivityState,persistActivity,persistActivityAction};

async function loadActivityMessageSources(client,store,accountId,{sourceRefs=[]}={}){
 if(!Array.isArray(sourceRefs)||sourceRefs.length>10)throw Object.assign(new Error('JOURNAL_SOURCE_INVALID'),{code:'JOURNAL_SOURCE_INVALID',status:400});
 const ids=[...new Set(sourceRefs.filter(r=>r?.source_type==='ACTIVITY_MESSAGE'&&typeof r.source_id==='string').map(r=>r.source_id))];
 if(!ids.length)return;
 const exists=await client.query("SELECT to_regclass('public.companion_activity_messages') AS table_name");if(!exists.rows[0]?.table_name)return;
 const rows=await client.query(`SELECT m.payload_json,m.version,m.retention_expires_at,a.payload_json AS activity_json,a.version AS activity_version,a.state AS activity_state
 FROM companion_activity_messages m JOIN companion_activities a ON a.activity_id=m.activity_id AND a.account_id=m.account_id
 WHERE m.account_id=$1 AND m.message_id::text=ANY($2::text[]) AND m.retention_expires_at>now()`,[accountId,ids]);
 for(const row of rows.rows){
  const m={...row.payload_json,version:Number(row.version),retention_expires_at:new Date(row.retention_expires_at).toISOString()};store.companionActivityMessages.set(m.message_id,m);
  const a={...row.activity_json,version:Number(row.activity_version),state:row.activity_state};store.companionActivities.set(a.activity_id,a);
 }
}
async function persistActivityMessage(client,item,previous){
 if(previous){
  if(item.version<=previous.version)throw Object.assign(new Error('VERSION_CONFLICT'),{code:'VERSION_CONFLICT',status:409});
  const result=await client.query('UPDATE companion_activity_messages SET payload_json=$3::jsonb,version=$4,retention_expires_at=$5,updated_at=now() WHERE account_id=$1 AND message_id=$2 AND version=$6 RETURNING message_id',[item.account_id,item.message_id,JSON.stringify(item),item.version,item.retention_expires_at,previous.version]);
  if(result.rowCount!==1)throw Object.assign(new Error('VERSION_CONFLICT'),{code:'VERSION_CONFLICT',status:409});return;
 }
 await client.query(`INSERT INTO companion_activity_messages(message_id,activity_id,account_id,character_id,domain,seq,actor,payload_json,retention_expires_at,version)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10)`,[item.message_id,item.activity_id,item.account_id,item.character_id,item.domain,item.seq,item.actor,JSON.stringify(item),item.retention_expires_at,item.version]);
}
module.exports.loadActivityMessageSources=loadActivityMessageSources;
module.exports.persistActivityMessage=persistActivityMessage;

async function listActivityMessages(client,accountId,{activityId,afterSeq=0,limit=50}={}){
 if(!Number.isInteger(afterSeq)||afterSeq<0||!Number.isInteger(limit)||limit<1||limit>100)throw Object.assign(new Error('VALIDATION_ERROR'),{code:'VALIDATION_ERROR',status:400});
 const rows=await client.query(`SELECT payload_json,version,retention_expires_at FROM companion_activity_messages
 WHERE account_id=$1 AND activity_id::text=$2 AND seq>$3 AND retention_expires_at>now()
 AND COALESCE(payload_json->>'state','COMMITTED') NOT IN ('DELETED','REVOKED','SUPERSEDED')
 AND payload_json->>'deleted_at' IS NULL ORDER BY seq LIMIT $4`,[accountId,activityId,afterSeq,limit]);
 return rows.rows.map(row=>({...row.payload_json,version:Number(row.version),retention_expires_at:new Date(row.retention_expires_at).toISOString()}));
}
module.exports.listActivityMessages=listActivityMessages;
