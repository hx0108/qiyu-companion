'use strict';
const {Pool}=require('pg');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Read-only queue for a synthetic account. No state transition or approval.
async function main({env=process.env,args=process.argv.slice(2),poolFactory=o=>new Pool(o)}={}){
 if(env.NODE_ENV!=='development'||env.QIYU_ROOM_UNKNOWN_ISOLATED!=='true'||args.length!==1||args[0]!=='--once')throw Error('UNKNOWN_QUEUE_DISABLED');
 let url;try{url=new URL(env.QIYU_ROOM_UNKNOWN_URL);}catch{throw Error('UNKNOWN_QUEUE_DATABASE_INVALID');}
 if(!['postgres:','postgresql:'].includes(url.protocol)||url.username!=='qiyu_app'||url.hostname!=='127.0.0.1'||url.port!=='54381'||!/^\/qiyu_ledger_worker_synthetic[0-9]*$/.test(url.pathname)||url.search||url.hash)throw Error('UNKNOWN_QUEUE_DATABASE_INVALID');
 const accountId=env.QIYU_ROOM_UNKNOWN_ACCOUNT,limit=Number(env.QIYU_ROOM_UNKNOWN_LIMIT);
 if(!UUID.test(accountId||'')||!Number.isInteger(limit)||limit<1||limit>100)throw Error('UNKNOWN_QUEUE_SCOPE_INVALID');
 const pool=poolFactory({connectionString:url.href,max:1});let client;
 try{client=await pool.connect();await client.query('BEGIN READ ONLY');
  const identity=await client.query("SELECT current_user='qiyu_app' AND NOT rolsuper AND NOT rolbypassrls AS allowed FROM pg_roles WHERE rolname=current_user");
  if(identity.rows[0]?.allowed!==true)throw Error('UNKNOWN_QUEUE_IDENTITY_INVALID');
  await client.query("SELECT set_config('app.account_id',$1,true)",[accountId]);
  const result=await client.query(`SELECT room_id,request_key,provider_request_id,updated_at,
   CASE WHEN updated_at <= now()-interval '90 days' THEN 'MANUAL_REVIEW' ELSE 'VERIFY' END AS review_due
   FROM companion_room_input_moderation WHERE account_id=$1 AND state='UNKNOWN'
   AND updated_at <= now()-interval '7 days' ORDER BY updated_at,room_id,request_key LIMIT $2`,[accountId,limit]);
  await client.query('COMMIT');return {items:result.rows};
 }catch(error){if(client)await client.query('ROLLBACK');throw error;}finally{if(client)client.release();await pool.end();}
}
if(require.main===module)main().then(result=>process.stdout.write(JSON.stringify(result)+'\n')).catch(error=>{process.stderr.write((error.code||'UNKNOWN_QUEUE_FAILED')+'\n');process.exitCode=1;});
module.exports={main};
