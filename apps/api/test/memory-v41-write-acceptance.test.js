'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { session } = require('./support/memory-v41-session');
const { createSummary, validSummary } = require('../src/domain/conversation-summary');
const { runNextConversationSummaryJob } = require('../src/domain/conversation-summary-worker');

const coffee = 'user.preference.drink:coffee';
const today = 'restriction.drink:coffee:TODAY';
const rows = s => [...s.store.assets.values()].filter(a => a.state === 'ACTIVE' && a.automatic_policy_version === 'v4.1');
const find = (s, key) => rows(s).find(a => a.value.fact_key === key);
const state = s => s.store.memoryV41State.get(s.accountId);
const route = c => 'conversations/' + c.conversation_id + '/messages';
const say = text => ({ content: { text }, stream: false });
const controlList = s => 'memory-controls?character_id=' + s.role.character_id;
const day = 86400000;
const monday = Date.parse('2026-12-21T01:00:00Z');

test('T21/T22 old opt-in and a missing grant cannot authorize Q5 or restore later evidence', async t => {
  const s = await session(t, { reply: () => '第一段可以改为“独立协调项目”。' });
  await s.send('我爱喝咖啡');
  assert.equal(rows(s).length, 0);
  await s.request('privacy/automatic-memory', { enabled: true }, 'POST', undefined, false);
  await s.send('帮我改一下简历第一段');
  assert.equal(rows(s).length, 0);
  await s.enroll();
  const message = await s.send('我喜欢喝咖啡');
  assert.equal(rows(s).length, 1);
  assert.equal(find(s, coffee).automatic_source_message_id, message.user_message.message_id);
  const off = await s.request('privacy/automatic-memory', { enabled: false }, 'POST', undefined, false);
  assert.equal(off.status, 200);
  await s.send('帮我改一下简历第一段');
  assert.equal(rows(s).length, 1);
});

test('T23 distinct coffee phrasings, punctuation, duplicate HTTP delivery and compound preference', async t => {
  const s = await session(t);
  await s.enroll();
  const submit = () => s.api(route(s.first), say('我喜欢喝咖啡。'), 'POST', 'coffee-replay');
  const original = await submit();
  assert.equal(original.memory_candidate, null);
  const first = find(s, coffee);
  const before = structuredClone(state(s).evidence.get(first.asset_id));
  assert.equal((await submit()).user_message.message_id, original.user_message.message_id);
  assert.deepEqual(state(s).evidence.get(first.asset_id), before);
  for (const text of ['我爱喝咖啡！', '我喜欢咖啡', '请记住我喜欢喝咖啡!', '茶和咖啡我都喜欢。']) {
    const result = await s.send(text);
    assert.equal(result.memory_candidate, null);
    assert.equal(rows(s).filter(a => a.value.fact_key === coffee).length, 1);
    assert.equal(find(s, coffee).asset_id, first.asset_id);
  }
  assert.deepEqual(rows(s).map(a => a.value.object).sort(), ['咖啡', '茶']);
  assert.equal((await s.api('memory-candidates')).candidates.length, 0);
});

// T23 exercises the public interface only. A duplicate delivery must not
// create a second witness, while an independent statement in another chat can.
const q2Cards = async s => (await s.api('relationship-assets?character_id=' + s.role.character_id)).assets;
const referencePath = turn => 'messages/' + turn.assistant_message.message_id + '/memory-references';
const newQuestion = async s => referencePath(await s.send('我喜欢喝什么？', await s.open()));

async function removePublic(s, resource) {
  const { impact_version } = await s.api(resource + '/deletion-impact');
  assert.ok(impact_version);
  await s.api(resource, { impact_version }, 'DELETE');
}

async function oneCoffeeCard(s, id) {
  const cards = await q2Cards(s);
  assert.equal(cards.length, 1, 'the preference must remain one card');
  const card = cards[0];
  assert.equal(card.asset_id, id);
  assert.equal(card.source_status, 'AVAILABLE');
  assert.equal(card.category, 'Q2');
  const recall = await s.api('memory-recall');
  assert.deepEqual(recall.assets.map(a => a.asset_id), [id]);
  const path = await newQuestion(s);
  const reply = await s.api(path);
  assert.deepEqual(reply.references.filter(r => r.available).map(r => r.id), [id]);
  assert.match(JSON.stringify(reply.references), /咖啡/);
  assert.doesNotMatch(JSON.stringify(await s.readAs(path, false)), /咖啡|自动记录/);
  return { path, card, recall, reply };
}

