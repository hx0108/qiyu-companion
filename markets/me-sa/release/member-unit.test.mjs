import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {checkMemberCredentialSource} from './member-unit-check.mjs'

const text=name=>readFile(new URL(name,import.meta.url),'utf8')
const startup=await text('member-start.mjs'),unit=await text('qiyu-sa-member.service')
const source='/etc/qiyu-sa-member-private'
const settings=new Map()
let section
for(const line of unit.split(/\r?\n/)){
  if(!line||line.startsWith('#'))continue
  if(/^\[(?:Unit|Service|Install)\]$/.test(line)){section=line;continue}
  assert.match(line,/^[A-Za-z]+=[^\\]*$/)
  const i=line.indexOf('='),name=line.slice(0,i)
  if(name.startsWith('Exec')||name.includes('Credential'))assert.equal(section,'[Service]')
  if(!settings.has(name))settings.set(name,[])
  settings.get(name).push(line.slice(i+1))
}
const one=(name,value)=>assert.deepEqual(settings.get(name),[value],name)

test('the application mount follows the exact packaged member version, independently of PG',async()=>{
  const pack=await text('member-pack.mjs')
  const version=pack.match(/name:'qiyu-sa-member',private:true,version:'(\d+\.\d+\.\d+)'/)?.[1]
  assert.ok(version)
  const lines=(await text('member-runtime-path.conf')).split(/\r?\n/).filter(x=>x&&!x.startsWith('#'))
  assert.deepEqual(lines,['[Service]','BindReadOnlyPaths=/opt/qiyu-sa-releases/v'+version+'/member:/opt/qiyu-sa-member'])
})

test('one unprivileged direct process, clean environment and no bootstrap commands or application flags',async()=>{
  one('User','qiyu-sa-member')
  one('Group','qiyu-sa-member')
  one('WorkingDirectory','/opt/qiyu-sa-member')
  one('Type','exec')
  one('ExecStart','/usr/bin/env -i /usr/bin/node /opt/qiyu-sa-member/release/member-start.mjs')
  assert.deepEqual([...settings.keys()].filter(k=>/^(?:Exec|Environment|PassEnvironment|ImportCredential|SetCredential|LoadCredentialEncrypted)/.test(k)),['ExecStart'])
  assert.match(settings.get('UnsetEnvironment')[0],/\bLD_PRELOAD\b/)
  assert.ok(startup.includes('process.argv.length===2&&!process.execArgv.length'))
  assert.doesNotMatch(unit,/\.env|\/home\/|\/root\/|:(?:80|443)\b|--env-file|--import/)
  assert.doesNotMatch(await text('member-pack.mjs'),/qiyu-sa-member\.service|member-unit-check|member-unit\.test/)
})

test('only PID 1 supplies the two named credentials and the original source is hidden',()=>{
  assert.deepEqual(settings.get('LoadCredential'),['member.json:'+source+'/member.json','tls.key:'+source+'/tls.key'])
  one('InaccessiblePaths',source)
  one('ReadOnlyPaths','/opt/qiyu-sa-member /etc/qiyu-sa-member /run/qiyu-sa-member-pg')
  assert.ok(startup.includes("secrets='/run/credentials/qiyu-sa-member.service'"))
  assert.ok(startup.includes("postgres='/run/qiyu-sa-member-pg'"))
  for(const name of ['member.json','tls.key'])assert.ok(startup.includes("load(secrets,'"+name+"'"))
  assert.ok(startup.includes('stat.uid===process.getuid()&&(stat.mode&0o077)===0'))
})

test('refused startups stay stopped and SIGTERM allows loopback and database work to drain',()=>{
  one('Restart','no')
  one('KillMode','mixed')
  one('KillSignal','SIGTERM')
  one('TimeoutStopSec','60s')
  assert.ok(startup.includes("process.once('SIGTERM',stop)"))
  assert.ok(startup.indexOf('await site?.close()')<startup.indexOf('pool.end()'))
  for(const [name,value] of Object.entries({LimitCORE:'0',TasksMax:'64',LimitNOFILE:'1024',MemoryHigh:'512M',
    MemoryMax:'768M',MemorySwapMax:'0',CPUQuota:'100%'}))one(name,value)
})

test('no ambient capabilities, host mutation or privileged ports, with DNS, HTTPS and Unix sockets retained',()=>{
  for(const name of ['NoNewPrivileges','ProtectHome','PrivateTmp','PrivateDevices','ProtectClock',
    'ProtectKernelTunables','ProtectKernelModules','ProtectKernelLogs','ProtectControlGroups','LockPersonality',
    'RestrictRealtime','RestrictSUIDSGID','RestrictNamespaces'])one(name,'yes')
  for(const name of ['CapabilityBoundingSet','AmbientCapabilities'])one(name,'')
  one('ProtectSystem','strict')
  one('UMask','0077')
  one('RestrictAddressFamilies','AF_UNIX AF_INET AF_INET6')
  assert.deepEqual(settings.get('SocketBindDeny'),['ipv4:tcp:1-1023','ipv6:tcp:1-1023'])
  for(const name of ['PrivateNetwork','ReadWritePaths','MemoryDenyWriteExecute','IPAddressDeny','SupplementaryGroups'])
    assert.equal(settings.has(name),false,name)
})

test('administrator metadata check rejects links, non-root, unsafe modes, empty and oversized inputs without opening secrets',async()=>{
  const folder={uid:0,gid:0,mode:0o40700,isDirectory:()=>true}
  const file={uid:0,gid:0,mode:0o100400,nlink:1,isFile:()=>true,size:512}
  const files={[source]:folder,[source+'/member.json']:file,[source+'/tls.key']:{...file,mode:0o100600}}
  const inspect=(target,changes,alias)=>checkMemberCredentialSource({
    lstat:async path=>{assert.ok(Object.hasOwn(files,path));return path===target?{...files[path],...changes}:files[path]},
    realpath:async path=>path===alias?'/other':path
  })
  await inspect()
  const failed={message:'MEMBER_CREDENTIAL_SOURCE'}
  for(const path of Object.keys(files)){
    await assert.rejects(inspect(path,{},path),failed)
    for(const change of [{uid:1000},{gid:1000},{mode:0o750},{mode:0o640}])
      await assert.rejects(inspect(path,change),failed)
  }
  await assert.rejects(inspect(source,{isDirectory:()=>false}),failed)
  for(const name of ['member.json','tls.key']){
    for(const change of [{isFile:()=>false},{mode:0o700},{nlink:2},{size:0},{size:name==='tls.key'?16385:8193}])
      await assert.rejects(inspect(source+'/'+name,change),failed)
  }
})
