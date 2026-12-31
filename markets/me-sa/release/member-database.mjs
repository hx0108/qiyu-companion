// Operator-only, disconnected PG16 installation and verification. No credentials,
// service activation, migrations of an existing site, network targets or defaults.
import {createHash} from 'node:crypto'
import {lstat,readFile,readdir,realpath} from 'node:fs/promises'
import {isDeepStrictEqual} from 'node:util'
import {fileURLToPath,pathToFileURL} from 'node:url'

const socket='/run/qiyu-sa-member-pg'
const scripts=[...Array.from({length:14},(_,i)=>'db/'+String(i+1).padStart(3,'0')+'.sql'),
  'db/resend-feedback.sql','src/luna-runtime.sql','db/registered-identity.sql','src/member-schema.sql']
const sha=data=>createHash('sha256').update(data).digest('hex')
const digest=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)
const refuse=phase=>Error('MEMBER_DATABASE_'+phase)
const check=ok=>{if(!ok)throw Error('REFUSED')}

export function checkIsolation({status,net,mounts}){
  check(net.length===1&&net[0]==='lo'&&/^NoNewPrivs:[ \t]+1$/m.test(status))
  for(const key of ['CapInh','CapPrm','CapEff','CapBnd','CapAmb'])
    check(new RegExp('^'+key+':[ \\t]+0+$','m').test(status))
  const mounted=mounts.split('\n').map(line=>line.split(' ')).filter(parts=>parts[4]===socket)
  check(mounted.length===1&&mounted[0][5].split(',').includes('ro')&&!mounted[0][5].split(',').includes('rw'))
}

async function isolated(){
  const [major,minor]=process.versions.node.split('.').map(Number)
  check(process.platform==='linux'&&process.getuid()===0&&process.getgid()===0&&
    (major>22||major===22&&minor>=16)&&process.execPath==='/usr/local/bin/node'&&
    process.argv[1]==='/qa/release/member-database.mjs'&&process.execArgv.length===0&&
    Object.keys(process.env).length===0&&(await lstat('/.dockerenv')).isFile())
  checkIsolation({status:await readFile('/proc/self/status','utf8'),net:await readdir('/sys/class/net'),
    mounts:await readFile('/proc/self/mountinfo','utf8')})
  for(const name of ['','/db','/release','/src','/node_modules','/node_modules/pg','/src/member-schema.mjs',
    '/release/member-database.mjs',...scripts.map(x=>'/'+x)]){
    const path='/qa'+name,stat=await lstat(path)
    check(stat.uid===0&&(stat.mode&0o022)===0&&await realpath(path)===path&&
      (name.includes('.')?stat.isFile()&&stat.nlink===1:stat.isDirectory()))
  }
  const entry=fileURLToPath(import.meta.resolve('pg'))
  check(entry.startsWith('/qa/node_modules/pg/')&&await realpath(entry)===entry)
  const dir=await lstat(socket),file=await lstat(socket+'/.s.PGSQL.5432')
  check(await realpath(socket)===socket&&dir.isDirectory()&&dir.uid===25431&&dir.gid===25431&&
    (dir.mode&0o7777)===0o755&&file.isSocket()&&file.uid===dir.uid&&file.gid===dir.gid&&(file.mode&0o7777)===0o777)
}

// Derive expectations only from the pinned scripts checked by the installer.
// A replacement function or trigger supersedes its old definition.
const ordered=items=>Array.from(items).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)
export async function closedInventory(){
  const {memberSchemaPlan}=await import('../src/member-schema.mjs')
  const plan=memberSchemaPlan(await Promise.all(scripts.map(file=>readFile(new URL('../'+file,import.meta.url),'utf8'))))
  const sql=plan.join('\n'),functions=new Map(),triggers=new Map()
  const tables=Array.from(sql.matchAll(/^create table ((?:sa|sa_luna)\.[a-z_]+)/gm),m=>m[1]).sort()
  const functionsRE=/^create (?:or replace )?function ((?:sa|sa_luna)\.[a-z_]+)\([^;]*?\)\s+returns [^;]*?language (sql|plpgsql)([^;]*?)\bas \$\$([\s\S]*?)\$\$;/gm
  for(const [,name,lang,attr,body] of sql.matchAll(functionsRE)){
    functions.set(name,{name,lang,digest:sha(body),definer:attr.includes('security definer'),
      config:attr.includes('set search_path=pg_catalog')?'search_path=pg_catalog':'',
      volatility:attr.includes('stable')?'s':attr.includes('immutable')?'i':'v',strict:attr.includes('strict')})
  }
  const triggersRE=/^create (?:or replace )?trigger (\w+) (before|after) ([^;]+?)\s+on ([\w.]+)\s+for each row (when \([^;]+?\) )?execute function ([\w.]+)/gm
  for(const [,name,when,event,relation,condition,handler] of sql.matchAll(triggersRE)){
    const type=1+(when==='before'?2:0)+(event.includes('insert')?4:0)+(event.includes('update')?16:0)
    triggers.set(name,{name,relation,type,handler,columns:event.split(' of ')[1]??'',conditional:!!condition})
  }
  check(plan.length===18&&tables.length===34&&functions.size===49&&triggers.size===13)
  return {scripts:plan.length,planDigest:sha(JSON.stringify(plan)),tables,
    functions:ordered(functions.values()),triggers:ordered(triggers.values())}
}

