'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startEmailDatabase, snapshotEmailDatabase } = require('./helpers/email-database');
const { PostgresStore } = require('../src/persistence/postgres-store');
const { exportRoleCreation } = require('../src/persistence/postgres-role-creation');
const { forgetIntro, intro } = require('../src/role-creation/formal');
const { attach } = require('../src/role-creation/context');
const { loadLedgerJobs, replayIntoStore } = require('../scripts/run-deletion-ledger-replay');
const { deletionReceipt } = require('../src/domain/deletion-orchestration');

const transact = (store, aid, operation) => store.withAccountTransaction(aid, s =>
  operation({store:s, account:s.account(aid), aid, state:s.roleCreation, now:Date.now()}),
  {roleCreationScope:true});

// Both in-memory databases are initialized from the same pre-deletion snapshot.
// Deliberately reuse an item ID and a pair ID in another account.
function fixture(aid, pair, ids) {
  const character_id = randomUUID(), conversation_id = randomUUID();
  const owner = {account_id:aid, character_id, conversation_id};
  const items = ids.map((id, position) => ({
    ...owner, id, position, source_kind:position ? 'CARRIED' : 'OPENING',
    speaker:position === 1 ? 'user' : 'assistant', pair_id:position ? pair : null,
    occurred_at:new Date().toISOString(), expires_at:new Date(Date.now()+86400000).toISOString(),
    text:['synthetic-opening', 'private-input', 'other-half'][position]
  }));
  return {owner, items};
}

async function seed(store, {owner,items}) {
  const {account_id,character_id,conversation_id} = owner;
  await transact(store,account_id,({store:s,state})=>{
    s.characters.set(character_id, {account_id,character_id,name:'合成角色',version:1,
      active_persona_version:1,status:'ACTIVE',persona:{gender:'unspecified'}});
    s.conversations.set(conversation_id,{...owner,status:'OPEN'});
    state.presentations.set(character_id,{id:character_id,account_id,character_id,ext_rev:1});
    for(const row of items) state.intro.set(row.id, structuredClone(row));
  });
}

test('single carried item stays deleted across restored backup replays without exposing its peer to chat', {
  skip:!process.env.QIYU_ANALYTICS_PGLITE_MODULE && '需要本地隔离 PGlite 运行时',timeout:150000
},async t=>{
  const source = new PostgresStore({pool:await startEmailDatabase(t)});
  const a = source.resolveAccountId('acct_dev_alice'), b = source.resolveAccountId('acct_dev_bob');
  const ids = [randomUUID(),randomUUID(),randomUUID()],pair = randomUUID();
  const one = fixture(a,pair,ids), other = fixture(b,pair,ids);
  const sibling = fixture(a,pair,[randomUUID(),randomUUID(),randomUUID()]);
  const cid = one.owner.conversation_id;
  await seed(source,one);
  await seed(source,other);
  await seed(source,sibling);
  const restore = await snapshotEmailDatabase(source.pool);
  const remove = x=>forgetIntro(x,cid,ids[1]);
  await assert.rejects(transact(source,b,remove), {status:404});
  await assert.rejects(transact(source,a,x=>{remove(x);throw Error('abort before commit');}),/abort before commit/);
  // An insert failure after staging the deletion job must not leave a
  // user-visible deletion without its target, or vice versa.
  await source.pool.query("ALTER TABLE deletion_targets ADD CONSTRAINT synthetic_failure CHECK(target_type<>'ROLE_INTRO_ITEM')");
  await assert.rejects(transact(source,a,remove),{code:'23514'});
  await source.pool.query('ALTER TABLE deletion_targets DROP CONSTRAINT synthetic_failure');
  assert.equal((await loadLedgerJobs(source.pool)).length,0);
  await transact(source,a,x=>assert.deepEqual(remove(x).body,{deleted:true,item_id:ids[1]}));
  const ledgerJobs=await loadLedgerJobs(source.pool);
  assert.equal(ledgerJobs.length,1);
  const job=ledgerJobs[0];
  assert.equal(job.scope,'MESSAGE');
  assert.equal(job.targets.length,1);
  assert.equal(job.targets[0].target_type,'ROLE_INTRO_ITEM');
  assert.doesNotMatch(JSON.stringify(ledgerJobs),/private-input|other-half|synthetic-opening/);
  const restored = new PostgresStore({pool:await restore(t)});
  const replay=(apply,jobs=ledgerJobs)=>replayIntoStore({targetStore:restored,ledgerJobs:jobs,apply});
  const dry=await replay(false);
  assert.equal(dry.skipped[0].reason,'DRY_RUN');
  const wrongConversation = {...job.targets[0],target_ref:job.targets[0].target_ref.replace(cid,sibling.owner.conversation_id)};
  for(const bad of [{...job,account_id:b},{...job,targets:[]},{...job,targets:[...job.targets,...job.targets]},
    {...job,targets:[wrongConversation]},{...job,targets:[{...job.targets[0],state:'FAILED'}]}]) {
    const invalid=await replay(true,[bad]);
    assert.equal(invalid.applied_count,0);
    assert.equal(invalid.skipped.length,1);
  }
  await transact(restored,a,x=>assert.equal(intro(x,cid).body.items.length,3));
  async function inspect(store) {
    await transact(store,a,x=>{
      const report=deletionReceipt(x.store,x.store.deletionJobs.get(job.deletion_job_id));
      assert.equal(report.state,'COMPLETED');
      assert.equal(report.completed_targets,1);
      assert.doesNotMatch(JSON.stringify(report),/private-input|other-half/);
      assert.equal(x.account.revocation_epoch,Number(job.revocation_epoch));
      assert.deepEqual(intro(x,cid).body.items.map(row=>row.id),[ids[0],ids[2]]);
      assert.deepEqual(exportRoleCreation(x.state,a).intro.filter(row=>row.conversation_id===cid).map(row=>row.id),[ids[0],ids[2]]);
      assert.equal(x.state.intro.get(ids[2]).context_disabled,true);
      assert.equal(intro(x,sibling.owner.conversation_id).body.items.length,3);
      for (const row of sibling.items) assert.equal(x.state.intro.get(row.id).context_disabled,undefined);
      for(let i=0;i<3;i++) {
        const pack=attach(x.store,x.account,x.store.conversations.get(cid),{},Array(i).fill({actor:'ASSISTANT'}));
        assert.deepEqual(pack.role_intro.items.map(row=>row.text),['synthetic-opening']);
      }
    });
    await transact(store,b,x=>{
      assert.equal(x.store.deletionJobs.size,0);
      assert.equal(x.state.intro.size,3);
      assert.equal(x.state.intro.get(ids[2]).context_disabled,undefined);
    });
  }
  await inspect(source);
  for(let pass=0;pass<2;pass++) {
    const result=await replay(true);
    assert.deepEqual(result.skipped,[]);
    assert.equal(result.applied_count,1);
    await inspect(restored);
    assert.equal((await loadLedgerJobs(restored.pool)).length,1);
  }
  // An unpaired opening has no peer to suppress. Replaying its deletion must
  // preserve the still-readable assistant half of the earlier pair.
  await transact(source,a,x=>forgetIntro(x,cid,ids[0]));
  const both=await loadLedgerJobs(source.pool);
  assert.equal(both.length,2);
  assert.equal((await replay(true,both)).applied_count,2);
  await transact(restored,a,x=>{
    assert.deepEqual(intro(x,cid).body.items.map(row=>row.id),[ids[2]]);
    assert.equal(attach(x.store,x.account,x.store.conversations.get(cid),{},[]).role_intro,undefined);
  });
});
