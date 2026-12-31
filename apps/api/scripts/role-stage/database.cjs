'use strict';

// Private Windows stage only. Never accept an application database address,
// a Docker context, existing account material or a remote image registry.
const { spawn } = require('node:child_process');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { mkdir, readFile, readdir, realpath, writeFile } = require('node:fs/promises');
const { join, resolve } = require('node:path');
const { Duplex } = require('node:stream');
const { setTimeout: delay } = require('node:timers/promises');
const { Pool } = require('pg');
const { PostgresRepository } = require('../../src/persistence/postgres-repository');
const { sweepRoleCreation } = require('../../src/persistence/postgres-role-creation');

const root = resolve(__dirname, '../../../..');
const location = join(root, 'output', 'qiyu-v3-stage-20261225', 'database');
const docker = 'C:/Program Files/Docker/Docker/resources/bin/docker.exe';
const label = 'qiyu.private-role-stage';
const dbname = 'qiyu_stage';
const image = 'pgvector/pgvector:pg16';
const migrations = join(root, 'infra', 'postgres', 'migrations');

function check(condition, message) {
  if (!condition) throw new Error(message);
}

// Do not inherit DOCKER_HOST, CLI credentials, proxies, PG* or application
// variables. Never put passwords or SQL on a command line or in diagnostics.
function localDocker(dir) {
  const args = ['--config', join(dir,'cli'), '--host', 'npipe:////./pipe/dockerDesktopLinuxEngine'];
  const launch=(parameters,timeout)=>spawn(docker,[...args,...parameters],{
      windowsHide:true, shell:false, timeout,
      env:{ SystemRoot:'C:\\Windows',TEMP:dir,TMP:dir,DOCKER_CLI_HINTS:'false' }
  });
  const run=(operation, parameters, input = '') => new Promise((accept,reject) => {
    const child=launch(parameters,65000);
    let out='',diagnostics='';
    child.stdout.on('data',chunk=>{out+=chunk;});
    child.stderr.on('data',chunk=>{diagnostics+=chunk;});
    child.stdin.on('error',()=>{}); // A failed exec can close the pipe first.
    child.on('error',()=>reject(new Error('STAGE_DOCKER_UNAVAILABLE')));
    child.on('close',code=>{
      if (code===0) return accept(out.trim());
      const lastMigration=out.match(/\b\d{3}_[a-z0-9_]+\.sql\b/g)?.at(-1);
      const cause=/access is denied|permission denied/i.test(diagnostics)?'PERMISSION':
        /connection refused|cannot connect/i.test(diagnostics)?'UNAVAILABLE':'FAILED';
      reject(new Error(['STAGE',operation,cause,lastMigration].filter(Boolean).join('_')));
    });
    child.stdin.end(input);
  });
  // An internal Docker bridge can suppress published ports. Keep it private.
  // pg opens one binary transport per connection via a fixed, unprivileged
  // exec command. It reaches only the container's loopback, with SCRAM auth.
  run.transport=(name,{noDelay=false}={})=>()=>{
    // The Docker pipe is not a net.Socket. Set TCP_NODELAY on the actual
    // loopback descriptor before sending pg's separate Parse/Bind/Sync frames.
    // Only the isolated performance runner opts in. Fail if not supported.
    const configure=noDelay?
      `/usr/bin/perl -MSocket=IPPROTO_TCP,TCP_NODELAY -e 'setsockopt(STDIN,IPPROTO_TCP,TCP_NODELAY,pack("i",1)) or die; die unless unpack("i",getsockopt(STDIN,IPPROTO_TCP,TCP_NODELAY))==1;' <&3; `:'';
    const child=launch(['exec','--user','65534:65534','-i',name,'/bin/bash','-euc',
      // Forward both directions. If Postgres closes first, don't leave a
      // foreground cat blocked on stdin while the pool reuses a dead pipe.
      'exec 3<>/dev/tcp/127.0.0.1/5432 4<&0; '+configure+'cat <&3 & r=$!; cat <&4 >&3 & w=$!; '+
      'trap \'kill "$r" "$w" 2>/dev/null || :; wait || :\' EXIT; wait -n "$r" "$w"'],0);
    child.stderr.resume();
    const stream=Duplex.from({writable:child.stdin,readable:child.stdout});
    stream.setNoDelay=stream.setKeepAlive=()=>stream;
    // pg-pool calls ref() every time it hands out a previously idle client.
    stream.ref=()=>{child.ref();return stream;};
    stream.unref=()=>{child.unref();return stream;};
    stream.connect=()=>child.once('spawn',()=>stream.emit('connect'));
    child.once('error',()=>stream.destroy(new Error('STAGE_TRANSPORT_UNAVAILABLE')));
    // pg listens for close. A half-closed pipe must never go back in the pool.
    const disconnected=()=>{if(!stream.destroyed)stream.destroy();};
    child.once('exit',disconnected);
    child.stdout.once('end',disconnected);
    stream.once('close',()=>{if(child.exitCode===null) child.kill();});
    return stream;
  };
  return run;
}

