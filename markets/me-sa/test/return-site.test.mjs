import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID,randomBytes} from 'node:crypto'
import {returnTarget,planReturn,acceptVolume,assertRoute} from '../checks/return-site.mjs'

const target=returnTarget(randomUUID())
const binding={kind:'SA_MAIL_V1',volume:target.volume,id:randomUUID(),format:'013',seed:randomBytes(32).toString('hex')}
const info={Name:target.volume,Driver:'local',Scope:'local',Options:null,
  Labels:{'qiyu.environment':'sa-synthetic','qiyu.purpose':'return-qa','qiyu.site':binding.id}}

test('a missing store or protected profile must never cause a replacement',()=>{
  assert.equal(planReturn(false,false),'CREATE')
  assert.equal(planReturn(true,true),'RESUME')
  for(const pair of [[true,false],[false,true],[true,undefined],[null,false]]){
    assert.throws(()=>planReturn(...pair),/RETURN_PAIR/)
  }
})

test('each return fixture is confined to one synthetic namespace and database generation',()=>{
  assert.notEqual(returnTarget().volume,target.volume)
  for(const id of ['..','production',null,'','path/a',42])assert.throws(()=>returnTarget(id),/RETURN_TARGET/)
  for(const bad of [{kind:'CN'},{format:'012'},{volume:returnTarget().volume},{seed:'invalid'},{extra:true},{id:randomUUID()}]){
    assert.throws(()=>acceptVolume(target,{...binding,...bad},info),/RETURN_BINDING/)
  }
  assert.equal(acceptVolume(target,binding,info),true)
  for(const bad of [{Name:'unexpected'},{Driver:'remote'},{Scope:'global'},{Options:{type:'bind'}},{Labels:{}},
    {Labels:{...info.Labels,'qiyu.environment':'live'}},{Labels:{...info.Labels,'qiyu.purpose':'return-mail'}}]){
    assert.throws(()=>acceptVolume(target,binding,{...info,...bad}),/RETURN_BINDING/)
  }
})

test('only a single loopback port on the exact owned container and volume may be used',()=>{
  const route={name:'/'+target.container,auto:true,site:binding.id,nonce:randomUUID(),mounts:[
    {Name:target.volume,Destination:'/var/lib/postgresql/data',Type:'volume',RW:true}],
    ports:{'5432/tcp':[{HostIp:'127.0.0.1',HostPort:'45678'}]}}
  const verify=value=>assertRoute(target,binding,route.nonce,value)
  assert.equal(verify(route),45678)
  for(const update of [{auto:false},{nonce:randomUUID()},{name:'other'},{mounts:[]},{site:randomUUID()},
    {mounts:[{...route.mounts[0],Type:'bind'}]},{ports:{...route.ports,'80/tcp':null}},
    {ports:{'5432/tcp':[{HostIp:'0.0.0.0',HostPort:'45678'}]}}]){
    assert.throws(()=>verify({...route,...update}),/RETURN_ROUTE/)
  }
})