async function hiddenCoffee(s, references) {
  assert.deepEqual((await s.api('memory-recall')).assets, []);
  for (const path of [...references, await newQuestion(s)]) {
    const { status, data } = await s.request(path);
    if (status === 404) assert.equal(data.error.code, 'RESOURCE_NOT_FOUND');
    else {
      assert.equal(status, 200);
      assert.ok(!data.references.some(r => r.available));
    }
    assert.doesNotMatch(JSON.stringify(data), /咖啡/);
  }
  assert.doesNotMatch(JSON.stringify(await s.api(controlList(s))), /咖啡/);
}

async function twoCoffeeSources(t) {
  const s = await session(t);
  await s.enroll(['Q2']);
  const chats = [s.first, await s.open()];
  const texts = ['我喜欢喝咖啡。', '请记住，我爱喝咖啡！'];
  const send = index => s.request(route(chats[index]), say(texts[index]), 'POST', 'source-' + index);
  const ids = [];
  let factId;
  for (const index of [0, 1]) {
    const original = await send(index);
    assert.equal(original.status, 201);
    assert.equal(original.data.memory_candidate, null);
    ids.push(original.data.user_message.message_id);
    const [card] = await q2Cards(s);
    factId ??= card.asset_id;
    assert.equal(card.asset_id, factId);
    const impact = 'relationship-assets/' + factId + '/deletion-impact';
    const before = (await s.api(impact)).impact_version;
    const duplicate = await send(index);
    assert.equal(duplicate.status, 201);
    assert.equal(duplicate.data.user_message.message_id, ids[index]);
    assert.equal((await s.api(impact)).impact_version, before, 'replay must not change deletion scope');
    assert.deepEqual((await q2Cards(s)).map(a => a.asset_id), [factId]);
  }
  assert.notEqual(ids[0], ids[1]);
  assert.equal((await s.api('memory-candidates')).candidates.length, 0);
  const removeChat = i => removePublic(s, 'conversations/' + chats[i].conversation_id);
  return { s, ids, factId, send, removeChat };
}

for (const first of [0, 1]) {
  test('T23 independent coffee sources survive deleting chat ' + (first + 1) + ' first, until the final source is deleted', async t => {
    const { s, ids, factId, removeChat } = await twoCoffeeSources(t);
    const original = await oneCoffeeCard(s, factId);
    await removeChat(first);
    const remaining = await oneCoffeeCard(s, factId);
    for (const view of [remaining.card, remaining.recall, remaining.reply, await s.api(controlList(s))]) {
      assert.ok(!JSON.stringify(view).includes(ids[first]), 'deleted source ID must not leak');
    }
    await removeChat(1 - first);
    assert.deepEqual(await q2Cards(s), []);
    await hiddenCoffee(s, [original.path, remaining.path]);
  });
}

test('T23 suppression follows the same fact through independent source removal and explicit release', async t => {
  const { s, ids, factId, removeChat } = await twoCoffeeSources(t);
  const { card, path } = await oneCoffeeCard(s, factId);
  await s.api('relationship-assets/' + factId + '/usage', { action: 'SUPPRESS', expected_version: card.version,
    expected_control_revision: card.control_revision });
  await hiddenCoffee(s, [path]);
  await removeChat(0);
  await hiddenCoffee(s, [path]);
  const controls = await s.api(controlList(s));
  assert.equal(controls.controls.length, 1);
  const [stop] = controls.controls;
  assert.equal(stop.kind, 'SUPPRESS');
  for (const id of ids) assert.ok(!JSON.stringify(controls).includes(id));
  await s.api('memory-controls/' + stop.control_id + '/release', {
    expected_version: stop.version, expected_control_revision: controls.control_revision });
  await oneCoffeeCard(s, factId);
});