async function ownedInstance(dir,run) {
  const entries=await readdir(dir);
  const marker=join(dir,'instance.json');
  if (!entries.length) {
    await writeFile(marker,JSON.stringify({format:1,id:randomUUID()}),{flag:'wx'});
  }
  check(entries.every(name=>['instance.json','cli','ready'].includes(name)),'STAGE_DIRECTORY_NOT_EMPTY');
  await mkdir(join(dir,'cli'),{recursive:true});
  check((await readdir(join(dir,'cli'))).length===0,'STAGE_CLI_CONFIG_MUST_BE_EMPTY');
  const instance=JSON.parse(await readFile(marker,'utf8'));
  check(instance.format===1 && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(instance.id),'INVALID_STAGE_MARKER');
  const name='qiyu-stage-'+instance.id;
  const network=name+'-private',volume=name+'-pg',tag=label+'='+instance.id;
  const owned=async(type,expected)=>{
    const format=type==='container'?'{{.Names}}':'{{.Name}}';
    const names=await run('INVENTORY',[type,'ls',...(type==='container'?['-a']:[]),
      '--filter','label='+tag,'--format',format]);
    check(!names || names===expected,'STAGE_OWNERSHIP_MISMATCH');
    return Boolean(names);
  };
  const [haveNetwork,haveVolume,haveServer]=await Promise.all([
    owned('network',network),owned('volume',volume),owned('container',name)
  ]);
  check((!haveServer && !entries.includes('ready')) || (haveNetwork && haveVolume && haveServer),
    'STAGE_INSTANCE_MISSING');
  if (!haveServer) {
    const id=await run('IMAGE',['image','inspect','--format','{{.Id}}',image]);
    check(/^sha256:[0-9a-f]{64}$/.test(id),'STAGE_LOCAL_IMAGE_REQUIRED');
    if (!haveNetwork) await run('NETWORK',['network','create','--internal','--label',tag,network]);
    if (!haveVolume) await run('VOLUME',['volume','create','--label',tag,volume]);
    // The bootstrap password is transient in the container process, never
    // present in Docker's persisted environment. Revoke it after initdb.
    const boot='export POSTGRES_PASSWORD="$(head -c 48 /dev/urandom | base64)"; '+
      'exec docker-entrypoint.sh postgres -c log_statement=none -c log_min_error_statement=panic';
    await run('CREATE',['run','--pull=never','--detach','--name',name,'--label',tag,
      '--network',network,'--publish','127.0.0.1::5432/tcp','--restart=no','--pids-limit','128',
      '--mount','type=volume,src='+volume+',dst=/var/lib/postgresql/data',
      '--env','POSTGRES_DB='+dbname,'--env','POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256 --auth-local=peer',
      '--entrypoint','/bin/bash',id,'-euc',boot]);
  }
  const inspect=template=>run('VERIFY',['container','inspect','--format',template,name]);
  const details=await inspect('{{index .Config.Labels "'+label+'"}}|{{.HostConfig.NetworkMode}}|'+
    '{{json .Mounts}}|{{json .HostConfig.PortBindings}}|{{.State.Running}}|{{json .NetworkSettings.Ports}}');
  const [owner,networkMode,volumeData,ports,running,addresses]=details.split('|');
  check(owner===instance.id,'STAGE_INSTANCE_MISMATCH');
  check(networkMode===network,'STAGE_NETWORK_MISMATCH');
  const mounts=JSON.parse(volumeData);
  check(mounts.length===1 && mounts[0].Name===volume && mounts[0].Destination==='/var/lib/postgresql/data','STAGE_VOLUME_MISMATCH');
  const bindings=JSON.parse(ports);
  check(Object.keys(bindings).length===1 && bindings['5432/tcp']?.length===1 &&
    bindings['5432/tcp'][0].HostIp==='127.0.0.1','STAGE_PRIVATE_PORT_REQUIRED');
  if (running!=='true') await run('START',['start',name]);
  const exec=(op,cmd,input)=>run(op,['exec','--user','postgres','-i',name,...cmd],input);
  if (!entries.includes('ready') || running!=='true') for(let i=0;;i++) {
    try {
      await exec('READY',['pg_isready','-q','-h','127.0.0.1','-U','postgres','-d',dbname]);
      break;
    } catch(e) { if(i===39) throw e; await delay(350); }
  }
  const published=JSON.parse(running==='true'?addresses:await inspect('{{json .NetworkSettings.Ports}}'))?.['5432/tcp'];
  check(!published?.length || (published.length===1 && published[0].HostIp==='127.0.0.1' &&
    /^[1-9]\d{0,4}$/.test(published[0].HostPort)),'STAGE_PORT_UNAVAILABLE');
  const sql=input=>exec('INITIALIZE',['psql','-X','-qAt','-w','-v','ON_ERROR_STOP=1',
    '-U','postgres','-d',dbname],input+'\n');
  const transport=published?.length ? {host:'127.0.0.1',port:Number(published[0].HostPort)} :
    {host:'/qiyu-stage-private',port:5432,stream:run.transport(name)};
  return {id:instance.id,transport,sql,ready:entries.includes('ready')};
}

