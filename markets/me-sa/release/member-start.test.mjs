import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import fs from 'node:fs/promises'
import child from 'node:child_process'
import {join,resolve} from 'node:path'
import {verifyCredentialMount} from './member-start.mjs'
import {decodeMemberSecrets} from './member-start.mjs'

const value=()=>randomBytes(32).toString('hex')
const config=()=>({identitySecret:value(),webSecret:value(),modelKey:'sk-'+value(),resendKey:'re_'+value(),
  feedbackSecret:'whsec_'+randomBytes(32).toString('base64'),identity:value(),app:value(),worker:value(),ops:value()})
const decode=raw=>decodeMemberSecrets(Buffer.from(JSON.stringify(raw)))
test('service credentials keep four role passwords separate and never allow an admin, destination or extra supplier',()=>{
  const good=config()
  const decoded=decode(good)
  assert.equal(decoded.identitySecret.length,32)
  assert.equal(decoded.webSecret.length,32)
  assert.equal(new Set(Object.values(decoded.passwords)).size,4)
  for(const invalid of [{postgres:value()},{host:'localhost'},{identity:good.ops},{worker:good.app},
    {modelKey:good.resendKey},{webSecret:good.identitySecret},{app:''},{resendKey:undefined},{ageSource:true}]){
    assert.throws(()=>decode({...good,...invalid}),/CREDENTIAL/)
  }
})

const folder=resolve('synthetic-member.service')
const paths=[folder,join(folder,'member.json'),join(folder,'tls.key')]
const aclDir='0200000001000500ffffffff02000500feff000004000000ffffffff10000500ffffffff20000000ffffffff'
const aclFile='0200000001000400ffffffff02000400feff000004000000ffffffff10000400ffffffff20000000ffffffff'
const refused={message:'CREDENTIAL'}
function synthetic(t){
  const state={uid:65534,alias:null,err:null,stderr:'',acls:[aclDir,aclFile,aclFile],calls:[],
    records:paths.map((_,i)=>({uid:0,gid:0,mode:i?0o100440:0o40550,nlink:i?1:2,dev:1,ino:i+1,
      ctimeMs:42,size:128,isFile:()=>i!==0,isDirectory:()=>i===0}))}
  if(!process.getuid){
    Object.defineProperty(process,'getuid',{value:()=>state.uid,configurable:true})
    t.after(()=>Reflect.deleteProperty(process,'getuid'))
  }else t.mock.method(process,'getuid',()=>state.uid)
  t.mock.method(fs,'lstat',async path=>{
    const index=paths.indexOf(path)
    assert.ok(index!==-1)
    return {...state.records[index]}
  })
  t.mock.method(fs,'realpath',async path=>state.alias===path?'wrong':path)
  t.mock.method(child,'execFile',(program,args,options,done)=>{
    state.calls.push({program,args,options})
    state.afterQuery?.()
    done(state.err,state.acls.join('\n')+'\n',state.stderr)
  })
  return state
}

test('an owner-only container mount with private files needs no external ACL reader',async t=>{
  const s=synthetic(t)
  s.uid=15001
  for(const [i,record] of s.records.entries())Object.assign(record,{uid:s.uid,gid:s.uid,mode:i?0o100600:0o40700})
  await verifyCredentialMount(folder)
  s.records[2].mode=0o100400
  await verifyCredentialMount(folder)
  s.records[2].mode=0o100640
  await assert.rejects(verifyCredentialMount(folder),refused)
  assert.equal(s.calls.length,0)
})

test('changing the directory, replacing a file or altering its permissions during the ACL check aborts startup',async t=>{
  const s=synthetic(t)
  for(const [index,attribute] of [[0,'ino'],[1,'ino'],[2,'ctimeMs']]){
    s.afterQuery=()=>{s.records[index][attribute]++}
    await assert.rejects(verifyCredentialMount(folder),refused)
  }
  assert.equal(s.calls.length,3)
})

test('systemd 255 named-user access requires exactly the service UID on the directory and both files',async t=>{
  const s=synthetic(t)
  await verifyCredentialMount(folder)
  assert.equal(s.calls.length,1)
  const {program,args,options}=s.calls[0]
  assert.equal(program,'/usr/bin/python3')
  assert.deepEqual(args.slice(0,3),['-I','-S','-c'])
  assert.deepEqual(args.slice(4),paths)
  assert.match(args[3],/getxattr\(.*system\.posix_acl_access.*follow_symlinks=False/)
  assert.doesNotMatch(args[3],/\b(?:open|read|system|popen|exec|eval)\s*\(/)
  assert.equal(options.shell,false)
  assert.deepEqual(options.env,{})
  assert.ok(options.timeout>0&&options.timeout<=5000&&options.maxBuffer<=4096)
  s.uid=15001
  await assert.rejects(verifyCredentialMount(folder),refused)
  s.acls=s.acls.map(acl=>acl.replace('feff0000','993a0000'))
  await verifyCredentialMount(folder)
})

test('plain group read, wrong ACL order, extra grantees, ineffective masks and helper failures fail closed',async t=>{
  const s=synthetic(t)
  for(const [i,acl] of [...s.acls].entries()){
    for(const bad of ['',acl.slice(0,24),acl+'0800040001000000',acl.replace('04000000','04000400'),
      acl.replace('02000000','03000000'),acl.replace('feff0000','fffe0000'),acl.replace('20000000','20000400'),
      acl.replace('1000','0800'),acl.replace(/10000[45]00/,'10000000')]){
      s.acls[i]=bad
      await assert.rejects(verifyCredentialMount(folder),refused)
    }
    s.acls[i]=acl
  }
  s.stderr='diagnostic'
  await assert.rejects(verifyCredentialMount(folder),refused)
  s.stderr=''
  s.err=Error('ENOENT')
  await assert.rejects(verifyCredentialMount(folder),refused)
})

test('root ownership, exact access modes, link safety and mount identity precede the xattr lookup',async t=>{
  const s=synthetic(t)
  for(const [i,record] of [...s.records].entries()){
    s.alias=paths[i]
    await assert.rejects(verifyCredentialMount(folder),refused)
    s.alias=null
    for(const change of [{uid:s.uid},{gid:s.uid},{mode:record.mode|0o2000},{mode:record.mode|4},{nlink:3},
      {isFile:()=>false,isDirectory:()=>false}]){
      s.records[i]={...record,...change}
      await assert.rejects(verifyCredentialMount(folder),refused)
    }
    s.records[i]=record
  }
  s.uid=0
  await assert.rejects(verifyCredentialMount(folder),refused)
  assert.equal(s.calls.length,0)
})
