// Independent, in-memory databases only. No domestic modules, schemas or data.
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import assert from 'node:assert/strict'
import { bindLocalDirectory, localRealm } from '../src/isolation.mjs'

const email = 'same-person@example.invalid'
const here = { ...localRealm, subject:'sa-test', verified:true }
const other = { market:'CN', environment:'LOCAL_SYNTHETIC', issuer:'cn-fixture',
  audience:'cn-fixture', database:'cn-fixture', subject:'cn-test', verified:true }

function fixture(t, realm, id) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(`CREATE TABLE members (id TEXT PRIMARY KEY, email TEXT UNIQUE, open INTEGER);
    CREATE TABLE items (owner TEXT, kind TEXT, value TEXT, PRIMARY KEY(owner,kind));`)
  db.prepare('INSERT INTO members VALUES(?,?,1)').run(id,email)
  for(const kind of ['chat','persona','preference','quota','entitlement','support','consent']) {
    db.prepare('INSERT INTO items VALUES(?,?,?)').run(id,kind,realm.market+'-only')
  }
  let reads = 0
  return {
    connection:{
      identity:()=>({...realm}),
      findActive:id=>{
        reads++
        return db.prepare('SELECT id FROM members WHERE id=? AND open=1').get(id)
      }
    },
    reads:()=>reads,
    account:()=>db.prepare('SELECT id,email,open FROM members').get(),
    values:()=>db.prepare('SELECT * FROM items ORDER BY kind').all(),
    retire:()=>db.exec('UPDATE members SET open=0')
  }
}

test('ISO-01 · same email has independent identities; retiring the SA fixture leaves all CN state intact',t=>{
  const cn=fixture(t,other,other.subject)
  const sa=fixture(t,localRealm,here.subject)
  const before={account:cn.account(),values:cn.values()}
  assert.equal(cn.account().email,sa.account().email)
  assert.notEqual(cn.account().id,sa.account().id)
  const directory=bindLocalDirectory(sa.connection)
  assert.equal(directory.resolve(here).subject,here.subject)
  assert.equal(directory.resolve({...other,email}),null)
  assert.equal(directory.resolve({email}),null)
  assert.equal(sa.reads(),1)
  sa.retire()
  assert.equal(directory.resolve(here),null)
  assert.deepEqual({account:cn.account(),values:cn.values()},before)
  assert.equal(cn.reads(),0)
})
test('ISO-02 · wrong store rejected before account lookup, even with identical subject id',t=>{
  const cn=fixture(t,other,here.subject)
  assert.throws(()=>bindLocalDirectory(cn.connection),/REALM_MISMATCH/)
  assert.equal(cn.reads(),0)
})
test('ISO-03 · valid subject alone, foreign authority, stale environment and raw email have no access',t=>{
  const sa=fixture(t,localRealm,here.subject)
  const directory=bindLocalDirectory(sa.connection)
  for (const patch of [{market:'CN'},{market:'AE'},{issuer:'cn-fixture'},{audience:'other'},
    {environment:'production'},{verified:'true'},{verified:false},{subject:email},{subject:''}]) {
    assert.equal(directory.resolve({...here,...patch}),null)
  }
  assert.equal(sa.reads(),0)
  assert.equal(directory.resolve({...here,subject:other.subject,email}),null)
  assert.equal(sa.reads(),1)
})
test('ISO-04 · a changed database identity invalidates an already bound directory',t=>{
  const sa=fixture(t,localRealm,here.subject)
  let realm=localRealm
  const directory=bindLocalDirectory({...sa.connection,identity:()=>realm})
  assert.equal(directory.resolve(here).market,'SA')
  realm={...realm,database:'cn-fixture'}
  assert.throws(()=>directory.resolve(here),/REALM_MISMATCH/)
  assert.equal(sa.reads(),1)
})
test('ISO-05 · a mismatched returned identity never becomes an SA principal',()=>{
  const directory=bindLocalDirectory({identity:()=>localRealm,findActive:()=>({id:'cn-test'})})
  assert.equal(directory.resolve(here),null)
})
test('ISO-06 · matching subject ID and email cannot bridge authorities or replace a closed account',t=>{
  const sa=fixture(t,localRealm,here.subject)
  const cn=fixture(t,other,here.subject)
  const directory=bindLocalDirectory(sa.connection)
  const collision={...other,subject:here.subject,email}
  assert.equal(directory.resolve(collision),null)
  assert.equal(sa.reads(),0)
  cn.retire()
  assert.equal(directory.resolve(here).subject,here.subject)
  assert.equal(directory.resolve(collision),null)
  assert.equal(cn.reads(),0)
})