async function prepare(sql,ready) {
  const exists=ready?'t':await sql("SELECT to_regclass('public.schema_migrations') IS NOT NULL;");
  const applied=exists==='t'?(await sql('SELECT migration_id FROM schema_migrations ORDER BY migration_id;')).split(/\r?\n/):[];
  const files=(await readdir(migrations)).filter(f=>/^\d{3}_[a-z0-9_]+\.sql$/i.test(f) && Number(f.slice(0,3))<=144).sort();
  check(files.length===144 && files.at(-1)==='144_role_creation.sql' &&
    applied.every((f,i)=>f===files[i]),'STAGE_MIGRATION_MISMATCH');
  if (applied.length<files.length) {
    const statements=[];
    if (!applied.length) statements.push(await readFile(join(migrations,'..','init','00-extensions-and-roles.sql'),'utf8'));
    for(const file of files.slice(applied.length)) {
      statements.push('\\echo '+file,await readFile(join(migrations,file),'utf8'));
    }
    await sql(statements.join('\n'));
  }
  const api=randomBytes(36).toString('hex'),cleanup=randomBytes(36).toString('hex');
  // Only the peer-authenticated initialization process runs as postgres.
  // The two service logins have separate privileges and in-memory credentials.
  await sql(`BEGIN;
    DO $$
    BEGIN
      IF current_setting('server_version_num')::int/10000<>16 OR (SELECT count(*) FROM schema_migrations)<>144 THEN
        RAISE EXCEPTION 'stage schema mismatch';
      END IF;
      IF EXISTS(SELECT 1 FROM pg_stat_activity WHERE usename IN ('qiyu_stage_api','qiyu_stage_cleanup')) THEN
        RAISE EXCEPTION 'stage already open';
      END IF;
      IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='qiyu_stage_api') THEN
        CREATE ROLE qiyu_stage_api LOGIN NOINHERIT NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
        CREATE ROLE qiyu_stage_cleanup LOGIN NOINHERIT NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
        GRANT qiyu_app TO qiyu_stage_api;
        GRANT USAGE ON SCHEMA app TO qiyu_stage_cleanup;
        GRANT EXECUTE ON FUNCTION app.sweep_role_creation(integer) TO qiyu_stage_cleanup;
      END IF;
    END $$;
    ALTER ROLE postgres PASSWORD NULL;
    SET LOCAL password_encryption='scram-sha-256';
    ALTER ROLE qiyu_stage_api PASSWORD '${api}';
    ALTER ROLE qiyu_stage_cleanup PASSWORD '${cleanup}';
    COMMIT;`);
  return {api,cleanup};
}

