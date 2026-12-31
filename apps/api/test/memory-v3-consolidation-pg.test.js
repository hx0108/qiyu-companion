'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { PostgresStore, DEVELOPMENT_DATABASE_ACCOUNT_IDS } = require('../src/persistence/postgres-store');
const { runMemoryConsolidation } = require('../src/domain/memory-v3-consolidation');
const { createApp, rankAssetsForContext } = require('../src/app');
const { runAutomaticMemoryBatch } = require('../src/domain/automatic-memory-v2');
const { parseDevFlags } = require('../src/development/dev-flags');
const { consolidationInputBound, serializeConsolidation } = require('../src/domain/memory-v3-input');

async function authorizedAccount(pool, accountId) {
  await pool.query(`INSERT INTO accounts (account_id, automatic_memory_enabled, automatic_memory_preference_source,
    automatic_memory_preference_version) VALUES ($1, true, 'USER', 1)`, [accountId]);
}

async function completedSource(client, accountId, conversationId, id, text, secondsAgo = 0) {
  await client.query(`INSERT INTO messages (message_id, conversation_id, actor, content_ciphertext, created_at, retention_expires_at, memory_turn)
    SELECT $1::uuid, $2::uuid, 'USER', convert_to($3, 'UTF8'), now() - ($4 * interval '1 second'), now() + interval '1 day',
      jsonb_build_object('completed', true, 'source_id', $1::uuid, 'automatic_version', automatic_memory_preference_version,
        'revocation_epoch', revocation_epoch) FROM accounts WHERE account_id = $5`, [id, conversationId, text, secondsAgo, accountId]);
}

test('V3 consolidation never sends assets without a completed authorized turn or with a withdrawn source', {
  skip: !process.env.QIYU_MEMORY_V3_TEST_DATABASE_URL
}, async t => {
  const accountId = randomUUID(), characterId = randomUUID(), conversationId = randomUUID();
  const pool = new Pool({ connectionString: process.env.QIYU_MEMORY_V3_TEST_DATABASE_URL });
  const store = new PostgresStore({ pool });
  const before = { QIYU_MEMORY_V3_MODE: process.env.QIYU_MEMORY_V3_MODE, QIYU_MEMORY_V3_ACCOUNTS: process.env.QIYU_MEMORY_V3_ACCOUNTS };
  process.env.QIYU_MEMORY_V3_MODE = 'active';
  process.env.QIYU_MEMORY_V3_ACCOUNTS = accountId;
  t.after(async () => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await pool.end();
  });
  await authorizedAccount(pool, accountId);
  await pool.query('INSERT INTO characters (account_id, character_id) VALUES ($1, $2)', [accountId, characterId]);
  await pool.query(`INSERT INTO conversations (conversation_id, account_id, character_id, retention_expires_at)
    VALUES ($1, $2, $3, now() + interval '1 day')`, [conversationId, accountId, characterId]);
  const scope = fn => store.withAutomaticMemoryTransaction(accountId, ({ client }) => fn(client), { write: true });
  await scope(async client => {
    for (const variant of ['missing', 'unstamped', 'refused', 'revoked', 'stale', 'conflict']) {
      const id = variant === 'missing' ? null : randomUUID();
      if (id) await completedSource(client, accountId, conversationId, id, '我喜欢盆景');
      if (variant === 'unstamped') await client.query('UPDATE messages SET memory_turn = NULL WHERE message_id = $1', [id]);
      if (variant === 'refused') await client.query('UPDATE messages SET memory_refused = true WHERE message_id = $1', [id]);
      if (variant === 'revoked') await client.query('UPDATE messages SET memory_revoked_at = now() WHERE message_id = $1', [id]);
      if (variant === 'stale') await client.query(`UPDATE messages SET memory_turn = memory_turn || '{"automatic_version":0}'::jsonb WHERE message_id = $1`, [id]);
      await client.query(`INSERT INTO relationship_assets
        (asset_id, account_id, character_id, type, value_json, display_text, state, activation_actor,
         automatic_policy_version, automatic_source_message_id, fact_conflict)
        VALUES ($1, $2, $3, 'PREFERENCE', jsonb_build_object('fact_key', 'v2:interest:' || $1::uuid::text, 'fact_value', '盆景'),
          '我喜欢盆景', 'ACTIVE', 'SYSTEM', 'v2', $4, $5)`, [randomUUID(), accountId, characterId, id, variant === 'conflict' ? 'OPEN' : null]);
    }
    await client.query("UPDATE memory_consolidation_jobs SET due_at = now() - interval '1 second'");
  });
  let calls = 0;
  await runMemoryConsolidation({ store, accountId, consolidate: async () => { calls++; return { operations: [] }; } });
  assert.equal(calls, 0);
  const result = await scope(client => client.query('SELECT result_code FROM memory_consolidation_jobs'));
  assert.equal(result.rows[0].result_code, 'NO_SOURCES');
});

