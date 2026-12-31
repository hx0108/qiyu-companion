// T07-B: take a real PG16 dump before erasure, restore it on a second offline server and replay.
// All messages are invented. Never emit dump bytes, identifiers, mail contents, credentials or SQL arguments.
import {randomUUID,randomBytes,generateKeyPairSync} from 'node:crypto'
import assert from 'node:assert/strict'
import {withPG} from './isolated-pg.mjs'
import {withQuarantine} from './quarantine-pg.mjs'
import {one,verifyStores} from '../src/data.mjs'
import {createIdentity} from '../src/identity.mjs'
import {createService} from '../src/service.mjs'
import {decision} from '../src/consent.mjs'
import {syntheticAgeSource} from '../src/age.mjs'
import {cleanup,expire} from '../src/operations.mjs'
import {sealBackup,readInventory,checkpoint,openBackup,watermark} from '../src/backup.mjs'

const day=86400000
const summary=`select json_build_object(
  'members',(select count(*) from sa.members),'accounts',(select count(*) from sa.accounts),
  'threads',(select count(*) from sa.threads),'messages',(select count(*) from sa.turns where body is not null),
  'assets',(select count(*) from sa.assets),'candidates',(select count(*) from sa.candidates),
  'sessions',(select count(*) from sa.sessions),'exports',(select count(*) from sa.exports),
  'challenges',(select count(*) from sa.challenges),'open',(select service or invitations from sa.switches),
  'reachable',(select count(*) from pg_roles where rolname in ('sa_identity','sa_app','sa_worker','sa_ops') and
    (rolcanlogin or has_database_privilege(oid,current_database(),'CONNECT') or has_schema_privilege(oid,'sa','USAGE'))))`
