'use strict';

// One invocation per scheduler tick. No application connection, model,
// moderation, private data query or implicit daemon. Only --once may delete.
const {Pool} = require('pg');
const {sweepRoleCreation} = require('../src/persistence/postgres-role-creation');

// Match the login rather than just a SET ROLE facade. Column-level grants
// can make private text readable even when table-level SELECT is absent.
const attestation = `
SELECT current_user=session_user AND r.rolcanlogin AND NOT r.rolinherit
  AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication)
  AND NOT EXISTS (SELECT FROM pg_auth_members m WHERE m.member=r.oid)
  AND NOT has_database_privilege(r.oid,current_database(),'CREATE')
  AND NOT has_schema_privilege(r.oid,'public','CREATE')
  AND NOT has_schema_privilege(r.oid,'app','CREATE')
  AND has_schema_privilege(r.oid,'app','USAGE')
  AND p.prosecdef AND 'search_path=pg_catalog, pg_temp'=ANY(p.proconfig)
  AND has_function_privilege(r.oid,p.oid,'EXECUTE')
  AND NOT EXISTS (SELECT FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a
    WHERE a.grantee=0 AND a.privilege_type='EXECUTE')
  AND NOT EXISTS (SELECT FROM pg_proc f WHERE f.pronamespace IN ('public'::regnamespace,'app'::regnamespace)
    AND (f.proowner=r.oid OR (f.oid<>p.oid AND (EXISTS (SELECT FROM aclexplode(f.proacl) a WHERE a.grantee=r.oid)
      OR (f.prosecdef AND has_function_privilege(r.oid,f.oid,'EXECUTE'))))))
  AND NOT EXISTS (SELECT FROM pg_class c WHERE c.relnamespace IN ('public'::regnamespace,'app'::regnamespace)
    AND (c.relowner=r.oid OR (c.relkind IN ('r','p','v','m','f') AND
      (has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
        OR has_table_privilege(r.oid,c.oid,'DELETE,TRIGGER,TRUNCATE')))))
  AS ready
FROM pg_roles r, pg_proc p
WHERE r.rolname=session_user AND p.oid=to_regprocedure('app.sweep_role_creation(integer)')`;

async function main({env=process.env,args=process.argv.slice(2),poolFactory=options=>new Pool(options)}={}) {
  if (env.QIYU_ROLE_CREATION_CLEANUP !== 'enabled' || args.length!==1 || !['--check','--once'].includes(args[0])) {
    throw Error('ROLE_CLEANUP_DISABLED');
  }
  const check = args[0]==='--check';
  const batch = env.QIYU_ROLE_CREATION_CLEANUP_BATCH_SIZE ?? '100';
  if (!/^[1-9]\d{0,3}$/.test(batch) || Number(batch)>1000) throw Error('ROLE_CLEANUP_BATCH_INVALID');
  let url;
  try { url = new URL(env.QIYU_ROLE_CREATION_CLEANUP_DATABASE_URL); }
  catch { throw Error('ROLE_CLEANUP_DATABASE_INVALID'); }
  if (!['postgres:','postgresql:'].includes(url.protocol) || !url.hostname || !url.username ||
      !url.password || url.pathname.length<2 || url.hash || (url.search && url.search!=='?sslmode=verify-full')) {
    throw Error('ROLE_CLEANUP_DATABASE_INVALID');
  }
  const pool=poolFactory({connectionString:url.href,max:1,connectionTimeoutMillis:5000,
    statement_timeout:10000,query_timeout:12000,application_name:'role_creation_cleanup'});
  let client;
  try {
    client=await pool.connect();
    await client.query(check?'BEGIN READ ONLY':'BEGIN');
    const result=await client.query(attestation);
    if (result.rows[0]?.ready!==true) throw Error('ROLE_CLEANUP_IDENTITY_INVALID');
    const removed=check ? null : await sweepRoleCreation(client,Number(batch));
    if (!check && (!Number.isSafeInteger(removed) || removed<0)) throw Error('ROLE_CLEANUP_RESULT_INVALID');
    await client.query('COMMIT');
    return {event:'role_creation_cleanup',ready:true,mode:check?'check':'once',
      batch_per_table:Number(batch),removed,possible_backlog:check?null:removed>=Number(batch)};
  } catch(error) {
    if (client) await client.query('ROLLBACK');
    throw error;
  } finally {
    client?.release();
    await pool.end();
  }
}
if(require.main===module) main().then(
  result=>process.stdout.write(JSON.stringify(result)+'\n'),
  error=>{
    // Driver messages may include host, usernames or connection details.
    const code=/^ROLE_CLEANUP_[A-Z_]+$/.test(error.message)?error.message:'ROLE_CLEANUP_FAILED';
    process.stderr.write(JSON.stringify({event:'role_creation_cleanup',ready:false,code})+'\n');
    process.exitCode=1;
  }
);
module.exports={main};
