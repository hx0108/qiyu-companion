import {test} from 'node:test'
import assert from 'node:assert/strict'
import {testCertificate} from '../checks/member-cert.mjs'
import {checkOpeningMounts,checkOpeningLayout,checkOpeningTLS,readOpeningFiles} from './member-opening-files.mjs'

const app='/opt/qiyu-sa-member',trust='/etc/qiyu-sa-member'
const inputs='/etc/qiyu-sa-opening',secrets='/etc/qiyu-sa-member-private'
const paths=[app,trust,inputs,secrets],failed={message:'MEMBER_OPENING_FILES'}
const manifest=paths.map((path,i)=>(100+i)+' 4 0:11 /bind/'+i+' '+path+' ro,nosuid - ext4 dev rw')

test('each opening input is an independent read-only directory mount with no hidden child mount',()=>{
  const valid=manifest.join('\n')
  checkOpeningMounts(valid)
  for(const line of manifest){
    for(const substitute of ['',line+'\n'+line,line.replace(' ro,',' rw,'),line.replace(' ro,',' ro,rw,'),
      line.replace(' ro,','/hidden ro,')+'\n'+line]){
      assert.throws(()=>checkOpeningMounts(valid.replace(line,substitute)),failed)
    }
  }
  for(const root of ['/bind/0','/bind/0/child','/bind']){
    assert.throws(()=>checkOpeningMounts(valid.replace('/bind/1 ',root+' ')),failed)
  }
})

test('only the fixed root-owned layout allows access to the first opening inputs',async()=>{
  const names={
    [app]:['release'],[app+'/release']:['member-start.mjs'],
    [trust]:['legal.pub','legal.sig','release.pub','release.sig','manifest.json','binding.json','chain.pem'],
    [inputs]:['application.json','report.json','cohort.json'],[secrets]:['member.json','tls.key']
  }
  const entry=path=>{
    const restricted=[inputs,secrets].some(dir=>path===dir||path.startsWith(dir+'/'))
    const dir=Object.hasOwn(names,path)
    return {uid:0,gid:0,nlink:dir?2:1,size:64,isDirectory:()=>dir,isFile:()=>!dir,
      mode:dir?(restricted?0o700:0o755):(restricted?0o400:0o444)}
  }
  const inspect=(target,patch,alias,extra)=>checkOpeningLayout({
    realpath:async path=>path===alias?'/different':path,
    readdir:async path=>[...names[path],...(path===extra?['extra']:[])],
    lstat:async path=>({...entry(path),...(path===target?patch:{})})
  })
  await inspect()
  for(const dir of paths){
    for(const patch of [{uid:25432},{gid:25432},{mode:0o777},{isDirectory:()=>false}]){
      await assert.rejects(inspect(dir,patch),failed)
    }
    await assert.rejects(inspect(null,null,dir),failed)
    if(dir!==app)await assert.rejects(inspect(null,null,null,dir),failed)
  }
  for(const file of [app+'/release/member-start.mjs',trust+'/legal.pub',inputs+'/cohort.json',secrets+'/tls.key']){
    await assert.rejects(inspect(null,null,file),failed)
    for(const patch of [{uid:2},{gid:2},{nlink:2},{size:0},{size:4194305},{mode:0o666},{isFile:()=>false}]){
      await assert.rejects(inspect(file,patch),failed)
    }
  }
  for(const dir of [inputs,secrets]){
    await assert.rejects(inspect(dir,{mode:0o755}),failed)
    await assert.rejects(inspect(dir+'/'+names[dir][0],{mode:0o644}),failed)
  }
  await assert.rejects(inspect(secrets+'/member.json',{size:8193}),failed)
  await assert.rejects(inspect(trust+'/release.sig',{size:63}),failed)
})

test('a matching leaf covers the whole release period and only its own private key is accepted',async()=>{
  const {cert,key}=await testCertificate(),other=await testCertificate()
  try{
    checkOpeningTLS(cert,key,Date.now()+60000)
    assert.throws(()=>checkOpeningTLS(cert,key,Date.now()+2*86400000),failed)
    assert.throws(()=>checkOpeningTLS(cert,other.key,Date.now()+60000),failed)
    assert.throws(()=>checkOpeningTLS(Buffer.from('synthetic-invalid-pem'),key,Date.now()+60000),failed)
    assert.throws(()=>checkOpeningTLS(Buffer.concat([cert,Buffer.from('\n'),key]),key,Date.now()+60000),failed)
  }finally{key.fill(0);other.key.fill(0)}
})

test('callers cannot select paths or inject alternate approvals',async()=>{
  await assert.rejects(readOpeningFiles({path:'untrusted.fixture'}),failed)
})
