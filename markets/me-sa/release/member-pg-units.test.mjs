import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {memberSocketUnits} from './member-socket-units.mjs'
import {memberPrivateRuntimeDropIn} from './member-private-runtime.mjs'

const database='qiyu-sa-member-pg.service'
const member='qiyu-sa-member.service',tls='qiyu-sa-member-tls.socket'
const text=name=>readFile(new URL(name,import.meta.url),'utf8')
const settings=unit=>unit.split(/\r?\n/).filter(line=>line&&!line.startsWith('#'))
const values=(unit,key)=>settings(unit).filter(line=>line.startsWith(key+'=')).map(line=>line.slice(key.length+1))
const one=(unit,key,value)=>assert.deepEqual(values(unit,key),[value],key)

test('only the root supervisor can notify readiness and stop its own container on SIGTERM',async()=>{
  const unit=await text(database)
  for(const [key,value] of Object.entries({
    Type:'notify',NotifyAccess:'main',User:'root',Group:'root',Restart:'no',
    ExecStart:'/usr/bin/python3 -I -B -u /opt/qiyu-sa-admin/v0.3.46/member-pg-service.py --serve',
    KillSignal:'SIGTERM',KillMode:'mixed'
  }))one(unit,key,value)
  assert.deepEqual(settings(unit).filter(line=>/^Exec/.test(line)),values(unit,'ExecStart').map(cmd=>'ExecStart='+cmd))
  assert.doesNotMatch(unit,/\[Install\]|Credential|NOTIFY_SOCKET|\benv -i\b|\.env\b|^Environment(File)?=/m)
  for(const name of ['TimeoutStartSec','TimeoutStopSec']){
    const [seconds]=values(unit,name)
    assert.match(seconds,/^\d+s$/)
    assert.ok(parseInt(seconds,10)>=180)
  }
})

test('an absent Docker daemon refuses startup without activating or reconfiguring it',async()=>{
  const unit=await text(database)
  one(unit,'Requisite','docker.service')
  one(unit,'After','docker.service')
  one(unit,'AssertPathExists','/run/docker.sock')
  const unset='UnsetEnvironment=LD_PRELOAD LD_AUDIT LD_LIBRARY_PATH LD_DEBUG LD_DEBUG_OUTPUT GCONV_PATH GLIBC_TUNABLES LOCPATH DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG'
  assert.deepEqual(settings(unit).filter(line=>/docker/i.test(line)).sort(),
    ['After=docker.service','AssertPathExists=/run/docker.sock','Requisite=docker.service',unset])
  assert.doesNotMatch(unit,/^(?:Wants|Requires|BindsTo|PartOf|Conflicts|Sockets|OnFailure)=|\bsystemctl\b/m)
})

test('host access is Unix-only with a single persistent runtime directory and read-only data',async()=>{
  const unit=await text(database)
  for(const [key,value] of Object.entries({
    UMask:'0077',RuntimeDirectory:'qiyu-sa-member',RuntimeDirectoryMode:'0700',RuntimeDirectoryPreserve:'yes',
    ReadOnlyPaths:'/var/lib/qiyu-sa-member /opt/qiyu-sa-admin',ProtectSystem:'strict',ProtectHome:'yes',
    RestrictAddressFamilies:'AF_UNIX',NoNewPrivileges:'yes',LimitCORE:'0'
  }))one(unit,key,value)
  assert.doesNotMatch(unit,/^(?:ReadWritePaths|StateDirectory|LogsDirectory|CacheDirectory|BindPaths|Listen\w+)=|^AmbientCapabilities=.+/m)
  one(unit,'CapabilityBoundingSet','CAP_CHOWN CAP_DAC_READ_SEARCH CAP_FOWNER')
  assert.doesNotMatch(unit,/CAP_SYS_ADMIN|CAP_NET_|\/etc\/qiyu-sa-member|\b(?:80|443|18443)\b/)
})

test('both fixed drop-ins bind to database readiness and reverse shutdown without a sockets.target cycle',async()=>{
  const {memberPgUnits}=await import('./member-pg-units.mjs')
  const fragments=memberPgUnits()
  assert.ok(Object.isFrozen(fragments))
  const path=name=>name+'.d/30-database.conf'
  assert.deepEqual(Object.keys(fragments).sort(),[path(tls),path(member)].sort())
  assert.throws(()=>memberPgUnits('other.service'))
  const ingress={mode:'SYSTEMD_TLS_V1',addresses:['8.8.8.8']}
  const {socket,dropIn}=memberSocketUnits(ingress)
  const service=(await text(member))+'\n'+dropIn+memberPrivateRuntimeDropIn(ingress)
  for(const name of [member,tls]){
    const fragment=fragments[path(name)]
    assert.deepEqual(settings(fragment).filter(line=>line.startsWith('[')),['[Unit]'])
    assert.ok(fragment.endsWith('\n'))
    one(fragment,'BindsTo',database)
    assert.equal(values(fragment,'After').join(' ').split(' ').includes(database),true)
    assert.doesNotMatch(fragment,/^(?:After|BindsTo)=\s*$|^(?:Exec|Listen|Requires|Wants|PartOf|User|Group|WorkingDirectory)/m)
  }
  const combinedService=service+fragments[path(member)],combinedSocket=socket+fragments[path(tls)]
  assert.deepEqual(values(combinedService,'BindsTo'),[tls,database])
  assert.deepEqual(values(combinedSocket,'BindsTo'),[member,database])
  assert.deepEqual(values(combinedService,'After'),['network-online.target',tls,database])
  assert.deepEqual(values(combinedService,'DefaultDependencies'),[])
  one(combinedSocket,'DefaultDependencies','no')
  assert.ok(values(combinedSocket,'After').join(' ').split(' ').includes('sysinit.target'))
  one(combinedSocket,'Before','shutdown.target')
  one(combinedSocket,'Conflicts','shutdown.target')
  one(combinedSocket,'ListenStream','8.8.8.8:18443')
  assert.deepEqual(values(combinedService,'ExecStart'),values(service,'ExecStart'))
})
