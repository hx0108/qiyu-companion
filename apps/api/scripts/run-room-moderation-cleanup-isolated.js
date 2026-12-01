'use strict';
const {Pool}=require('pg');
const {purgeRoomModeration}=require('../src/persistence/postgres-room-moderation-cleanup');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// This command is intentionally tied to the disposable synthetic database.
// It cannot create clearances or act as the independently provisioned reviewer.
async function main({env=process.env,args=process.argv.slice(2),poolFactory=options=>new Pool(options)}={}) {
 if(env.NODE_ENV!=='development'||env.QIYU_ROOM_CLEANUP_ISOLATED!=='true'||args.length!==1||args[0]!=='--once')throw Error('ROOM_CLEANUP_DISABLED');
 let url;try{url=new URL(env.QIYU_ROOM_CLEANUP_URL);}catch{throw Error('ROOM_CLEANUP_DATABASE_INVALID');}
 if(!['postgres:','postgresql:'].includes(url.protocol)||url.hostname!=='127.0.0.1'||url.port!=='54381'||!/^\/qiyu_ledger_worker_synthetic[0-9]*$/.test(url.pathname)||url.username!=='qiyu_ledger_cleanup_synthetic'||url.search||url.hash)throw Error('ROOM_CLEANUP_DATABASE_INVALID');
 const accountId=env.QIYU_ROOM_CLEANUP_ACCOUNT,roomId=env.QIYU_ROOM_CLEANUP_ROOM,requestKey=env.QIYU_ROOM_CLEANUP_REQUEST_KEY;
 if(!UUID.test(accountId||'')||!UUID.test(roomId||'')||typeof requestKey!=='string'||requestKey.length<1||requestKey.length>128)throw Error('ROOM_CLEANUP_SCOPE_INVALID');
 const pool=poolFactory({connectionString:url.href,max:1});let client;
 try{
  client=await pool.connect();await client.query('BEGIN');
  const identity=await client.query(`SELECT current_user='qiyu_ledger_cleanup_synthetic' AND w.rolcanlogin AND NOT w.rolsuper AND NOT w.rolbypassrls
   AND r.rolcanlogin AND NOT r.rolsuper AND NOT r.rolbypassrls
   AND NOT pg_has_role(w.oid,r.oid,'member') AND NOT pg_has_role(r.oid,w.oid,'member')
   AND NOT pg_has_role(w.oid,'qiyu_app','member') AND NOT pg_has_role(r.oid,'qiyu_app','member')
   AND NOT has_table_privilege(w.oid,'companion_room_moderation_retention_clearance','INSERT')
   AND NOT has_table_privilege(w.oid,'companion_room_moderation_retention_clearance','UPDATE')
   AND NOT has_column_privilege(w.oid,'companion_room_moderation_retention_clearance','state','UPDATE')
   AND NOT has_column_privilege(w.oid,'companion_room_moderation_retention_clearance','reviewer','UPDATE')
   AND NOT has_column_privilege(w.oid,'companion_room_moderation_retention_clearance','reviewed_at','UPDATE')
   AND has_table_privilege(r.oid,'companion_room_moderation_retention_clearance','INSERT')
   AND has_table_privilege(r.oid,'companion_room_moderation_retention_clearance','UPDATE') AS allowed
   FROM pg_roles w CROSS JOIN pg_roles r WHERE w.rolname=current_user AND r.rolname='qiyu_ledger_reviewer_synthetic'`);
  if(identity.rows[0]?.allowed!==true)throw Error('ROOM_CLEANUP_IDENTITY_INVALID');
  await client.query("SELECT set_config('app.account_id',$1,true)",[accountId]);
  const removed=await purgeRoomModeration(client,{accountId,roomId,requestKey});
  await client.query('COMMIT');return {removed};
 }catch(error){if(client)await client.query('ROLLBACK');throw error;}
 finally{if(client)client.release();await pool.end();}
}
if(require.main===module)main().then(result=>process.stdout.write(JSON.stringify(result)+'\n')).catch(error=>{process.stderr.write((error.code||'ROOM_CLEANUP_FAILED')+'\n');process.exitCode=1;});
module.exports={main};
