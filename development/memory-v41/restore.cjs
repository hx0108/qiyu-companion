'use strict';

// T78 only. No URL argument, archive file or connection to an existing target.
// The caller must keep the restored database offline through the whole replay.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {Pool} = require(require.resolve('pg',{paths:[__dirname+'/../../apps/api']}));
const {PostgresStore} = require('../../apps/api/src/persistence/postgres-store');
const {recoverMemoryV41}=require('../../apps/api/src/persistence/postgres-memory-v41-recovery');
const pairs=new WeakMap();

async function restore(spec,source) {
  const {database,container,port,password}=spec;
  assert.match(database,/^qiyu_v41_[a-f0-9]{12}_test$/);
  assert.match(container,/^[a-f0-9]{64}$/);
  assert.equal(spec.host,'127.0.0.1');
  assert.ok(Number.isInteger(port) && port>1024 && port<=65535 && port!==5432);
  assert.ok(source.options.host===spec.host && source.options.port===port &&
    source.options.database===database && !source.options.connectionString);
  assert.equal((await source.query('SELECT current_database() AS db')).rows[0].db,database);
  const env=Object.fromEntries(['SystemRoot','PATH','TEMP','TMP','USERPROFILE','HOME','ComSpec','PATHEXT']
    .filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
  const docker=(args,input)=>{
    try {return execFileSync('docker',args,{windowsHide:true,timeout:45000,input,env,
      maxBuffer:32*1024*1024,stdio:['pipe','pipe','pipe']});}
    catch {throw Error('ISOLATED_RESTORE_DOCKER_FAILED');}
  };
  assert.equal(docker(['inspect','--format','{{.Name}}',container]).toString().trim(),'/'+database);
  assert.equal(docker(['port',container,'5432/tcp']).toString().trim(),'127.0.0.1:'+port);
  const target=database.replace('qiyu_v41_','qiyu_v41_restore_');
  const archive=docker(['exec',container,'pg_dump','-U','postgres','-w','-Fc','-d',database]);
  try {
    assert.ok(archive.subarray(0,5).toString()==='PGDMP');
    await source.query('CREATE DATABASE '+target+' TEMPLATE template0');
    docker(['exec','-i',container,'pg_restore','-U','postgres','-w','--single-transaction','--exit-on-error','-d',target],archive);
  } finally {archive.fill(0);}
  const pool=new Pool({host:'127.0.0.1',port,password,database:target,user:'postgres',ssl:false,max:4,connectionTimeoutMillis:3000});
  const restored=new PostgresStore({pool});
  pairs.set(restored,source);
  return restored;
}

async function replay(source,target) {
  if (!source?.pool || pairs.get(target)!==source.pool) throw Error('RECOVERY_PAIR');
  return (await recoverMemoryV41({source,target,offline:true})).jobs;
}

module.exports={restore,replay};
