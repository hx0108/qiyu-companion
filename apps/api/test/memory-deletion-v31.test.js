'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { DevelopmentStore } = require('../src/domain/store');
const { parseDevFlags } = require('../src/development/dev-flags');
const { generateReply } = require('../src/domain/mock-adapter');
const { confirmLifeEventFromCandidate } = require('../src/domain/life-event-service');
const { replayDeletionLedger } = require('../src/domain/deletion-ledger-replay');
const { deletionReceipt } = require('../src/domain/deletion-orchestration');
const { memoryDeletionImpact, assertMemoryDeletionImpact } = require('../src/domain/memory-deletion');
const { runMemoryDeletionCleanup } = require('../src/persistence/postgres-memory-deletion');

function addInterview(store, account, characterId, conversationId, id, title) {
  const shared = { account_id: account.account_id, character_id: characterId };
  const candidate = {
    ...shared, candidate_id: 'candidate_' + id, state: 'CONFIRMED', type: 'life_event',
    source_message_id: 'message_' + id, version: 1,
    normalized_value: { life_event: { title, domain: 'REAL_LIFE', event_kind: 'INTERVIEW',
      scheduled_at: '2028-10-02T14:30:00Z', timezone: 'Asia/Shanghai' } }
  };
  store.candidates.set(candidate.candidate_id, candidate);
  for (const [index, actor] of ['USER', 'ASSISTANT'].entries()) {
    const message_id = index ? 'echo_' + id : candidate.source_message_id;
    store.messages.set(message_id, { ...shared, message_id, conversation_id: conversationId,
      actor, text: title, created_at: new Date(Date.now() - 1000 + index).toISOString() });
  }
  const pair = confirmLifeEventFromCandidate({ store, account, candidate });
  store.followupJobs.set(id, { ...shared, event_id: pair.event.event_id, job_id: id, state: 'PENDING' });
  return pair;
}

async function start(t) {
  const store = new DevelopmentStore();
  const account = store.account('acct_dev_alice');
  const packs = [];
  const app = createApp({ store, devFlags: parseDevFlags({ QIYU_DEV_FLAGS: 'LIFE_EVENTS,MEMORY_REFERENCES' }),
    replyGenerator(text, pack) { packs.push(pack); return generateReply(text, pack); } });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { app.closeAllConnections(); app.close(resolve); }));
  let counter = 0;
  async function call(path, method = 'GET', body, key) {
    const response = await fetch('http://127.0.0.1:' + app.address().port + '/api/v1/' + path, {
      method, headers: { authorization: 'Bearer dev-alice-token', 'content-type': 'application/json',
        'idempotency-key': key || 'delete-v31-' + ++counter }, body: JSON.stringify(body)
    });
    const result = await response.json();
    assert.ok(response.ok, path + ' ' + (result.error?.code || response.status));
    return result;
  }
  const [notice] = (await call('required-notices')).notices;
  await call('required-notices/' + notice.notice_id + '/displayed', 'POST', { notice_version: notice.notice_version });
  await call('age/declarations', 'POST', { date_of_birth: '1990-01-01', confirmed_18_plus: true });
  const characterId = (await call('characters', 'POST', { name: '小鱼' })).character.character_id;
  const newConversation = async () => (await call('conversations', 'POST', { character_id: characterId })).conversation.conversation_id;
  const cid = await newConversation();
  const independent = await newConversation();
  const { asset, event } = addInterview(store, account, characterId, cid, 'first', '周五红杉面试');
  const other = addInterview(store, account, characterId, independent, 'second', '周二云朵面试');
  return { store, account, call, packs, cid, characterId, asset, event, other, newConversation };
}

for (const scope of ['relationship-assets', 'life-events', 'conversations']) {
  test('T16 ' + scope + ' removes the linked event and followup, preserves an independent interview', async t => {
    const { store, call, cid, event, asset, other, packs, newConversation } = await start(t);
    const id = scope === 'conversations' ? cid : scope === 'life-events' ? event.event_id : asset.asset_id;
    await call(scope + '/' + id, 'DELETE');
    assert.ok(event.deleted_at);
    assert.equal(asset.state, 'DELETED');
    assert.equal(store.followupJobs.get('first').state, 'CANCELLED');
    assert.equal(store.followupJobs.get('second').state, 'PENDING');
    assert.deepEqual((await call('life-events')).events.map(e => e.event_id), [other.event.event_id]);
    assert.equal(store.messages.has('message_first'), scope !== 'conversations');
    for (const conversationId of scope === 'conversations' ? [await newConversation()] : [cid, await newConversation()]) {
      await call('conversations/' + conversationId + '/messages', 'POST', { content: { text: '聊聊上次的安排' } });
      assert.ok(packs.length);
      assert.doesNotMatch(JSON.stringify(packs.at(-1)), /红杉/);
      assert.match(JSON.stringify(packs.at(-1)), /云朵/);
    }
  });
}