const target=`select current_database()='qiyu_sa_member' and session_user='postgres' and current_user=session_user
  and system_user='peer:root' and inet_server_addr() is null and current_setting('port')='5432'
  and current_setting('server_version_num')::int between 160000 and 169999
  and current_setting('transaction_read_only')='on' and not pg_is_in_recovery()
  and current_setting('listen_addresses')='' and current_setting('data_checksums')='on'
  and exists(select from pg_catalog.pg_database where datname=current_database() and datcollate='C' and datctype='C')
  and current_setting('server_encoding')='UTF8' and current_setting('session_replication_role')='origin'
  and current_setting('data_directory')='/var/lib/postgresql/data'
  and current_setting('unix_socket_directories')='/run/qiyu-sa-member-pg'
  and current_setting('hba_file')='/var/lib/postgresql/data/member_hba.conf'
  and current_setting('ident_file')='/var/lib/postgresql/data/member_ident.conf'
  and (select count(*)=4 and bool_and(datname in ('postgres','template0','template1','qiyu_sa_member')
       and datistemplate=(datname in ('template0','template1')) and datdba='postgres'::regrole) from pg_database)
  and not exists(select from pg_tablespace where spcname not in ('pg_default','pg_global'))
  and not exists(select from pg_replication_slots) and not exists(select from pg_prepared_xacts)
  and not exists(select from pg_extension where extname<>'plpgsql')
  and not exists(select from pg_event_trigger) and not exists(select from pg_foreign_server)
  and not exists(select from pg_default_acl) and not exists(select from pg_largeobject_metadata)
  and not exists(select from pg_publication) and not exists(select from pg_subscription)
  and not exists(select from pg_stat_activity where pid<>pg_backend_pid() and backend_type='client backend')
  as correct_target,encode(sha256(convert_to(system_identifier::text,'UTF8')),'hex') as cluster_digest
  from pg_control_system()`
const auth=`select
  (select bool_and(error is null) and array_agg(type||'|'||array_to_string(database,',')||'|'||
      array_to_string(user_name,',')||'|'||auth_method||'|'||coalesce(array_to_string(options,','),'')
      order by line_number)=array['local|postgres,qiyu_sa_member|postgres|peer|map=member_admin',
       'local|qiyu_sa_member|sa_identity,sa_app,sa_ops,sa_worker|scram-sha-256|',
       'local|replication|all|reject|','local|all|all|reject|','host|replication|all|reject|','host|all|all|reject|']
    from pg_hba_file_rules)
  and (select bool_and(error is null) and array_agg(map_name||'|'||sys_name||'|'||pg_username order by line_number)
    =array['member_admin|postgres|postgres','member_admin|root|postgres'] from pg_ident_file_mappings) as auth_ok`

