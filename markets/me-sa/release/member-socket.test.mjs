import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomUUID,sign} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {authenticateMember} from './member-authorization.mjs'
import {validateMemberIngress,memberSocketAddresses} from './member-socket.mjs'
import {memberSocketUnits} from './member-socket-units.mjs'
import {sha} from './manifest.mjs'

const ingress=(...addresses)=>({mode:'SYSTEMD_TLS_V1',addresses})
const loopback=()=>ingress('127.0.0.1','::1')
const fd='qiyu-sa-member-tls'
const env=n=>({LISTEN_PID:'1301',LISTEN_FDS:String(n),LISTEN_FDNAMES:Array(n).fill(fd).join(':')})
const signed=(patch={})=>{
  const now=Date.now()
  const binding={market:'SA',environment:'PRODUCTION',domain:'me.qualisense.top',issuer:'https://me.qualisense.top',
    project:'sa-prod-test',keyDomain:'sa-prod-key',bucket:'BUNDLED',realm:randomUUID(),listenPort:17446,dbPort:5432,
    certificate:sha('cert'),credentials:sha('keys'),...patch}
  const installed={sourceRevision:sha('source'),buildDigest:sha('build')}
  const data=Buffer.from(JSON.stringify({...installed,market:'SA',environment:'PRODUCTION',releaseId:'sa-prod-001',
    schemaVersion:14,providerSet:['resend','gpt-6-luna'],policyVersion:'SA-18-v1',contentPack:sha('content'),
    evalReport:sha('report'),bindingDigest:sha(JSON.stringify(binding)),decisionDigest:sha('decision'),
    cohortDigest:sha('cohort'),limitNano:12627875,issuedAt:now-1,expiresAt:now+60000}))
  const approval=()=>{
    const pair=generateKeyPairSync('ed25519')
    return {key:pair.publicKey.export({format:'pem',type:'spki'}),signature:sign(null,data,pair.privateKey)}
  }
  return {data,binding,installed,now,legal:approval(),release:approval()}
}

test('an unchanged signed member binding is loopback only, and any unexpected activation metadata refuses startup',()=>{
  const plain=authenticateMember(signed())
  assert.equal(Object.hasOwn(plain,'ingress'),false)
  assert.equal(memberSocketAddresses(plain.ingress,{LANG:'C'},1301),null)
  for(const extra of [env(1),{LISTEN_PID:'1301'},{LISTEN_FDS:'0'},{LISTEN_FDNAMES:''},{listen_fds:'1'},{LISTEN_TEST:'1'}])
    assert.throws(()=>memberSocketAddresses(undefined,extra,1301))
})

test('the two signatures cover immutable addresses and require exactly 18443 without changing the issuer',()=>{
  const a=signed({listenPort:18443,ingress:loopback()}),b=authenticateMember(a)
  assert.deepEqual(b.ingress,loopback())
  assert.ok(Object.isFrozen(b.ingress)&&Object.isFrozen(b.ingress.addresses))
  a.binding.ingress.addresses[0]='192.0.2.8'
  assert.deepEqual(b.ingress,loopback())
  assert.throws(()=>authenticateMember(a))
  const c=signed({listenPort:18443,ingress:ingress('2001:db8::2')})
  assert.deepEqual(authenticateMember(c).ingress.addresses,['2001:db8::2'])
  assert.throws(()=>authenticateMember({...c,release:a.release}))
  delete c.binding.ingress
  assert.throws(()=>authenticateMember(c))
  for(const patch of [{listenPort:443,ingress:loopback()},{listenPort:18444,ingress:loopback()},
    {issuer:'https://me.qualisense.top:18443',ingress:loopback()},{ingress:{...loopback(),port:18443}},
    {ingress:null},{ingress:{mode:'OTHER',addresses:['127.0.0.1']}},{ingress:ingress('::1','127.0.0.1')},
    {ingress:ingress('0.0.0.0')}])assert.throws(()=>authenticateMember(signed({listenPort:18443,...patch})))
})

