'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { DevelopmentStore } = require('../src/domain/store');
const { parseDevFlags } = require('../src/development/dev-flags');
const { generateReply } = require('../src/domain/mock-adapter');
const { runNextLifeEventExtractionJob } = require('../src/domain/life-event-extraction-worker');
const { buildMessages, createQwenReplyGenerator, createQwenStreamingReplyGenerator } = require('../src/providers/qwen-adapter');
const grants = require('../src/production/chat-provider-grant');

// 来源注入与快照（六项能力 A1 P1.7）：开关开启时事件进上下文、注入项随助手
// 消息落库、GET memory-references 可追溯；来源修订/删除后旧引用只回不可用
// 标记。开关关闭时 prompt 与既有文本逐字一致。

const FLAGS = parseDevFlags({ QIYU_DEV_FLAGS: 'LIFE_EVENTS,MEMORY_REFERENCES' });
const INTERVIEW = [{ title: '周五的产品经理面试', domain: 'REAL_LIFE', event_kind: 'INTERVIEW', scheduled_at: null, timezone: 'Asia/Shanghai', raw_time_text: '周五', time_uncertain: true }];

async function setup(options = {}) {
  const store = new DevelopmentStore();
  const app = createApp({ store, devFlags: FLAGS, replyGenerator: generateReply, ...options });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.address().port}`;
  const headers = { authorization: 'Bearer dev-alice-token', 'content-type': 'application/json' };
  const notices = await (await fetch(`${base}/api/v1/required-notices`, { headers })).json();
  const notice = notices.notices[0];
  await (await fetch(`${base}/api/v1/required-notices/${notice.notice_id}/displayed`, { method: 'POST', headers: { ...headers, 'idempotency-key': 'n' }, body: JSON.stringify({ notice_version: notice.notice_version }) })).json();
  await (await fetch(`${base}/api/v1/age/declarations`, { method: 'POST', headers: { ...headers, 'idempotency-key': 'a' }, body: JSON.stringify({ date_of_birth: '1990-01-01', confirmed_18_plus: true }) })).json();
  const character = (await (await fetch(`${base}/api/v1/characters`, { method: 'POST', headers: { ...headers, 'idempotency-key': 'c' }, body: JSON.stringify({ name: '栖夏' }) })).json()).character;
  const conversation = (await (await fetch(`${base}/api/v1/conversations`, { method: 'POST', headers: { ...headers, 'idempotency-key': 'v' }, body: JSON.stringify({ character_id: character.character_id }) })).json()).conversation;
  return { app, store, base, headers, character, conversation };
}

// Only the transport is synthetic. Capture the JSON after prompt assembly and
// any per-grant rewriting, then resolve the persisted references over HTTP.
async function outbound(t, { single = false, trim = false, failStream = false, invalid = false, repair = false, interrupt } = {}) {
  const payloads = [];
  const env = { QIYU_LLM_PROVIDER: 'qwen', QWEN_API_KEY: 'synthetic-test', ...(single ? { QWEN_BASE_URL: 'https://api.deepseek.com' } : {}) };
  const capture = async (_, init) => {
    const body = JSON.parse(init.body);
    payloads.push(body);
    if (interrupt && payloads.length === 1) {
      interrupt();
      return { ok: false, status: 502 };
    }
    if (body.stream) {
      if (failStream) return { ok: false, status: 502 };
      const frame = { choices: [{ delta: { content: '在听呢。' } }] };
      return { ok: true, body: [Buffer.from('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n')] };
    }
    const reply = { schema_version: 'companion_reply.v1', reply_text: repair && payloads.length === 1 ? '我是一个 AI 助手。' : '在听呢。',
      style_tags: ['gentle'], emotion: 'calm', speech: { eligible: false, style: null }, image_suggestion: { eligible: false, scene_code: null },
      world_state_patch_candidate: null, reality_action_candidate: null };
    return { ok: true, json: async () => ({ choices: [{ message: { content: invalid ? '{}' : JSON.stringify(reply) } }] }) };
  };
  const fetchImpl = single ? grants.guardedFetch(capture, async binding => assert.equal(binding.text, '聊聊音乐'), 'deepseek-flash') : capture;
  const sync = createQwenReplyGenerator(env, { fetchImpl });
  const live = createQwenStreamingReplyGenerator(env, { fetchImpl });
  const project = context => ({ ...context, confirmed_assets: context.confirmed_assets.filter(a => a.asset_id === 'keep0001') });
  const replyGenerator = (text, context) => sync(text, trim || context.ooc_repair ? project(context) : context);
  if (single) Object.assign(replyGenerator, { training: true, claimGrant: async binding => assert.equal(binding.notice, grants.version) });
  const server = await setup({ replyGenerator, streamingReplyGenerator: {
    generateStream: (text, context, onFragment, signal) => live.generateStream(text, trim && !failStream ? project(context) : context, onFragment, signal)
  } });
  t.after(() => new Promise(resolve => { server.app.closeAllConnections(); server.app.close(resolve); }));
  const scope = { account_id: 'acct_dev_alice', character_id: server.character.character_id };
  const add = (asset_id, display_text, type = 'preference', origin = 'USER_CONFIRMED') => {
    server.store.assets.set(asset_id, { ...scope, asset_id, display_text, type, origin, state: 'ACTIVE', version: 3, created_at: '2026-01-01' });
  };
  async function send(stream = false, expectStreamFailure = false) {
    const response = await fetch(server.base + '/api/v1/conversations/' + server.conversation.conversation_id + '/messages', {
      method: 'POST', headers: { ...server.headers, 'idempotency-key': 'outbound-' + stream },
      body: JSON.stringify({ content: { text: single ? '聊聊音乐' : '聊聊盆景和面试' }, stream,
        ...(single ? { grant_id: require('node:crypto').randomUUID(), notice_version: grants.version } : {}) })
    });
    const reply = await response.json();
    if (!response.ok) return { status: response.status, code: reply.error.code };
    if (stream) {
      const events = await (await fetch(server.base + reply.stream.stream_url, { headers: server.headers })).text();
      if (expectStreamFailure) {
        assert.doesNotMatch(events, /event: message\.(completed|chunk)/);
        return JSON.parse(events.match(/event: message\.failed\r?\ndata: (.+)/)[1]);
      }
      assert.match(events, /event: message.completed/);
    }
    const last = [...server.store.messages.values()].findLast(message => message.actor === 'ASSISTANT');
    const result = await fetch(server.base + '/api/v1/messages/' + last.message_id + '/memory-references', { headers: server.headers });
    return { status: result.status, refs: (await result.json()).references, assistant: last };
  }
  return { ...server, scope, add, payloads, send };
}

for (const stream of [false, true]) {
  test('T12 首次请求失败期间共享撤回，不把旧上下文重试或降级发送 stream=' + stream, async t => {
    const { createShareGrant, revokeShareGrant } = require('../src/domain/companion-share-grants');
    const f = await outbound(t, { interrupt: () => revokeShareGrant(f.store, { accountId, grantId: grant.grant_id, expectedVersion: 1 }) });
    const accountId = f.scope.account_id;
    f.store.characters.set('origin', { character_id: 'origin', account_id: accountId, status: 'ACTIVE' });
    f.store.conversations.set('origin-chat', { conversation_id: 'origin-chat', character_id: 'origin', account_id: accountId, status: 'OPEN' });
    f.store.messages.set('source', { message_id: 'source', conversation_id: 'origin-chat', actor: 'USER', text: '临时共享资料', version: 1 });
    const grant = createShareGrant(f.store, { accountId, sourceType: 'MESSAGE', sourceId: 'source', expectedSourceVersion: 1,
      targetCharacterId: f.scope.character_id });
    const result = await f.send(stream, stream);
    assert.match(f.payloads[0].messages[0].content, /临时共享资料/);
    assert.equal(f.payloads.length, 1);
    assert.equal(result.code, 'SHARED_CONTEXT_CHANGED');
    assert.equal(f.store.messageMemoryRefs.size, 0);
  });
}

test('T12 上游重试前重新验证异步授权，失效即停', async t => {
  let revoked = false;
  const f = await outbound(t, { interrupt: () => { revoked = true; } });
  f.store.verifyTurnContext = async () => {
    await Promise.resolve();
    if (revoked) throw Object.assign(new Error('revoked'), { status: 409, code: 'MEMORY_CONTEXT_CHANGED' });
  };
  f.add('first', '盆景记录');
  const result = await f.send();
  assert.equal(f.payloads.length, 1);
  assert.deepEqual(result, { status: 409, code: 'MEMORY_CONTEXT_CHANGED' });
  assert.equal(f.store.messageMemoryRefs.size, 0);
});

test('T12 格式重试前重新核对来源版本，失效不再发送', async t => {
  const f = await outbound(t, { invalid: true });
  f.add('first', '盆景记录');
  let checks = 0;
  f.store.verifyTurnContext = async () => {
    if (f.payloads.length) f.store.assets.get('first').version++;
    checks++;
  };
  const result = await f.send();
  assert.ok(checks >= 2);
  assert.equal(f.payloads.length, 1);
  assert.deepEqual(result, { status: 409, code: 'MEMORY_CONTEXT_CHANGED' });
  assert.equal(f.store.messageMemoryRefs.size, 0);
});

for (const stream of [false, true]) {
  test('T10 逐项核对送出来源，边界、约定、精确匹配、生活事件共用 20 项预算 stream=' + stream, async t => {
    const f = await outbound(t);
    for (let i = 0; i < 20; i++) f.add('extra-' + i, '颜色编号(' + i + ')');
    f.add('boundary', '边界编号甲', 'boundary');
    f.add('commitment', '约定编号乙', 'commitment');
    f.add('early', '盆景细节丙', 'preference', 'AUTOMATIC');
    f.add('source', '面试原始记录', 'life_event');
    f.store.lifeEvents.set('event', { ...f.scope, event_id: 'event', current_asset_id: 'source', asset_version: 3,
      version: 4, title: '面试时间丁', status: 'PLANNED', domain: 'REAL_LIFE' });
    const { refs } = await f.send(stream);
    const prompt = f.payloads[0].messages[0].content;
    const sent = [...f.store.assets.values()].filter(asset => prompt.includes(asset.display_text)).map(asset => asset.asset_id);
    for (const id of ['early', 'boundary', 'commitment']) assert.ok(sent.includes(id));
    assert.match(prompt, /面试时间丁/);
    assert.equal(refs.length, 20);
    assert.deepEqual(refs.map(ref => ref.id).sort(), [...sent, 'event'].sort());
    assert.ok(refs.every(ref => ref.available && ref.version === (ref.kind === 'LIFE_EVENT' ? 4 : 3)));
  });

  test('T12 仅本句授权的最终请求无历史、角色、资产和引用 stream=' + stream, async t => {
    const f = await outbound(t, { single: true, failStream: stream });
    f.add('hidden', '花园旧约');
    f.store.messages.set('old', { message_id: 'old', actor: 'USER', conversation_id: f.conversation.conversation_id, text: '历史秘密' });
    const result = await f.send(stream);
    assert.equal(result.status, 200);
    assert.deepEqual(result.refs, []);
    assert.equal(f.store.messageMemoryRefs.size, 0);
    assert.equal(f.payloads.length, stream ? 2 : 1);
    for (const body of f.payloads) {
      assert.equal(body.messages.length, 2);
      assert.deepEqual(body.messages[1], { role: 'user', content: '聊聊音乐' });
      assert.doesNotMatch(JSON.stringify(body), /花园旧约|历史秘密|栖夏|asset-data|conversation-summary-data/);
    }
  });
}

for (const mode of ['sync', 'stream', 'fallback', 'repair']) {
  test('T10 只记录产生终稿的适配器实际序列化的 ID 和版本，同文或相同尾号不混淆 ' + mode, async t => {
    const f = await outbound(t, { trim: mode !== 'repair', failStream: mode === 'fallback', repair: mode === 'repair' });
    f.add('omit0001', '同文来源');
    f.add('keep0001', '同文来源');
    const { refs } = await f.send(mode === 'stream' || mode === 'fallback');
    assert.equal(f.payloads.length, ['fallback', 'repair'].includes(mode) ? 2 : 1);
    assert.equal(f.payloads.at(-1).messages[0].content.match(/同文来源/g)?.length, 1);
    assert.deepEqual(refs.map(({ id, version }) => [id, version]), [['keep0001', 3]]);
  });
}

test('T12 末端只发本句时，即使上层误带候选和供应商伪造引用，也不能落入快照', async () => {
  const { buildMemoryRefs, replyMemoryRefs } = require('../src/domain/memory-reference-service');
  const pack = { confirmed_assets: [{ asset_id: 'not-sent', version: 1, display_text: '未授权的偏好' }],
    recent_context: [{ actor: 'USER', text: '未授权的历史' }] };
  pack.memory_refs = buildMemoryRefs(pack);
  const env = { QIYU_LLM_PROVIDER: 'qwen', QWEN_API_KEY: 'synthetic', QWEN_BASE_URL: 'https://api.deepseek.com' };
  const body = { schema_version: 'companion_reply.v1', reply_text: '听着呢。', style_tags: [], emotion: 'calm',
    speech: { eligible: false, style: null }, image_suggestion: { eligible: false, scene_code: null },
    world_state_patch_candidate: null, reality_action_candidate: null };
  const fetchImpl = grants.guardedFetch(async (_, init) => {
    assert.doesNotMatch(init.body, /未授权/);
    return Response.json({ memory_refs: pack.memory_refs, choices: [{ message: { content: JSON.stringify(body) } }] });
  }, async () => {}, 'deepseek-flash');
  const generator = createQwenReplyGenerator(env, { fetchImpl });
  const reply = await grants.context.run({ notice: grants.version, text: '聊聊音乐' }, () => generator('聊聊音乐', pack));
  assert.equal(reply.ai_generated, true);
  assert.deepEqual(replyMemoryRefs(pack, reply), []);
  assert.doesNotMatch(JSON.stringify(reply), /not-sent|未授权/);
});

test('T12 每次重试都核对本句授权，撤回错误不能被网络层再次重试', async () => {
  const env = { QIYU_LLM_PROVIDER: 'qwen', QWEN_API_KEY: 'synthetic', QWEN_BASE_URL: 'https://api.deepseek.com' };
  let checks = 0;
  let dispatched = 0;
  const fetchImpl = grants.guardedFetch(async () => { dispatched++; return { ok: false, status: 502 }; }, async () => {
    if (++checks > 1) throw Object.assign(new Error('revoked'), { code: 'CHAT_DATA_SCOPE', status: 422 });
  }, 'deepseek-flash');
  const generator = createQwenReplyGenerator(env, { fetchImpl });
  await assert.rejects(grants.context.run({ notice: grants.version, text: '聊聊音乐' }, () => generator('聊聊音乐', {})),
    { code: 'CHAT_DATA_SCOPE', status: 422 });
  assert.equal(checks, 2);
  assert.equal(dispatched, 1);
});

test('T10 格式重试耗尽后的固定提示不冒领模型引用', async t => {
  const f = await outbound(t, { invalid: true });
  f.add('hidden', '引用记录');
  const result = await f.send();
  assert.equal(f.payloads.length, 2);
  assert.equal(result.assistant.ai_generated, false);
  assert.equal(result.status, 404);
  assert.equal(f.store.messageMemoryRefs.size, 0);
});

test('T10 必要边界已超出引用上限时停止，不向供应商发送部分边界', async t => {
  const f = await outbound(t);
  for (let i = 0; i < 21; i++) f.add('must-' + i, '边界编号(' + i + ')', 'boundary');
  const result = await f.send();
  assert.equal(f.payloads.length, 0);
  assert.deepEqual(result, { status: 503, code: 'SERVICE_LIMITED' });
  assert.equal(f.store.messageMemoryRefs.size, 0);
});

async function extractAndConfirm(server) {
  const response = await fetch(`${server.base}/api/v1/conversations/${server.conversation.conversation_id}/messages`, {
    method: 'POST', headers: { ...server.headers, 'idempotency-key': `m-${Math.random()}` },
    body: JSON.stringify({ content: { text: '我周五要去面试' } })
  });
  await response.json();
  await runNextLifeEventExtractionJob({ store: server.store, extractionGenerator: async () => ({ candidates: INTERVIEW, provider: 'mock' }), now: new Date() });
  const candidate = (await (await fetch(`${server.base}/api/v1/memory-candidates`, { headers: server.headers })).json()).candidates.find((item) => item.type === 'life_event');
  const confirmed = await (await fetch(`${server.base}/api/v1/memory-candidates/${candidate.candidate_id}/confirm`, {
    method: 'POST', headers: { ...server.headers, 'idempotency-key': `cf-${Math.random()}` },
    body: JSON.stringify({ expected_version: candidate.version })
  })).json();
  return confirmed.event;
}

test('完成经历仍可被来源追溯：改写查询词缺少重叠时最近完成事件兜底，删除立即移除', async (t) => {
  const server = await setup();
  t.after(() => new Promise((resolve) => { server.app.closeAllConnections(); server.app.close(resolve); }));
  const event = await extractAndConfirm(server);
  server.store.lifeEvents.get(event.event_id).status = 'COMPLETED';
  const send = async (key) => (await (await fetch(`${server.base}/api/v1/conversations/${server.conversation.conversation_id}/messages`, {
    method: 'POST', headers: { ...server.headers, 'idempotency-key': key }, body: JSON.stringify({ content: { text: '上次找工作经历你还记得吗' } })
  })).json());
  const reply = await send('completed-recall');
  const refs = await (await fetch(`${server.base}/api/v1/messages/${reply.assistant_message.message_id}/memory-references`, { headers: server.headers })).json();
  assert.ok(refs.references.some((ref) => ref.kind === 'LIFE_EVENT' && ref.id === event.event_id && ref.available === true));
  server.store.lifeEvents.get(event.event_id).deleted_at = new Date().toISOString();
  const deletedReply = await send('completed-deleted');
  const deletedRefs = await (await fetch(`${server.base}/api/v1/messages/${deletedReply.assistant_message.message_id}/memory-references`, { headers: server.headers })).json();
  assert.ok(!deletedRefs.references.some((ref) => ref.kind === 'LIFE_EVENT'));
});

test('注入与快照：确认事件后发消息，助手消息带 LIFE_EVENT 引用且可用', async (t) => {
  const server = await setup();
  t.after(() => new Promise((resolve) => { server.app.closeAllConnections(); server.app.close(resolve); }));
  await extractAndConfirm(server);
  const reply = await fetch(`${server.base}/api/v1/conversations/${server.conversation.conversation_id}/messages`, {
    method: 'POST', headers: { ...server.headers, 'idempotency-key': `m2-${Math.random()}` },
    body: JSON.stringify({ content: { text: '帮我加油打打气' } })
  });
  const replyBody = await reply.json();
  assert.equal(reply.status, 201);
  const references = await (await fetch(`${server.base}/api/v1/messages/${replyBody.assistant_message.message_id}/memory-references`, { headers: server.headers })).json();
  assert.equal(references.message_id, replyBody.assistant_message.message_id);
  const lifeEventRef = references.references.find((item) => item.kind === 'LIFE_EVENT');
  assert.ok(lifeEventRef, '应注入已确认事件');
  assert.equal(lifeEventRef.available, true);
  assert.equal(lifeEventRef.title, '周五的产品经理面试');
  assert.equal(references.context_bundle_version, 'memory-refs.v1');
});

test('注入与快照：事件修订后旧引用 SUPERSEDED、删除后 DELETED（不回正文）', async (t) => {
  const server = await setup();
  t.after(() => new Promise((resolve) => { server.app.closeAllConnections(); server.app.close(resolve); }));
  const event = await extractAndConfirm(server);
  const reply = await (await fetch(`${server.base}/api/v1/conversations/${server.conversation.conversation_id}/messages`, {
    method: 'POST', headers: { ...server.headers, 'idempotency-key': `m2-${Math.random()}` },
    body: JSON.stringify({ content: { text: '帮我加油' } })
  })).json();
  const messageId = reply.assistant_message.message_id;

  await (await fetch(`${server.base}/api/v1/life-events/${event.event_id}`, {
    method: 'PATCH', headers: { ...server.headers, 'idempotency-key': `p-${Math.random()}` },
    body: JSON.stringify({ expected_version: 1, scheduled_at: '2026-10-05T09:00:00Z' })
  })).json();
  const afterRevise = await (await fetch(`${server.base}/api/v1/messages/${messageId}/memory-references`, { headers: server.headers })).json();
  const supersededRef = afterRevise.references.find((item) => item.kind === 'LIFE_EVENT');
  assert.equal(supersededRef.available, false);
  assert.equal(supersededRef.reason, 'SUPERSEDED');
  assert.equal(supersededRef.current_version, 2);
  assert.equal(supersededRef.title, undefined);

  await (await fetch(`${server.base}/api/v1/life-events/${event.event_id}`, {
    method: 'DELETE', headers: { ...server.headers, 'idempotency-key': `d-${Math.random()}` }
  })).json();
  const afterDelete = await (await fetch(`${server.base}/api/v1/messages/${messageId}/memory-references`, { headers: server.headers })).json();
  assert.equal(afterDelete.references.find((item) => item.kind === 'LIFE_EVENT').reason, 'DELETED');
});

test('注入与快照：无资产无事件时不落引用行（空引用不是错误）', async (t) => {
  const server = await setup();
  t.after(() => new Promise((resolve) => { server.app.closeAllConnections(); server.app.close(resolve); }));
  const reply = await (await fetch(`${server.base}/api/v1/conversations/${server.conversation.conversation_id}/messages`, {
    method: 'POST', headers: { ...server.headers, 'idempotency-key': `m-${Math.random()}` },
    body: JSON.stringify({ content: { text: '随便聊聊' } })
  })).json();
  assert.equal([...server.store.messageMemoryRefs.values()].length, 0);
  const missing = await fetch(`${server.base}/api/v1/messages/${reply.assistant_message.message_id}/memory-references`, { headers: server.headers });
  assert.equal(missing.status, 200);
  const receipt = await missing.json();
  assert.deepEqual(receipt.references, []);
  assert.equal(receipt.message_id, reply.assistant_message.message_id);
  assert.equal(receipt.context_bundle_version, null);
});

test('prompt 一致性：无 asset_id 时记忆块文本与 v1 逐字一致；有 asset_id/事件时才出现标注与事件块', () => {
  const legacyContext = { confirmed_assets: [{ type: 'memory', display_text: '用户养了一只橘猫', version: 1 }] };
  const legacy = buildMessages('你好', legacyContext);
  assert.match(legacy[0].content, /- 用户养了一只橘猫/u);
  assert.doesNotMatch(legacy[0].content, /\[\w{4}\/v1\]/u);
  assert.doesNotMatch(legacy[0].content, /active-life-event-data/u);

  const enrichedContext = {
    confirmed_assets: [{ asset_id: 'ras_abcd1234', type: 'memory', display_text: '用户养了一只橘猫', version: 1 }],
    active_life_events: [{ event_id: 'levt_abcd1234', version: 1, domain: 'REAL_LIFE', status: 'PLANNED', title: '周五的产品经理面试', scheduled_at: null, time_precision: 'UNKNOWN' }]
  };
  const enriched = buildMessages('你好', enrichedContext);
  assert.match(enriched[0].content, /- \[1234\/v1\] 用户养了一只橘猫/u);
  assert.match(enriched[0].content, /active-life-event-data/u);
  assert.match(enriched[0].content, /时间待用户确认，不得自行编造/u);
  assert.doesNotMatch(enriched[0].content, /undefined/u);
});