const roles=`with service as (
  select *,rolname in ('sa_identity','sa_app','sa_ops','sa_worker') as runtime from pg_roles
  where rolname in ('sa_identity','sa_app','sa_worker','sa_ops','sa_safety_review','sa_release_review')
) select count(*)=6 and bool_and(not rolcanlogin and not rolinherit and not rolsuper and not rolcreaterole
    and not rolcreatedb and not rolreplication and not rolbypassrls and rolconfig is null
    and not exists(select from pg_auth_members m where m.member=service.oid or m.roleid=service.oid)
    and has_database_privilege(oid,current_database(),'CONNECT')=runtime
    and not has_database_privilege(oid,current_database(),'CREATE,TEMP')
    and not has_schema_privilege(oid,'sa','CREATE') and not has_schema_privilege(oid,'sa_luna','CREATE')
    and has_schema_privilege(oid,'sa_luna','USAGE')=(rolname='sa_worker')
    and has_function_privilege(oid,'sa.member_ready()','EXECUTE')=runtime
    and has_function_privilege(oid,'sa.member_authorized(text)','EXECUTE')=(rolname='sa_ops')
    and has_function_privilege(oid,'sa.member_release_valid(text)','EXECUTE')=(rolname='sa_ops')
    and has_function_privilege(oid,'sa.activate_registered(text)','EXECUTE')=(rolname='sa_ops')
    and has_function_privilege(oid,'sa_luna.available()','EXECUTE')=(rolname='sa_worker')
    and not has_function_privilege(oid,'sa.activate_login(text,text,text[])','EXECUTE')
    and not has_function_privilege(oid,'sa.restart_decide(uuid,text,text)','EXECUTE')
    and not has_function_privilege(oid,'sa.lease_erasure(text,bigint)','EXECUTE')
    and not has_any_column_privilege(oid,'sa.invites','INSERT')
    and has_column_privilege(oid,'sa.invites','claimed','UPDATE')=(rolname='sa_identity')
    and not has_column_privilege(oid,'sa.invites','expires','UPDATE')
    and has_column_privilege(oid,'sa.turns','body','SELECT')=(rolname='sa_app')
    and has_table_privilege(oid,'sa.sessions','SELECT')=(rolname in ('sa_identity','sa_worker'))
    and not exists(select from unnest(array['sa.member_release','sa.registered_site','sa.login_site',
      'sa_luna.budget','sa_luna.charges','sa.restart_cases','sa.restart_leases']) t
      where has_any_column_privilege(service.oid,t,'SELECT,INSERT,UPDATE,REFERENCES')
        or has_table_privilege(service.oid,t,'DELETE,TRUNCATE,TRIGGER')))
  and not exists(select from pg_roles r where r.rolname<>'postgres' and (r.oid>=16384 or r.rolname!~'^pg_')
    and not exists(select from service where service.oid=r.oid)) as roles_ok from service`

const catalog=`select
  (select array_agg(oid::regclass::text order by oid::regclass::text collate "C")=$1::text[]
    and bool_and(relowner='postgres'::regrole and relpersistence='p' and not relispartition)
    from pg_class where relnamespace in ('sa'::regnamespace,'sa_luna'::regnamespace) and relkind='r')
  and not exists(select from pg_namespace where nspname not in
    ('pg_catalog','pg_toast','information_schema','public','sa','sa_luna'))
  and not exists(select from pg_class where relnamespace='public'::regnamespace)
  and not exists(select from pg_proc where pronamespace='public'::regnamespace)
  and not exists(select from pg_class where relnamespace in ('sa'::regnamespace,'sa_luna'::regnamespace)
    and relkind not in ('r','i','S'))
  and (select count(*)=12 and bool_and(relrowsecurity and relforcerowsecurity)
    from pg_class where relnamespace='sa'::regnamespace and relname in ('accounts','consents','personas','threads',
    'turns','candidates','assets','commands','delete_checks','exports','deletion_jobs','activity_windows'))
  and (select count(*)=2 and bool_and(relrowsecurity) from pg_class where relnamespace='sa'::regnamespace
    and relname in ('tickets','receipts'))
  and (select count(*)=38 from pg_policy p join pg_class c on p.polrelid=c.oid where c.relnamespace='sa'::regnamespace)
  and (select count(*)=3 from pg_constraint where conrelid='sa.accounts'::regclass and convalidated
    and conname in ('age_declaration_evidence','explicit_nickname','character_presence'))
  and exists(select from pg_constraint where conrelid='sa.personas'::regclass and conname='restore_same_owner' and convalidated)
  and to_regclass('sa.consent_by_purpose') is not null
  and not exists(select from pg_index where indrelid in (select oid from pg_class where relnamespace in
    ('sa'::regnamespace,'sa_luna'::regnamespace)) and (not indisvalid or not indisready))
  and not exists(select from pg_trigger where tgenabled<>'O' or tgdeferrable and not tgisinternal)
  and not exists(select from pg_proc where pronamespace in ('sa'::regnamespace,'sa_luna'::regnamespace)
    and (proowner<>'postgres'::regrole or prokind<>'f')) as catalog_ok`
const functions=`select n.nspname||'.'||p.proname as name, l.lanname as lang,
  encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') as digest,p.prosecdef as definer,
  coalesce(array_to_string(p.proconfig,','),'') as config,p.provolatile as volatility,p.proisstrict as strict
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace join pg_language l on l.oid=p.prolang
  where n.nspname in ('sa','sa_luna')`
const triggers=`select t.tgname as name,c.oid::regclass::text as relation,t.tgtype as type,
  p.pronamespace::regnamespace::text||'.'||p.proname as handler,
  coalesce((select string_agg(a.attname::text,',' order by u.n) from unnest(t.tgattr) with ordinality u(id,n)
    join pg_attribute a on a.attrelid=c.oid and a.attnum=u.id),'') as columns,t.tgqual is not null as conditional
  from pg_trigger t join pg_class c on t.tgrelid=c.oid join pg_proc p on t.tgfoid=p.oid
  where not t.tgisinternal and c.relnamespace in ('sa'::regnamespace,'sa_luna'::regnamespace)`
