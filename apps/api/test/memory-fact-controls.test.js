'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DevelopmentStore } = require('../src/domain/store');
const { deriveFactCandidate, explicitFact } = require('../src/domain/memory-quality');
const { decideAutomaticMemory } = require('../src/domain/automatic-memory-policy');
const { createApp } = require('../src/app');
const { applyMemoryFactControls, factRecallFilter, keepOriginalFact, isFactBlocked, validFactSource,
  sameFact, normalizeFact } = require('../src/domain/memory-fact-controls');

const accountId = 'acct_dev_alice';
const characterId = 'character_one';
const scope = { account_id: accountId, character_id: characterId };
const expires = '2099-01-01T00:00:00Z';

test('T01 旧候选的喝咖啡与饮品白名单同值，拒绝不误伤其他人或相反值', () => {
  const rejected = { ...scope, state: 'REJECTED', normalized_value: { fact_key: 'user.preference:喝咖啡', fact_value: 'like' } };
  const options = { accountId, characterId, enabled: true, text: '我喜欢喝咖啡', candidates: [rejected] };
  assert.equal(decideAutomaticMemory(options).action, 'REJECTED');
  assert.equal(decideAutomaticMemory({ ...options, characterId: 'other' }).action, 'AUTOMATIC');
  assert.equal(decideAutomaticMemory({ ...options, accountId: 'other' }).action, 'AUTOMATIC');
  assert.equal(decideAutomaticMemory({ ...options, text: '我喜欢喝茶' }).action, 'AUTOMATIC');
  const opposite = { ...rejected, normalized_value: { ...rejected.normalized_value, fact_value: 'dislike' } };
  assert.equal(decideAutomaticMemory({ ...options, candidates: [opposite] }).action, 'AUTOMATIC');
});

test('T01 包装文本和同义表达进入同一饮品维度，反向表达保留极性', () => {
  for (const text of ['你提到：“我喜欢喝咖啡”', '我爱喝咖啡', '我喜欢咖啡', '我现在不喜欢咖啡']) {
    const fact = explicitFact(text);
    assert.equal(fact?.key, 'user.preference.drink:coffee', text);
    assert.equal(fact.value, text.includes('不喜欢') ? 'dislike' : 'like');
  }
});

test('T04 明确现居地更正可识别，过去、他人、条件和虚构排除', () => {
  for (const text of ['更正一下，我现在住苏州', '我住在苏州', '我已经搬到苏州了', '我搬到苏州了']) {
    assert.equal(deriveFactCandidate(text)?.normalized_value.fact_value, '苏州', text);
  }
  for (const text of ['以前我住在杭州', '我住在杭州过', '如果我搬到苏州', '我朋友说“我住在杭州”', '在故事里我住在杭州', '我住在哪里', '我住在杭州，请不要保存']) {
    assert.equal(deriveFactCandidate(text), null, text);
  }
});

test('T05 一次性回答请求仅当轮使用，长期要求可提议修订', () => {
  assert.equal(deriveFactCandidate('这次详细点'), null);
  assert.equal(deriveFactCandidate('今后都详细点')?.normalized_value.fact_key, 'communication.response_style');
  assert.equal(deriveFactCandidate('今后都详细点')?.normalized_value.fact_value, 'detailed');
});

function setup(previous = '我住在杭州', proposed = '我住在苏州') {
  const store = new DevelopmentStore();
  const account = store.account(accountId);
  account.age_status = 'AGE_PASS';
  account.required_notice.state = 'DISPLAYED';
  account.required_notice.displayed_at = new Date().toISOString();
  const conversation = { ...scope, conversation_id: 'conv', status: 'OPEN', retention_expires_at: expires };
  store.characters.set(characterId, { ...scope, status: 'ACTIVE' });
  const message = { message_id: 'source', conversation_id: 'conv', actor: 'USER', text: proposed, source_version: '1', safety_level: 'R0', retention_expires_at: expires };
  const asset = { ...scope, asset_id: 'old', state: 'ACTIVE', type: 'development_note', origin: 'USER_CONFIRMED', version: 3, display_text: previous, value: { text: previous } };
  const candidate = { ...scope, candidate_id: 'new', source_message_id: 'source', state: 'CANDIDATE', type: 'development_note', version: 2, expires_at: expires, display_text: proposed, normalized_value: { text: proposed } };
  store.conversations.set('conv', conversation);
  store.messages.set('source', message);
  store.assets.set('old', asset);
  store.candidates.set('new', candidate);
  return { store, conversation, message, candidate, asset };
}