test('V3 checkpoints whole evidence batches and preserves topic sources across a retry', {
  skip: !process.env.QIYU_MEMORY_V3_TEST_DATABASE_URL
}, async (t) => {
  const pool = new Pool({ connectionString: process.env.QIYU_MEMORY_V3_TEST_DATABASE_URL });
  const store = new PostgresStore({ pool });
  const accountId = randomUUID();
  const characterId = randomUUID();
  const conversationId = randomUUID();
  const original = { mode: process.env.QIYU_MEMORY_V3_MODE, accounts: process.env.QIYU_MEMORY_V3_ACCOUNTS };
  process.env.QIYU_MEMORY_V3_MODE = 'active';
  process.env.QIYU_MEMORY_V3_ACCOUNTS = accountId;
  t.after(async () => {
    if (original.mode === undefined) delete process.env.QIYU_MEMORY_V3_MODE;
    else process.env.QIYU_MEMORY_V3_MODE = original.mode;
    if (original.accounts === undefined) delete process.env.QIYU_MEMORY_V3_ACCOUNTS;
    else process.env.QIYU_MEMORY_V3_ACCOUNTS = original.accounts;
    await pool.end();
  });
  await authorizedAccount(pool, accountId);
  await pool.query('INSERT INTO characters (account_id, character_id) VALUES ($1, $2)', [accountId, characterId]);
  await pool.query(`INSERT INTO conversations (conversation_id, account_id, character_id, retention_expires_at)
    VALUES ($1, $2, $3, now() + interval '1 day')`, [conversationId, accountId, characterId]);
  const scope = (fn) => store.withAutomaticMemoryTransaction(accountId, ({ client }) => fn(client), { write: true });
  const expected = new Map();
  await scope(async (client) => {
    for (let index = 0; index < 20; index++) {
      const message = randomUUID();
      const id = randomUUID();
      const quote = `我平时喜欢第${index}种手工活动，${'完整中文原话'.repeat(37)}`;
      await completedSource(client, accountId, conversationId, message, quote);
      await client.query(`INSERT INTO relationship_assets
        (asset_id, account_id, character_id, type, value_json, display_text, state, activation_actor, automatic_policy_version, automatic_source_message_id)
        VALUES ($1, $2, $3, 'PREFERENCE', jsonb_build_object('fact_key', 'v2:interest:' || $1::uuid::text, 'fact_value', $4::text),
          $4, 'ACTIVE', 'SYSTEM', 'v2', $5)`, [id, accountId, characterId, quote, message]);
      expected.set(id, { quote, message });
    }
  });
  const status = () => scope(async (client) => (await client.query('SELECT * FROM memory_consolidation_jobs')).rows[0]);
  const due = () => scope((client) => client.query("UPDATE memory_consolidation_jobs SET due_at = now() - interval '1 second'"));
  const run = (consolidate) => runMemoryConsolidation({ store, accountId, consolidate });
  const covered = [];
  const topicSources = [];
  const propose = async (sources, pairs) => {
    assert.ok(consolidationInputBound(serializeConsolidation(sources, pairs)) <= 6000);
    assert.ok(sources.length > 0 && sources.length < 20);
    for (const source of sources) {
      assert.deepEqual({ quote: source.display_text, message: source.message_id }, expected.get(source.asset_id));
      assert.equal(source.message_version, '1');
      covered.push(source.asset_id);
    }
    topicSources.push(sources[0].asset_id);
    return { operations: [{ operation: 'BUILD_TOPIC_VIEW', topic_key: 'interests', asset_ids: [sources[0].asset_id] }] };
  };
  await due();
  await run(propose);
  const first = await status();
  assert.equal(first.state, 'PENDING');
  assert.equal(first.attempts, 0);
  assert.deepEqual(first.covered_asset_ids, covered);
  let retryIds;
  await run(async (sources) => {
    retryIds = sources.map((source) => source.asset_id);
    throw Object.assign(new Error('fixture rate limit'), { code: 'QWEN_UPSTREAM_REJECTED', details: { upstream_status: 429 } });
  });
  assert.deepEqual((await status()).covered_asset_ids, covered);
  await due();
  await run((sources, pairs) => {
    assert.deepEqual(sources.map((source) => source.asset_id), retryIds);
    return propose(sources, pairs);
  });
  for (let attempt = 0; attempt < 20 && (await status()).state === 'PENDING'; attempt++) await run(propose);
  const final = await status();
  assert.equal(final.state, 'COMPLETED');
  assert.equal(final.coverage_generation, final.input_generation);
  assert.deepEqual(final.covered_asset_ids, covered);
  assert.equal(new Set(covered).size, 20);
  assert.equal(final.completed_batches, topicSources.length);
  const topic = await scope(async (client) => (await client.query('SELECT summary FROM recallable_memory_topics')).rows[0]);
  assert.deepEqual(new Set(topic.summary.split('\n')), new Set(topicSources.slice(0, 5).map((id) => expected.get(id).quote)));
});

