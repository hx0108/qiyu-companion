'use strict';
const {Pool}=require('pg');
const {expireRoomInputReservations}=require('../src/persistence/postgres-room-input-moderation');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
async function main({env=process.env,args=process.argv.slice(2),poolFactory=options=>new Pool(options)}={}){
 if(env.NODE_ENV!=='development'||env.QIYU_ROOM_MODERATION_RECOVERY!=='true'||args.length!==1||args[0]!=='--once')throw Error('RECOVERY_DISABLED');
 let url;try{url=new URL(env.QIYU_ROOM_MODERATION_RECOVERY_URL);}catch{throw Error('RECOVERY_DATABASE_INVALID');}
 if(!['postgres:','postgresql:'].includes(url.protocol)||url.hostname!=='127.0.0.1'||url.port!=='54377'||url.pathname!=='/qiyu_room_moderation_test'||url.search||url.hash)throw Error('RECOVERY_DATABASE_INVALID');
 const accountId=env.QIYU_ROOM_MODERATION_RECOVERY_ACCOUNT, cutoff=new Date(env.QIYU_ROOM_MODERATION_RECOVERY_CUTOFF),limit=Number(env.QIYU_ROOM_MODERATION_RECOVERY_LIMIT);
 if(!UUID.test(accountId||'')||!Number.isFinite(cutoff.getTime())||cutoff.getTime()>=Date.now()||!Number.isInteger(limit)||limit<1||limit>100)throw Error('RECOVERY_SCOPE_INVALID');
 const pool=poolFactory({connectionString:url.href,max:1});let client;
 try{client=await pool.connect();await client.query('BEGIN');const identity=await client.query("SELECT current_user='qiyu_app' AND NOT rolsuper AND NOT rolbypassrls AS allowed FROM pg_roles WHERE rolname=current_user");if(identity.rows[0]?.allowed!==true)throw Error('RECOVERY_IDENTITY_INVALID');await client.query("SELECT set_config('app.account_id',$1,true)",[accountId]);const rows=await expireRoomInputReservations(client,{accountId,cutoff,limit});await client.query('COMMIT');return {recovered:rows.length};}
 catch(error){if(client)await client.query('ROLLBACK');throw error;}finally{if(client)client.release();await pool.end();}
}
if(require.main===module)main().then(result=>process.stdout.write(JSON.stringify(result)+'\n')).catch(error=>{process.stderr.write((error.code||'RECOVERY_FAILED')+'\n');process.exitCode=1;});
module.exports={main};
