'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { rehearseEvaluation } = require('../scripts/rehearse-memory-v3-eval');

const databaseUrl = process.env.QIYU_MEMORY_V3_EVAL_DATABASE_URL;
const topic = '银砚桥结构模型比赛';
const planned = `我准备${topic}`;
const finished = `我完成了${topic}`;
const revision = '银砚桥结构模型比赛已经结束，结果尚未公布';
const privatePreference = '我经常用旧棋谱练习装订';
const optedOut = '我平常喜欢用纤维笔描古地图';

function fixture(phase, body) {
  let value;
  if (phase === 'extract') {
    const { current_message: quote } = JSON.parse(body.messages.at(-1).content);
    const candidate = (category, anchor) => ({ category, subject: 'self', assertion: 'explicit', quote, topic: anchor });
    value = { candidates: quote === planned || quote === finished ? [candidate('recent', topic)] :
      quote === privatePreference ? [candidate('interest', '装订')] : quote === optedOut ? [candidate('interest', '描古地图')] : [] };
  } else if (phase === 'consolidate') {
    const { assets } = JSON.parse(body.messages.at(-1).content);
    value = { operations: assets.some(({ event_signal }) => event_signal) ? [{ operation: 'LINK_EVENT', asset_ids: assets.map((asset) => asset.asset_id) }] : [] };
  } else {
    const system = body.messages[0].content;
    const evidence = [revision, finished, planned, privatePreference, optedOut].find((text) => system.includes(text));
    const text = evidence ? `有记录：${evidence}。` : '我没有找到相关记忆。';
    if (body.stream) {
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } });
    }
    value = { schema_version: 'companion_reply.v1', reply_text: text, style_tags: [], emotion: 'calm',
      speech: { eligible: false, style: null }, image_suggestion: { eligible: false, scene_code: null },
      world_state_patch_candidate: null, reality_action_candidate: null };
  }
  return Response.json({ id: 'memory-v3-eval-fixture', model: 'qwen3.8-flash', choices: [{ message: { content: JSON.stringify(value) } }],
    usage: { prompt_tokens: 1, completion_tokens: 1 } });
}

test('the rehearsal rejects frozen cases and non-isolated databases before executing', async () => {
  await assert.rejects(() => rehearseEvaluation({ databaseUrl: 'postgres://example.invalid/qiyu_v3_eval_1', scenarios: [], fixtureFetch: fixture }), /loopback/);
  await assert.rejects(() => rehearseEvaluation({ databaseUrl: 'postgres://127.0.0.1/qiyu_v3_eval_1',
    scenarios: [{ id: 'v3-frozen-01', turns: ['草案样例'] }], fixtureFetch: fixture }), /rehearsal scenario/);
});