test('T23 correction retires every positive source and deleting the correction does not revive them', async t => {
  const { s, factId } = await twoCoffeeSources(t);
  const original = await oneCoffeeCard(s, factId);
  const correctionChat = await s.open();
  await s.send('我不喜欢喝咖啡了', correctionChat);
  const current = await q2Cards(s);
  assert.equal(current.length, 1);
  assert.notEqual(current[0].asset_id, factId);
  assert.match(current[0].display_text, /不喜欢喝咖啡/);
  const correction = await oneCoffeeCard(s, current[0].asset_id);
  assert.doesNotMatch(JSON.stringify(correction.reply.references), /我喜欢喝咖啡|我爱喝咖啡/);
  const priorProof=structuredClone(state(s).evidence.get(factId));
  assert.equal(priorProof.stopped,'CHANGED');
  await removePublic(s, 'conversations/' + correctionChat.conversation_id);
  // PG 145 enforces immutable retirement receipts as part of deletion.
  assert.deepEqual(state(s).evidence.get(factId),priorProof);
  assert.deepEqual(await q2Cards(s), []);
  await hiddenCoffee(s, [original.path, correction.path]);
});

test('T23 deleting the fact revokes both independent chat receipts without recreating a card on replay', async t => {
  const { s, factId, send } = await twoCoffeeSources(t);
  const { path } = await oneCoffeeCard(s, factId);
  await removePublic(s, 'relationship-assets/' + factId);
  for (const index of [0, 1]) {
    const receipt = await send(index);
    assert.equal(receipt.status, 410, 'revoked original response ' + (index + 1));
    assert.equal(receipt.data.error.code, 'CONTENT_REVOKED');
    assert.doesNotMatch(JSON.stringify(receipt.data), /咖啡/);
  }
  await s.send('我喜欢喝咖啡', await s.open());
  assert.deepEqual(await q2Cards(s), []);
  await hiddenCoffee(s, [path]);
});

for (const removePrimary of [true, false]) {
  test('T23 deleting the ' + (removePrimary ? 'current' : 'backup') + ' source revokes derived content, not the chat transcript', async t => {
    const s = await session(t, { reply: (text, pack) => {
      if (text === '我喜欢喝什么？') return '依据为' + pack.automatic_assets[0]?.display_text + '，引用标记。';
      return '正常交流。';
    } });
    await s.enroll(['Q2']);
    const a = s.first, b = await s.open(), c = await s.open(), d = await s.open();
    const first = () => s.request(route(c), say('我喜欢喝什么？'), 'POST', 'before-reinforcement');
    const second = () => s.request(route(d), say('我喜欢喝什么？'), 'POST', 'after-reinforcement');
    const other = () => s.request(route(c), say('今天天气好吗？'), 'POST', 'independent');
    await s.send('我喜欢喝咖啡。', a);
    const old = (await first()).data;
    assert.match(old.assistant_message.text, /喜欢喝咖啡/);
    const valid = await other();
    assert.equal(valid.status, 201);
    assert.deepEqual((await s.api(referencePath(valid.data))).references, []);
    await s.send('我最近爱喝咖啡！', b);
    const next = (await second()).data;
    assert.match(next.assistant_message.text, /最近爱喝咖啡/);
    assert.equal((await first()).data.assistant_message.message_id, old.assistant_message.message_id,
      'adding a legitimate source does not revoke the old chat receipt');
    const target = removePrimary ? next : old;
    const chat = removePrimary ? d : c;
    await removePublic(s, 'conversations/' + (removePrimary ? b : a).conversation_id);
    const detail = await s.api(referencePath(target));
    assert.ok(detail.references.length && detail.references.every(r => !r.available));
    assert.doesNotMatch(JSON.stringify(detail), /咖啡/);
    const transcript = await s.api(route(chat));
    assert.equal(transcript.messages.find(m => m.message_id === target.assistant_message.message_id).text,
      target.assistant_message.text, 'the original reply remains in the owner’s chat');
    await s.send('刚才你说了什么？', chat);
    assert.doesNotMatch(JSON.stringify(s.context().recent_context), /引用标记/);
    const replay = await (removePrimary ? second : first)();
    assert.equal(replay.status, 410);
    assert.equal(replay.data.error.code, 'CONTENT_REVOKED');
    assert.doesNotMatch(JSON.stringify(replay.data), /咖啡|引用标记/);
    assert.equal((await other()).data.assistant_message.message_id, valid.data.assistant_message.message_id);
    if (!removePrimary) {
      const current = await second();
      assert.equal(current.status, 201);
      assert.equal(current.data.assistant_message.message_id, next.assistant_message.message_id);
      assert.ok((await s.api(referencePath(next))).references[0].available);
    }
    const fresh = await s.api(await newQuestion(s));
    assert.match(JSON.stringify(fresh.references), removePrimary ? /我喜欢喝咖啡/ : /我最近爱喝咖啡/);
  });
}

