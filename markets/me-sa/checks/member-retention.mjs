// Only the disposable PG16 cluster owned by withRecoveryFixture. No connection
// inputs, real mail, provider requests or permanent users.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import {one,transaction} from '../src/data.mjs'
import {cleanup} from '../src/operations.mjs'
import {runRetention} from '../src/member-retention.mjs'
import {withRecoveryFixture} from './member-recovery-fixture.mjs'

// Compare the entire business state, including quota and cohort seals, without
// returning any email index, receipt, token or conversation to the test process.
const tables=['members','accounts','sessions','challenges','mail_attempts','invites','member_cohort',
  'turns','threads','assets','candidates','personas','consents','delete_checks','deletion_jobs','exports',
  'commands','activity_windows','receipts','erase_outbox','erase_events','usage_journal']
const hashes=[...tables.map(name=>'sa.'+name),'sa_luna.budget','sa_luna.charges'].map(name=>
  "(select jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text) from "+name+" t)")
const fingerprint=async admin=>(await one(admin,
  "select sha256(convert_to(jsonb_build_array("+hashes.join(',')+")::text,'UTF8')) as value")).value

let step='fixture'
async function verify({admin,realm,erase}){
  await erase(async({worker,id})=>{
    const run=(expireDue=false)=>runRetention(worker,realm,{expireDue})
    const once=()=>cleanup(worker,Date.now())
    const before=await fingerprint(admin)
    const unchanged=async(expected=before)=>assert.ok(expected.equals(await fingerprint(admin)))
    const accepted=await one(admin,`select r.owner from sa.receipts r join sa.members m using(owner)
      join sa.invites i using(email_key) join sa.accounts a using(owner)
      where r.id=$1 and r.stage='ACCEPTED' and r.verified is null and a.status='CLOSING'
        and not m.active and i.claimed`,[id])
    assert.ok(accepted)

    step='binding'
    await assert.rejects(runRetention(worker,randomUUID(),{expireDue:false}),{message:'RETENTION_STORE'})
    await assert.rejects(runRetention(admin,realm,{expireDue:false}),{message:'RETENTION_STORE'})
    await unchanged()
    step='locked_receipt'
    await transaction(admin,null,async c=>{
      assert.equal((await c.query('select 1 from sa.receipts where id=$1 for update',[id])).rowCount,1)
      assert.equal(await once(),false)
      assert.equal((await run()).erased,0)
    })
    await unchanged()
    console.log('PASS wrong role and realm refused, locked receipt skipped by both cleanup paths')

    step='identity'
    // Only the fixture administrator creates these invalid states. All cohort
    // triggers remain enabled, including those deferred until worker COMMIT.
    const active=async value=>assert.equal((await admin.query(
      'update sa.members set active=$2 where owner=$1',[accepted.owner,value])).rowCount,1)
    await active(true)
    const live=await fingerprint(admin)
    await assert.rejects(once(),{message:'RETENTION_IDENTITY'})
    await unchanged(live)
    await active(false)
    const pointReceipt=async owner=>assert.equal((await admin.query(
      'update sa.receipts set owner=$2 where id=$1',[id,owner])).rowCount,1)
    await pointReceipt(randomUUID())
    const orphan=await fingerprint(admin)
    await assert.rejects(once(),{message:'RETENTION_IDENTITY'})
    await unchanged(orphan)
    await pointReceipt(accepted.owner)
    step='invitations'
    await assert.rejects(worker.query('delete from sa.invites where not claimed'),{message:'COHORT_ERASURE'})
    await assert.rejects(admin.query('update sa.invites set claimed=false where claimed'),{message:'COHORT_LOCKED'})
    await unchanged()
    console.log('PASS active member and orphan receipt refused, unclaimed invitations protected, claims irreversible')

    step='commit'
    // An isolated sequence witnesses that execution reached the deferred trigger
    // even though all changes to the business tables have to roll back.
    await admin.query(`create sequence sa.qa_commit_attempt;
      create function sa.qa_reject_commit() returns trigger language plpgsql security definer
      set search_path=pg_catalog as $$ begin
        perform nextval('sa.qa_commit_attempt'::regclass);
        raise exception 'QA_COMMIT_REFUSED';
      end $$;
      revoke all on function sa.qa_reject_commit() from public;
      create constraint trigger qa_reject_commit after update on sa.receipts
        deferrable initially deferred for each row when (new.stage='LOCAL_ERASED')
        execute function sa.qa_reject_commit()`)
    try{
      await assert.rejects(once(),{message:'QA_COMMIT_REFUSED'})
      assert.equal((await one(admin,'select is_called from sa.qa_commit_attempt')).is_called,true)
      await unchanged()
    }finally{
      await admin.query(`drop trigger qa_reject_commit on sa.receipts;
        drop function sa.qa_reject_commit(); drop sequence sa.qa_commit_attempt`)
    }
    console.log('PASS deferred COMMIT rejection rolled back identity, account, cohort, mail and usage changes')

    step='email_lock'
    await transaction(admin,null,async c=>{
      // Same advisory key as identity.challenge, held until the worker times out.
      const {pid}=await one(c,`select pg_backend_pid() as pid,pg_advisory_xact_lock(hashtext(email_key))
        from sa.members where owner=$1`,[accepted.owner])
      const pending=Promise.allSettled([run()])
      let observed=false
      const deadline=performance.now()+1500
      while(!observed&&performance.now()<deadline){
        const row=await one(admin,`select exists(select from pg_locks l where not l.granted
          and l.locktype='advisory' and $1=any(pg_blocking_pids(l.pid))
          and l.pid in (select pid from pg_stat_activity where usename='sa_worker')) as waiting`,[pid])
        observed=row.waiting
        if(!observed)await wait(10)
      }
      const [result]=await pending
      assert.ok(observed)
      assert.equal(result.status,'rejected')
      assert.equal(result.reason?.message,'RETENTION_INCOMPLETE')
    })
    await unchanged()
    console.log('PASS observed worker blocked by the email transaction, lock timeout rolled back cleanup')

    step='race'
    const results=await Promise.all([run(),run()])
    assert.deepEqual(results.map(x=>x.erased).sort(),[0,1])
    assert.equal((await run(true)).erased,0)
    assert.equal(await once(),false)
    assert.equal((await one(admin,`select not exists(select from sa.members where owner=$1)
      and not exists(select from sa.accounts where owner=$1)
      and not exists(select from sa.sessions where owner=$1)
      and not exists(select from sa.challenges c where not exists(
        select from sa.members m where m.email_key=c.email_key))
      and (select count(*)=5 and bool_and(stage='WAITING') from sa.erase_events) as ok`,[accepted.owner])).ok,true)
    step='fixture_postconditions'
  })
  // The fixture also inspects the retained member through the real HTTP API.
  console.log('PASS two workers erased exactly once, repeat idle, 5 obligations waiting, second member and charges retained')
}

try{
  await withRecoveryFixture(verify)
}catch(error){
  const code=/^[A-Z0-9]{5}$/.test(error?.code)?error.code:'FAILED'
  console.error('MEMBER_RETENTION_DRILL_REFUSED',step,code)
  process.exitCode=2
}