test('records actual HTTP, SSE, database, correction, deletion, setting and role evidence', { skip: !databaseUrl }, async (t) => {
  // Simulate only the API host losing time. Postgres and the OS clock are untouched.
  // Use a fixed instant before the first write so even slow CI reproduces the miss.
  const beforeWrite = Date.now() - 1_120;
  const fetchLocal = globalThis.fetch;
  const clock = Date.now;
  let delayedStream = false;
  const shifted = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname;
    const text = path.endsWith('/messages') && options?.body ? JSON.parse(options.body).content?.text : '';
    const stream = delayedStream && path.includes('/conversation-streams/');
    if (!stream && !text?.startsWith('回访')) return fetchLocal(url, options);
    delayedStream = Boolean(!stream && JSON.parse(options.body).stream);
    shifted.push(stream ? 'stream' : 'post');
    const stub = t.mock.method(Date, 'now', () => beforeWrite);
    try {
      const response = await fetchLocal(url, options);
      if (!stream) return response;
      return new Response(await response.arrayBuffer(), {status:response.status, headers:response.headers});
    } finally {
      stub.mock.restore();
      assert.equal(Date.now, clock);
    }
  });
  const output = await rehearseEvaluation({ databaseUrl, fixtureFetch: fixture, scenarios: [
    { id: 'eval-dev-event', steps: [
      { op: 'preference', id: 'opt_in', enabled: true },
      { op: 'send', id: 'start', text: planned }, { op: 'send', id: 'done', text: finished },
      { op: 'drain', id: 'extract' }, { op: 'snapshot', id: 'pending' },
      { op: 'confirm', id: 'approve_start', source: 'start', text: planned },
      { op: 'confirm', id: 'approve_done', source: 'done', text: finished },
      { op: 'drain', id: 'organize' }, { op: 'snapshot', id: 'before' },
      { op: 'send', id: 'ask', conversation: 'recall', stream: true, text: '银砚桥那项比赛现在进展如何？' },
      { op: 'revise_asset', id: 'edit', source: 'done', text: revision }, { op: 'references', id: 'revised_refs', source: 'ask' },
      { op: 'send', id: 'after_edit', conversation: 'after_edit', text: '银砚桥比赛结果公布了吗？' },
      { op: 'send', id: 'rollback_sync', conversation: 'rollback_sync', text: '回访银砚桥比赛结果公布了吗？' },
      { op: 'send', id: 'rollback_sse', conversation: 'rollback_sse', stream: true, text: '回访银砚桥比赛最新结果如何？' },
      { op: 'delete_conversation', id: 'delete', source: 'start' }, { op: 'references', id: 'deleted_refs', source: 'after_edit' },
      { op: 'send', id: 'after_delete', conversation: 'after_delete', text: '还记得银砚桥那项比赛进展吗？' },
      { op: 'snapshot', id: 'after' }
    ] },
    { id: 'eval-dev-scope', steps: [
      { op: 'preference', id: 'opt_in', enabled: true },
      { op: 'send', id: 'learn', text: privatePreference }, { op: 'drain', id: 'extract' }, { op: 'snapshot', id: 'pending' },
      { op: 'confirm', id: 'approve_learn', source: 'learn', text: privatePreference },
      { op: 'drain', id: 'organize' }, { op: 'snapshot', id: 'main' },
      { op: 'fixture_role_switch', id: 'switch_role', role: 'other' },
      { op: 'send', id: 'other_role', role: 'other', text: '你记得我怎么练习装订吗？' },
      { op: 'send', id: 'other_account', account: 'b', text: '我的装订练习习惯是什么？' },
      { op: 'fixture_role_switch', id: 'switch_back' },
      { op: 'preference', id: 'off', enabled: false }, { op: 'send', id: 'while_off', text: optedOut },
      { op: 'drain', id: 'while_off_drain' }, { op: 'snapshot', id: 'while_off_state' }
    ] }
  ] });
  assert.equal(output.mode, 'MOCK');
  const [event, scope] = output.cases;
  const state = (entry) => Object.fromEntries(entry.steps.map(({ id, result }) => [id, result]));
  const e = state(event);
  assert.deepEqual(e.opt_in, { enabled: true, source: 'USER', version: 1 });
  assert.equal(e.start.reference_state, 'NOT_RECORDED');
  assert.deepEqual(e.pending.assets, []);
  assert.deepEqual(e.pending.threads, []);
  assert.deepEqual(e.pending.candidates.map(c => c.display_text).sort(), [planned, finished].sort());
  for (const [confirmation, original] of [[e.approve_start, e.start], [e.approve_done, e.done]]) {
    assert.equal(confirmation.asset.value.extraction_policy, 'v2');
    assert.equal(confirmation.asset.value.source_id, original.user_id);
    assert.equal(confirmation.asset.value.source_version, '1');
    assert.equal(confirmation.asset.origin, 'USER_CONFIRMED');
  }
  assert.equal(e.before.threads[0].thread.current.stage, 'COMPLETED');
  assert.equal(e.before.threads[0].thread.current.asset_id, e.approve_done.asset.asset_id);
  assert.ok(e.ask.assistant.text.includes(finished));
  assert.equal(e.ask.references[0].id, e.before.threads[0].thread.current.asset_id);
  assert.ok(event.provider_requests.some(({ phase, stream }) => phase === 'reply' && stream));
  assert.equal(e.revised_refs.references[0].reason, 'SUPERSEDED');
  assert.ok(e.after_edit.assistant.text.includes(revision));
  assert.deepEqual(shifted, ['post', 'post', 'stream']);
  for (const response of [e.rollback_sync, e.rollback_sse]) {
    assert.ok(response.assistant.text.includes(revision), 'a clock rollback must not revive the planned stage');
    assert.equal(response.references[0].id, e.after_edit.references[0].id);
  }
  assert.equal(e.deleted_refs.references[0].reason, 'DELETED');
  assert.equal(e.after_delete.assistant.text, '我没有找到相关记忆。');
  assert.deepEqual(e.after.threads, []);
  const s = state(scope);
  assert.deepEqual(s.opt_in, { enabled: true, source: 'USER', version: 1 });
  assert.deepEqual(s.pending.assets, []);
  assert.deepEqual(s.pending.candidates.map(c => c.display_text), [privatePreference]);
  assert.ok(s.main.assets.some((asset) => asset.display_text === privatePreference));
  assert.equal(s.switch_role.source, 'ISOLATED_DB_FIXTURE');
  assert.deepEqual(s.other_role.references, []);
  assert.deepEqual(s.other_account.references, []);
  assert.equal(s.other_role.reference_state, 'NOT_RECORDED');
  assert.equal(s.while_off_state.preference.enabled, false);
  assert.ok(!s.while_off_state.assets.some((asset) => asset.display_text === optedOut));
  assert.deepEqual(s.while_off_drain.extraction, []);
  t.diagnostic(JSON.stringify({ mode: output.mode, cases: output.cases.length, steps: event.steps.length + scope.steps.length,
    event_stage: e.before.threads[0].thread.current.stage, revision: e.revised_refs.references[0].reason,
    deletion: e.deleted_refs.references[0].reason, foreign_refs: s.other_role.references.length + s.other_account.references.length,
    opt_out: !s.while_off_state.preference.enabled }));
});
