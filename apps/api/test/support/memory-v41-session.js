'use strict';

const assert = require('node:assert/strict');
const { Readable, PassThrough } = require('node:stream');
const { DevelopmentStore } = require('../../src/domain/store');
const { createApp, TOKENS } = require('../../src/app');
const { SENT_MEMORY_REFS, VERIFY_OUTBOUND } = require('../../src/domain/memory-reference-service');

async function session(t, options = {}) {
  const accountId = 'acct_dev_alice';
  const store = new DevelopmentStore();
  for (const [k,v] of Object.entries({ QIYU_MEMORY_V41_MODE: 'isolated', QIYU_MEMORY_V41_ACCOUNTS: accountId,
    QIYU_THREE_CHARACTERS: 'enabled', QIYU_THREE_CHARACTER_ACCOUNTS: accountId })) {
    const before = process.env[k];
    process.env[k] = v;
    t.after(() => { if (before === undefined) delete process.env[k]; else process.env[k] = before; });
  }
  const requests = [];
  const reply = async (text, pack) => {
    await pack[VERIFY_OUTBOUND]?.();
    requests.push(pack);
    const response = options.reply ? await options.reply(text, pack) : '我在听。';
    return { provider: 'synthetic', model_version: 'synthetic', reply_text: response, ai_generated: true,
      usage: { input_tokens: 10, output_tokens: 4 }, [SENT_MEMORY_REFS]: pack.memory_refs ?? [] };
  };
  const server = createApp({ store, summaryEnabled: false, mediaStore: {}, imageStore: {}, emailAuthKey: null,
    replyGenerator: reply, streamingReplyGenerator: { generateStream: async (text, pack, next) => {
      const result = await reply(text, pack);
      await next(result.reply_text);
      return result;
    } } });
  t.after(() => server.emit('close'));
  let seq = 0;
  function request(path, body, method = body ? 'POST' : 'GET', key, capable=!options.oldClient) {
    return new Promise((resolve, reject) => {
      const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
        url: path.startsWith('/') ? path : '/api/v1/' + path, method,
        headers: { authorization: 'Bearer ' + TOKENS.keys().next().value, 'idempotency-key': key ?? 'v41-'+(++seq),
          ...(capable?{'x-memory-scope':'v4.1'}:{}),'content-type': 'application/json' }
      });
      const res = new PassThrough();
      let payload = '';
      res.writeHead = status => { res.statusCode = status; };
      res.on('data', chunk => { payload += chunk; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: payload.startsWith('event: ') ? payload : JSON.parse(payload) }); }
        catch (err) { reject(err); }
      });
      server.emit('request', req, res);
    });
  }
  async function api(...args) {
    const { status, data } = await request(...args);
    assert.ok(status >= 200 && status < 300, args[0] + ' ' + status + ' ' + data?.error?.code);
    return data;
  }
  const notice = (await api('required-notices')).notices[0];
  await api('required-notices/'+notice.notice_id+'/displayed', { notice_version: notice.notice_version });
  await api('age/declarations', { date_of_birth: '1990-01-01', confirmed_18_plus: true });
  const role = (await api('characters', { name: '小舟' })).character;
  const open = async (id = role.character_id) => (await api('conversations', { character_id: id })).conversation;
  const first = await open();
  const send = (text, c = first, stream = false) => api('conversations/'+c.conversation_id+'/messages', { content: { text }, stream });
  const preference = body => api('privacy/automatic-memory', body);
  const enroll = async categories => {
    const p = await preference();
    assert.equal(p.scope_version, 'v4.1');
    assert.ok(p.scope_token);
    return preference({ enabled: true, expected_version: p.version, scope_version: p.scope_version,
      scope_token: p.scope_token, categories: categories ?? p.available_categories });
  };
  const context = () => requests.at(-1);
  const sent = () => [...context().automatic_assets, ...context().confirmed_assets].map(a => a.display_text);
  const readAs=(path,capable)=>api(path,undefined,'GET',undefined,capable);
  return { accountId, store, api, request, send, first, open, role, requests, preference, enroll, context, sent,readAs };
}
module.exports = { session };