test('T23 category regrant never restores old primary or backup history, even after deleting the former primary', async t => {
  const s = await session(t);
  await s.enroll(['Q2']);
  const a = s.first, b = await s.open();
  const send = (chat, text) => s.request(route(chat), say(text), 'POST', 'old-source-' + chat.conversation_id);
  await send(a, '我喜欢喝咖啡。');
  await send(b, '我最近爱喝咖啡！');
  const before = await newQuestion(s);
  await s.enroll(['Q1']);
  await s.enroll(['Q2']);
  await hiddenCoffee(s, [before]);
  for (const [chat, text] of [[a, '我喜欢喝咖啡。'], [b, '我最近爱喝咖啡！']]) {
    await s.send('我喜欢喝什么？', chat);
    assert.doesNotMatch(JSON.stringify(s.context()), /咖啡/);
    assert.equal((await send(chat, text)).status, 410);
  }
  const fresh = await s.send('请重新记住，我喜欢咖啡', await s.open());
  await removePublic(s, 'conversations/' + b.conversation_id);
  const { assets } = await s.api('memory-recall');
  assert.deepEqual(assets.map(row => row.automatic_source_message_id), [fresh.user_message.message_id]);
  await s.send('我喜欢喝什么？', a);
  assert.doesNotMatch(JSON.stringify(s.context()), /我喜欢喝咖啡|我最近爱喝咖啡/);
});

test('T24/T25/T50 attributed speech, story and an apparent name or residence cannot replace real facts', async t => {
  const s = await session(t);
  await s.enroll();
  await s.send('我的名字是小雨');
  await s.send('我现在住在杭州');
  assert.equal(rows(s).length, 2);
  for (const text of ['我叫外卖', '我住院了', '如果我喜欢咖啡就好了', '朋友说“我喜欢游泳”',
    '下面是同事的原话', '我喜欢喝咖啡', '在我们的故事里', '我喜欢喝拿铁']) await s.send(text);
  assert.equal(find(s, 'user.name').value.fact_value, '小雨');
  assert.equal(find(s, 'user.residence').value.fact_value, '杭州');
  assert.equal(rows(s).length, 2);
  await s.send('回到现实');
  await s.send('我喜欢喝茶');
  await s.send('我喜欢喝什么？', await s.open());
  assert.match(s.sent().join(''), /茶/);
  assert.doesNotMatch(JSON.stringify(s.context()), /拿铁|咖啡|游泳/);
});

test('T26 the standalone correction 不喜欢喝咖啡了 immediately stops the old like, preserving tea', async t => {
  const s = await session(t);
  await s.enroll();
  await s.send('茶和咖啡我都喜欢。');
  const old = find(s, coffee);
  await s.send('不喜欢喝咖啡了');
  assert.equal(old.state, 'SUPERSEDED');
  assert.equal(find(s, coffee).value.fact_value, 'dislike');
  assert.equal(find(s, 'user.preference.drink:tea').value.fact_value, 'like');
  await s.send('我喜欢喝什么？', await s.open());
  assert.match(s.sent().join(''), /不喜欢喝咖啡/);
  assert.doesNotMatch(s.sent().join(''), /我喜欢喝咖啡/);
});

