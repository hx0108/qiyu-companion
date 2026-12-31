import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {memberTarget,planMemberVolume,assertMemberVolume,assertMemberRoute,assertMemberDatabase,
  memberReader,withLocalMemberVolume,withMemberVolume} from '../checks/member-storage.mjs'

const target=memberTarget(randomUUID()),image='sha256:'+randomBytes(32).toString('hex')
const site={kind:'SA_MEMBER_V1',format:'014',volume:target.volume,id:randomUUID(),image,seed:randomBytes(32).toString('hex')}
const labels={'qiyu.environment':'sa-synthetic','qiyu.purpose':target.purpose,'qiyu.site':site.id,
  'qiyu.image':image,'qiyu.format':'014'}
const info={Name:target.volume,Scope:'local',Driver:'local',Labels:labels,Options:null}
const nonce=randomUUID()
const route={name:'/'+target.container,image,auto:true,running:true,labels:{...labels,'qiyu.nonce':nonce},
  mounts:[{Type:'volume',Name:target.volume,RW:true,Destination:'/var/lib/postgresql/data'}],
  ports:{'5432/tcp':[{HostIp:'127.0.0.1',HostPort:'54023'}]}}

test('014 member installation is explicit and may never replace a missing half of the pair',async()=>{
  assert.equal(planMemberVolume(false,false,true),'CREATE')
  assert.equal(planMemberVolume(true,true,false),'ATTACH')
  for(const a of [false,true])for(const b of [false,true])for(const install of [false,true]){
    if(a!==b||a===install)assert.throws(()=>planMemberVolume(a,b,install),/MEMBER_PAIR/)
  }
  for(const args of [[true,undefined,false],[null,false,true],[false,false,'true']])
    assert.throws(()=>planMemberVolume(...args),/MEMBER_PAIR/)
  await assert.rejects(withMemberVolume(null),/MEMBER_OPTIONS/)
  await assert.rejects(withLocalMemberVolume(()=>{},{install:false,volume:'domestic'}),/MEMBER_OPTIONS/)
})

test('only a dedicated site, generation, pinned image and local non-bind member volume can match',()=>{
  assert.notEqual(target.volume,memberTarget().volume)
  assert.notEqual(target.container,memberTarget().container)
  assert.notEqual(target.purpose,memberTarget().purpose)
  for(const id of ['',false,'production','../v1',null,0,'qa_1'])assert.throws(()=>memberTarget(id),/MEMBER_TARGET/)
  assert.equal(assertMemberVolume(target,site,info),true)
  for(const change of [{format:'013'},{kind:'SA_MAIL_V1'},{seed:null},{extra:1},{id:randomUUID()},
    {volume:'qiyu_sa_return_local_v1'},{image:'postgres:16'},{image:'sha256:'+'b'.repeat(64)}])
    assert.throws(()=>assertMemberVolume(target,{...site,...change},info),/MEMBER_BINDING/)
  for(const change of [{Name:memberTarget().volume},{Scope:'global'},{Driver:'remote'},{Options:{type:'bind'}},
    {Labels:{}},{Labels:{...labels,'qiyu.environment':'production'}},{Labels:{...labels,'qiyu.site':randomUUID()}},
    {Labels:{...labels,'qiyu.purpose':'return-qa'}},{Labels:{...labels,'qiyu.format':'013'}}])
    assert.throws(()=>assertMemberVolume(target,site,{...info,...change}),/MEMBER_BINDING/)
})

test('a cold boot accepts one matching local container, nonce, image, mount and loopback port',()=>{
  const check=update=>assertMemberRoute(target,site,nonce,{...route,...update})
  assert.equal(check({}),54023)
  const mount=route.mounts[0]
  for(const bad of [{name:'/other'},{auto:false},{running:false},{image:'postgres:16'},{labels:null},
    {labels:{...route.labels,'qiyu.nonce':randomUUID()}},{labels:{...route.labels,'qiyu.site':randomUUID()}},
    {mounts:[]},{mounts:[mount,mount]},{mounts:[{...mount,Type:'bind'}]},{mounts:[{...mount,Name:'other'}]},
    {mounts:[{...mount,RW:false}]},{mounts:[{...mount,Destination:'/tmp'}]},{ports:null},
    {ports:{...route.ports,'443/tcp':null}},{ports:{'5432/tcp':[{HostIp:'0.0.0.0',HostPort:'54023'}]}}])
    assert.throws(()=>check(bad),/MEMBER_ROUTE/)
  for(const HostPort of ['22','5432.0','05432','65536','','0'])assert.throws(()=>
    check({ports:{'5432/tcp':[{HostIp:'127.0.0.1',HostPort}]}}),/MEMBER_ROUTE/)
})

test('a restored database can never be mistaken for an empty installation or another market',()=>{
  const ready={db:'qiyu_sa_lab',role:'postgres',major:16,empty:true,installed:false}
  assert.ok(assertMemberDatabase('CREATE',ready))
  assert.ok(assertMemberDatabase('ATTACH',{...ready,empty:false,installed:true}))
  for(const [mode,change] of [['ATTACH',{}],['REPAIR',{}],['CREATE',{installed:true}],['CREATE',{empty:false}],
    ['CREATE',{db:'domestic'}],['CREATE',{role:'sa_app'}],['CREATE',{major:15}],['ATTACH',{empty:false,installed:false}]])
    assert.throws(()=>assertMemberDatabase(mode,{...ready,...change}),/MEMBER_DATABASE/)
})

test('QA observer has only one SELECT inside an always-rolled-back read-only transaction',async()=>{
  const seen=[]
  const admin=memberReader({connect:async()=>({query:async item=>{
    seen.push(item)
    if(item?.text==='select null')throw Error('hidden PostgreSQL diagnostic')
    return {rows:[{n:1}]}
  },release:()=>seen.push('released')})})
  assert.deepEqual(Object.keys(admin),['query'])
  const sql='select pg_postmaster_start_time(),count(*) from sa_luna.charges where inputs=$1'
  assert.equal((await admin.query(sql,[1])).rows[0].n,1)
  assert.deepEqual(seen,['begin read only',{text:sql,values:[1],queryMode:'extended'},'rollback','released'])
  for(const bad of ['delete from sa.members','with x as (delete from sa.accounts) select 1',
    'select 1; commit; delete from sa.members','select 1 for update','select pg_read_file($1)','select 1 into users'])
    await assert.rejects(admin.query(bad),/MEMBER_READ_ONLY/)
  assert.equal(seen.length,4)
  await assert.rejects(admin.query('select null'),/^Error: MEMBER_READ_FAILED$/)
  assert.deepEqual(seen.slice(-2),['rollback','released'])
})