test('T20 deferred vector target cannot count as cleaned on DELETE or subsequent receipt reads', async t => {
  const { store, call, asset } = await start(t);
  store.assetEmbeddingWritesDeferred = true;
  const first = await call('relationship-assets/' + asset.asset_id, 'DELETE');
  const next = await call('deletion-jobs/' + first.deletion_job.deletion_job_id);
  for (const { deletion_job: job, deletion_receipt: receipt } of [first, next]) {
    assert.notEqual(job.state, 'COMPLETED');
    assert.ok(receipt.online_disabled_at && receipt.backup_deadline);
    assert.ok(receipt.completed_targets < receipt.targets.length);
    assert.equal(receipt.targets.find(item => item.target_type === 'RELATIONSHIP_ASSET_EMBEDDINGS').state, 'PENDING');
  }
});

test('T20 replay online revocation even if the asset is already disabled and cleanup is pending', async t => {
  const { store, account, asset, event } = await start(t);
  asset.state = 'DELETED';
  const job = { account_id: account.account_id, deletion_job_id: 'restored', state: 'IN_PROGRESS',
    online_disabled_at: new Date().toISOString(), scope: 'RELATIONSHIP_ASSET', asset_id: asset.asset_id };
  const replay = () => replayDeletionLedger({ ledgerJobs: [job], apply: true,
    openAccount: (_, operation) => operation(store, account) });
  assert.equal((await replay()).applied_count, 1);
  assert.ok(event.deleted_at);
  const epoch = account.revocation_epoch;
  assert.equal((await replay()).applied_count, 1);
  assert.equal(account.revocation_epoch, epoch);
  assert.equal(store.deletionJobs.size, 1);
});

test('T20 legacy COMPLETED target with pending provider evidence stays unverified', () => {
  const store = new DevelopmentStore();
  const job = { deletion_job_id: 'legacy', account_id: 'acct_dev_alice', scope: 'RELATIONSHIP_ASSET', state: 'COMPLETED' };
  store.deletionTargets.set('index', { ...job, target_type: 'RELATIONSHIP_ASSET_EMBEDDINGS',
    provider_receipt: JSON.stringify({ vector_state: 'PENDING_WORKER_CLEANUP' }) });
  const receipt = deletionReceipt(store, job);
  assert.equal(receipt.completed_targets, 0);
  assert.equal(receipt.progress_verified, false);
  assert.notEqual(receipt.state, 'COMPLETED');
});

test('T20 losing a required vector target cannot turn the remaining proof into a complete receipt', async t => {
  const { store, call, asset } = await start(t);
  const { deletion_job: job } = await call('relationship-assets/' + asset.asset_id, 'DELETE');
  for (const [id, target] of store.deletionTargets) {
    if (target.target_type === 'RELATIONSHIP_ASSET_EMBEDDINGS') store.deletionTargets.delete(id);
  }
  const latest = await call('deletion-jobs/' + job.deletion_job_id);
  assert.equal(latest.deletion_receipt.progress_verified, false);
  assert.notEqual(latest.deletion_job.state, 'COMPLETED');
});

test('T03 a new dependent changes the preview version before a conversation deletion', async t => {
  const { store, account, cid, characterId } = await start(t);
  const preview = memoryDeletionImpact(store, account, 'CONVERSATION', cid);
  assert.equal(preview.affected.life_events, 1);
  assert.equal(preview.retained.life_events, 1);
  assert.equal(preview.history_visible, false);
  assert.doesNotThrow(() => assertMemoryDeletionImpact(store, account, 'CONVERSATION', cid, preview.impact_version));
  addInterview(store, account, characterId, cid, 'another', '周三第三场面试');
  assert.throws(() => assertMemoryDeletionImpact(store, account, 'CONVERSATION', cid, preview.impact_version),
    { code: 'DELETION_IMPACT_CHANGED', status: 409 });
  assert.throws(() => memoryDeletionImpact(store, store.account('acct_dev_bob'), 'CONVERSATION', cid),
    { code: 'RESOURCE_NOT_FOUND' });
  assert.equal(store.deletionJobs.size, 0);
});

for (const kind of ['relationship-assets', 'life-events', 'conversations']) {
  test('T03 HTTP refuses a stale DELETE body and publishes a verifiable receipt for ' + kind, async t => {
    const { call, store, asset, event, cid } = await start(t);
    const id = kind === 'conversations' ? cid : kind === 'life-events' ? event.event_id : asset.asset_id;
    const resource = kind + '/' + id;
    const latest = 'deletion-jobs/latest-memory';
    assert.equal((await call(latest)).deletion_job, null);
    const preview = await call(resource + '/deletion-impact');
    assert.equal(preview.target_id, id);
    await assert.rejects(call(resource, 'DELETE', { impact_version: '0'.repeat(64) }), /DELETION_IMPACT_CHANGED/);
    assert.equal(store.deletionJobs.size, 0);
    const result = await call(resource, 'DELETE', { impact_version: preview.impact_version }, 'accepted');
    const retry = await call(resource, 'DELETE', { impact_version: preview.impact_version }, 'accepted');
    assert.equal(retry.deletion_job.deletion_job_id, result.deletion_job.deletion_job_id);
    await assert.rejects(call(resource, 'DELETE', { impact_version: 'f'.repeat(64) }, 'accepted'), /IDEMPOTENCY_CONFLICT/);
    const reloaded = await call(latest);
    assert.equal(reloaded.deletion_job.deletion_job_id, result.deletion_job.deletion_job_id);
    assert.deepEqual(reloaded.deletion_receipt, result.deletion_receipt);
  });
}