function stageId(namespace,slot,object) {
  const b=createHash('sha256').update([namespace,slot,object].join('/')).digest().subarray(0,16);
  b[6]=(b[6]&15)|64;
  b[8]=(b[8]&63)|128;
  return b.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/,'$1-$2-$3-$4-$5');
}

async function startDatabase({dir,engine='postgres'}) {
  check(engine==='postgres' && resolve(dir)===location,'INVALID_STAGE_DIRECTORY_OR_ENGINE');
  await mkdir(dir,{recursive:true});
  check(await realpath(dir)===location,'INVALID_STAGE_REAL_PATH');
  const {transport,id,sql,ready}=await ownedInstance(dir,localDocker(dir));
  const credentials=await prepare(sql,ready);
  const createPool=(user,password,max)=>{
    const pool=new Pool({
    ...transport,user,password,database:dbname,ssl:false,max,connectionTimeoutMillis:10000,
    // Bound reuse even under continuous activity. pg-pool retires a borrowed
    // client only on release, never midway through an open transaction.
    maxLifetimeSeconds:transport.stream?25:0,
    min:0,idleTimeoutMillis:45000,
    application_name:'qiyu_v3_stage',options:'-c timezone=UTC -c statement_timeout=12000'
    });
    pool.on('error',()=>console.error('STAGE_POOL_DISCONNECTED'));
    pool.on('connect',client=>{
      client.on('error',()=>console.error('STAGE_CLIENT_DISCONNECTED'));
      const connectedAt=Date.now(),query=client.query.bind(client);
      client.query=(...args)=>{
        const watchdog=setTimeout(()=>{
          console.error('STAGE_QUERY_TIMEOUT',pool.totalCount,pool.idleCount,pool.waitingCount,
            Date.now()-connectedAt,Boolean(transport.stream),client.connection.stream.writableLength);
          client.connection.stream.destroy(new Error('STAGE_QUERY_TIMEOUT'));
        },15000);
        try{
          if(typeof args.at(-1)==='function'){
            const done=args.pop();
            return query(...args,(...result)=>{clearTimeout(watchdog);done(...result);});
          }
          return query(...args).finally(()=>clearTimeout(watchdog));
        }catch(e){clearTimeout(watchdog);throw e;}
      };
    });
    return pool;
  };
  const pool=createPool('qiyu_stage_api',credentials.api,8);
  const cleanup=createPool('qiyu_stage_cleanup',credentials.cleanup,1);
  let timer,closed=false;
  const close=async()=>{
    if (closed) return;
    closed=true;
    clearInterval(timer);
    await Promise.all([pool.end(),cleanup.end()]);
  };
  try {
    const {rows:[result]}=await pool.query(`SELECT current_database() AS db,rolsuper,rolinherit,rolbypassrls
      FROM pg_roles WHERE rolname=current_user`);
    check(result.db===dbname && !result.rolsuper && !result.rolinherit && !result.rolbypassrls,'INVALID_STAGE_LOGIN');
    await sweepRoleCreation(cleanup);
    timer=setInterval(()=>sweepRoleCreation(cleanup).catch(()=>console.error('STAGE_SWEEP_FAILED')),5*60*1000);
    timer.unref();
    await writeFile(join(dir,'ready'),'qiyu-stage-144\n');
  } catch(e) { await close(); throw e; }
  async function ensureAccount(slot,cohort) {
    check(Number.isInteger(slot) && slot>=1 && slot<=99,'INVALID_STAGE_SLOT');
    check(cohort===undefined||cohort==='kimi-k3-v9','INVALID_STAGE_COHORT');
    const namespace=cohort?id+'/'+cohort:id;
    const accountId=stageId(namespace,slot,'account');
    const client=await pool.connect();
    const repository=new PostgresRepository(client);
    try {
      await repository.beginAccountScope(accountId);
      await repository.seedDevelopmentAccount(accountId,stageId(namespace,slot,'notice'));
      await repository.commit();
      return accountId;
    } catch(e) { await repository.rollback(); throw e; }
    finally { client.release(); }
  }
  return {pool,close,ensureAccount,engine:'postgres'};
}
module.exports={startDatabase,localDocker};
