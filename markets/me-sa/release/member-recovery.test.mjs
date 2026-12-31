// No PG or live credentials. Exercise the operator boundary with ephemeral keys.
import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID,randomBytes,generateKeyPairSync} from 'node:crypto'
import {sealMemberCopy,sealMemberLedger,memberReplayPlan} from './member-recovery.mjs'

const digest='1'.repeat(64),archiveKey=randomBytes(32),ledgerKey=randomBytes(32)
const a=generateKeyPairSync('ed25519'),b=generateKeyPairSync('ed25519')
const realm=randomUUID(),owner=randomUUID(),thread=randomUUID(),id=randomUUID(),pref=randomUUID()
const cost={attempts:2,charged:1,observed:'2000',held:'12627875'}
const now=Date.now()
const source=()=>({realm,release:digest,cluster:'2'.repeat(64),at:now,cursor:'0',cost,
  owners:[owner],turns:[{owner,id,thread,created:now-30,expires:now+60000,body:'invented text',reply:'invented reply',mode:'MANUAL'}],
  assets:[{owner,id:pref,source:id,version:1,dimension:'language',value:'invented choice'}],requests:[]})
function prepare(change=()=>{}){
  const x=source(),y=source()
  y.at+=1
  change(y)
  const copy=sealMemberCopy(x,archiveKey,a.privateKey)
  const {ledger,head}=sealMemberLedger(y,copy,ledgerKey,b.privateKey)
  return {copy,ledger,head,realm,release:digest,archiveKey,ledgerKey,archivePublic:a.publicKey,ledgerPublic:b.publicKey}
}

test('encrypted snapshots retain only version-matching content with no authority',()=>{
  const params=prepare()
  for(const bytes of [params.copy,params.ledger]){
    assert.equal(bytes.includes('invented'),false)
    assert.equal(bytes.includes(owner),false)
  }
  const plan=memberReplayPlan(params,now+2)
  assert.deepEqual(plan.owners,[owner])
  assert.equal(plan.releaseAllowed,false)
  assert.equal(plan.turns.length,1)
  assert.equal(plan.assets.length,1)
  assert.deepEqual(plan.cost,cost)
  const stale=prepare(y=>{y.assets[0].version++})
  assert.equal(memberReplayPlan(stale,now+2).assets.length,0)
  const changed=prepare(y=>{y.turns[0].body='corrected'})
  assert.equal(memberReplayPlan(changed,now+2).turns.length,0)
  assert.equal(memberReplayPlan(changed,now+2).assets.length,0)
})

test('account, preference, message and thread deny rules override snapshots and source hashes',()=>{
  for(const [scope,target] of Object.entries({account:owner,message:id,thread,preference:pref})){
    const args=prepare(y=>{
      y.cursor='5'
      y.requests.push({request:randomUUID(),owner,scope,target})
    })
    const plan=memberReplayPlan(args,now+2)
    assert.equal(plan.turns.length,Number(scope==='preference'))
    assert.equal(plan.assets.length,0)
    assert.equal(plan.owners.length,Number(scope!=='account'))
  }
  const expired=prepare(y=>{y.at=now+59999})
  assert.equal(memberReplayPlan(expired,now+59999).turns.length,1)
  const plan=memberReplayPlan(expired,now+60000)
  assert.equal(plan.turns.length+plan.assets.length,0)
})

test('reject corrupt envelopes, trust substitution, stale deletion heads, foreign realm or release and expiry',()=>{
  const p=prepare(),q=prepare()
  for(const field of ['copy','ledger']){
    const bytes=Buffer.from(p[field])
    bytes[40]^=1
    assert.throws(()=>memberReplayPlan({...p,[field]:bytes},now+2))
  }
  for(const extra of [{copy:q.copy},{realm:randomUUID()},{head:q.head},{head:null},{release:'3'.repeat(64)},
    {archivePublic:b.publicKey},{ledgerPublic:a.publicKey},{archiveKey:randomBytes(32)},{ledgerKey:archiveKey}]){
    assert.throws(()=>memberReplayPlan({...p,...extra},now+2))
  }
  assert.throws(()=>memberReplayPlan(p,now))
  assert.throws(()=>memberReplayPlan(p,now+60001))
  const thirty=prepare(y=>{y.at=now+30*86400000;y.turns=[];y.assets=[]})
  assert.throws(()=>memberReplayPlan(thirty,now+30*86400000),/MEMBER_EXPIRED/)
  assert.throws(()=>memberReplayPlan(prepare(y=>{y.cost={...cost,observed:'1999'}}),now+2))
})

test('unknown source fields, owner collisions, broken links and procedure reversals fail closed',()=>{
  for(const bad of [{email:'unexpected'},{owners:[owner,owner]},{cursor:'-1'},
    {turns:[]},{assets:[{...source().assets[0],owner:randomUUID()}]}])
    assert.throws(()=>sealMemberCopy({...source(),...bad},archiveKey,a.privateKey))
  assert.throws(()=>memberReplayPlan(prepare(y=>{y.cluster='0'.repeat(64)}),now+2))
  assert.throws(()=>memberReplayPlan(prepare(y=>{y.at=now-200}),now+2))
})
