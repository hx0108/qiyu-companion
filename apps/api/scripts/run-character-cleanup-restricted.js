'use strict';
const {Pool}=require('pg');
const {runCharacterCleanupRestrictedStage}=require('../src/persistence/postgres-character-cleanup-worker');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// This entry point only performs the restricted phase; it never marks a job complete.
async function main({env=process.env,args=process.argv.slice(2),poolFactory=options=>new Pool(options),run=runCharacterCleanupRestrictedStage}={}){
 if(env.NODE_ENV!=='development'||env.QIYU_CHARACTER_CLEANUP_ENABLED!=='true'||args.length!==1||args[0]!=='--once')throw Error('CHARACTER_CLEANUP_DEVELOPMENT_ONCE_REQUIRED');
 let url;try{url=new URL(env.QIYU_CHARACTER_CLEANUP_DATABASE_URL);}catch{throw Error('CHARACTER_CLEANUP_DATABASE_INVALID');}
 if(!['postgres:','postgresql:'].includes(url.protocol)||url.hostname!=='127.0.0.1'||url.pathname!=='/qiyu_activities_test_rooms'||url.search||url.hash)throw Error('CHARACTER_CLEANUP_DATABASE_INVALID');
 const accountId=env.QIYU_CHARACTER_CLEANUP_ACCOUNT_ID,characterId=env.QIYU_CHARACTER_CLEANUP_CHARACTER_ID,deletionJobId=env.QIYU_CHARACTER_CLEANUP_JOB_ID;
 if(![accountId,characterId,deletionJobId].every(value=>typeof value==='string'&&UUID.test(value)))throw Error('CHARACTER_CLEANUP_SCOPE_INVALID');
 const pool=poolFactory({connectionString:url.href,max:1});try{
  const identity=await pool.query("SELECT NOT r.rolsuper AND NOT r.rolbypassrls AND pg_has_role(current_user,'qiyu_character_cleanup_worker','member') AND NOT pg_has_role(current_user,'qiyu_app','member') AS allowed FROM pg_roles r WHERE r.rolname=current_user");
  if(identity.rows[0]?.allowed!==true)throw Error('CHARACTER_CLEANUP_IDENTITY_INVALID');
  return await run({pool,accountId,characterId,deletionJobId});
 }finally{await pool.end();}
}
if(require.main===module)main().then(result=>process.stdout.write(JSON.stringify(result)+'\n')).catch(error=>{process.stderr.write((error.code||'CHARACTER_CLEANUP_FAILED')+'\n');process.exitCode=1;});
module.exports={main};