for (const offset of [0,-1100]) {
  test('T20 latest deletion tracks the second revocation after a clock shift of '+offset+'ms',async t=>{
    const now=Date.now();
    t.mock.timers.enable({apis:['Date'],now});
    const {call,asset,other}=await start(t);
    const remove=async item=>{
      const path='relationship-assets/'+item.asset_id;
      const preview=await call(path+'/deletion-impact');
      return (await call(path,'DELETE',{impact_version:preview.impact_version})).deletion_job;
    };
    const first=await remove(asset);
    t.mock.timers.setTime(now+offset);
    const second=await remove(other.asset);
    assert.ok(second.revocation_epoch>first.revocation_epoch);
    assert.equal((await call('deletion-jobs/latest-memory')).deletion_job.deletion_job_id,second.deletion_job_id);
    assert.equal((await call('deletion-jobs/'+first.deletion_job_id)).deletion_job.deletion_job_id,first.deletion_job_id);
  });
}

test('T20 failed vector cleanup retries only the unverified index, never the protected audit rows', async t => {
  const { store, call, account, event, asset } = await start(t);
  store.assetEmbeddingWritesDeferred = true;
  const first = await call('life-events/' + event.event_id, 'DELETE');
  const job = store.deletionJobs.get(first.deletion_job.deletion_job_id);
  const claim = { withAccountTransaction: async (id, operation, options) => {
    assert.equal(id, account.account_id);
    assert.equal(options.lockMemory, true);
    return operation(store);
  } };
  const discoverAccounts = async () => [account.account_id];
  const embeddingRepository = { transaction: async () => { throw new Error('synthetic transient error'); } };
  const deps = { store: claim, discoverAccounts, embeddingRepository, now: new Date() };
  assert.equal(await runMemoryDeletionCleanup(deps), 1);
  assert.equal(job.state, 'FAILED');
  assert.equal(deletionReceipt(store, job).failed_targets, 1);
  assert.equal(await runMemoryDeletionCleanup(deps), 0, 'backoff');
  const statements = [];
  embeddingRepository.transaction = operation => operation({ query: async (sql, params) => {
    statements.push(sql);
    assert.deepEqual(params, [account.account_id, asset.asset_id]);
    return { rowCount: sql.includes('UNION ALL') ? 0 : 1 };
  } });
  deps.now = new Date(deps.now.getTime() + 61000);
  assert.equal(await runMemoryDeletionCleanup(deps), 1);
  assert.equal(statements.length, 4);
  assert.equal(await runMemoryDeletionCleanup(deps), 0);
  const receipt = deletionReceipt(store, job);
  assert.equal(receipt.failed_targets, 0);
  assert.equal(receipt.physical_cleanup_state, 'NEEDS_REVIEW');
  assert.equal(receipt.completed_targets, 1);
  assert.equal(receipt.targets.find(t => t.state === 'COMPLETED').attempts, 2);
  assert.ok(receipt.targets.every(t => t.state === 'COMPLETED' || t.attempts === 0));
  const repeated = await call('life-events/' + event.event_id, 'DELETE');
  assert.equal(repeated.deletion_job.deletion_job_id, job.deletion_job_id);
  assert.equal(repeated.deletion_receipt.completed_targets, 1);
});

test('T03 revoked source cannot be recovered from an earlier idempotent reply; the original chat remains readable', async t => {
  const { call, store, cid } = await start(t);
  const send = () => call('conversations/' + cid + '/messages', 'POST', { content: { text: '跟朋友在北山散步' } }, 'cached');
  const message = await send();
  const confirmed = await call('memory-candidates/' + message.memory_candidate.candidate_id + '/confirm', 'POST',
    { expected_version: message.memory_candidate.version });
  await call('relationship-assets/' + confirmed.asset.asset_id, 'DELETE');
  assert.equal(store.messages.get(message.user_message.message_id).text, '跟朋友在北山散步');
  await assert.rejects(send(), /CONTENT_REVOKED/);
});

test('T16 legacy assistant echo in another conversation has no reference snapshot and still cannot re-enter the model', async t => {
  const { call, store, asset, other, packs } = await start(t);
  const otherConversation = store.messages.get('message_second').conversation_id;
  store.messages.set('legacy', { message_id: 'legacy', conversation_id: otherConversation, actor: 'ASSISTANT',
    text: '你还在担心周五红杉面试吗？', created_at: new Date().toISOString() });
  await call('relationship-assets/' + asset.asset_id, 'DELETE');
  await call('conversations/' + otherConversation + '/messages', 'POST', { content: { text: '说说后来的事' } });
  assert.doesNotMatch(JSON.stringify(packs.at(-1)), /红杉/);
  assert.ok(packs.at(-1).active_life_events.some(e => e.event_id === other.event.event_id));
  assert.ok(store.messages.get('legacy').text.includes('红杉'));
});
