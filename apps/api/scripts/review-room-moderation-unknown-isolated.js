'use strict';
const {randomUUID}=require('node:crypto');
const {Pool}=require('pg');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// This records an unresolved review only; it cannot approve or resolve a request.
async function main({env=process.env,args=process.argv.slice(2),poolFactory=o=>new Pool(o)}={}){
 if(env.NODE_ENV!=='development'||env.QIYU_ROOM_UNKNOWN_REVIEW_ISOLATED!=='true'||args.length!==1||args[0]!=='--once')throw Error('UNKNOWN_REVIEW_DISABLED');
 let url;try{url=new URL(env.QIYU_ROOM_UNKNOWN_REVIEW_URL);}catch{throw Error('UNKNOWN_REVIEW_DATABASE_INVALID');}
 if(!['postgres:','postgresql:'].includes(url.protocol)||url.username!=='qiyu_ledger_reviewer_synthetic'||url.hostname!=='127.0.0.1'||url.port!=='54381'||!/^\/qiyu_ledger_worker_synthetic[0-9]*$/.test(url.pathname)||url.search||url.hash)throw Error('UNKNOWN_REVIEW_DATABASE_INVALID');
 const accountId=env.QIYU_ROOM_UNKNOWN_REVIEW_ACCOUNT,roomId=env.QIYU_ROOM_UNKNOWN_REVIEW_ROOM,requestKey=env.QIYU_ROOM_UNKNOWN_REVIEW_KEY,reason=env.QIYU_ROOM_UNKNOWN_REVIEW_REASON,nextReview=new Date(env.QIYU_ROOM_UNKNOWN_REVIEW_NEXT);
 if(!UUID.test(accountId||'')||!UUID.test(roomId||'')||typeof requestKey!=='string'||requestKey.length<1||requestKey.length>128||!['NO_PROVIDER_RECEIPT','BILLING_UNRESOLVED','DISPUTE_OR_HOLD','OTHER'].includes(reason)||!Number.isFinite(nextReview.getTime())||nextReview.getTime()<=Date.now())throw Error('UNKNOWN_REVIEW_SCOPE_INVALID');
 const pool=poolFactory({connectionString:url.href,max:1});let client;
 try{client=await pool.connect();await client.query('BEGIN');
  const identity=await client.query("SELECT current_user='qiyu_ledger_reviewer_synthetic' AND rolcanlogin AND NOT rolsuper AND NOT rolbypassrls AND NOT pg_has_role(current_user,'qiyu_app','member') AND NOT has_any_column_privilege(current_user,'companion_room_input_moderation','UPDATE') AS allowed FROM pg_roles WHERE rolname=current_user");
  if(identity.rows[0]?.allowed!==true)throw Error('UNKNOWN_REVIEW_IDENTITY_INVALID');
  await client.query("SELECT set_config('app.account_id',$1,true)",[accountId]);
  const account=await client.query('SELECT account_id FROM accounts WHERE account_id=$1 FOR UPDATE',[accountId]);if(account.rowCount!==1)throw Error('UNKNOWN_REVIEW_NOT_FOUND');
  const record=await client.query("SELECT request_key FROM companion_room_input_moderation WHERE account_id=$1 AND room_id=$2 AND request_key=$3 AND state='UNKNOWN' AND updated_at <= now()-interval '7 days'",[accountId,roomId,requestKey]);
  if(record.rowCount!==1)throw Error('UNKNOWN_REVIEW_NOT_DUE');
  const id=randomUUID();await client.query('INSERT INTO companion_room_moderation_unknown_review(review_id,account_id,room_id,request_key,reviewer,reason,next_review_at) VALUES($1,$2,$3,$4,current_user,$5,$6)',[id,accountId,roomId,requestKey,reason,nextReview]);
  await client.query('COMMIT');return {review_id:id,state:'UNKNOWN'};
 }catch(error){if(client)await client.query('ROLLBACK');throw error;}finally{if(client)client.release();await pool.end();}
}
if(require.main===module)main().then(result=>process.stdout.write(JSON.stringify(result)+'\n')).catch(error=>{process.stderr.write((error.code||'UNKNOWN_REVIEW_FAILED')+'\n');process.exitCode=1;});
module.exports={main};