function closed(tables){
  const empty=tables.filter(t=>!['sa.realm','sa.switches','sa_luna.budget'].includes(t))
    .map(t=>'not exists(select from '+t+')').join(' and ')
  return `select market='SA' and stage='PRODUCTION' and revision=2
    and (select count(*)=1 and bool_and(id and not service and not invitations and updated=0) from sa.switches)
    and (select count(*)=1 and bool_and(singleton and b.realm_id=r.realm_id and not enabled
      and limit_nano=0 and held_nano=0 and observed_nano=0) from sa_luna.budget b)
    and not sa.member_ready() and not sa.release_current() and not sa_luna.available() and `+empty+` as closed_ok,
    encode(sha256(convert_to('qiyu-sa-member:closed-realm:v1:'||r.realm_id::text,'UTF8')),'hex') as realm_digest,
    floor(extract(epoch from clock_timestamp())*1000)::bigint as stamp from sa.realm r`
}

async function accepted(db,sql,column,args){
  const {rows}=await db.query(sql,args)
  check(rows.length===1&&rows[0][column]===true)
  return rows[0]
}
async function snapshot(db,layout){
  let phase='TARGET'
  try{
    await db.query('begin isolation level repeatable read read only')
    const targetRow=await accepted(db,target,'correct_target')
    check(digest(targetRow.cluster_digest))
    phase='AUTH'
    await accepted(db,auth,'auth_ok')
    if(!layout)return
    phase='ROLES'
    await accepted(db,roles,'roles_ok')
    phase='CATALOG'
    await accepted(db,catalog,'catalog_ok',[layout.tables])
    phase='FUNCTIONS'
    check(isDeepStrictEqual(ordered((await db.query(functions)).rows),layout.functions))
    phase='TRIGGERS'
    check(isDeepStrictEqual(ordered((await db.query(triggers)).rows),layout.triggers))
    phase='CLOSED'
    const current=await accepted(db,closed(layout.tables),'closed_ok')
    check(digest(current.realm_digest)&&/^\d{13}$/.test(current.stamp))
    return {status:'VERIFIED_CLOSED',realmDigest:current.realm_digest,clusterDigest:targetRow.cluster_digest,
      planDigest:layout.planDigest,scripts:layout.scripts,roles:6,tables:layout.tables.length,
      functions:layout.functions.length,triggers:layout.triggers.length,users:0,sessions:0,invites:0,releases:0,usage:0,
      verifiedAt:Number(current.stamp)}
  }catch{throw refuse(phase)}
  finally{try{await db.query('rollback')}catch{throw refuse('ROLLBACK')}}
}

export async function inspectClosedMember(db){
  return snapshot(db,await closedInventory())
}

async function run(){
  const mode=process.argv[2]
  if(process.argv.length!==3||!['--install-closed','--verify-closed'].includes(mode))throw refuse('ARGUMENTS')
  let phase='ENVIRONMENT'
  try{
    await isolated()
    phase='SOURCE'
    const layout=await closedInventory()
    const {default:pg}=await import('pg')
    const installing=mode==='--install-closed'
    phase='CONNECT'
    // Refuse password authentication without consulting .pgpass or the environment.
    const pool=new pg.Pool({host:socket,port:5432,ssl:false,database:'qiyu_sa_member',user:'postgres',max:1,
      password:()=>{throw refuse('AUTH')},application_name:'sa-closed-database',connectionTimeoutMillis:4000,
      statement_timeout:20000,idle_in_transaction_session_timeout:15000,
      options:'-c search_path=pg_catalog'+(installing?'':' -c default_transaction_read_only=on')})
    try{
      const db=await pool.connect()
      try{
        if(installing){
          await snapshot(db)
          phase='INSTALL'
          const {installMemberSchema}=await import('../src/member-schema.mjs')
          // Pin installation to the very same preflighted backend. The installer
          // owns its transaction, this CLI owns the client until the post-check.
          const admin={connect:async()=>({query:db.query.bind(db),release(){}})}
          await installMemberSchema(admin)
        }
        const result=await snapshot(db,layout)
        if(installing)result.status='INSTALLED_CLOSED'
        return result
      }finally{db.release(true)}
    }finally{await pool.end()}
  }catch(error){
    if(/^MEMBER_DATABASE_(TARGET|AUTH|ROLES|CATALOG|FUNCTIONS|TRIGGERS|CLOSED|ROLLBACK)$/.test(error?.message))throw error
    throw refuse(phase)
  }
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  run().then(result=>console.log(JSON.stringify(result)),error=>{
    console.error(JSON.stringify({status:'REFUSED',code:/^MEMBER_DATABASE_[A-Z]+$/.test(error?.message)?error.message:'MEMBER_DATABASE_FAILURE'}))
    process.exitCode=2
  })
}