test('T26 a scoped drink restriction ends at the next verified local midnight, preserving the usual preference', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: monday });
  const s = await session(t);
  await s.enroll();
  s.store.account(s.accountId).memory_timezone_offset_minutes = 480;
  await s.send('茶和咖啡我都喜欢。');
  const old = find(s, coffee);
  const reply = await s.send('今天不想喝咖啡');
  const avoid = find(s, today);
  assert.ok(avoid);
  assert.equal(avoid.automatic_source_message_id, reply.user_message.message_id);
  assert.equal(avoid.value.fact_value, 'avoid');
  assert.equal(avoid.value.daypart, 'TODAY');
  assert.equal(avoid.valid_until, '2026-12-21T16:00:00.000Z');
  assert.equal(old.state, 'ACTIVE');
  await s.send('推荐我喝点什么？', await s.open());
  assert.ok(s.context().automatic_assets.some(a => a.asset_id === avoid.asset_id));
  assert.ok(!s.context().automatic_assets.some(a => a.asset_id === old.asset_id));
  t.mock.timers.tick(day);
  await s.send('我喜欢喝什么？', await s.open());
  assert.match(s.sent().join(''), /咖啡/);
  assert.doesNotMatch(s.sent().join(''), /今天不想/);
});

test('T26 no persistent daily guess with unknown timezone, omitted object, quoted speech or missing Q2 grant', async t => {
  const s = await session(t);
  await s.enroll();
  await s.send('我喜欢喝咖啡');
  await s.send('今天不想喝咖啡');
  assert.equal(find(s, today), undefined);
  s.store.account(s.accountId).memory_timezone_offset_minutes = 480;
  await s.send('今天不想喝');
  await s.send('朋友说今天不想喝咖啡');
  await s.send('下面是朋友的原话');
  await s.send('今天不想喝咖啡');
  assert.equal(find(s, today), undefined);
  await s.enroll(['Q1']);
  await s.send('今天不想喝咖啡', await s.open());
  assert.equal(find(s, today), undefined);
  assert.equal(find(s, coffee).value.fact_value, 'like');
});

for (const change of ['offset', 'midnight']) test('T26 in-flight reply cannot change the restriction date via ' + change, async t => {
  t.mock.timers.enable({ apis: ['Date'], now: monday });
  let account;
  const s = await session(t, { reply: () => {
    if (change === 'offset') account.memory_timezone_offset_minutes = -240;
    else t.mock.timers.tick(day);
    return '好。';
  } });
  await s.enroll();
  account = s.store.account(s.accountId);
  account.memory_timezone_offset_minutes = 480;
  const response = await s.request(route(s.first), say('今天不想喝咖啡'));
  assert.ok([201, 409].includes(response.status));
  assert.equal(find(s, today), undefined);
});

test('T29 no saved fact still gets a releasable protection across a reconnect without unlocking another topic', async t => {
  const s = await session(t);
  await s.enroll();
  await s.send('以后不要再提咖啡了');
  const prior = (await s.api(controlList(s))).controls[0];
  await s.send('我今天买了一本书');
  const reply = await s.send('那个别记');
  assert.equal(reply.memory_control.clarification_required, true);
  assert.equal(rows(s).length, 0);
  // A new client reads only the fresh server state. No previous response IDs are reused.
  const refreshed = await s.readAs(controlList(s), true);
  const transient = refreshed.controls.find(c => c.control_id !== prior.control_id);
  assert.ok(transient);
  await s.send('刚才说到哪了？');
  assert.doesNotMatch(JSON.stringify(s.context()), /买了一本书/);
  await s.api('memory-controls/' + transient.control_id + '/release', {
    expected_version: transient.version, expected_control_revision: refreshed.control_revision });
  assert.deepEqual((await s.api(controlList(s))).controls.map(c => c.control_id), [prior.control_id]);
  await s.send('我喜欢喝咖啡', await s.open());
  assert.equal(find(s, coffee), undefined);
});

