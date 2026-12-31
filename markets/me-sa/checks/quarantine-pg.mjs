// Dedicated test container: no network namespace interfaces except loopback, no host port, no bind mount.
// Only pg_dump output generated inside withPG may be passed by the exercise.
import {execFileSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {openBackup} from '../src/backup.mjs'

const docker=(args,input)=>{
  try{
    return execFileSync('docker',['--context','desktop-linux',...args],{encoding:'utf8',windowsHide:true,
      input,timeout:90000,maxBuffer:4*1024*1024,stdio:['pipe','pipe','pipe']}).trim()
  }catch(error){
    const stderr=String(error.stderr??'')
    const diagnostic=stderr.match(/\b(?:RESTORE_TARGET|CHECKPOINT_ORDER|RESTORE_CHECK|FORCED_ROLLBACK|NO_REPLAY|UNEXPECTED_TABLE)\b/)?.[0]
    const line=stderr.match(/(?:^|\n)(?:psql:<stdin>:|LINE )(\d+)/)?.[1]
    const operation=['run','inspect','stop'].includes(args[0])?args[0]:args.includes('pg_restore')?'restore':
      args.includes('psql')?'sql':args.includes('pg_ctl')?'server':'setup'
    throw Error(diagnostic??'QUARANTINE_'+operation+'_'+(line??'ERROR'))
  }
}
const target='qiyu_sa_quarantine'
export async function withQuarantine(work){
  const tag='qiyu-sa-offline-'+randomUUID()
  let id
  try{
    id=docker(['run','--rm','-d','--pull=never','--network','none','--name',tag,'--label','qiyu.environment=sa-synthetic',
      '--user','postgres','--cap-drop','ALL','--security-opt','no-new-privileges','--read-only',
      '--tmpfs','/var/lib/postgresql/data:rw,noexec,nosuid,size=320m,mode=1777',
      '--tmpfs','/tmp:rw,noexec,nosuid,size=24m,mode=1777','--memory','512m','--cpus','1','postgres:16','sleep','900'])
    if(!/^[0-9a-f]{64}$/.test(id))throw Error('TARGET_ID')
    const proof=()=>docker(['inspect','--format','{{.Name}} {{index .Config.Labels "qiyu.environment"}} {{.HostConfig.NetworkMode}} {{len .HostConfig.PortBindings}} {{.HostConfig.AutoRemove}}',id])
    if(proof()!=='/'+tag+' sa-synthetic none 0 true')throw Error('TARGET_NETWORK')
    const cmd=(args,data)=>docker(['exec','-i','--user','postgres',id,...args],data)
    const pgdir='/var/lib/postgresql/data/cluster'
    cmd(['initdb','-D',pgdir,'--no-instructions','--auth-local=peer','--auth-host=scram-sha-256',
      '--locale=C.UTF-8','--encoding=UTF8','--data-checksums'])
    const server=action=>cmd(['pg_ctl','-D',pgdir,'-l','/tmp/pg.log','-w','-t','30',
      '-o',"-c listen_addresses='' -c unix_socket_directories=/tmp -c shared_buffers=32MB -c log_min_error_statement=panic",action])
    server('start')
    const sql=(script,db=target)=>cmd(['psql','-h','/tmp','-U','postgres','-d',db,'-XqAt','-v','ON_ERROR_STOP=1','-f','-'],script)
    sql(`create role sa_app nologin;
      create role sa_identity nologin;
      create role sa_worker nologin;
      create role sa_ops nologin;
      create database qiyu_sa_quarantine template template0;
      revoke all on database qiyu_sa_quarantine from public;`,'postgres')
    sql('revoke all on schema public from public; alter default privileges revoke execute on functions from public;')
    const body=await readFile(new URL('../src/backup-replay.sql',import.meta.url),'utf8')
    const restore=args=>{
      openBackup(args)
      if(proof()!=='/'+tag+' sa-synthetic none 0 true'||sql("select to_regnamespace('sa') is null")!=='t')throw Error('TARGET_OCCUPIED')
      cmd(['pg_restore','-h','/tmp','-U','postgres','--exit-on-error','--single-transaction','--no-owner','--no-privileges',
        '-d',target],args.bytes)
    }
    const replay=(args,{interrupt=false}={})=>{
      const plan=openBackup(args)
      const value=Buffer.from(JSON.stringify(plan)).toString('base64')
      const script=body.replace('__PLAN_BASE64__',value)
      const sqlText=interrupt?script.replace(/commit;\s*$/,()=>"do $$ begin raise exception 'FORCED_ROLLBACK'; end $$;"):script
      if(interrupt&&script===sqlText)throw Error('UNKNOWN_MIGRATION')
      return sql(sqlText)
    }
    await work({restore,replay,sql,restart:()=>server('restart')})
  }finally{
    if(!id){
      const pending=docker(['ps','-a','--no-trunc','--filter','name=^/'+tag+'$','--filter','label=qiyu.environment=sa-synthetic','--format','{{.ID}}'])
      if(pending)id=pending
    }
    if(id){
      if(!/^[0-9a-f]{64}$/.test(id)||docker(['inspect','-f','{{.Name}} {{.HostConfig.AutoRemove}}',id])!=='/'+tag+' true')throw Error('TARGET_OWNERSHIP')
      docker(['stop','--time','3',id])
    }
  }
}