test('V3 Worker publishes only active, current-generation evidence on PostgreSQL', {
  skip: !process.env.QIYU_MEMORY_V3_TEST_DATABASE_URL
}, async (t) => {
  const pool = new Pool({ connectionString: process.env.QIYU_MEMORY_V3_TEST_DATABASE_URL });
  const store = new PostgresStore({ pool });
  const accountId = DEVELOPMENT_DATABASE_ACCOUNT_IDS.acct_dev_alice;
  const characterId = randomUUID();
  const assetId = randomUUID();
  const originalMode = process.env.QIYU_MEMORY_V3_MODE;
  const originalAccounts = process.env.QIYU_MEMORY_V3_ACCOUNTS;
  process.env.QIYU_MEMORY_V3_MODE = 'shadow';
  process.env.QIYU_MEMORY_V3_ACCOUNTS = accountId;
  t.after(async () => {
    if (originalMode === undefined) delete process.env.QIYU_MEMORY_V3_MODE;
    else process.env.QIYU_MEMORY_V3_MODE = originalMode;
    if (originalAccounts === undefined) delete process.env.QIYU_MEMORY_V3_ACCOUNTS;
    else process.env.QIYU_MEMORY_V3_ACCOUNTS = originalAccounts;
    await pool.end();
  });
  await authorizedAccount(pool, accountId);
  await pool.query('INSERT INTO account_interaction_controls (account_id) VALUES ($1)', [accountId]);
  await pool.query("INSERT INTO required_notices (account_id, type, notice_version) VALUES ($1, 'AI_IDENTITY', 'v3-test')", [accountId]);
  await pool.query('INSERT INTO characters (account_id, character_id) VALUES ($1, $2)', [accountId, characterId]);
  const scoped = (operation) => store.withAutomaticMemoryTransaction(accountId, ({ client }) => operation(client), { write: true });
  const conversationId = randomUUID();
  const bonsaiSource = randomUUID();
  await pool.query(`INSERT INTO conversations (conversation_id, account_id, character_id, retention_expires_at)
    VALUES ($1, $2, $3, now() + interval '1 day')`, [conversationId, accountId, characterId]);
  await scoped(client => completedSource(client, accountId, conversationId, bonsaiSource, '我喜欢修剪盆景，平时照顾盆景，给盆景造型'));
  await scoped((client) => client.query(`INSERT INTO relationship_assets
    (asset_id, account_id, character_id, type, value_json, display_text, state, activation_actor, automatic_policy_version, automatic_source_message_id)
    VALUES ($1, $2, $3, 'PREFERENCE', '{"fact_key":"v2:interest:bonsai","fact_value":"盆景"}', '喜欢盆景', 'ACTIVE', 'SYSTEM', 'v2', $4)`,
  [assetId, accountId, characterId, bonsaiSource]));
  const due = () => scoped((client) => client.query("UPDATE memory_consolidation_jobs SET due_at = now() - interval '1 second'"));
  const status = () => scoped(async (client) => (await client.query('SELECT state, result_code FROM memory_consolidation_jobs')).rows[0]);
  const recall = () => scoped(async (client) => (await client.query('SELECT summary FROM recallable_memory_topics')).rows);
  const recallTopics = () => store.withAccountTransaction(accountId, (scopedStore) => scopedStore.listMemoryTopicAssets({ accountId, characterId }));
  const recallIndex = () => store.withAccountTransaction(accountId, (scopedStore) => scopedStore.loadMemoryV3Recall({ accountId, characterId }));
  const listTopics = () => store.withAccountTransaction(accountId, (scopedStore) => scopedStore.listMemoryTopics({ accountId, characterId }));
  const revise = (text) => scoped((client) => client.query('UPDATE relationship_assets SET display_text = $2 WHERE asset_id = $1', [assetId, text]));
  const propose = async (sources) => {
    assert.equal(sources[0].asset_id, assetId);
    return { operations: [{ operation: 'BUILD_TOPIC_VIEW', topic_key: 'interests', asset_ids: [assetId] }] };
  };
  const run = (consolidate = propose) => runMemoryConsolidation({ store, accountId, consolidate });

  await due();
  assert.equal(await run(), true);
  assert.deepEqual(await status(), { state: 'COMPLETED', result_code: 'SHADOW_TOPICS_1' });
  assert.deepEqual(await recall(), []);
  assert.deepEqual(await recallTopics(), []);
  assert.deepEqual(await recallIndex(), { topicAssets: [], threads: [] });

  process.env.QIYU_MEMORY_V3_MODE = 'active';
  await revise('喜欢修剪盆景');
  await due();
  await run(async (sources) => {
    await revise('喜欢给盆景造型');
    return propose(sources);
  });
  assert.deepEqual(await status(), { state: 'PENDING', result_code: 'NEW_GENERATION' });
  assert.deepEqual(await recall(), []);

  await due();
  await run();
  assert.deepEqual(await status(), { state: 'COMPLETED', result_code: 'ACTIVE_TOPICS_1' });
  assert.deepEqual(await recall(), [{ summary: '喜欢给盆景造型' }]);
  assert.deepEqual((await recallTopics()).map((item) => item.asset_id), [assetId]);
  assert.deepEqual((await recallIndex()).topicAssets, await recallTopics());
  const [topic] = await listTopics();
  assert.equal(topic.topic_key, 'interests');
  assert.deepEqual(topic.entries.map(({ asset_id, display_text, message_id }) => ({ asset_id, display_text, message_id })),
    [{ asset_id: assetId, display_text: '喜欢给盆景造型', message_id: null }]);
  const ranked = await store.withAccountTransaction(accountId,
    (scopedStore) => rankAssetsForContext(scopedStore, accountId, characterId, '聊聊盆景'));
  assert.deepEqual(ranked.map((item) => item.display_text), ['喜欢给盆景造型']);

  await revise('平时照顾盆景');
  assert.deepEqual(await recallTopics(), []);
  assert.deepEqual((await recallIndex()).topicAssets, []);
  assert.deepEqual(await listTopics(), []);
  await due();
  await run(async (sources) => {
    await scoped((client) => client.query(`UPDATE accounts SET automatic_memory_enabled = false,
      automatic_memory_preference_version = automatic_memory_preference_version + 1 WHERE account_id = $1`, [accountId]));
    return propose(sources);
  });
  assert.deepEqual(await status(), { state: 'CANCELLED', result_code: 'SCOPE_REVOKED' });
  assert.deepEqual(await recall(), []);

  await scoped((client) => client.query('UPDATE accounts SET automatic_memory_enabled = true WHERE account_id = $1', [accountId]));
  const makeEvent = async (text, secondsAgo) => {
    const id = randomUUID();
    const messageId = randomUUID();
    await scoped(async (client) => {
      await completedSource(client, accountId, conversationId, messageId, text, secondsAgo);
      await client.query(`INSERT INTO relationship_assets
        (asset_id, account_id, character_id, type, value_json, display_text, state, activation_actor,
          automatic_policy_version, automatic_source_message_id, valid_until)
        VALUES ($1, $2, $3, 'PREFERENCE', jsonb_build_object('fact_key', 'v2:recent:' || $1::uuid::text, 'fact_value', $4::text),
          $4, 'ACTIVE', 'SYSTEM', 'v2', $5, now() + interval '1 day')`, [id, accountId, characterId, text, messageId]);
    });
    return { id, messageId };
  };
  const planned = await makeEvent('我准备腾讯产品经理面试', 60);
  const done = await makeEvent('我完成了腾讯产品经理面试', 30);
  const other = await makeEvent('我准备网易产品经理面试', 15);
  const listEntries = () => scoped(async (client) => (await client.query(`SELECT thread_id, stage, display_text FROM recallable_memory_thread_entries
    ORDER BY expressed_at, message_id`)).rows);
  const link = (ids) => async () => ({ operations: [{ operation: 'LINK_EVENT', asset_ids: ids }] });

  await due();
  await run(link([planned.id, other.id]));
  assert.equal((await status()).result_code, 'INVALID_OUTPUT');
  assert.deepEqual(await listEntries(), []);

  await revise('平时养盆景');
  await due();
  await run(link([planned.id, done.id]));
  assert.equal((await status()).result_code, 'ACTIVE_TOPICS_0_EVENTS_1');
  const entries = await listEntries();
  assert.deepEqual(entries.map((entry) => entry.stage), ['PLANNED', 'COMPLETED']);
  assert.equal(entries[0].thread_id, entries[1].thread_id);
  const [latestIndex] = (await recallIndex()).threads;
  assert.equal(latestIndex.asset_id, done.id);
  assert.deepEqual(latestIndex.prior_asset_ids, [planned.id]);

  const rankedEvent = await store.withAccountTransaction(accountId,
    (scopedStore) => rankAssetsForContext(scopedStore, accountId, characterId, '聊聊腾讯产品经理面试'));
  assert.equal(rankedEvent[0].asset_id, done.id);
  assert.ok(!rankedEvent.some((asset) => asset.asset_id === planned.id));

  const server = createApp({ store, devFlags: parseDevFlags({ QIYU_DEV_FLAGS: 'LIFE_EVENTS' }) });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const request = (path, token = 'dev-alice-token') => fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`,
    { headers: { authorization: `Bearer ${token}` } });
  const query = `character_id=${characterId}&limit=1`;
  const [threadId] = entries.map((entry) => entry.thread_id);
  const detailPath = `/memory-threads/${threadId}?${query}`;
  const response = await request(`/memory-threads?${query}`);
  assert.equal(response.status, 200);
  const listed = await response.json();
  assert.equal(listed.threads[0].current.asset_id, done.id);
  assert.equal(listed.next_cursor, null);
  const detail = await (await request(detailPath)).json();
  assert.equal(detail.entries[0].message_id, done.messageId);
  assert.equal(detail.next_cursor, done.id);
  const earlier = await (await request(`${detailPath}&cursor=${detail.next_cursor}`)).json();
  assert.equal(earlier.entries[0].message_id, planned.messageId);
  assert.equal(earlier.next_cursor, null);
  process.env.QIYU_MEMORY_V3_ACCOUNTS += `,${DEVELOPMENT_DATABASE_ACCOUNT_IDS.acct_dev_bob}`;
  assert.equal((await request(detailPath, 'dev-bob-token')).status, 404);

  assert.equal(detail.linked_life_event, null);
  const mutate = (path, method, body) => fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`, {
    method, headers: { authorization: 'Bearer dev-alice-token', 'content-type': 'application/json', 'idempotency-key': randomUUID() },
    body: JSON.stringify(body)
  });
  await scoped(async (client) => {
    await client.query("UPDATE accounts SET age_status = 'AGE_PASS' WHERE account_id = $1", [accountId]);
    await client.query("UPDATE required_notices SET state = 'DISPLAYED', displayed_at = now() WHERE account_id = $1", [accountId]);
  });
  const confirmEvent = async (title, messageId) => {
    const id = randomUUID();
    const value = { life_event: { title, event_kind: 'INTERVIEW', domain: 'REAL_LIFE' } };
    await scoped((client) => client.query(`INSERT INTO memory_candidates
      (candidate_id, account_id, character_id, type, normalized_value, display_text, provider, source_message_id)
      VALUES ($1, $2, $3, 'life_event', $4, $5, 'qwen', $6)`, [id, accountId, characterId, value, title, messageId]));
    const confirmation = await mutate(`/memory-candidates/${id}/confirm`, 'POST', { expected_version: 1 });
    const body = await confirmation.json();
    assert.equal(confirmation.status, 201, JSON.stringify(body.error));
    return body.event;
  };
  const detailEvent = async () => (await (await request(detailPath)).json()).linked_life_event;
  await confirmEvent('腾讯产品经理面试', other.messageId);
  await confirmEvent('腾讯技术面试', planned.messageId);
  assert.equal(await detailEvent(), null, 'matching the name or original message alone cannot link a confirmed event');

  const confirmed = await confirmEvent('腾讯产品经理面试', planned.messageId);
  assert.deepEqual(await detailEvent(), { event_id: confirmed.event_id, version: '1' });
  assert.equal((await (await request(`/life-events/${confirmed.event_id}`)).json()).event.status, 'PLANNED');
  const duplicate = await confirmEvent('腾讯产品经理面试', planned.messageId);
  assert.equal(await detailEvent(), null, 'multiple confirmed matches are ambiguous');
  const renamed = await mutate(`/life-events/${duplicate.event_id}`, 'PATCH', { expected_version: 1, title: '腾讯校招面试' });
  assert.equal(renamed.status, 200);
  assert.deepEqual(await detailEvent(), { event_id: confirmed.event_id, version: '1' });
  const deleted = await mutate(`/life-events/${confirmed.event_id}`, 'DELETE', {});
  const deletion = await deleted.json();
  assert.equal(deleted.status, 202, deletion.error?.code);
  assert.equal(deletion.deletion_job.scope, 'LIFE_EVENT');
  assert.ok(deletion.deletion_receipt.targets.some((target) => target.target_type === 'LIFE_EVENT' && target.target_ref === confirmed.event_id));
  assert.equal(await detailEvent(), null);
  // The deleted event and PLANNED stage share a source. The independently
  // grounded COMPLETED stage remains readable until its own source disappears.
  const evidence = await scoped(async client => (await client.query(`SELECT message_id, memory_revoked_at IS NOT NULL AS revoked
    FROM messages WHERE message_id = ANY($1::uuid[])`, [[planned.messageId, done.messageId]])).rows);
  assert.deepEqual(new Map(evidence.map(row => [row.message_id, row.revoked])), new Map([[planned.messageId, true], [done.messageId, false]]));
  assert.deepEqual((await listEntries()).map(entry => entry.stage), ['COMPLETED']);
  const remaining = (await recallIndex()).threads;
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].asset_id, done.id);
  assert.deepEqual(remaining[0].prior_asset_ids, []);
  const afterEventDelete = await (await request(detailPath)).json();
  assert.deepEqual(afterEventDelete.entries.map(entry => entry.message_id), [done.messageId]);
  assert.equal(afterEventDelete.next_cursor, null);

  const fromCompletion = await confirmEvent('腾讯产品经理面试', done.messageId);
  assert.deepEqual(await detailEvent(), { event_id: fromCompletion.event_id, version: '1' });
  await scoped((client) => client.query('DELETE FROM messages WHERE message_id = $1', [done.messageId]));
  assert.deepEqual(await listEntries(), []);
  assert.deepEqual((await recallIndex()).threads, []);
  const unavailable = await request(detailPath);
  assert.equal(unavailable.status, 404);
  assert.equal((await unavailable.json()).error.code, 'RESOURCE_NOT_FOUND');

  const oldAssetId = randomUUID();
  const candidateId = randomUUID();
  const revisionMessage = randomUUID();
  await scoped(async (client) => {
    await completedSource(client, accountId, conversationId, revisionMessage, '我希望你回答详细一点');
    await client.query(`INSERT INTO relationship_assets (asset_id, account_id, character_id, type, value_json, display_text, state, activation_actor)
      VALUES ($1, $2, $3, 'PREFERENCE', '{"fact_key":"communication.response_style","fact_value":"concise"}', '偏好简短回复', 'ACTIVE', 'USER')`,
    [oldAssetId, accountId, characterId]);
    await client.query(`INSERT INTO memory_candidates (candidate_id, account_id, character_id, type, normalized_value, display_text, provider, source_message_id)
      VALUES ($1, $2, $3, 'development_note', '{"fact_key":"communication.response_style","fact_value":"detailed","extraction_model":"fixture"}',
        '我希望你回答详细一点', 'qwen', $4)`, [candidateId, accountId, characterId, revisionMessage]);
  });
  await due();
  await run(async (_sources, pairs) => {
    assert.equal(pairs[0].candidate_id, candidateId);
    return { operations: [{ operation: 'PROPOSE_REVISION', candidate_id: candidateId, asset_id: oldAssetId }] };
  });
  assert.equal((await status()).result_code, 'ACTIVE_TOPICS_0_REVISIONS_1');
  const pending = (await (await request('/memory-candidates')).json()).candidates.find((item) => item.candidate_id === candidateId);
  assert.equal(pending.revision_target.asset_id, oldAssetId);
  assert.equal(pending.revision_target.display_text, '偏好简短回复');
  const post = (body) => fetch(`http://127.0.0.1:${server.address().port}/api/v1/memory-candidates/${candidateId}/confirm`, {
    method: 'POST', headers: { authorization: 'Bearer dev-alice-token', 'content-type': 'application/json', 'idempotency-key': randomUUID() }, body: JSON.stringify(body)
  });
  assert.equal((await post({ expected_version: pending.version })).status, 409);
  assert.equal((await pool.query('SELECT state FROM relationship_assets WHERE asset_id = $1', [oldAssetId])).rows[0].state, 'ACTIVE');
  const accepted = await post({ expected_version: pending.version, accept_revision: true });
  assert.equal(accepted.status, 201);
  const replacement = (await accepted.json()).asset;
  assert.equal(replacement.display_text, '我希望你回答详细一点');
  assert.equal((await pool.query('SELECT state FROM relationship_assets WHERE asset_id = $1', [oldAssetId])).rows[0].state, 'SUPERSEDED');

  const v2Mode = process.env.QIYU_AUTOMATIC_MEMORY_V2;
  const v2Accounts = process.env.QIYU_AUTOMATIC_MEMORY_V2_ACCOUNTS;
  process.env.QIYU_AUTOMATIC_MEMORY_V2 = 'active';
  process.env.QIYU_AUTOMATIC_MEMORY_V2_ACCOUNTS = accountId;
  t.after(() => {
    if (v2Mode === undefined) delete process.env.QIYU_AUTOMATIC_MEMORY_V2;
    else process.env.QIYU_AUTOMATIC_MEMORY_V2 = v2Mode;
    if (v2Accounts === undefined) delete process.env.QIYU_AUTOMATIC_MEMORY_V2_ACCOUNTS;
    else process.env.QIYU_AUTOMATIC_MEMORY_V2_ACCOUNTS = v2Accounts;
  });
  const topicText = '启辰数据分析师面试';
  const texts = [`我准备${topicText}`, `我拿到了${topicText}的录用通知`, `我在准备${topicText}`];
  for (const text of texts) {
    const sent = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/conversations/${conversationId}/messages`, {
      method: 'POST', headers: { authorization: 'Bearer dev-alice-token', 'content-type': 'application/json', 'idempotency-key': randomUUID() },
      body: JSON.stringify({ content: { text }, stream: false })
    });
    assert.ok(sent.ok, `Chat failed with HTTP ${sent.status}`);
  }
  const v2Results = await runAutomaticMemoryBatch({ store, accountId, mode: 'active', extract: async (text) => ({
    modelVersion: 'fixture', candidates: [{ category: 'recent', subject: 'self', assertion: 'explicit', quote: text, topic: topicText }]
  }) });
  assert.deepEqual(v2Results, ['COMPLETED', 'COMPLETED', 'COMPLETED']);
  const pendingStages = (await (await request('/memory-candidates')).json()).candidates
    .filter(item => texts.includes(item.display_text) && item.normalized_value?.extraction_policy === 'v2');
  assert.equal(pendingStages.length, 2, 'two stages and a rephrasing require two individual decisions');
  assert.deepEqual(pendingStages.map(item => item.display_text).sort(), texts.slice(0, 2).sort());
  assert.ok(!(await (await request('/relationship-assets')).json()).assets.some(item => texts.includes(item.display_text)));
  for (const candidate of pendingStages) {
    assert.equal(candidate.normalized_value.source_id, candidate.source_message_id);
    const confirmation = await mutate(`/memory-candidates/${candidate.candidate_id}/confirm`, 'POST', { expected_version: candidate.version });
    assert.equal(confirmation.status, 201);
    const { asset } = await confirmation.json();
    assert.equal(asset.origin, 'USER_CONFIRMED');
    assert.equal(asset.source_candidate_id, candidate.candidate_id);
  }
  const assets = await scoped(async (client) => (await client.query(`SELECT asset_id, value_json->>'fact_key' AS key FROM relationship_assets
    WHERE state = 'ACTIVE' AND display_text = ANY($1) AND activation_actor = 'USER' AND automatic_source_message_id IS NULL
      ORDER BY created_at, asset_id`, [texts])).rows);
  assert.equal(assets.length, 2, 'both stages must become separate V2 assets with a stable event name');
  assert.ok(assets.every((asset) => /^v2:recent:event:[0-9a-f]{64}$/.test(asset.key)));
  assert.notEqual(assets[0].key, assets[1].key);
  await due();
  await run(link(assets.map((asset) => asset.asset_id)));
  const latestStages = (await listEntries()).filter((entry) => entry.display_text.includes(topicText));
  assert.deepEqual(latestStages.map((entry) => entry.stage), ['PLANNED', 'COMPLETED']);
  assert.equal(latestStages[0].thread_id, latestStages[1].thread_id);
  const source = pendingStages.find(item => item.display_text === texts[1]);
  const [currentThread] = (await recallIndex()).threads;
  const expectedStages = assets.map(asset => asset.asset_id).sort();
  assert.deepEqual([currentThread.asset_id, ...currentThread.prior_asset_ids].sort(), expectedStages);
  // Change one dependency at a time inside the isolated transaction. The
  // independent stage must remain available, even if the text is unchanged.
  await scoped(async client => {
    const { rows: [access] } = await client.query(`SELECT current_user AS role,
      has_table_privilege('confirmed_v2_event_sources', 'SELECT') AS readable,
      has_table_privilege('confirmed_v2_event_sources', 'INSERT,UPDATE,DELETE') AS writable`);
    assert.deepEqual(access, { role: 'qiyu_app', readable: true, writable: false });
    const visible = async () => (await client.query(
      'SELECT asset_id FROM confirmed_v2_event_sources WHERE asset_id = ANY($1::uuid[])', [expectedStages])).rows;
    assert.deepEqual((await visible()).map(row => row.asset_id).sort(), expectedStages);
    await client.query("SELECT set_config('app.character_id', $1, true)", [randomUUID()]);
    assert.deepEqual(await visible(), [], 'RLS rejects other characters even when both asset ids are known');
    await client.query("SELECT set_config('app.character_id', '', true)");
    for (const [sql, id] of [
      ["UPDATE memory_candidates SET state='CONFIRMED_EDITED' WHERE candidate_id=$1", source.candidate_id],
      ["UPDATE memory_candidates SET normalized_value='{}' WHERE candidate_id=$1", source.candidate_id],
      ['UPDATE messages SET content_ciphertext=content_ciphertext WHERE message_id=$1', source.source_message_id],
      ['UPDATE messages SET memory_revoked_at=now() WHERE message_id=$1', source.source_message_id],
      ["UPDATE messages SET retention_expires_at=now() - interval '1 second' WHERE message_id=$1", source.source_message_id],
      ['UPDATE automatic_memory_jobs SET preference_version=preference_version + 1 WHERE message_id=$1', source.source_message_id]
    ]) {
      await client.query('SAVEPOINT invalid_source');
      assert.equal((await client.query(sql, [id])).rowCount, 1);
      const { rows } = await client.query('SELECT stage FROM recallable_memory_thread_entries WHERE thread_id=$1', [latestStages[0].thread_id]);
      assert.deepEqual(rows, [{ stage: 'PLANNED' }], sql);
      await client.query('ROLLBACK TO SAVEPOINT invalid_source');
      await client.query('RELEASE SAVEPOINT invalid_source');
    }
  });
  await store.withAutomaticMemoryTransaction(DEVELOPMENT_DATABASE_ACCOUNT_IDS.acct_dev_bob, async ({ client }) => {
    const { rows } = await client.query('SELECT asset_id FROM confirmed_v2_event_sources WHERE asset_id=ANY($1::uuid[])', [expectedStages]);
    assert.deepEqual(rows, [], 'another account cannot read confirmed sources through the view');
  });
  assert.deepEqual((await listEntries()).map(entry => entry.stage), ['PLANNED', 'COMPLETED']);
});
