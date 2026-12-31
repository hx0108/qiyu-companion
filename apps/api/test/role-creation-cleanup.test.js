'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {startEmailDatabase}=require('./helpers/email-database');
const {main}=require('../scripts/run-role-creation-cleanup');

const env={QIYU_ROLE_CREATION_CLEANUP:'enabled',
  QIYU_ROLE_CREATION_CLEANUP_DATABASE_URL:'postgres://synthetic_cleanup:fixture@127.0.0.1/synthetic'};

test('dedicated role cleanup requires a deliberate action, its own login and a bounded batch',async()=>{
  const poolFactory=()=>assert.fail('must not open a connection');
  for(const [config,args] of [
    [{DATABASE_URL:env.QIYU_ROLE_CREATION_CLEANUP_DATABASE_URL,QIYU_ROLE_CREATION_CLEANUP:'enabled'},['--once']],
    [{...env,QIYU_ROLE_CREATION_CLEANUP:''},['--once']],
    [env,[]],[env,['--once','--check']],[env,['--other']],
    [{...env,QIYU_ROLE_CREATION_CLEANUP_BATCH_SIZE:'1001'},['--once']]
  ]) await assert.rejects(main({env:config,args,poolFactory}),/ROLE_CLEANUP_/);
});

test('cleanup uses an attested identity on the same transaction, cleans bounded batches and keeps unresolved work', {
  skip:!process.env.QIYU_ANALYTICS_PGLITE_MODULE && '需要本地隔离 PGlite 运行时',timeout:120000
},async t=>{
  const db=await startEmailDatabase(t);
  const account=(await db.query('INSERT INTO accounts DEFAULT VALUES RETURNING account_id')).rows[0].account_id;
  for(let i=0;i<3;i++) {
    const id='synthetic-'+i;
    await db.query(`INSERT INTO role_drafts(account_id,id,payload,expires_at)
      VALUES($1,$2,$3,statement_timestamp()+$4::interval)`,
      [account,id,{id,account_id:account,rev:1,status:'EDITING'},i===2?'1 hour':'-1 hour']);
  }
  await db.query(`INSERT INTO role_operations(account_id,id,payload)
    VALUES($1,'pending',$2)`,[account,{id:'pending',account_id:account,op_id:'reserved',phase:'UNKNOWN'}]);
  await db.query('CREATE ROLE synthetic_cleanup LOGIN NOINHERIT');
  const count=async()=>Number((await db.query('SELECT count(*) FROM role_drafts')).rows[0].count);
  // PGlite retains simulated session authorization even after ROLLBACK.
  // Restore its synthetic bootstrap user explicitly for the next fixture step.
  const run=(flag,restricted=true)=>main({env:{...env,QIYU_ROLE_CREATION_CLEANUP_BATCH_SIZE:'1'},
    args:[flag],poolFactory:options=>{
      assert.equal(options.max,1);
      return {async connect(){
        const client=await db.connect();
        return {release(){client.release();},async query(sql,params){
          const result=await client.query(sql,params);
          if(restricted && sql.startsWith('BEGIN')) await client.query('SET LOCAL SESSION AUTHORIZATION synthetic_cleanup');
          if(restricted && ['COMMIT','ROLLBACK'].includes(sql)) await client.query('SET SESSION AUTHORIZATION postgres');
          return result;
        }};
      },async end(){}};
    }});
  await assert.rejects(run('--once',false),/ROLE_CLEANUP_IDENTITY/);
  await db.query('GRANT USAGE ON SCHEMA app TO synthetic_cleanup');
  await assert.rejects(run('--once'),/ROLE_CLEANUP_IDENTITY/);
  await db.query('GRANT EXECUTE ON FUNCTION app.sweep_role_creation(integer) TO synthetic_cleanup');
  await db.query('GRANT SELECT(payload) ON role_drafts TO synthetic_cleanup');
  await assert.rejects(run('--once'),/ROLE_CLEANUP_IDENTITY/);
  await db.query('REVOKE SELECT(payload) ON role_drafts FROM synthetic_cleanup');
  assert.equal((await run('--check')).ready,true);
  assert.equal(await count(),3);
  assert.equal((await run('--once')).removed,1);
  assert.equal((await run('--once')).removed,1);
  assert.equal((await run('--once')).removed,0);
  assert.equal(await count(),1);
  assert.equal((await db.query('SELECT 1 FROM role_operations')).rowCount,1);
  assert.equal((await db.query("SELECT has_any_column_privilege('synthetic_cleanup','public.role_drafts','SELECT') AS raw")).rows[0].raw,false);
});