test('确认候选必须真正展示当前版本告知，仅有时间戳不授权也不改变资产', async t => {
  const { store, candidate, asset } = setup();
  store.account(accountId).required_notice.state = 'DUE';
  const post = await api(t, store);
  const result = await post({ expected_version: candidate.version });
  assert.equal(result.status, 428);
  assert.equal(candidate.state, 'CANDIDATE');
  assert.equal(asset.state, 'ACTIVE');
  assert.equal(store.assets.size, 1);
});

async function api(t, store) {
  const server = createApp({ store });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  let key = 0;
  return async (body, path = '/memory-candidates/new/confirm', method = 'POST') => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`, {
      method, headers: { authorization: 'Bearer dev-alice-token', 'content-type': 'application/json', 'idempotency-key': `fact-${++key}` },
      body: JSON.stringify(body)
    });
    return { status: response.status, ...await response.json() };
  };
}

test('T14 已确认的具名事件允许补充结果待定，换比赛、换主体或换进展不得沿用旧授权', async t => {
  const { store, asset } = setup('我完成了银砚桥结构模型比赛');
  const digest = require('node:crypto').createHash('sha256').update(JSON.stringify(['银砚桥结构模型比赛', 'COMPLETED', null])).digest('hex');
  asset.value = { fact_key: 'v2:recent:event:' + digest, fact_value: 'COMPLETED', extraction_model: 'synthetic' };
  const request = await api(t, store);
  const revise = (row, display_text) => request({ expected_version: row.version, display_text }, '/relationship-assets/' + row.asset_id, 'PATCH');
  for (const text of ['金砚桥结构模型比赛已经结束，结果尚未公布', '同事的银砚桥结构模型比赛已经结束，结果尚未公布',
    '我准备银砚桥结构模型比赛', '我取消了银砚桥结构模型比赛', '银砚桥结构模型比赛已经结束，我喜欢爬山']) {
    const rejected = await revise(asset, text);
    assert.equal(rejected.error.code, 'MEMORY_REVISION_CHANGED');
    assert.equal(asset.state, 'ACTIVE');
  }
  const updated = await revise(asset, '银砚桥结构模型比赛已经结束，结果尚未公布');
  assert.equal(updated.status, 200);
  assert.equal(updated.revision.value.fact_key, asset.value.fact_key);
  assert.equal(updated.revision.value.fact_value, 'COMPLETED');
  assert.equal(updated.revision.value.extraction_model, undefined);
  assert.equal(updated.revision.origin, 'USER_CONFIRMED');
  assert.equal(asset.state, 'SUPERSEDED');
  assert.equal((await revise(updated.revision, '我喜欢爬山')).error.code, 'MEMORY_REVISION_CHANGED');
});

test('T14 编辑自动偏好为爱好不能继承旧事实键或替换授权', async (t) => {
  const { store, asset, candidate } = setup('沟通偏好：回答更直接', '我希望你回答详细一点');
  asset.origin = 'AUTOMATIC';
  asset.value = { fact_key: 'communication.response_style', fact_value: 'direct' };
  candidate.normalized_value = { fact_key: 'communication.response_style', fact_value: 'detailed' };
  const request = await api(t, store);
  const draft = { expected_version: 2, display_text: '我喜欢爬山', normalized_value: candidate.normalized_value };
  const invalid = await request({ ...draft, accept_revision: true, replace_asset_id: 'old', expected_asset_version: 3 }, '/memory-candidates/new/confirm-edited');
  assert.equal(invalid.status, 409, JSON.stringify(invalid));
  assert.equal(invalid.error.code, 'MEMORY_REVISION_CHANGED');
  assert.equal(candidate.state, 'CANDIDATE');
  const saved = await request(draft, '/memory-candidates/new/confirm-edited');
  assert.equal(saved.status, 201, JSON.stringify(saved));
  assert.match(saved.asset.value.fact_key, /爬山/);
  assert.equal(asset.state, 'ACTIVE');
  assert.equal(saved.asset.supersedes_asset_id, undefined);
});

test('T04 显式替换核验旧资产及候选版本，过时提交无副作用', async (t) => {
  const { store, asset, candidate } = setup();
  const request = await api(t, store);
  const draft = { expected_version: 2, accept_revision: true, replace_asset_id: 'old', expected_asset_version: 3 };
  for (const change of [{ expected_version: 1 }, { expected_asset_version: 1 }, { replace_asset_id: 'missing' }, { accept_revision: false }]) {
    const result = await request({ ...draft, ...change });
    assert.equal(result.status, 409, JSON.stringify(result));
    assert.equal(asset.state, 'ACTIVE');
    assert.equal(candidate.state, 'CANDIDATE');
  }
  const result = await request(draft);
  assert.equal(result.status, 201, JSON.stringify(result));
  assert.equal(result.asset.supersedes_asset_id, 'old');
  assert.equal(asset.state, 'SUPERSEDED');
  assert.equal(asset.superseded_by, result.asset.asset_id);
});

test('T01 删除阻断跨原句、旧键和 V2 结果，不会把相反值或虚构主体当成同值', () => {
  const { store, asset } = setup('我喜欢喝茶');
  asset.state = 'DELETED';
  const blocked = (item) => isFactBlocked(store, accountId, characterId, item);
  assert.ok(blocked('我爱喝茶'));
  assert.ok(blocked({ key: 'user.preference.drink:tea', value: 'like', quote: '茶' }));
  assert.ok(!blocked('我讨厌茶'));
  assert.ok(!blocked('我喜欢咖啡'));
  assert.ok(!sameFact({ display_text: '我喜欢喝茶', domain: 'FICTION' }, asset));
  assert.ok(!sameFact({ display_text: '我喜欢喝茶', subject: 'OTHER' }, asset));
  assert.equal(normalizeFact({ display_text: '我喜欢喝茶', normalized_value: { semantic_domain: 'FICTIONAL_SHARED' } }), null);
});

test('T02 同句拒记禁止整句提取，不误撤前一条独立记录', () => {
  const { store, conversation, candidate, message } = setup();
  const current = { ...message, message_id: 'now', text: '我住在杭州，请不要保存' };
  const result = applyMemoryFactControls(store, accountId, conversation, current);
  assert.ok(result.refused);
  assert.ok(current.memory_refused);
  assert.deepEqual(result.blockedSourceIds, ['now']);
  assert.equal(candidate.state, 'CANDIDATE');
  assert.ok(!message.memory_refused);
});

test('T02 下一句拒记撤回上一轮的候选和助手复述，拒绝迟到写入，已保存项留待用户删除', () => {
  const { store, conversation, candidate, message, asset } = setup();
  asset.automatic_source_message_id = message.message_id;
  const reply = { conversation_id: 'conv', message_id: 'assistant', actor: 'ASSISTANT', text: '你刚搬到苏州', memory_turn: { source_id: 'source' } };
  store.messages.set(reply.message_id, reply);
  const current = { ...message, message_id: 'now', text: '刚才那句别记' };
  store.messages.set(current.message_id, current);
  const result = applyMemoryFactControls(store, accountId, conversation, current);
  assert.deepEqual(result.savedAssetIds, ['old']);
  assert.ok(message.memory_refused);
  assert.ok(reply.memory_refused);
  assert.equal(candidate.state, 'REJECTED');
  assert.equal(candidate.rejection_undo_until, null);
  assert.equal(validFactSource(store, candidate), false);
  assert.equal(asset.state, 'ACTIVE');
  assert.deepEqual(applyMemoryFactControls(store, accountId, conversation, current), result);
  assert.equal(candidate.version, 3);
});

test('T02 不明确指代先暂停当前上下文，另一会话不受影响', () => {
  const { store, conversation, message } = setup();
  const other = { ...message, message_id: 'elsewhere', conversation_id: 'another' };
  store.messages.set(other.message_id, other);
  const result = applyMemoryFactControls(store, accountId, conversation, { ...message, message_id: 'now', text: '那个别记' });
  assert.ok(result.ambiguous);
  assert.ok(message.memory_refused);
  assert.ok(!other.memory_refused);
});

for (const state of ['ABSENT', 'CANDIDATE', 'REJECTED', 'EXPIRED_7', 'EXPIRED_30']) {
  test('T15 候选 ' + state + ' 时住址仍未决，明确保留有效原值后解除', () => {
    const { store, conversation, message, asset, candidate } = setup();
    if (state === 'ABSENT') store.candidates.clear();
    if (state.startsWith('EXPIRED')) candidate.expires_at = new Date(Date.now() - Number(state.slice(8)) * 86400000).toISOString();
    candidate.state = state.startsWith('EXPIRED') ? 'EXPIRED' : state;
    const now = factRecallFilter(store, accountId, characterId, message.text);
    assert.ok(!now.allowAsset(asset));
    assert.ok(!now.allowMessage({ actor: 'USER', text: '我住在杭州' }));
    assert.ok(!now.allowMessage({ actor: 'ASSISTANT', text: '在杭州怎么样' }));
    applyMemoryFactControls(store, accountId, conversation, message);
    assert.equal(asset.fact_conflict, 'OPEN');
    assert.doesNotMatch(JSON.stringify(asset), /苏州/);
    const later = factRecallFilter(store, accountId, characterId, '我住在哪里？');
    assert.ok(!later.allowAsset(asset));
    assert.ok(!later.allowMessage(message));
    assert.ok(later.suppressSummary);
    assert.ok(keepOriginalFact(store, asset));
    assert.ok(factRecallFilter(store, accountId, characterId, '').allowAsset(asset));
    assert.ok(!keepOriginalFact(store, asset));
  });
}

test('T15 已删除、过期、被替换的旧值不可通过保留原记录复活', () => {
  const { store, asset } = setup();
  for (const extra of [{ state: 'DELETED' }, { state: 'SUPERSEDED' }, { valid_until: '2020-01-01T00:00:00Z' }]) {
    assert.equal(keepOriginalFact(store, { ...asset, ...extra, fact_conflict: 'OPEN' }), false);
  }
});

test('T04 普通确认保留两个互斥资产，明确选回后只读当前值', async (t) => {
  const { store, asset } = setup();
  const request = await api(t, store);
  const result = await request({ expected_version: 2 });
  assert.equal(result.status, 201);
  assert.equal(asset.state, 'ACTIVE');
  const current = factRecallFilter(store, accountId, characterId, '');
  assert.equal([...store.assets.values()].filter(current.allowAsset).length, 0);
  const selected = await request({ expected_version: 3, action: 'KEEP_ORIGINAL' }, '/relationship-assets/old/resolve-conflict');
  assert.equal(selected.status, 200, JSON.stringify(selected));
  assert.deepEqual([...store.assets.values()].filter(factRecallFilter(store, accountId, characterId, '').allowAsset), [asset]);
});

test('T14 带 V3 修订目标的编辑换事必须脱离替换授权，独立确认不触碰原记录', async (t) => {
  const { store, asset, candidate } = setup('我希望你回答简洁一点', '我希望你回答详细一点');
  candidate.v3_revision = { asset_id: 'old', asset_version: '3', message_version: '1' };
  const request = await api(t, store);
  const draft = { expected_version: 2, display_text: '我喜欢爬山' };
  const path = '/memory-candidates/new/confirm-edited';
  assert.equal((await request({ ...draft, accept_revision: true }, path)).status, 409);
  const fresh = await request(draft, path);
  assert.equal(fresh.status, 201);
  assert.equal(fresh.candidate.v3_revision, undefined);
  assert.equal(asset.state, 'ACTIVE');
  assert.match(fresh.asset.value.fact_key, /爬山/);
});

test('T05 两个设备同时显式替换同一目标，只有一个成功', async (t) => {
  const { store, candidate } = setup('我希望你回答简洁一点', '今后都详细点');
  store.candidates.set('parallel', { ...candidate, candidate_id: 'parallel' });
  const request = await api(t, store);
  const draft = { expected_version: 2, accept_revision: true, replace_asset_id: 'old', expected_asset_version: 3 };
  const results = await Promise.all([request(draft), request(draft, '/memory-candidates/parallel/confirm')]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  assert.equal([...store.assets.values()].filter((row) => row.state === 'ACTIVE').length, 1);
  assert.equal([...store.candidates.values()].filter((row) => row.state === 'CANDIDATE').length, 1);
});

test('T14 服务端预览换事后不再提供旧替换目标，预览无写入', async (t) => {
  const { store, asset, candidate } = setup('我希望你回答简洁一点', '我希望你回答详细一点');
  const request = await api(t, store);
  const preview = await request({ expected_version: 2, preview_only: true, display_text: '我喜欢爬山' }, '/memory-candidates/new/confirm-edited');
  assert.equal(preview.status, 200);
  assert.equal(preview.preview.changed_dimension, true);
  assert.deepEqual(preview.preview.conflicts_with, []);
  assert.equal(asset.state, 'ACTIVE');
  assert.equal(candidate.version, 2);
  assert.equal(candidate.state, 'CANDIDATE');
});

test('T04 原话和待替换事实不一致时，不能只凭传入的事实键更新住址', async (t) => {
  const { store, message, asset } = setup();
  message.text = '我的朋友住在苏州';
  const request = await api(t, store);
  const response = await request({ expected_version: 2, accept_revision: true, replace_asset_id: 'old', expected_asset_version: 3 });
  assert.equal(response.status, 409);
  assert.equal(asset.state, 'ACTIVE');
});

test('T15 互斥住址未解决时，两个地址的助手复述都不能被再次采用', () => {
  const { store, asset } = setup();
  store.assets.set('second', { ...asset, asset_id: 'second', display_text: '我住在苏州', value: { text: '我住在苏州' } });
  const filter = factRecallFilter(store, accountId, characterId, '');
  assert.ok(!filter.allowMessage({ actor: 'ASSISTANT', text: '杭州最近天气怎么样？' }));
  assert.ok(!filter.allowMessage({ actor: 'ASSISTANT', text: '已搬到苏州了吗？' }));
  assert.ok(filter.allowMessage({ actor: 'ASSISTANT', text: '今天怎么样？' }));
});

test('T15 保留原值再遇纠正时，上一轮旧页面不能重新解决新冲突', async (t) => {
  const { store, asset, message, conversation } = setup();
  const request = await api(t, store);
  const choose = (version) => request({ expected_version: version, action: 'KEEP_ORIGINAL' }, '/relationship-assets/old/resolve-conflict');
  applyMemoryFactControls(store, accountId, conversation, message);
  assert.equal(asset.version, 3);
  const first = await choose(3);
  assert.equal(first.status, 200);
  assert.equal(first.asset.version, 4);
  applyMemoryFactControls(store, accountId, conversation, { ...message, text: '我住在广州', message_id: 'other' });
  const stale = await choose(3);
  assert.equal(stale.status, 409);
  assert.equal(stale.error.code, 'VERSION_CONFLICT');
  assert.equal(asset.fact_conflict, 'OPEN');
  assert.equal((await choose(4)).status, 200);
  assert.equal(asset.version, 5);
});