async function drill(stores,admin,dump){
  const realm=await verifyStores(stores)
  await stores.ops.query('update sa.switches set invitations=true,service=true')
  let clock=Date.now()
  const start=clock,now=()=>clock
  const mailbox=new Map()
  const auth=createIdentity({stores,now,secret:randomBytes(32),deliver:(to,code)=>mailbox.set(to,code)})
  const engine=createService({stores,auth,now,ageSource:syntheticAgeSource(),
    generate:async()=>({text:'I am listening.',inputTokens:15})})
  async function member(n){
    const email='restore'+n+'@example.invalid'
    await auth.invite(email)
    const main=await auth.challenge(email)
    let {token}=await auth.login({email,id:main.id,code:mailbox.get(email)})
    const act=(action,b)=>engine.write(token,action,b,randomUUID())
    await act('age',{assertion:'fixture-adult'})
    for(const purpose of ['SERVICE','MEMORY'])await act('consent',decision(purpose,true,0))
    await act('character',{template:'leen'})
    const room=()=>act('thread',{mode:'MANUAL'})
    const thread=await room()
    const send=async(text,chat=thread,id=randomUUID())=>{
      const result=await engine.send(token,{id,thread:chat.id,text})
      assert.equal(result.state,'COMMITTED')
      return result.id
    }
    const pref=async()=>{
      const source=await send('I prefer short replies.')
      const row=await act('candidate',{source,dimension:'REPLY_LENGTH',value:'SHORT'})
      return {...await act('confirm',{id:row.id,version:row.version}),source}
    }
    const reauth=await auth.challenge(email,token)
    const proof=await auth.reauthenticate({email,id:reauth.id,code:mailbox.get(email)},token)
    token=proof.token
    const {owner}=await auth.session(token)
    return {act,send,pref,room,thread,owner,token,proof:proof.reauth}
  }
  const expires=await member(1)
  const keep=await expires.pref()
  clock+=120000
  const a=await member(2),closed=await member(3)
  for(const person of [a,closed])await person.act('style',{expected:(await engine.state(person.token)).epoch,
    reply:'FOLLOW',locale:'ar-SA',distance:'NATURAL',address:'NEUTRAL',few:false,
    names:{nicknamePermission:true,nickname:'نور',characterLabel:'Dawn'}})
  const retained=await a.pref()
  const message=await a.send('Synthetic removal target.')
  const obsolete=await a.room()
  await a.send('Synthetic thread target.',obsolete)
  const same=await expires.send('هذه رسالة تجريبية.',expires.thread,message)
  assert.equal(same,message)
  const outdated=await engine.previewClose(closed.token,closed.proof,'en')
  await closed.pref()
  await closed.send('Synthetic account target.')
  await assert.rejects(engine.close(closed.token,{...outdated,confirmed:true}),/IMPACT/)
  const close=await engine.previewClose(closed.token,closed.proof,'en')
  await engine.heartbeat(a.token,{page:randomUUID(),tick:1,continuous:false})
  assert.equal((await one(admin,'select count(*)::int n from sa.activity_windows')).n,1)
  for(const person of [a,closed,expires])person.grant=await engine.createExport(person.token,person.proof)
  const unchanged=await one(admin,'select count(*)::int n from sa.usage_journal')
  const {privateKey,publicKey}=generateKeyPairSync('ed25519')
  const before=await readInventory(admin,now())
  assert.equal(before.requests.length,0)
  // Force nonempty control data in the source so an empty restore cannot pass by accident.
  assert.equal((await one(admin,'select count(*)::int n from sa.restart_leases')).n,2)
  await admin.query(`insert into sa.restart_cases(reason,digest,state,created_at,expires_at)
    values('INCIDENT',repeat('a',64),'REJECTED',now(),now()+interval '10 minutes')`)
  assert.equal((await one(admin,'select count(*)::int n from sa.restart_cases')).n,1)
  assert.equal((await one(admin,'select count(*)::int n from sa.login_site')).n,1)
  assert.equal((await one(stores.identity,"select sa.reserve_rights('STATUS') ok")).ok,true)
  const began=performance.now()
  const bytes=dump()
  const dumpMs=performance.now()-began
  try{
    const archive=sealBackup({realm,bytes,now:now(),privateKey})
    const former=checkpoint({inventory:before,archive,now:now(),privateKey})
    await a.act('stopNickname',{expected:(await engine.state(a.token)).epoch})
    const view=await engine.impact(a.token,retained.id)
    await a.act('delete',{id:retained.id,epoch:view.epoch})
    await a.act('erase',await engine.previewErase(a.token,'message',message))
    await a.act('erase',await engine.previewErase(a.token,'thread',obsolete.id))
    const outcome=await engine.close(closed.token,{...close,confirmed:true})
    assert.equal(outcome.status,202)
    assert.equal(await cleanup(stores.worker,clock),true)
    assert.equal(await auth.session(closed.token),null)
    assert.ok(await auth.session(expires.token))
    await assert.rejects(engine.download(a.token,a.grant),/NOT_FOUND/)
    const after=await readInventory(admin,now())
    assert.deepEqual(after.requests.map(r=>r.scope).sort(),['account','message','preference','thread'])
    const old={archive,bytes,realm,publicKey,sheet:former,now:now(),expected:watermark(after)}
    assert.throws(()=>openBackup(old),/STALE_LEDGER/)
    const incomplete=await admin.connect()
    try{
      await incomplete.query('begin')
      await incomplete.query("update sa.erase_outbox set subject=gen_random_uuid() where destination='BACKUP'")
      await assert.rejects(readInventory(incomplete,now()),/LEDGER_GAP/)
    }finally{await incomplete.query('rollback');incomplete.release()}
    console.log('PASS 4 committed scopes, expired export, missing destination and stale ledger refused')
    clock=start+30*day
    await expire(stores.worker,now())
    const inventory=await readInventory(admin,now())
    assert.equal(inventory.turns.length,2)
    assert.equal(inventory.assets.length,1)
    assert.equal(inventory.assets[0].id,keep.id)
    const sheet=checkpoint({inventory,privateKey,archive,now:now()})
    const args={archive,bytes,realm,publicKey,sheet,now:now(),expected:watermark(await readInventory(admin,now()))}
    await withQuarantine(async target=>{
      const {sql,restore,replay,restart}=target
      const totals=()=>JSON.parse(sql(summary))
      assert.throws(()=>restore({...args,bytes:bytes.subarray(0,bytes.length-1)}),/ARCHIVE/)
      assert.throws(()=>restore({...args,realm:randomUUID()}),/ARCHIVE/)
      assert.equal(sql("select to_regnamespace('sa') is null"),'t')
      const restoring=performance.now()
      restore(args)
      const restoreMs=performance.now()-restoring
      assert.throws(()=>restore(args),/TARGET_OCCUPIED/)
      const original=totals()
      assert.equal(original.accounts,3)
      assert.equal(sql('select count(*) from sa.activity_windows'),'0')
      assert.equal(sql('select count(*) from sa.restart_leases'),'0')
      assert.equal(sql('select count(*) from sa.restart_cases'),'0')
      assert.equal(sql('select count(*) from sa.login_site'),'0')
      assert.equal(sql('select count(*) from sa.rights_limits'),'0')
      assert.equal(sql("select count(*) from pg_roles where rolname in ('sa_safety_review','sa_release_review')"),'0')
      console.log('PASS no staff login, duty assignment or restart decision restored')
      assert.equal(sql('select count(*) from sa.accounts where last_active is not null'),'1')
      assert.equal(sql('select count(*) from sa.accounts where nickname_permission and character_label is not null'),'2')
      assert.equal(original.messages,7)
      assert.equal(original.assets,3)
      assert.equal(original.exports,3)
      assert.ok(original.sessions>0&&original.challenges>0&&original.open)
      assert.equal(original.reachable,0)
      console.log('PASS independently restored pre-deletion PG16 dump, 3 accounts, 7 messages, 3 preferences, 3 grants, no app access')
      assert.throws(()=>replay(args,{interrupt:true}),/FORCED_ROLLBACK/)
      assert.deepEqual(totals(),original)
      assert.equal(sql("select to_regnamespace('recovery') is null"),'t')
      console.log('PASS interrupted replay rolled back without creating evidence')
      const expected={members:2,accounts:2,threads:2,messages:2,assets:1,candidates:0,sessions:0,exports:0,challenges:0,open:false,reachable:0}
      const verify=()=>{
        const counts=totals()
        for(const [name,count] of Object.entries(expected)){
          if(counts[name]!==count)console.error('Unexpected aggregate',name,counts[name],count)
        }
        assert.deepEqual(counts,expected)
        assert.equal(sql('select count(*) from sa.accounts where last_active is not null or active_ms<>0'),'0')
        assert.equal(sql('select count(*) from sa.accounts where nickname_permission or nickname is not null or character_label is not null'),'0')
        const checks=sql(`select
         exists(select from sa.turns where owner='${expires.owner}' and id='${message}' and body is not null)
         and not exists(select from sa.turns where owner='${a.owner}' and id='${message}')
         and exists(select from sa.turns where owner='${a.owner}' and id='${retained.source}' and body is not null and blocked)
         and not exists(select from sa.threads where owner='${a.owner}' and id='${obsolete.id}')
         and not exists(select from sa.accounts where owner='${closed.owner}')
         and not exists(select from sa.turns where owner='${closed.owner}')
         and not exists(select from sa.personas where owner='${closed.owner}')
         and exists(select from sa.turns where id='${keep.source}' and body is null and reply is null)
         and exists(select from sa.assets where id='${keep.id}' and state='PAUSED' and value='SHORT')
         and not exists(select from sa.assets where id='${retained.id}')
         and not exists(select from sa.turns where evidence is not null or eligible is not null or not blocked)
         and (select count(*) from sa.usage_journal)=${unchanged.n}
         and exists(select from recovery.hold where cursor_id=${inventory.cursor} and not release_allowed)`)
        assert.equal(checks,'t')
      }
      const replaying=performance.now()
      replay(args)
      const replayMs=performance.now()-replaying
      verify()
      restart()
      verify()
      assert.throws(()=>replay({...old,expected:watermark(before)}),/CHECKPOINT_ORDER/)
      verify()
      console.log('PASS after a PG restart, even a previously valid signed checkpoint cannot move the recorded cursor backwards')
      replay(args)
      verify()
      console.log('PASS restart and second replay, account/role cleanup, same message ID in two owners, one expired source and one retained paused preference')
      console.log('MEASURE synthetic archive_bytes=%d dump_ms=%s restore_ms=%s replay_ms=%s',bytes.length,
        dumpMs.toFixed(2),restoreMs.toFixed(2),replayMs.toFixed(2))
    })
    const final=await readInventory(admin,now())
    assert.equal(watermark(final),args.expected)
    const result=await engine.lookup(outcome.credential)
    assert.equal(result.stage,'LOCAL_ERASED')
    const counts=await one(admin,"select count(*)::int as n from sa.erase_outbox where destination='BACKUP' and state='WAITING'")
    assert.equal(counts.n,4)
    assert.equal(openBackup(args).releaseAllowed,false)
    console.log('PASS source watermark unchanged, all 4 backup obligations remain unverified, releaseAllowed=false')
  }finally{bytes.fill(0);mailbox.clear()}
}
try{await withPG(drill,{reviewers:true})}
catch(error){
  const where=String(error.stack).split('\n').map(x=>x.match(/[a-z-]+\.mjs:\d+:\d+/)?.[0]).filter(Boolean)
  const reason=/^[A-Z0-9_]+$/.test(error.message)?error.message:/^[A-Z0-9_]+$/.test(error.code)?error.code:error.name
  console.error('RECOVERY_VERIFY_FAILED',reason,where)
  process.exitCode=1
}
