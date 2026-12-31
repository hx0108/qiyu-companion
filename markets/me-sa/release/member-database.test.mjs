import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {closedInventory,checkIsolation,inspectClosedMember} from './member-database.mjs'

const host={status:['CapInh','CapPrm','CapEff','CapBnd','CapAmb'].map(k=>k+':\t0000000000000000').join('\n')+'\nNoNewPrivs:\t1',
  net:['lo'],mounts:'200 199 0:38 / /run/qiyu-sa-member-pg ro,nosuid - tmpfs tmpfs rw'}
test('no privileges, only loopback, and an independently read-only socket mount are mandatory',()=>{
  checkIsolation(host)
  for(const patch of [{net:['eth0','lo']},{status:host.status.replace('Privs:\t1','Privs:\t0')},
    {status:host.status.replace('CapEff:\t0','CapEff:\t1')},{status:host.status.replace('CapBnd:','Other:')},
    {mounts:host.mounts.replace(' ro,',' rw,')},{mounts:''},{mounts:host.mounts+'\n'+host.mounts}])
    assert.throws(()=>checkIsolation({...host,...patch}))
})
test('the CLI refuses missing, extra and arbitrary arguments without printing their values',()=>{
  const path=fileURLToPath(new URL('member-database.mjs',import.meta.url))
  for(const args of [[],['--verify'],['--install-closed','invalid-option'],['--verify-closed','invalid-option']]){
    const run=spawnSync(process.execPath,[path,...args],{encoding:'utf8',env:{},windowsHide:true})
    assert.equal(run.status,2)
    assert.equal(run.stdout,'')
    assert.deepEqual(JSON.parse(run.stderr),{status:'REFUSED',code:'MEMBER_DATABASE_ARGUMENTS'})
  }
})

test('the pinned source includes all 18 scripts and the final, not superseded, function and trigger definitions',async()=>{
  const inventory=await closedInventory()
  assert.equal(inventory.scripts,18)
  assert.match(inventory.planDigest,/^[a-f0-9]{64}$/)
  assert.equal(inventory.tables.length,34)
  assert.equal(inventory.functions.length,49)
  assert.equal(inventory.triggers.length,13)
  assert.ok(inventory.tables.includes('sa.member_release')&&inventory.tables.includes('sa_luna.charges'))
  assert.ok(inventory.functions.find(f=>f.name==='sa.guard_switch').definer)
  assert.equal(inventory.triggers.find(t=>t.name==='on_switch').handler,'sa.guard_switch')
  assert.equal(inventory.triggers.find(t=>t.name==='on_member_claim').columns,'claimed')
  assert.equal(inventory.triggers.find(t=>t.name==='on_unsent_hold').conditional,true)
})

function scripted(inventory,reject){
  const calls=[]
  return {calls,async query(sql){
    calls.push(sql)
    const row=value=>({rows:[value]})
    if(sql.startsWith('begin')||sql==='rollback')return {}
    if(sql.includes(' as correct_target'))return row({correct_target:reject!=='TARGET',cluster_digest:'a'.repeat(64)})
    if(sql.includes(' as auth_ok'))return row({auth_ok:reject!=='AUTH'})
    if(sql.includes(' as roles_ok'))return row({roles_ok:reject!=='ROLES'})
    if(sql.includes(' as catalog_ok'))return row({catalog_ok:reject!=='CATALOG'})
    if(sql.includes('from pg_proc p join pg_namespace')){
      const rows=structuredClone(inventory.functions)
      if(reject==='FUNCTIONS')rows[0].digest='b'.repeat(64)
      return {rows}
    }
    if(sql.includes('from pg_trigger t join pg_class')){
      const rows=structuredClone(inventory.triggers)
      if(reject==='TRIGGERS')rows[0].handler='sa.unrelated'
      return {rows}
    }
    if(sql.includes(' as closed_ok'))return row({closed_ok:reject!=='CLOSED',realm_digest:'d'.repeat(64),stamp:'1800000000000'})
    throw Error('unexpected query')
  }}
}
test('verification reads a single read-only snapshot, checks every empty table and discloses only evidence',async()=>{
  const db=scripted(await closedInventory())
  const report=await inspectClosedMember(db)
  assert.deepEqual(report,{status:'VERIFIED_CLOSED',realmDigest:'d'.repeat(64),clusterDigest:'a'.repeat(64),
    planDigest:(await closedInventory()).planDigest,scripts:18,roles:6,tables:34,functions:49,triggers:13,
    users:0,sessions:0,invites:0,releases:0,usage:0,verifiedAt:1800000000000})
  assert.match(db.calls[0],/read only/)
  assert.equal(db.calls.at(-1),'rollback')
  for(const sql of db.calls.slice(1,-1))assert.match(sql,/^(select|with)\b/)
  const statements=db.calls.join('\n')
  for(const name of (await closedInventory()).tables)assert.ok(statements.includes('from '+name),name)
  assert.match(statements,/system_user='peer:root'/)
  assert.match(statements,/current_setting\('data_checksums'\)='on'/)
  assert.match(statements,/not rolcanlogin/)
  assert.match(statements,/not sa.member_ready\(\)/)
})
test('a changed authentication rule, grant, source, trigger or row prevents a closed certificate',async()=>{
  const inventory=await closedInventory()
  for(const phase of ['TARGET','AUTH','ROLES','CATALOG','FUNCTIONS','TRIGGERS','CLOSED']){
    const db=scripted(inventory,phase)
    await assert.rejects(inspectClosedMember(db),e=>e.message==='MEMBER_DATABASE_'+phase)
    assert.equal(db.calls.at(-1),'rollback')
  }
})
