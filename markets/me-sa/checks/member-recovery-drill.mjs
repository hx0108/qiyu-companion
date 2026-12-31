// Two disposable clusters only. Exercise the production-shape site BEFORE capturing a backup.
// Source is gone before replay. Never log SQL, IDs, content, ciphertext, keys or user credentials.
import {generateKeyPairSync,randomBytes,randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,rmdir,unlink,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {withQuarantine} from './quarantine-pg.mjs'
import {withRecoveryFixture} from './member-recovery-fixture.mjs'
import {readMemberSnapshot,sealMemberCopy,sealMemberLedger,restoreMemberQuarantine} from '../release/member-recovery.mjs'

let step='start'
const elapsed=t=>Math.round(performance.now()-t)
const archiveKey=randomBytes(32),ledgerKey=randomBytes(32)
const archive=generateKeyPairSync('ed25519'),witness=generateKeyPairSync('ed25519')
const input={archiveKey,ledgerKey,archivePublic:archive.publicKey,ledgerPublic:witness.publicKey}

// Separate handles to avoid treating a head bundled with the archive as authoritative.
// Local scratch only. No key material, email, SQL, or plaintext is ever written here.
async function withVaults(work){
  const dirs=[],paths=[]
  async function put(name,bytes){
    const dir=await mkdtemp(join(tmpdir(),'qiyu-sa-copy-'))
    dirs.push(dir)
    const path=join(dir,name)
    await writeFile(path,bytes,{flag:'wx',mode:0o600,flush:true})
    paths.push(path)
    return ()=>readFile(path)
  }
  try{return await work(put)}
  finally{
    for(const path of paths)await unlink(path)
    for(const dir of dirs)await rmdir(dir)
  }
}

async function archiveBeforeClose({admin,realm,releaseDigest,erase},put){
  step='source'
  await assert.rejects(readMemberSnapshot(admin,{realm:randomUUID(),releaseDigest}),/MEMBER_SOURCE_BINDING/)
  const read=()=>readMemberSnapshot(admin,{realm,releaseDigest})
  let t=performance.now()
  const original=await read()
  assert.equal(original.owners.length,2)
  assert.equal(original.turns.length,2)
  assert.equal(original.requests.length,0)
  assert.equal(original.cost.charged,2)
  assert.equal(original.cost.held,'0')
  const copy=sealMemberCopy(original,archiveKey,archive.privateKey)
  const getCopy=await put('archive.bin',copy)
  const old=sealMemberLedger(original,copy,ledgerKey,witness.privateKey)
  for(const item of original.turns)for(const blob of [copy,old.ledger]){
    assert.ok(!blob.includes(item.body)&&!blob.includes(item.owner))
  }
  console.log('PASS production-shaped source, 2 members, 2 chats, 2 settled attempts, encrypted_bytes',copy.length,'capture_ms',elapsed(t))
  step='close'
  await erase()
  step='ledger'
  t=performance.now()
  const current=await read()
  assert.equal(current.requests.length,1)
  assert.equal(current.requests[0].scope,'account')
  assert.equal(current.owners.length,1)
  assert.equal(current.turns.length,1)
  assert.equal(current.owners[0],current.turns[0].owner)
  assert.notEqual(current.owners[0],current.requests[0].owner)
  assert.equal(current.cursor,'5')
  assert.deepEqual(current.cost,original.cost)
  const {ledger,head}=sealMemberLedger(current,copy,ledgerKey,witness.privateKey)
  const getLedger=await put('deletions.bin',ledger)
  const getHead=await put('head',head)
  console.log('PASS API closure and cleanup, five deletion obligations, 1 retained chat, independent ledger_bytes',ledger.length,'capture_ms',elapsed(t))
  copy.fill(0)
  ledger.fill(0)
  return {realm,release:releaseDigest,getCopy,getLedger,getHead,old:old.ledger,cost:current.cost}
}

const inspection=`select (select count(*)=1 and bool_and(paused and not consent) from recovery.owners)
  and (select count(*)=1 and bool_and(blocked and body='I like looking at the stars.' and expires>0) from recovery.turns)
  and not exists(select from recovery.assets)
  and (select count(*)=1 and bool_and(not release_allowed and attempts=2 and charged=2 and held_nano=0
      and observed_nano>0 and cursor_id=5) from recovery.hold)
  and to_regnamespace('sa') is null and to_regnamespace('sa_luna') is null
  and (select count(*)=4 from pg_tables where schemaname='recovery')
  and not exists(select from pg_roles where rolname<>'postgres' and (oid>=16384 or rolname !~ '^pg_')
      and (rolcanlogin or has_database_privilege(oid,current_database(),'CONNECT')
       or has_schema_privilege(oid,'recovery','USAGE')))`
async function exercise({sql,restart},put){
  const {realm,release,getCopy,getLedger,getHead,old,cost}=await withRecoveryFixture(f=>archiveBeforeClose(f,put))
  step='no-source'
  console.log('PASS original member server closed and source PG disposed before replay')
  const args={...input,realm,release,copy:await getCopy(),ledger:await getLedger(),head:(await getHead()).toString('ascii')}
  console.log('PASS read back two encrypted files and separately pinned head after source disposal')
  let attempts=0
  const write=script=>{attempts++;return sql(script)}
  const bad=Buffer.from(args.copy)
  bad[100]^=1
  await assert.rejects(restoreMemberQuarantine(write,{...args,copy:bad}),/MEMBER_COPY_SIGNATURE/)
  await assert.rejects(restoreMemberQuarantine(write,{...args,ledger:old}),/MEMBER_LEDGER_STALE/)
  await assert.rejects(restoreMemberQuarantine(write,{...args,realm:randomUUID()}),/MEMBER_BINDING/)
  assert.equal(attempts,0)
  step='rollback'
  const failed=script=>sql(script.replace('\ncommit;',()=>"\ndo $ begin raise exception 'FORCED_ROLLBACK'; end $;"))
  await assert.rejects(restoreMemberQuarantine(failed,args),/FORCED_ROLLBACK/)
  assert.equal(sql("select to_regnamespace('recovery') is null"),'t')
  console.log('PASS altered data, wrong realm, old ledger and transaction interruption refused, target still empty')
  step='restore'
  const t=performance.now()
  const result=await restoreMemberQuarantine(write,args)
  assert.deepEqual(result,{owners:1,turns:1,assets:0,charges:2,releaseAllowed:false})
  console.log('PASS one blocked chat preserved, erased owner and chat excluded, hold enforced, restore_ms',elapsed(t))
  step='verify'
  assert.equal(sql(inspection),'t')
  assert.equal(sql('select observed_nano from recovery.hold'),cost.observed)
  await assert.rejects(restoreMemberQuarantine(write,args),/RESTORE_TARGET/)
  step='restart'
  restart()
  assert.equal(sql(inspection),'t')
  console.log('PASS occupied target refused, restart preserved hold, no sessions, email, invites, release or provider work; cost totals intact')
}

try{
  await withVaults(put=>withQuarantine(target=>exercise(target,put)))
  console.log('PASS isolated target and three temporary stores retired, no production data or provider calls')
}catch(e){
  const reason=/^(?:MEMBER_[A-Z_]+|FORCED_ROLLBACK|RESTORE_[A-Z_]+|CHECKPOINT_ORDER|QUARANTINE_[a-zA-Z0-9_]+)$/.test(e.message)?e.message:
    /^[A-Z0-9_]+$/.test(e.code)?e.code:'CHECK'
  console.error('RECOVERY_REFUSED',step,reason,String(e.stack).match(/member-recovery-drill\.mjs:(\d+)/)?.[1]??'')
  process.exitCode=2
}finally{
  archiveKey.fill(0)
  ledgerKey.fill(0)
}
