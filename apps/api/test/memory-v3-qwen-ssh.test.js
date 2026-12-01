'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { openQwenSmokeBridge, config, planned, completed, question } = require('./helpers/memory-v3-qwen-ssh');

function openFixture(t, { fail = false, streamReply = false } = {}) {
  const start = (script) => spawn(process.execPath, ['-e', `
    let sent = 0;
    globalThis.fetch = async (url, request) => {
      if (url !== ${JSON.stringify(config.endpoint)} || request.headers.authorization !== 'Bearer remote-fixture') throw new Error('unexpected provider request');
      sent++;
      if (${fail}) return Response.json({ code: 'AccessDenied', message: 'response details' }, { status: 403 });
      if (request.headers.accept === 'text/event-stream') {
        return new Response('data: 录用\\n\\ndata: [DONE]\\n\\n', { headers: { 'content-type': 'text/event-stream' } });
      }
      return Response.json({ model: 'qwen3.8-flash', choices: [{ message: { content: 'fixture' } }], usage: { prompt_tokens: sent } });
    };
    ${script}
  `], { env: { ...process.env, QIYU_LLM_PROVIDER: 'qwen', QWEN_API_KEY: 'remote-fixture',
    QWEN_BASE_URL: '', DASHSCOPE_BASE_URL: '', QWEN_MODEL: '' }, stdio: ['pipe', 'pipe', 'ignore'] });
  const bridge = openQwenSmokeBridge({ start, streamReply });
  t.after(bridge.close);
  return bridge;
}

const extraction = (text) => JSON.stringify({ current_message: text, recent_context: [] });
const consolidation = JSON.stringify({ assets: [{ display_text: planned }, { display_text: completed }], revision_pairs: [] });

function request(bridge, stage, content, stream = false) {
  return bridge.request(stage, config.endpoint, { method: 'POST', signal: AbortSignal.timeout(3000),
    body: JSON.stringify({ model: config.model, stream, messages: [{ role: 'user', content }] }) });
}

test('SSH smoke protocol allows exactly four ordered synthetic provider calls', async (t) => {
  const bridge = openFixture(t);
  await bridge.ready;
  const inputs = [extraction(planned), extraction(completed), consolidation, question];
  for (const [index, { stage }] of config.expected.entries()) {
    const response = await request(bridge, stage, inputs[index]);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).usage.prompt_tokens, index + 1);
  }
  await assert.rejects(request(bridge, 'reply', question), /QWEN_SMOKE_SSH_/);
});

test('SSH smoke protocol stops on the first upstream rejection and returns only the safe error code', async (t) => {
  const bridge = openFixture(t, { fail: true });
  await bridge.ready;
  const response = await request(bridge, 'extract-planned', extraction(planned));
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { code: 'AccessDenied' });
  await assert.rejects(request(bridge, 'extract-completed', extraction(completed)), /QWEN_SMOKE_SSH_/);
});

test('SSH smoke relays the final provider event stream and rejects further calls', async (t) => {
  const bridge = openFixture(t, { streamReply: true });
  await bridge.ready;
  await request(bridge, 'extract-planned', extraction(planned));
  await request(bridge, 'extract-completed', extraction(completed));
  await request(bridge, 'consolidate', consolidation);
  const response = await request(bridge, 'reply', question, true);
  assert.match(response.headers.get('content-type'), /text\/event-stream/u);
  assert.equal(await response.text(), 'data: 录用\n\ndata: [DONE]\n\n');
  await assert.rejects(request(bridge, 'reply', question, true), /QWEN_SMOKE_SSH_/);
});

test('SSH smoke protocol rejects a different text and skipped stage before the provider call', async (t) => {
  const wrongText = openFixture(t);
  await wrongText.ready;
  await assert.rejects(request(wrongText, 'extract-planned', extraction('未授权的文本')), /QWEN_SMOKE_SSH_/);
  const skipped = openFixture(t);
  await skipped.ready;
  await assert.rejects(request(skipped, 'extract-completed', extraction(completed)), /QWEN_SMOKE_SSH_/);
});
