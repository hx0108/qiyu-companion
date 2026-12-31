// Host driver: existing local image, no shared volumes, ports or network, only immutable build inputs.
import {execFileSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import {lstat,readFile} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {fingerprint,sha,insist} from '../release/manifest.mjs'

const check=(ok,code)=>insist(ok,'SA_CONTAINER_'+code)
const renew=process.argv.length===4&&process.argv[3]==='--renew'
const retention=process.argv.length===4&&['--retention','--resume'].includes(process.argv[3])
const feedback=process.argv.length===4&&process.argv[3]==='--socket-feedback'
const solo=process.argv.length===4&&process.argv[3]==='--socket-solo'
const publicMode=process.argv.length===4&&process.argv[3]==='--socket-public'
const socket=publicMode||solo||renew||retention||feedback||process.argv.length===4&&process.argv[3]==='--socket'
check(process.argv.length===3||socket,'USAGE')
const base=resolve(process.argv[2]),runtime=join(base,'runtime','member')
const source=fileURLToPath(new URL('../',import.meta.url))
const linux='node-v22.16.0-linux-x64'
const binary=await readFile(join(base,linux+'.tar.xz'))
check(sha(binary)==='f4cb75bb036f0d0eddf6b79d9596df1aaab9ddccd6a20bf489be5abe9467e84e','NODE')
const tree=await fingerprint(runtime)
const expected=JSON.parse(await readFile(join(base,'runtime','inventory.json'),'utf8'))
const current=base===resolve(source,'../../output/me-sa-validation-0355')
const candidate=current||base===resolve(source,'../../output/me-sa-validation-0352')
check(!publicMode||current,'PUBLIC_VERSION')
check(!solo||candidate,'PILOT_VERSION')
const version=current?'0.3.55':candidate?'0.3.52':'0.3.50'
for(const file of ['package.json','package-lock.json']){
  const pkg=JSON.parse(await readFile(join(runtime,file),'utf8'))
  check(pkg.name==='qiyu-sa-member'&&pkg.version===version&&
    (file==='package.json'||pkg.packages?.['']?.version===version),'VERSION')
}
check(tree.buildDigest===expected.buildDigest&&
  sha(JSON.stringify(tree.entries.filter(([name])=>!name.startsWith('node_modules/'))))===expected.sourceRevision&&
  (candidate?tree.entries.length===121&&tree.entries.some(([name])=>name==='src/pilot-disclosure.mjs'):
    tree.entries.length===120&&tree.buildDigest==='e9946497b8d7a016012ccd7407102080d720ad63ccde46e27346b6d9f3fa85bb')&&
  tree.entries.some(([name])=>name==='src/member-retention.mjs')&&
  JSON.stringify(tree.entries)===JSON.stringify(expected.entries),'INVENTORY')
for(const [name,digest] of tree.entries){
  check(/^(?:src\/[a-z-]+\.mjs|web\/[a-z-]+\.(?:webp|css|html|mjs)|release\/[a-z-]+\.mjs|package(-lock)?\.json|node_modules\/)/.test(name)&&
    !/\.env|\.key$|\.pem$|member-provision|member-schema|\.sql$/i.test(name),'PACKAGE')
  if(/^(?:web|src|release)\//.test(name))check(sha(await readFile(join(source,name)))===digest,'DRIFT')
}
const files=['review/public.mjs','checks/member-cert.mjs','checks/member-linux-inside.mjs','checks/member-linux-setup.mjs','checks/member-source-flow.mjs',
  'checks/member-linux-flow.mjs','release/member-cohort.mjs','review/release.mjs','review/evidence-key.mjs',
  'src/readiness.mjs','src/member-schema.mjs','src/member-schema.sql','src/luna-runtime.sql',
  'db/registered-identity.sql','db/resend-feedback.sql',...Array.from({length:14},(_,i)=>'db/'+String(i+1).padStart(3,'0')+'.sql')]
if(renew)files.push('release/member-renewal.mjs','release/member-rotate.mjs','release/member-maintain.mjs',
  'checks/member-upgrade.mjs','checks/member-renewal-flow.mjs','checks/member-renewal-cleanup.mjs','src/operations.mjs')
else files.push('release/member-provision.mjs')
if(retention)files.push('checks/member-renewal-cleanup.mjs','checks/member-linux-retention.mjs')
if(feedback)files.push('checks/member-linux-feedback.mjs')
if(publicMode)files.push('release/public-registration.sql','checks/public-flow.mjs')
for(const name of files)check((await lstat(join(source,name))).isFile(),'FIXTURE')
const tar=(cwd,names)=>execFileSync('tar',['-cf','-',...names],{cwd,windowsHide:true,maxBuffer:24000000})
const build=tar(runtime,tree.entries.map(([path])=>path)),qa=tar(source,files)
let previous,installer
if(renew){
  const directory=resolve(base,'..','me-sa-validation-0341','runtime','member')
  const prior=resolve(base,'..','me-sa-validation-0341','package')
  check(sha(await readFile(join(prior,'release/member-provision.mjs')))==='eb0358237235a393e19c90a7567a215cd54b460ede55262200c4820f117ed7cf','OLD_INSTALLER')
  installer=tar(prior,['release/member-provision.mjs'])
  const old=await fingerprint(directory)
  check(old.entries.length===119&&old.buildDigest==='02b2c921362bf15b4ddce5186295b6ff994c3f0df419b0a021eb31c1d74481c6'&&
    old.buildDigest!==tree.buildDigest,'PREVIOUS')
  previous=tar(directory,old.entries.map(([name])=>name))
}
const docker=(args,options={})=>execFileSync('docker',args,{encoding:'utf8',timeout:120000,windowsHide:true,...options}).trim()
const local=(args,options)=>docker(['--context','desktop-linux',...args],options)
const tag='qiyu-sa-linux-'+randomUUID()
check(docker(['context','show'])==='desktop-linux','DOCKER')
const label='qiyu.environment=sa-linux-isolated'
const owner=ref=>local(['inspect','--format','{{.Name}} {{.Config.Image}} {{.HostConfig.AutoRemove}} {{.HostConfig.NetworkMode}} {{index .Config.Labels "qiyu.environment"}}',ref])==='/'+tag+' postgres:16 true none sa-linux-isolated'
let id
try{
  id=local(['run','--name',tag,'-d','--rm','--pull=never','--network','none','--label',label,
    '--cpus','1','--memory','768m','--pids-limit','96','--security-opt','no-new-privileges',
    '--tmpfs','/run:rw,nodev,noexec,nosuid,size=32m,mode=0755',
    '--tmpfs','/var/lib/postgresql/data:rw,nodev,noexec,nosuid,size=384m,mode=0700',
    '--entrypoint','/bin/sleep','postgres:16','480'])
  check(/^[0-9a-f]{64}$/.test(id)&&owner(id),'IDENTITY')
  const execute=(args,input)=>local(['exec',...(input?['-i']:[]),id,...args],{input,timeout:renew||retention?320000:120000})
  execute(['mkdir','-p','/opt/qiyu-sa-member','/qa'])
  execute(['tar','-xJf','-','-C','/usr/local/bin','--strip-components=2',linux+'/bin/node'],binary)
  execute(['tar','-xf','-','--no-same-owner','-C','/opt/qiyu-sa-member'],build)
  execute(['cp','-a','/opt/qiyu-sa-member/.','/qa/'])
  if(renew){
    execute(['tar','-xf','-','--no-same-owner','-C','/qa'],installer)
    execute(['mv','/opt/qiyu-sa-member','/opt/qiyu-sa-candidate'])
    execute(['chmod','-R','u=rwX,go=rX','/opt/qiyu-sa-candidate'])
    execute(['mkdir','/opt/qiyu-sa-member'])
    execute(['tar','-xf','-','--no-same-owner','-C','/opt/qiyu-sa-member'],previous)
  }
  execute(['tar','-xf','-','--no-same-owner','-C','/qa'],qa)
  const prepare=`set -eu
    test "$(ls /sys/class/net)" = lo
    test "$PG_MAJOR" = 16
    test -x /usr/local/bin/gosu
    chmod 0755 /run
    chmod -R u=rwX,go=rX /opt/qiyu-sa-member
    chmod 0700 /qa
    printf '%s' SA_ISOLATED_40 >/run/qiyu-sa-exercise
    install -d -m 0755 -o postgres -g postgres /run/qiyu-sa-member-pg
    data=/var/lib/postgresql/data
    sock=/run/qiyu-sa-member-pg
    chown postgres:postgres "$data"
    chmod 0700 "$data"
    gosu postgres initdb -U postgres --locale=C --encoding=UTF8 -D "$data" --auth-local=peer --auth-host=scram-sha-256 >/dev/null
    printf '%s\\n' 'admins postgres postgres' 'admins root postgres' >"$data/pg_ident.conf"
    printf '%s\\n' 'local all postgres peer map=admins' 'local all all scram-sha-256' >"$data/pg_hba.conf"
    printf '%s\\n' "listen_addresses=''" "unix_socket_directories='$sock'" "log_min_error_statement=panic" "log_statement=none" >>"$data/postgresql.conf"
    gosu postgres pg_ctl -D "$data" -l "$sock/db.log" -w -t 30 start >/dev/null
    gosu postgres createdb -h "$sock" -p 5432 -U postgres qiyu_sa_member`
  execute(['/bin/sh','-c',prepare])
  console.log('PASS deployment tree',tree.entries.length,tree.buildDigest,'network none, no host ports or bind mounts')
  if(renew)console.log('PASS two distinct packages, starting from pinned VPS build v0.3.41')
  const output=execute(['/usr/bin/env','-i','PATH=/usr/local/bin:/usr/lib/postgresql/16/bin:/usr/bin:/bin',
    '/usr/local/bin/node','/qa/checks/member-linux-inside.mjs',...(socket?[process.argv[3]]:[])])
  console.log(output)
  check(output.includes('real_delivery 0 real_generation 0'),'INCOMPLETE')
  if(publicMode)check(output.includes('PASS six independent signups')&&
    output.includes('PASS unknown attempts included')&&output.includes('PASS halted public service'),'PUBLIC_FLOW')
  if(solo)check(output.includes('PASS synthetic owner pilot, explicit public notices')&&
    output.includes('PASS installed login and logout'),'PILOT_FLOW')
  if(feedback)check(output.includes('PASS TLS 18443 bounce rollback and retry')&&
    output.includes('PASS revoked code denied and independent login verified')&&
    output.includes('OBSERVED accepted mail settlement failed, unrelated challenge 503')&&
    output.includes('PASS settlement drain reported failure, restart without replay'),'FEEDBACK')
  if(retention)check(output.includes('PASS signed automatic erasure and idempotent restart'),'RETENTION')
  if(process.argv[3]==='--resume')check(output.includes('PASS interrupted deletion rolled back before restart'),'RESUME')
  if(renew)check(output.includes('PASS renewed login')&&output.includes('PASS signed rollback')&&
    output.includes('PASS deletion-safe upgrade')&&output.includes('PASS halted renewal refused'),'RENEWAL')
}finally{
  if(!id){
    const orphan=local(['ps','-aq','--no-trunc','--filter','name='+tag,'--filter','label='+label])
    if(orphan)id=orphan
  }
  if(id){
    check(/^[0-9a-f]{64}$/.test(id)&&owner(id),'CLEANUP_IDENTITY')
    local(['stop','--time','2',id])
    // Docker stop can return while --rm still has the container in its removal queue.
    // Poll only the owned ID. Never retry startup, stop another service or force removal.
    const deadline=performance.now()+30000
    while(local(['ps','-aq','--filter','id='+id])){
      check(performance.now()<deadline,'CLEANUP')
      await wait(350)
    }
    console.log('PASS owned ephemeral Linux container removed')
  }
}