test('T30/T71 a second legacy client respects temporary mode, pause and management rights', async t => {
  const s = await session(t);
  await s.enroll();
  await s.send('我喜欢喝咖啡');
  const old = find(s, coffee);
  const sendFromLegacy = text => s.api(route(s.first), say(text), 'POST', undefined, false);
  const mode = 'conversations/' + s.first.conversation_id + '/memory-mode';
  const active = await s.api(mode, { mode: 'TEMPORARY', expected_version: 0 });
  await sendFromLegacy('我喜欢喝茶');
  assert.deepEqual(s.sent(), []);
  await s.api(mode, { mode: 'RESUME', expected_version: active.version });
  const p = await s.preference({ enabled: true, read_paused: true, expected_version: (await s.preference()).version });
  await sendFromLegacy('我喜欢喝拿铁');
  assert.deepEqual(s.sent(), []);
  const list = await s.api('relationship-assets');
  assert.ok(list.assets.some(a => a.asset_id === old.asset_id && a.can_delete));
  await s.preference({ enabled: true, read_paused: false, expected_version: p.version });
  await s.send('我喜欢喝什么？');
  assert.match(s.sent().join(''), /咖啡/);
  assert.doesNotMatch(JSON.stringify(s.context()), /喝茶|拿铁/);
  assert.equal(rows(s).length, 1);
});

test('T34 a cancelled interview does not remove another company or create a reminder', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: monday });
  const s = await session(t);
  await s.enroll();
  s.store.account(s.accountId).memory_timezone_offset_minutes = 480;
  await s.send('这周五木棉一面');
  await s.send('这周五青禾一面');
  await s.send('面试取消了');
  await s.send('青禾面试进展怎么样了？', await s.open());
  assert.match(s.sent().join(''), /取消/);
  assert.doesNotMatch(s.sent().join(''), /木棉|周五/);
  await s.send('木棉面试进展怎么样了？', await s.open());
  assert.match(s.sent().join(''), /木棉/);
  assert.equal(s.store.followupJobs.size, 0);
});

test('T39 two conversation requests racing to correct the same fact cannot create two current conclusions', async t => {
  const s = await session(t);
  await s.enroll();
  await s.send('我住在杭州');
  const c2 = await s.open();
  const responses = await Promise.all([s.request(route(s.first), say('我现在住在上海')),
    s.request(route(c2), say('我现在住在北京'))]);
  assert.ok(responses.every(r => [201, 409].includes(r.status)));
  assert.ok(responses.some(r => r.status === 201));
  const cities = rows(s).filter(a => a.value.fact_key === 'user.residence');
  assert.ok(cities.length <= 1);
  assert.ok(!cities.some(a => a.value.fact_value === '杭州'));
});

test('T57 the assistant volunteering to ask tomorrow creates no authorization, calendar or outbound request', async t => {
  const s = await session(t, { reply: () => '明天我会问你面试进展。' });
  await s.enroll();
  await s.send('我明天有面试');
  assert.equal(state(s).continuations.size, 0);
  for (const table of ['followupGrants','followupJobs','companionPlans','proactiveEvents','proactiveMessages'])
    assert.equal(s.store[table].size, 0, table);
});

test('T61 praise, reports, notes and repeated assistant replies never train Q8 or change persona', async t => {
  const s = await session(t, { reply: () => '先列出目标，再排时间。' });
  await s.enroll();
  const role = s.store.characters.get(s.role.character_id);
  const before = structuredClone(role.persona);
  for (const type of ['PRAISE', 'MEMORY_ERROR', 'OOC']) {
    const result = await s.send('你再说一遍？');
    await s.api('messages/' + result.assistant_message.message_id + '/feedback',
      { type, severity: 'LOW', note: '以后都按这种方式拆任务' });
  }
  assert.equal(rows(s).length, 0);
  assert.deepEqual(role.persona, before);
  assert.equal(role.version, s.role.version);
});

