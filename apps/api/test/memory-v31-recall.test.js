'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DevelopmentStore } = require('../src/domain/store');
const { deriveEpisodeCandidate } = require('../src/domain/episode-memory');
const { journalSourceResolver } = require('../src/domain/interaction-journal-sources');
const { contextBridge, groundedSummary } = require('../src/domain/memory-quality');
const { eventSignal } = require('../src/domain/memory-v3-events');
const { runMemoryConsolidation } = require('../src/domain/memory-v3-consolidation');
const { messageMemoryReferences } = require('../src/domain/memory-reference-service');
const { rankAssetsForContext } = require('../src/app');

const accountId = 'acct_dev_alice', characterId = 'c';
const story = '在我们的故事里，今天一起去了旧书店，约好下周再来';
const outing = '今天我和同事一起去了旧书店';
const chat = '我们上次聊过旅行';
const ambiguous = '今天我们一起去了旧书店';
function fixture() {
  const store = new DevelopmentStore();
  store.characters.set(characterId, { account_id: accountId, status: 'ACTIVE' });
  store.conversations.set('conv', { account_id: accountId, character_id: characterId });
  store.loadMemoryV3Recall = async () => ({ topicAssets: [], threads: [] });
  return store;
}
function asset(store, id, text, patch = {}) {
  const row = { asset_id: id, account_id: accountId, character_id: characterId, type: 'preference', display_text: text,
    version: 1, state: 'ACTIVE', index_state: 'PENDING', created_at: '2026-01-01', ...patch };
  store.assets.set(id, row);
  return row;
}
function active(t) {
  for (const [key, value] of Object.entries({ QIYU_MEMORY_V3_MODE: 'active', QIYU_MEMORY_V3_ACCOUNTS: accountId, QIYU_MEMORY_V3_RECALL: 'on' })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
}

test('T06 episodes distinguish real companions, chat, story and ambiguous participants', () => {
  for (const [text, expected] of [[story, 'FICTIONAL_SHARED'], [outing, 'REAL_LIFE'], [chat, 'CHAT_INTERACTION'], [ambiguous, 'UNKNOWN']]) {
    const candidate = deriveEpisodeCandidate({ text, characterId });
    assert.equal(candidate?.normalized_value.semantic_domain, expected);
    assert.equal(candidate.normalized_value.clarification_required, expected === 'UNKNOWN');
    if (text === story) assert.match(candidate.display_text, /故事里的经历/);
  }
  for (const input of [{ text: story, domain: 'FICTION' }, { text: '如果今天我和同事一起去了旧书店' },
    { text: '同事说今天我们一起去了旧书店' }, { text: '今天我没和同事一起去了旧书店' }]) {
    assert.equal(deriveEpisodeCandidate({ ...input, characterId }), null);
  }
});

test('T17 private journal rejects stories, unclear participation and third-party outings in both source forms', () => {
  const store = fixture();
  const resolve = journalSourceResolver(store, { accountId, characterId });
  for (const text of [story, outing, ambiguous, '在故事里我们去了公园']) {
    store.messages.set('msg', { actor: 'USER', text, conversation_id: 'conv' });
    assert.equal(resolve('MESSAGE', 'msg'), null);
    asset(store, 'a', '关系情节：' + text, { type: 'relationship_episode', value: { text } });
    assert.equal(resolve('RELATIONSHIP_ASSET', 'a'), null);
  }
  asset(store, 'a', '旧书店', { type: 'life_event', value: { life_event: { domain: 'FICTIONAL_SHARED' } } });
  store.lifeEvents.set('e', { account_id: accountId, character_id: characterId, version: 1, domain: 'FICTIONAL_SHARED',
    title: '旧书店', current_asset_id: 'a', asset_version: 1 });
  assert.equal(resolve('LIFE_EVENT', 'e'), null);
  assert.equal(resolve('RELATIONSHIP_ASSET', 'a'), null);
  store.messages.set('msg', { actor: 'USER', text: chat, conversation_id: 'conv' });
  assert.equal(resolve('MESSAGE', 'msg').text, chat);
});

test('T06 confirmed fiction only participates in explicit story continuation', async () => {
  const store = fixture();
  const candidate = deriveEpisodeCandidate({ text: story, characterId });
  asset(store, 's', candidate.display_text, { type: candidate.type, value: candidate.normalized_value });
  assert.deepEqual(await rankAssetsForContext(store, accountId, characterId, '我现实中去过旧书店吗'), []);
  assert.equal((await rankAssetsForContext(store, accountId, characterId, '继续我们旧书店的故事'))[0]?.asset_id, 's');
});

test('T09 historical snippets preserve attribution and polarity as one unit or drop the entire quote', () => {
  for (const tail of ['这是同事说的，我本人不喝。', '刚才说的是反话。', '这是个假设。', '这是故事里的我。']) {
    const text = '我喜欢喝咖啡'.padEnd(125 - tail.length, '啊') + tail;
    const messages = [{ message_id: 'first', actor: 'USER', text }, ...Array.from({ length: 20 }, () => ({ actor: 'USER', text: '好' }))];
    const [excerpt] = contextBridge(messages, 20, '喜欢喝咖啡');
    assert.ok(!excerpt || excerpt.text === text);
    const summary = groundedSummary(JSON.stringify({ excerpts: [{ message_id: 'first', quote: '喜欢喝咖啡' }] }), messages);
    assert.ok(summary.endsWith(text));
  }
});

test('T10 overlapping Chinese terms recover an early entity across 62 messages', () => {
  const messages = Array.from({ length: 62 }, (_, i) => ({ message_id: 'm' + i, actor: 'USER', text: i ? '聊点别的' : '团团去体检' }));
  assert.equal(contextBridge(messages, 20, '那团团后来怎样了？')[0].source_message_id, 'm0');
});

test('T10 a previously expired automatic asset cannot return when the application clock steps back',async t=>{
  active(t);
  const base=Date.parse('2026-12-25T12:12:13.739Z');
  t.mock.timers.enable({apis:['Date'],now:base});
  const store=fixture();
  asset(store,'temporary','我喜欢给盆景造型',{origin:'AUTOMATIC',valid_until:new Date(base+5000).toISOString()});
  asset(store,'unrelated','我喜欢给盆景拍照');
  const ids=async()=> (await rankAssetsForContext(store,accountId,characterId,'聊聊盆景')).map(a=>a.asset_id).sort();
  assert.deepEqual(await ids(),['temporary','unrelated']);
  t.mock.timers.setTime(base+5000);
  assert.deepEqual(await ids(),['unrelated']);
  t.mock.timers.setTime(base+3500);
  assert.deepEqual(await ids(),['unrelated']);
});

test('T10 exact early evidence survives lexical fallback, failed embeddings and irrelevant vectors under byte limit', async t => {
  active(t);
  const store = fixture();
  asset(store, 'early', '我喜欢给盆景造型');
  for (let i = 1; i <= 12; i++) asset(store, 'late' + i, '我喜欢不同的颜色' + i, { created_at: '2026-01-02' });
  const query = '聊聊盆景';
  const rank = provider => rankAssetsForContext(store, accountId, characterId, query, provider);
  assert.equal((await rank())[0]?.asset_id, 'early');
  store.assets.get('late1').index_state = 'READY';
  assert.equal((await rank({ embed: async () => { throw new Error('offline'); } }))[0]?.asset_id, 'early');
  assert.equal((await rank({ embed: async () => new Promise(() => {}) }))[0]?.asset_id, 'early');
  store.rankActiveAssetsByVector = async () => [{ asset_id: 'late1', score: 0.00001 }, { asset_id: 'early', score: 0.3 }];
  assert.deepEqual((await rank({ embed: async () => [1, 0] })).map(item => item.asset_id), ['early']);
  store.assets.get('early').deleted_at = '2026-01-03';
  assert.deepEqual(await rank({ embed: async () => [1, 0] }), []);
});

test('T10 budget includes escaped text plus automatic origin and expiration, while retaining the boundary', async t => {
  active(t);
  const store = fixture();
  asset(store, 'b', '不要提前任', { type: 'boundary' });
  asset(store, 'target', '盆景造型');
  for (let index = 0; index < 20; index++) {
    asset(store, 'related-' + index, '盆景' + '"'.repeat(85) + index, { origin: 'AUTOMATIC', valid_until: '2099-01-01' });
  }
  const [boundary, ...included] = await rankAssetsForContext(store, accountId, characterId, '聊聊盆景造型');
  assert.equal(boundary.asset_id, 'b');
  assert.equal(included[0].asset_id, 'target');
  assert.ok(included.length > 1 && included.length < 20);
  const payload = included.map(({ asset_id, type, display_text, version, origin, valid_until }) =>
    ({ asset_id, type, display_text, version, origin, valid_until }));
  assert.ok(Buffer.byteLength(JSON.stringify(payload)) <= 1200);
});

test('T11 locate the 21st thread by an older stage and use only the requested valid round', async t => {
  active(t);
  const store = fixture();
  const threads = Array.from({ length: 20 }, (_, index) => {
    const id = 'other' + index;
    asset(store, id, '我准备星辰' + index + '产品面试');
    return { asset_id: id, asset_version: '1' };
  });
  asset(store, 'round', '我完成了木棉产品面试的第一轮');
  asset(store, 'offer', '我收到了木棉产品面试的录用通知');
  threads.push({ asset_id: 'offer', asset_version: '1', prior_asset_ids: ['round'], prior_asset_versions: ['1'] });
  store.loadMemoryV3Recall = async ({ matchedAssetIds }) => {
    assert.ok(matchedAssetIds.includes('round'));
    return { topicAssets: [], threads };
  };
  const ids = async query => (await rankAssetsForContext(store, accountId, characterId, query)).map(row => row.asset_id);
  assert.deepEqual(await ids('木棉产品面试第一轮怎么样'), ['round']);
  assert.deepEqual(await ids('木棉产品面试后来怎么样了'), ['offer']);
  assert.deepEqual(await ids('木棉产品面试第二轮怎么样'), []);
  threads.at(-1).prior_asset_versions[0] = '2';
  assert.deepEqual(await ids('木棉产品面试第一轮怎么样'), []);
});

test('T11 keep interview progress distinct from acceptance, hiring or cancellation', () => {
  for (const [text, stage, progress] of [
    ['我正在准备甲方产品面试', 'PLANNED', 'PREPARING'],
    ['我完成了甲方产品面试的第一轮', 'IN_PROGRESS', 'ROUND_COMPLETED'],
    ['我完成了甲方产品面试', 'COMPLETED', 'INTERVIEW_FINISHED'],
    ['我收到了甲方产品面试的录用通知', 'COMPLETED', 'OFFER_RECEIVED'],
    ['我接受了甲方产品面试的录用通知', 'COMPLETED', 'OFFER_ACCEPTED'],
    ['我拒绝了甲方产品面试的录用通知', 'COMPLETED', 'OFFER_DECLINED'],
    ['我取消了甲方产品面试', 'CANCELLED', 'INTERVIEW_CANCELLED']
  ]) {
    const signal = eventSignal({ message_id: 'm', topic_key: 'recent', display_text: text });
    assert.deepEqual([signal?.anchor, signal?.stage, signal?.progress], ['甲方产品面试', stage, progress]);
  }
});

test('T11 prefer latest or requested historical evidence, withhold ambiguous companies and stale versions', async t => {
  active(t);
  const store = fixture();
  const threads = [];
  for (const company of ['甲方', '乙方']) {
    asset(store, company + '1', '我准备' + company + '产品面试');
    asset(store, company + '2', '我完成了' + company + '产品面试');
    asset(store, company + '3', '我拒绝了' + company + '产品面试的录用通知');
    threads.push({ asset_id: company + '3', asset_version: '1', prior_asset_ids: [company + '2', company + '1'] });
  }
  store.loadMemoryV3Recall = async () => ({ topicAssets: [], threads });
  const ids = async (query, context = []) => (await rankAssetsForContext(store, accountId, characterId, query, null, context)).map(row => row.asset_id);
  assert.deepEqual(await ids('甲方产品面试最初怎么准备的'), ['甲方1']);
  assert.deepEqual(await ids('甲方产品面试后来呢'), ['甲方3']);
  assert.deepEqual(await ids('后来呢'), []);
  assert.deepEqual(await ids('后来呢', [{ actor: 'USER', text: '我说的是乙方产品面试' }]), ['乙方3']);
  threads[1].asset_version = '2';
  assert.deepEqual(await ids('乙方产品面试后来呢'), []);
});

test('T12 recalled asset and displayed source reject a different role, unresolved conflict, refused or revoked message', async t => {
  active(t);
  const store = fixture();
  const saved = asset(store, 'a', '我喜欢盆景', { automatic_source_message_id: 'm', origin: 'AUTOMATIC' });
  const message = { actor: 'USER', text: '我喜欢盆景', message_id: 'm', conversation_id: 'conv' };
  store.messages.set('m', message);
  store.messageMemoryRefs.set('snapshot', { account_id: accountId, character_id: characterId, message_id: 'reply',
    refs_json: { refs: [{ kind: 'ASSET', id: 'a', version: 1 }] } });
  const resolve = () => messageMemoryReferences({ store, accountId, messageId: 'reply' }).references[0];
  const rank = () => rankAssetsForContext(store, accountId, characterId, '盆景');
  assert.equal(resolve().available, true);
  assert.equal((await rank()).length, 1);
  for (const [target, name, change] of [[saved, 'character_id', 'other'], [saved, 'fact_conflict', 'OPEN'],
    [saved, 'fact_conflict', 'RESOLVED_NEW'], [message, 'memory_revoked_at', '2026-03-01'], [message, 'memory_refused', true]]) {
    const old = target[name];
    target[name] = change;
    assert.equal(resolve().available, false);
    assert.equal(resolve().display_text, undefined);
    assert.deepEqual(await rank(), []);
    target[name] = old;
  }
});

test('T19 consolidation with a default or unverified permission never reaches input assembly', async t => {
  active(t);
  for (const source of ['DEFAULT', 'LEGACY', undefined]) {
    const job = { account_id: accountId, character_id: characterId, automatic_memory_enabled: true,
      automatic_memory_preference_source: source, automatic_memory_preference_version: 1, account_status: 'OPEN',
      character_status: 'ACTIVE', state: 'PENDING', mode: 'active', covered_asset_ids: [], covered_candidate_ids: [] };
    const calls = [];
    const client = { async query(sql, params) {
      calls.push({ sql, params });
      if (calls.length === 1) return { rows: [job] };
      return { rows: [] };
    } };
    const store = { withAutomaticMemoryTransaction: (_, work) => work({ client }) };
    let outward = 0;
    await runMemoryConsolidation({ store, accountId, consolidate: async () => { outward++; } });
    assert.equal(outward, 0);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls.at(-1).params.slice(-2), ['CANCELLED', 'SCOPE_REVOKED']);
  }
});
