'use strict';

// The caller owns BEGIN/COMMIT/ROLLBACK and must connect as a separately
// provisioned cleanup identity. This module is deliberately not scheduled.
async function purgeRoomModeration(client, { accountId, roomId, requestKey }) {
 if (![accountId, roomId, requestKey].every(x => typeof x === 'string' && x.length)) throw new Error('ROOM_CLEANUP_INVALID');
 const account = await client.query('SELECT account_id FROM accounts WHERE account_id=$1 FOR UPDATE', [accountId]);
 if (account.rowCount !== 1) return false;
 const target = await client.query(`SELECT m.state, m.decision, m.client_action_id FROM companion_room_input_moderation m
 JOIN companion_room_moderation_retention_clearance c USING(account_id,room_id,request_key)
 WHERE m.account_id=$1 AND m.room_id=$2 AND m.request_key=$3
 AND m.state IN ('APPROVED','REJECTED','STALE') AND c.state='CLEARED'
 AND m.updated_at <= now() - interval '30 days' FOR UPDATE OF m,c`, [accountId,roomId,requestKey]);
 if (target.rowCount !== 1) return false;
 const reviews = await client.query(`SELECT reviewed_at <= now() - interval '30 days' AS expired
 FROM companion_room_moderation_unknown_review WHERE account_id=$1 AND room_id=$2 AND request_key=$3`,[accountId,roomId,requestKey]);
 if(reviews.rows.some(row=>row.expired!==true)) return false;
 if(reviews.rows.length){
  const evidence=await client.query(`SELECT resolution FROM companion_room_moderation_resolution_evidence
   WHERE account_id=$1 AND room_id=$2 AND request_key=$3`,[accountId,roomId,requestKey]);
  if(evidence.rowCount!==1 || evidence.rows[0].resolution!==target.rows[0].decision) return false;
 }
 const aliases = await client.query("SELECT request_key, created_at <= now() - interval '30 days' AS expired FROM companion_room_input_moderation_key_alias WHERE account_id=$1 AND room_id=$2 AND canonical_key=$3 FOR UPDATE", [accountId,roomId,requestKey]);
 if (!aliases.rows.some(row => row.request_key === requestKey)) throw new Error('ROOM_CLEANUP_ALIAS_MISSING');
 if (aliases.rows.some(row => row.expired !== true)) return false;
 const keys = aliases.rows.map(row => row.request_key);
 const path = `/api/v1/rooms/${roomId}/messages`;
 const caches = await client.query(`SELECT idempotency_key, updated_at <= now() - interval '30 days' AS expired
 FROM idempotency_keys WHERE account_id=$1 AND request_method='POST' AND request_path=$2
 AND idempotency_key=ANY($3::text[]) FOR UPDATE`, [accountId,path,keys]);
 if (caches.rows.some(row => row.expired !== true)) return false;
 // The action is a separate idempotency record, not the retained room message.
 // Remove it with the ledger so an expired action cannot silently replay.
 const actionId = target.rows[0].client_action_id;
 if(reviews.rows.length){
  await client.query('DELETE FROM companion_room_moderation_unknown_review WHERE account_id=$1 AND room_id=$2 AND request_key=$3',[accountId,roomId,requestKey]);
  await client.query('DELETE FROM companion_room_moderation_resolution_evidence WHERE account_id=$1 AND room_id=$2 AND request_key=$3',[accountId,roomId,requestKey]);
 }
 if (actionId) await client.query('DELETE FROM companion_room_actions WHERE account_id=$1 AND room_id=$2 AND client_action_id=$3', [accountId,roomId,actionId]);
 await client.query("DELETE FROM idempotency_keys WHERE account_id=$1 AND request_method='POST' AND request_path=$2 AND idempotency_key=ANY($3::text[])", [accountId,path,keys]);
 await client.query('DELETE FROM companion_room_moderation_retention_clearance WHERE account_id=$1 AND room_id=$2 AND request_key=$3', [accountId,roomId,requestKey]);
 await client.query('DELETE FROM companion_room_input_moderation_key_alias WHERE account_id=$1 AND room_id=$2 AND canonical_key=$3', [accountId,roomId,requestKey]);
 let removed;
 try { removed = await client.query('DELETE FROM companion_room_input_moderation WHERE account_id=$1 AND room_id=$2 AND request_key=$3', [accountId,roomId,requestKey]); }
 catch (error) {
  // The separate UNKNOWN review record has its own unresolved retention policy.
  // The caller must roll back the entire transaction; do not remove it here.
  if(error.code==='23503' && error.constraint==='companion_room_moderation_unk_account_id_room_id_request_k_fkey') {
   throw Object.assign(new Error('ROOM_CLEANUP_REVIEW_RETENTION_PENDING'),{code:'ROOM_CLEANUP_REVIEW_RETENTION_PENDING',cause:error});
  }
  throw error;
 }
 if (removed.rowCount !== 1) throw new Error('ROOM_CLEANUP_LOST');
 return true;
}

// Only an independently authenticated reviewer may call this within its own
// transaction. Holding the same account lock serializes review with cleanup.
async function reviewRoomModerationRetention(client, {accountId,roomId,requestKey,state,reviewer}) {
 if (![accountId,roomId,requestKey,reviewer].every(x=>typeof x==='string'&&x.length) || !['HELD','CLEARED'].includes(state)) throw new Error('ROOM_REVIEW_INVALID');
 const account=await client.query('SELECT account_id FROM accounts WHERE account_id=$1 FOR UPDATE',[accountId]);
 if(account.rowCount!==1) throw new Error('ROOM_REVIEW_ACCOUNT_MISSING');
 await client.query(`INSERT INTO companion_room_moderation_retention_clearance(account_id,room_id,request_key,state,reviewer)
 VALUES($1,$2,$3,$4,$5) ON CONFLICT(account_id,room_id,request_key)
 DO UPDATE SET state=EXCLUDED.state,reviewer=EXCLUDED.reviewer,reviewed_at=now()`,[accountId,roomId,requestKey,state,reviewer]);
}
module.exports = { purgeRoomModeration, reviewRoomModerationRetention };