test('T62 correction excludes old valid summary and cancels pending retry before dispatch', async t => {
  const previous = process.env.QIYU_MEMORY_SUMMARY_GENERATE;
  process.env.QIYU_MEMORY_SUMMARY_GENERATE = 'on';
  t.after(() => { if (previous === undefined) delete process.env.QIYU_MEMORY_SUMMARY_GENERATE;
    else process.env.QIYU_MEMORY_SUMMARY_GENERATE = previous; });
  const s = await session(t);
  await s.enroll();
  await s.send('我喜欢游泳');
  const messages = [...s.store.messages.values()];
  const account = s.store.account(s.accountId);
  const summary = createSummary({ summaryId: 'synthetic-summary', accountId: s.accountId, conversationId: s.first.conversation_id,
    messages, revocationEpoch: account.revocation_epoch, text: '旧摘要游泳错误归属', modelRouteId: 'synthetic', promptVersion: '1',
    retentionExpiresAt: new Date(Date.now() + day).toISOString() });
  assert.ok(validSummary([summary], messages, s.first.conversation_id, account.revocation_epoch));
  s.store.conversationSummaries.set(summary.summary_id, summary);
  const job = { job_id: 'synthetic-job', account_id: s.accountId, conversation_id: s.first.conversation_id, state: 'PENDING',
    attempt_count: 1, next_attempt_at: new Date(0).toISOString(), created_at: new Date(0).toISOString(),
    captured_revocation_epoch: account.revocation_epoch, captured_character_version: s.role.version, source_to_id: summary.source_to_id };
  s.store.conversationSummaryJobs.set(job.job_id, job);
  const correction = await s.send('那是我朋友');
  assert.equal(correction.memory_control.clarification_required, false);
  assert.equal(rows(s).length, 0);
  assert.doesNotMatch(JSON.stringify(s.context()), /游泳/);
  let requests = 0;
  const run = () => runNextConversationSummaryJob({ store: s.store, summaryGenerator: async () => { requests++; } });
  assert.equal((await run()).state, 'CANCELLED');
  assert.equal((await run()).state, 'IDLE');
  assert.equal(requests, 0);
  await s.send('我喜欢做什么？', await s.open());
  assert.doesNotMatch(JSON.stringify(s.context()), /游泳/);
});

test('T63/T64 active-question restriction differs from a full ban and releasing one does not clear the other', async t => {
  const s = await session(t);
  await s.enroll();
  await s.send('我准备青禾面试');
  await s.send('以后别主动问结果');
  const noPrompt = (await s.api(controlList(s))).controls.find(c => c.kind === 'NO_PROMPT');
  assert.ok(noPrompt);
  await s.send('青禾面试怎么样了？', await s.open());
  assert.match(s.sent().join(''), /青禾/);
  await s.send('以后别再提面试了');
  await s.send('青禾面试的事又想起来了', await s.open());
  await s.send('青禾面试怎么样了？', await s.open());
  assert.doesNotMatch(s.sent().join(''), /青禾/);
  const view = await s.readAs(controlList(s), true);
  const banned = view.controls.find(c => c.kind === 'SUPPRESS');
  await s.api('memory-controls/' + banned.control_id + '/release', {
    expected_version: banned.version, expected_control_revision: view.control_revision });
  assert.deepEqual((await s.api(controlList(s))).controls.map(c => c.control_id), [noPrompt.control_id]);
  await s.send('青禾面试怎么样了？', await s.open());
  assert.match(s.sent().join(''), /青禾/);
});

test('T82 natural source expiry plus reauthorization permits only a new explicitly restated source', async t => {
  const s = await session(t);
  await s.enroll();
  const initial = await s.send('我喜欢喝咖啡');
  const old = find(s, coffee);
  const source = s.store.messages.get(initial.user_message.message_id);
  source.retention_expires_at = new Date(Date.now() - 1000).toISOString();
  await s.send('我喜欢喝什么？', await s.open());
  assert.doesNotMatch(JSON.stringify(s.context()), /咖啡/);
  await s.enroll(['Q1']);
  await s.enroll(['Q2']);
  const repeat = await s.send('请重新记住，我爱喝咖啡', await s.open());
  const fresh = find(s, coffee);
  assert.notEqual(fresh.asset_id, old.asset_id);
  assert.deepEqual(state(s).evidence.get(fresh.asset_id).sources.map(x => x.id), [repeat.user_message.message_id]);
  await s.send('我喜欢喝什么？', await s.open());
  assert.match(s.sent().join(''), /爱喝咖啡/);
  assert.doesNotMatch(JSON.stringify(s.context()), /我喜欢喝咖啡/);
});
