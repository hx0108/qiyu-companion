import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import crypto from 'node:crypto'
import {constants} from 'node:fs'
import {memberSocketUnits} from './member-socket-units.mjs'
import {memberPrivateRuntimeDropIn,checkMemberPrivateRuntime,memberNodePin} from './member-private-runtime.mjs'

const node='/opt/qiyu-sa-node/v22.24.0/bin/node'
const directories=['/','/opt','/opt/qiyu-sa-node','/opt/qiyu-sa-node/v22.24.0','/opt/qiyu-sa-node/v22.24.0/bin']
const ingress=(...addresses)=>({mode:'SYSTEMD_TLS_V1',addresses})
const error={message:'MEMBER_PRIVATE_RUNTIME'}

test('20-private-runtime.conf keeps the exact TLS descriptor handoff and only binds the socket directory read-only',()=>{
  const selected=ingress('8.8.8.8')
  const original=memberSocketUnits(selected)
  const command=original.dropIn.split('\n').find(line=>line.startsWith('ExecStart=/'))
  const rendered=memberPrivateRuntimeDropIn(selected)
  assert.deepEqual(rendered.split('\n'),[
    '[Service]','BindReadOnlyPaths=/run/qiyu-sa-member/socket:/run/qiyu-sa-member-pg',
    'ExecStart=',command.replace('/usr/bin/node',node),''
  ])
  assert.match(rendered,/ExecStart=\/usr\/bin\/env -i LISTEN_PID=\$\{LISTEN_PID\} LISTEN_FDS=\$\{LISTEN_FDS\} LISTEN_FDNAMES=\$\{LISTEN_FDNAMES\} /)
  assert.ok(rendered.endsWith(node+' /opt/qiyu-sa-member/release/member-start.mjs\n'))
  assert.deepEqual(memberSocketUnits(selected),original)
  assert.match(original.socket,/^ListenStream=8\.8\.8\.8:18443$/m)
})

test('the private runtime is restricted to a single public IPv4 activation and has no path or flag inputs',()=>{
  for(const address of ['10.0.0.2','127.0.0.1','169.254.1.1','100.64.0.1','100.127.255.254','172.16.0.1','172.31.1.2',
    '192.168.0.1','192.0.0.1','192.0.2.1','192.88.99.1','198.18.0.3','198.19.0.4','198.51.100.1','203.0.113.5',
    '224.0.0.1','0.0.0.0','::1','2001:db8::1','8.8.8.8:443','8.8.8.8\nUser=root']){
    assert.throws(()=>memberPrivateRuntimeDropIn(ingress(address)))
  }
  for(const bad of [null,undefined,ingress(),ingress('8.8.8.8','2001:db8::1'),{...ingress('8.8.8.8'),port:443},
    {mode:'OTHER',addresses:['8.8.8.8']}]){
    assert.throws(()=>memberPrivateRuntimeDropIn(bad))
  }
  assert.throws(()=>memberPrivateRuntimeDropIn(ingress('8.8.8.8'),'/tmp/node'))
})

// Virtual file metadata and synthetic reads only. The positive digest is stubbed;
// these tests never open, execute or certify a real Node binary.
function mockFiles(t){
  const paths=[...directories,node]
  const entries=Object.fromEntries(paths.map((name,i)=>[name,{
    dev:1,ino:10+i,ctimeMs:100,mtimeMs:101,uid:0,gid:0,nlink:name===node?1:2,
    mode:i<2?0o755:0o555,size:name===node?memberNodePin.bytes:4096,
    isDirectory:()=>name!==node,isFile:()=>name===node
  }]))
  const state={entries,closed:0,opened:0,bytes:0,alias:null,change:null,short:false}
  t.mock.method(fs,'lstat',async path=>({...entries[path]}))
  t.mock.method(fs,'realpath',async path=>path===state.alias?'/changed':path)
  t.mock.method(fs,'open',async(path,flags)=>{
    assert.equal(path,node)
    assert.equal(flags,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    state.opened++
    state.bytes=0
    const before={...entries[node]}
    return {
      stat:async()=>before,
      read:async(buffer,offset,length,position)=>{
        assert.equal(position,state.bytes)
        const bytesRead=state.short?0:Math.min(length,before.size-position)
        state.bytes+=bytesRead
        if(state.change){entries[state.change].ino++;state.change=null}
        return {bytesRead,buffer}
      },
      close:async()=>{state.closed++}
    }
  })
  return state
}

test('unsafe ancestors, replaced paths and linked or non-executable files fail before reading any bytes',async t=>{
  const state=mockFiles(t)
  await assert.rejects(checkMemberPrivateRuntime('/tmp/node'),error)
  for(const path of [...directories,node]){
    const original=state.entries[path]
    state.alias=path
    await assert.rejects(checkMemberPrivateRuntime(),error)
    state.alias=null
    for(const patch of [{uid:1},{gid:1},{mode:0o777},{mode:0o4555},{isDirectory:()=>false,isFile:()=>false},
      ...(path===node?[{nlink:2},{mode:0o444},{size:memberNodePin.bytes-1}]:[]),
      ...(path!=='/'&&path!=='/opt'?[{mode:0o755}]:[])]){
      state.entries[path]={...original,...patch}
      await assert.rejects(checkMemberPrivateRuntime(),error)
    }
    state.entries[path]=original
  }
  assert.equal(state.opened,0)
})

test('the fixed Node pin requires a complete matching read and a stable tree before and after hashing',async t=>{
  assert.ok(Object.isFrozen(memberNodePin))
  assert.equal(memberNodePin.path,node)
  assert.match(memberNodePin.sha256,/^[a-f0-9]{64}$/)
  assert.ok(Number.isSafeInteger(memberNodePin.bytes)&&memberNodePin.bytes>0)
  const state=mockFiles(t)
  state.short=true
  await assert.rejects(checkMemberPrivateRuntime(),error)
  state.short=false
  await assert.rejects(checkMemberPrivateRuntime(),error)
  assert.equal(state.bytes,memberNodePin.bytes)
  let hashed=0
  t.mock.method(crypto,'createHash',name=>{
    assert.equal(name,'sha256')
    hashed=0
    return {update(chunk){hashed+=chunk.length;return this},digest(kind){assert.equal(kind,'hex');return memberNodePin.sha256}}
  })
  for(const path of [node,directories.at(-1)]){
    state.change=path
    await assert.rejects(checkMemberPrivateRuntime(),error)
  }
  await checkMemberPrivateRuntime()
  assert.equal(hashed,memberNodePin.bytes)
  assert.equal(state.opened,state.closed)
})
