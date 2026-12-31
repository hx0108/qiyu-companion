// Disposable --retention and --resume exercises only. The signed process owns the only worker.
// No receipt writes, cleanup imports, worker passwords or simulated clock here.
import {setTimeout as wait} from 'node:timers/promises'

const check=(ok,step)=>{if(!ok)throw Error('MEMBER_LINUX_RETENTION_'+step)}

// Compare row versions without reading mail metadata, usage values or credentials.
// In this fresh, single-member cluster any rewrite of a protected row is a failure.
async function ledger(db){
  const {rows:[row]}=await db.query(`select
    (select count(*)=1 and bool_and(held_nano=0 and observed_nano>0) from sa_luna.budget)
    and (select count(*)=1 and bool_and(j.delivery='COMMITTED' and c.receipt_hash is not null
      and c.amount_nano=b.observed_nano) from sa.usage_journal j join sa_luna.charges c using(attempt)
      cross join sa_luna.budget b)
    and (select count(*) filter(where outcome='ACCEPTED')=3 from sa.mail_attempts) as ok,
    (select xmin::text from sa_luna.budget) as budget,
    (select xmin::text from sa_luna.charges) as charge,
    (select xmin::text from sa.usage_journal) as usage_version,
    (select array_agg(xmin::text order by id) from sa.mail_attempts) as mail`)
  check(row.ok,'LEDGER')
  return JSON.stringify(row)
}

async function pending(db,id){
  const {rows:[row]}=await db.query(`select count(*)=5 and count(distinct destination)=5
    and count(*) filter(where destination='BACKUP')=1 and bool_and(scope='account' and request_id=$1
      and state='WAITING' and attempts=0 and failures=0 and proof is null and lease is null) as ok,
    array_agg(xmin::text order by destination) as versions from sa.erase_outbox`,[id])
  check(row.ok,'OBLIGATIONS')
  return JSON.stringify(row)
}

async function erased(db,id){
  const {rows}=await db.query(`select stage,verified is not null and verified>=created as valid,
    xmin::text as version from sa.receipts where id=$1`,[id])
  check(rows.length===1,'RECEIPT')
  if(rows[0].stage==='ACCEPTED')return null
  check(rows[0].stage==='LOCAL_ERASED'&&rows[0].valid,'STAGE')
  return rows[0].version
}

export async function verifyAutomaticRetention({admin,accept,restart,crash}){
  const resume=process.argv[2]==='--resume'
  check(process.argv[1]==='/qa/checks/member-linux-inside.mjs'&&(resume||process.argv[2]==='--retention')&&
    (resume?typeof crash==='function':crash===undefined),'MODE')
  const baseline=await ledger(admin)
  let id,obligations,relaunch
  const db=await admin.connect()
  try{
    // Closing the account does not write assets. Briefly fence the worker's DELETE
    // so the ACCEPTED assertions cannot race its five-second tick.
    await db.query('begin isolation level read committed')
    await db.query('lock table sa.assets in share mode')
    id=await accept(db)
    obligations=await pending(db,id)
    if(resume){
      // Stop only this fixture's signed child after it actually started the transaction.
      const deadline=performance.now()+12000
      while(true){
        const {rows:[row]}=await db.query(`select exists(select from pg_locks l
          join pg_stat_activity a on l.pid=a.pid where l.relation='sa.assets'::regclass
          and not l.granted and l.mode='RowExclusiveLock' and a.usename='sa_worker'
          and a.application_name='sa-member' and a.datname=current_database()
          and pg_backend_pid()=any(pg_blocking_pids(a.pid))) as blocked`)
        if(row.blocked)break
        check(performance.now()<deadline,'NO_WAIT')
        await wait(15)
      }
      relaunch=await crash()
    }
  }finally{
    try{await db.query('rollback')}finally{db.release()}
  }
  const start=performance.now()
  if(resume){
    // Wait for the interrupted connection to drop its transaction locks before inspecting.
    const {rows}=await admin.query(`select id from sa.receipts where id=$1 and stage='ACCEPTED' and verified is null
      and (select count(*)=1 and bool_and(status='CLOSING') from sa.accounts)
      and (select count(*)=1 and not bool_or(active) from sa.members)
      and (select count(*)=5 from sa.invites) and (select count(*)=1 from sa.turns) for update`,[id])
    check(rows.length===1&&await pending(admin,id)===obligations&&await ledger(admin)===baseline,'INTERRUPT_STATE')
    console.log('PASS interrupted deletion rolled back before restart')
    await relaunch()
  }
  let version
  while(!version){
    check(performance.now()-start<15000,'TIMEOUT')
    version=await erased(admin,id)
    if(!version)await wait(100)
  }
  const elapsed=Math.round(performance.now()-start)
  const unchanged=async()=>{
    check(await pending(admin,id)===obligations&&await ledger(admin)===baseline,'REWRITE')
    check(await erased(admin,id)===version,'REPLAY')
    const {rows:[row]}=await admin.query(`select exists(select from pg_stat_activity
      where datname=current_database() and application_name='sa-member' and usename='sa_worker'
        and client_addr is null) as worker`)
    check(row.worker,'PROCESS')
  }
  await unchanged()
  await restart()
  await wait(5500) // Cover both the immediate run and the first periodic tick.
  await unchanged()
  return elapsed
}