test('only canonical unicast IP literals on the signed host can become listener directives',()=>{
  for(const addresses of [[],['::1','127.0.0.1'],['192.0.2.2','::1'],['127.0.0.1','2001:db8::1'],
    ['192.0.2.1','192.0.2.2'],['2001:db8::1','2001:db8::1'],['192.0.2.1','2001:db8::2','::1']])
    assert.throws(()=>validateMemberIngress(ingress(...addresses)))
  for(const bad of [null,0,{},'','*','0.0.0.0','::','255.255.255.255','0.0.0.1','169.254.1.2','224.0.0.1',
    'fe80::1','febf::1','ff02::1','::ffff:c000:201','::ffff:192.0.2.1','::c000:201',
    '127.1','0127.0.0.1','127.0.0.1:443','[::1]','2001:DB8::1','2001:0db8::1','fe80::1%eth0','service.invalid',
    '192.0.2.1\nListenStream=0.0.0.0:443',' 127.0.0.1']){
    assert.throws(()=>validateMemberIngress(ingress(bad)))
    assert.throws(()=>memberSocketUnits(ingress(bad)))
  }
  for(const bad of [{...loopback(),port:443},{...loopback(),fd:3},{...loopback(),addresses:'::1'},null,undefined])
    assert.throws(()=>memberSocketUnits(bad))
})

test('an in-process binding cannot substitute a different address after the signed digest is checked',()=>{
  for(const target of ['ingress','addresses']){
    const evidence=signed({listenPort:18443,ingress:loopback()})
    const input=evidence.binding.ingress
    let reads=0
    const first=['127.0.0.1','::1'],other=['192.0.2.1','2001:db8::1']
    if(target==='ingress')
      Object.defineProperty(input,'addresses',{enumerable:true,get:()=>++reads===1?first:other})
    else for(const i of [0,1])
      Object.defineProperty(input.addresses,i,{enumerable:true,get:()=>++reads<=2?first[i]:other[i]})
    assert.throws(()=>authenticateMember(evidence))
  }
})

test('one named fd per signed address and the exact service PID are mandatory, with no fallback',()=>{
  for(const approved of [loopback(),ingress('127.0.0.1'),ingress('::1'),ingress('192.0.2.1'),
    ingress('2001:db8::1'),ingress('192.0.2.1','2001:db8::1')]){
    const count=approved.addresses.length,expected=env(count)
    const result=memberSocketAddresses(approved,expected,1301)
    assert.ok(Object.isFrozen(result))
    assert.deepEqual(result,approved.addresses)
    for(const broken of [{},env(3-count),{...expected,LISTEN_FDS:'0'+count},{...expected,LISTEN_PID:'01301'},
      {...expected,LISTEN_PID:'1302'},{...expected,LISTEN_FDNAMES:'other'},{...expected,LISTEN_FDNAMES:fd+':wrong'},
      {...expected,LISTEN_FDNAMES:undefined},{...expected,LISTEN_EXTRA:''},{...expected,listen_pid:'1301'}])
      assert.throws(()=>memberSocketAddresses(approved,broken,1301))
  }
})

test('administrator-only unit text binds only signed addresses, passes the three PID 1 values and cannot self-restart',async()=>{
  for(const approved of [loopback(),ingress('192.0.2.1'),ingress('2001:db8::13')]){
    const {socket,dropIn}=memberSocketUnits(approved)
    assert.deepEqual(socket.match(/^ListenStream=.*$/gm),approved.addresses.map(a=>'ListenStream='+(a.includes(':')?'['+a+']':a)+':18443'))
    for(const line of ['Accept=no','FileDescriptorName='+fd,'BindIPv6Only=ipv6-only',
      'Service=qiyu-sa-member.service','RefuseManualStart=yes','StopWhenUnneeded=yes'])
      assert.ok(socket.split('\n').includes(line),line)
    assert.doesNotMatch(socket,/\[Install\]|WantedBy=|ListenDatagram|ReusePort=yes/)
    for(const line of ['BindsTo=qiyu-sa-member-tls.socket','StartLimitIntervalSec=infinity','StartLimitBurst=1',
      'ExecStart=','ExecStart=/usr/bin/env -i LISTEN_PID=${LISTEN_PID} LISTEN_FDS=${LISTEN_FDS} LISTEN_FDNAMES=${LISTEN_FDNAMES} '+
      '/usr/bin/node /opt/qiyu-sa-member/release/member-start.mjs'])
      assert.ok(dropIn.split('\n').includes(line),line)
    assert.doesNotMatch(dropIn,/User=|Group=|Capability|EnvironmentFile|Restart=|LoadCredential|\/bin\/(?:ba)?sh/)
  }
  const launcher=await readFile(new URL('member-start.mjs',import.meta.url),'utf8')
  assert.ok(launcher.includes('memberSocketAddresses(ingress,process.env,process.pid)'))
  assert.ok(launcher.includes('startSocketMemberSite(config,addresses)'))
  assert.ok(launcher.includes('startProductionMemberSite(config)'))
  assert.ok(launcher.includes('SA_MEMBER_SOCKET_READY')&&launcher.includes('SA_MEMBER_LOOPBACK_READY'))
})
