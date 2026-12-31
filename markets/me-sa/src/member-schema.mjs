// Explicit, offline, fresh member database only. Nothing here opens a connection or a site on import.
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'

// Ordered source, exact database and stage literal counts, outer transaction count, SHA-256 (LF).
// Every edit, even outside a transformed fragment, must get an independent review before repinning.
const manifest=[
  ['db/001.sql',1,3,1,'6ee8804cb42a6e59e7804f9d08f6cc000994fa2e2fea440da09372b6cb0e11eb'],
  ['db/002.sql',1,1,1,'b6ae45f683b170fcf2c06d3c42d16c6cb30cce6625f59bb6a8e26fdbdfc22312'],
  ['db/003.sql',1,1,1,'abb7472f5f09e01d3cdb0bfb714023847886836275a55bd75314724ace754d94'],
  ['db/004.sql',1,1,1,'7632f0c115593601a7773ae87828aa01da6ddd5db393f00c2f16dc30391973fc'],
  ['db/005.sql',1,1,1,'f82e1793b077124c8e5ab3b8101c458c274421a0f3b838a450eb5a17f9c6d0f8'],
  ['db/006.sql',1,1,1,'4ab45217408b1323189e2e254513d99857bd485811cb5f906c86603395dca630'],
  ['db/007.sql',1,1,1,'a7ca4ccd03666eb26407112b89cbe5d3dc46d79b0c01f3b255aa418d7d8eedd9'],
  ['db/008.sql',1,2,1,'6a33c751a94b42c45c7ec750c9ef92eb8a509c8832d1214a58205e27785b45fd'],
  ['db/009.sql',1,1,1,'55192460255a00e4e57e92d9d2e3aaff1c8827c9302b61b485ca4824eaa5cd4d'],
  ['db/010.sql',1,2,1,'aeaaf7cc88f8674a33e93998dee0cff07d178d475dc2da0a2c327bff40196e51'],
  ['db/011.sql',5,1,1,'8b94a03386c6961f66ce1f5578462ad5553b3c76970b0240523dc1daa6eb5a30'],
  ['db/012.sql',1,1,1,'15d684179423de714d1698d25ac16cbc50bdfb48f42cda12b74efa1b68e36ab1'],
  ['db/013.sql',2,2,1,'31fa68c4bf334c90d7f19a3d842fceaae3937a4eaf67515406cb962fef215f93'],
  ['db/014.sql',1,1,1,'6bbb4d1af056f9f98557e69aeb5074577891b251a5f5dccaeeb5f8fe4bc69357'],
  ['db/resend-feedback.sql',1,1,1,'458189345aa7a5a7ef3ef4331d68fed236dcfdc620e6a06df5c013204654553a'],
  ['src/luna-runtime.sql',1,2,1,'b306ea5ddaca169a4906c011f999dfb7f9f32f5af5d9ca7d7765eebb798334d0'],
  ['db/registered-identity.sql',2,2,0,'b0db9d2eb6cd8dfd39f33d371b57b2d3a7c13ae04ce0ac92dad4b3bfcb2779af'],
  ['src/member-schema.sql',0,0,0,'a117e55881a0a1c909209ca6159cb997f444ea85361771359b0e9eea6e1d3f8e'],
]
const sourceCheck=ok=>{if(!ok)throw Error('MEMBER_SCHEMA_SOURCE')}
function derive(source,[file,db,stage,wrapped,digest]){
  sourceCheck(typeof source==='string')
  let sql=source.replaceAll('\r\n','\n')
  sourceCheck(createHash('sha256').update(sql).digest('hex')===digest)
  const replace=(pattern,value,count=1)=>{
    sourceCheck([...sql.matchAll(pattern)].length===count)
    sql=sql.replace(pattern,()=>value)
  }
  replace(/^begin;\n/gm,'',wrapped)
  replace(/^commit;\s*$/gm,'',wrapped)
  replace(/'qiyu_sa_lab'/g,"'qiyu_sa_member'",db)
  replace(/'SYNTHETIC'/g,"'PRODUCTION'",stage)
  const fixtureNote=['db/002.sql','db/005.sql','db/007.sql','db/009.sql','db/011.sql','db/012.sql','db/resend-feedback.sql']
  replace(/^--[^\n]*synthetic[^\n]*$/gim,'',fixtureNote.includes(file)?1:0)
  if(file==='db/001.sql'||file==='db/011.sql'){
    replace(/ nologin;$/gm,' nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;',file==='db/001.sql'?4:2)
  }
  if(file==='db/001.sql'){
    replace(/ if tg_table_name='switches' then\n[\s\S]+?\n else\n/g," if tg_table_name='switches' then raise exception 'HALTED';\n else\n")
  }
  if(file==='db/002.sql'){
    // A simulation receipt cannot attest external erasure. Leave obligations pending for the real adapter.
    replace(/grant execute on function sa\.lease_erasure\([^\n]+ to sa_worker;/g,'')
  }
  if(file==='db/011.sql'){
    // Install the halt-only trigger first. The member overlay adds only the offline initial admission.
    replace(/  elsif old\.updated=0[\s\S]+?(?=  else raise exception 'HALTED';)/g,'')
    replace(/    update sa\.switches set service=true where id;/g,"    raise exception 'HALTED';")
    replace(/^grant execute on function sa\.restart_[^\n]+;$/gm,'',4)
  }
  if(file==='db/013.sql'){
    replace(/  mode text check\(mode in \('MAIL','SAMPLES','PROTOCOL','TEXT'\)\),/g,'  mode text check(mode is null),')
    replace(/create function sa\.activate_login\([\s\S]+?(?=revoke all on function sa\.activate_login)/g,
      "create function sa.activate_login(site_proof text,requested text,cohort text[]) returns text\n"+
      "language plpgsql set search_path=pg_catalog as $$ begin raise exception 'LOGIN_BINDING'; end $$;\n")
    replace(/grant execute on function sa\.activate_login\(text,text,text\[\]\) to sa_ops;/g,'')
  }
  if(file==='db/resend-feedback.sql'||file==='db/registered-identity.sql'){
    replace(/select from sa\.login_site join sa\.realm using\(realm_id\)\s+where market='SA' and stage='PRODUCTION' and revision=2 and mode is null/g,
      "select from sa.realm where market='SA' and stage='PRODUCTION' and revision=2 and not exists(select from sa.login_site)")
  }
  if(file==='src/luna-runtime.sql'){
    replace(/not exists\(select from sa\.login_site where mode is null\)/g,'exists(select from sa.login_site)')
  }
  if(file==='db/registered-identity.sql'){
    // Runtime activation is defined only by the member overlay, never the installer for lab fixtures.
    replace(/create function sa\.activate_registered\([\s\S]+?grant execute on function sa\.activate_registered\(text\) to sa_ops;/g,'')
  }
  sourceCheck(!/^\s*(?:begin|commit|rollback|end transaction|start transaction|savepoint)\s*;|qiyu_sa_lab|SYNTHETIC|LAB-01/im.test(sql))
  return sql
}

// Pure offline verification. The installer itself only accepts the fixed module-relative source files.
export function memberSchemaPlan(parts){
  sourceCheck(Array.isArray(parts)&&parts.length===manifest.length)
  return manifest.map((item,i)=>derive(parts[i],item))
}

// Do not attempt cross-database connections. Inspect cluster-wide catalogs plus objects of the target.
const target=`select current_database()='qiyu_sa_member' and session_user='postgres' and current_user=session_user
    and current_setting('server_version_num')::int between 160000 and 169999
    and current_setting('server_encoding')='UTF8' and not pg_is_in_recovery()
    and pg_try_advisory_xact_lock(7182,39)
    and (select count(*)=4 and bool_and(datname in ('postgres','template0','template1','qiyu_sa_member')
      and datistemplate=(datname in ('template0','template1')) and datdba='postgres'::regrole) from pg_database)
    and not exists(select from pg_roles where rolname<>'postgres' and (oid>=16384 or rolname!~'^pg_'))
    and not exists(select from pg_tablespace where spcname not in ('pg_default','pg_global'))
    and not exists(select from pg_replication_slots) and not exists(select from pg_prepared_xacts)
    and not exists(select from pg_namespace where nspname not in ('pg_catalog','pg_toast','public','information_schema'))
    and not exists(select from pg_extension where extname<>'plpgsql')
    and not exists(select from pg_class where oid>=16384)
    and not exists(select from pg_proc where oid>=16384)
    and not exists(select from pg_type where oid>=16384)
    and not exists(select from pg_event_trigger) and not exists(select from pg_foreign_server)
    and not exists(select from pg_default_acl) and not exists(select from pg_largeobject_metadata)
    and not exists(select from pg_publication) and not exists(select from pg_subscription)
    and not exists(select from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid()
      and backend_type='client backend')
    as empty_cluster`
const finalCheck=`select realm_id as realm,
    market='SA' and stage='PRODUCTION' and revision=2
    and (select count(*)=6 and bool_and(not rolcanlogin and not rolinherit and not rolsuper and not rolcreaterole
      and not rolcreatedb and not rolreplication and not rolbypassrls) from pg_roles
      where rolname in ('sa_identity','sa_app','sa_ops','sa_worker','sa_safety_review','sa_release_review'))
    and exists(select from sa.switches where id and not service and not invitations and updated=0)
    and exists(select from sa_luna.budget b where b.realm_id=r.realm_id and not b.enabled and b.limit_nano=0
      and b.held_nano=0 and b.observed_nano=0)
    and not exists(select from sa.login_site) and not exists(select from sa.registered_site)
    and not exists(select from sa.member_release) and not exists(select from sa.invites)
    and not exists(select from sa.members) and not exists(select from sa.accounts)
    and not has_function_privilege('sa_ops','sa.activate_login(text,text,text[])','EXECUTE')
    and not has_table_privilege('sa_identity','sa.invites','INSERT')
    and not sa.member_ready() as member_installed from sa.realm r`

export async function installMemberSchema(admin){
  if(arguments.length!==1||typeof admin?.connect!=='function')throw Error('MEMBER_SCHEMA_CONFIG')
  let parts
  try{parts=await Promise.all(manifest.map(([file])=>readFile(new URL('../'+file,import.meta.url),'utf8')))}
  catch{throw Error('MEMBER_SCHEMA_SOURCE')}
  const plan=memberSchemaPlan(parts)
  let client,phase='CONNECT',discard=false
  try{
    client=await admin.connect()
    await client.query('begin')
    await client.query("set local search_path=pg_catalog; set local lock_timeout='5s'; set local statement_timeout='20s'")
    phase='TARGET'
    const initial=await client.query(target)
    if(initial.rows.length!==1||initial.rows[0].empty_cluster!==true)throw Error()
    for(const [index,sql] of plan.entries()){
      phase='DDL_'+String(index+1).padStart(2,'0')
      await client.query(sql)
    }
    phase='POSTCHECK'
    const {rows}=await client.query(finalCheck)
    if(rows.length!==1||rows[0].member_installed!==true||!/^[a-f0-9-]{36}$/.test(rows[0].realm))throw Error()
    phase='COMMIT'
    await client.query('commit')
    return {realm:rows[0].realm}
  }catch(error){
    if(client){
      try{await client.query('rollback')}catch{discard=true;phase='ROLLBACK'}
    }
    const state=/^[0-9A-Z]{5}$/.test(error?.code)?'_'+error.code:''
    throw Error('MEMBER_SCHEMA_'+phase+state)
  }finally{client?.release(discard)}
}
