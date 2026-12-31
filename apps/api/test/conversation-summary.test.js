'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSummary, invalidateSummaries, validSummary } = require('../src/domain/conversation-summary');

test('摘要的截止时刻按毫秒比较，已过期的摘要不随时钟回拨重新入选', t => {
  let tick = 100;
  t.mock.method(performance, 'now', () => tick);
  const make = (id, end) => createSummary({ summaryId:id, accountId:'a1', conversationId:'c1',
    messages, revocationEpoch:0, text:'已确认的偏好', modelRouteId:'synthetic', promptVersion:'v1', retentionExpiresAt:end });
  const earlier = make('a', '2026-12-01T00:00:00.750Z');
  const other = make('b', '2026-12-02T00:00:00Z');
  const read = (row, now) => validSummary([row], messages, 'c1', 0, now);
  assert.equal(read(earlier, '2026-12-01T00:00:00.749Z'), earlier);
  assert.equal(read(earlier, '2026-12-01T00:00:00.750Z'), null);
  assert.equal(read(earlier, '2026-12-01T00:00:00.749Z'), null);
  assert.equal(read(other, '2026-12-01T00:00:00.749Z'), other);
  const equal = make('c', '2026-12-01T00:00:00Z');
  assert.equal(read(equal, '2026-12-01T00:00:00.000Z'), null);
  const unobserved = make('d', '2026-12-01T00:00:00.750Z');
  assert.equal(read(unobserved, '2026-12-01T00:00:00.000Z'), unobserved);
  tick += 750;
  assert.equal(read(unobserved, '2026-11-30T23:59:59.000Z'), null);
  assert.equal(read(make('e', 'not-a-date'), '2026-12-01T00:00:00.000Z'), null);
});
const messages = [
  { message_id: 'm1', conversation_id: 'c1', actor: 'USER', text: '你好', created_at: '2026-09-01T00:00:00Z' },
  { message_id: 'm2', conversation_id: 'c1', actor: 'ASSISTANT', text: '你好呀', created_at: '2026-09-01T00:01:00Z' }
];

test('同秒内不同毫秒的 PG 消息与 ISO 文本顺序一致，后续消息不能插入既有摘要来源区间', () => {
  const { compareMessages } = require('../src/domain/summary-sources');
  const rows = ['z1','z2','a1','a2'].map((message_id, i) => ({
    message_id, conversation_id:'c1', actor:i%2?'ASSISTANT':'USER', text:message_id,
    created_at: new Date(Date.UTC(2026, 11, 25, 10, 0, 0, 110 + Math.floor(i/2)))
  }));
  const expected = rows.map(m => m.message_id);
  const first = rows.slice(0,2).map(m => ({...m, created_at:m.created_at.toISOString()}));
  const summary = createSummary({summaryId:'ms', accountId:'a1', conversationId:'c1', messages:first,
    revocationEpoch:0, text:'第一轮', modelRouteId:'synthetic', promptVersion:'v1', retentionExpiresAt:'2027-01-01T00:00:00Z'});
  assert.equal(validSummary([summary], rows, 'c1', 0, '2026-12-26T00:00:00Z'), summary);
  assert.deepEqual(rows.toReversed().sort(compareMessages).map(m=>m.message_id), expected);
  assert.deepEqual([...first,...rows.slice(2)].sort(compareMessages).map(m=>m.message_id), expected);
});
test('摘要绑定连续源消息与撤销纪元，源内容变化后不可再使用', () => {
  const summary = createSummary({ summaryId: 's1', accountId: 'a1', conversationId: 'c1', messages, revocationEpoch: 0, text: '一次问候', modelRouteId: 'qwen3.8-flash', promptVersion: 'conversation-summary.v1', retentionExpiresAt: '2026-12-01T00:00:00Z' });
  const beforeExpiry = '2026-11-30T23:59:59Z';
  assert.equal(validSummary([summary], messages, 'c1', 0, beforeExpiry).summary_id, 's1');
  assert.equal(validSummary([summary], messages, 'c1', 0, '2026-12-01T00:00:00Z'), null);
  assert.equal(validSummary([summary], [{ ...messages[0], text: '已篡改' }, messages[1]], 'c1', 0, beforeExpiry), null);
  assert.equal(validSummary([summary], messages, 'c1', 1, beforeExpiry), null);
});
test('删除命中摘要源区间会立即失效', () => {
  const summary = createSummary({ summaryId: 's1', accountId: 'a1', conversationId: 'c1', messages, revocationEpoch: 0, text: '一次问候', modelRouteId: 'qwen3.8-flash', promptVersion: 'conversation-summary.v1', retentionExpiresAt: '2026-12-01T00:00:00Z' });
  const [invalidated] = invalidateSummaries([summary], messages, 'c1', ['m2']);
  assert.equal(invalidated.state, 'INVALIDATED');
});

test('过期摘要不会被重新送入模型上下文', () => {
  const summary = createSummary({ summaryId: 's1', accountId: 'a1', conversationId: 'c1', messages, revocationEpoch: 0, text: '一次问候', modelRouteId: 'qwen3.8-flash', promptVersion: 'conversation-summary.v1', retentionExpiresAt: '2026-09-01T00:00:00Z' });
  assert.equal(validSummary([summary], messages, 'c1', 0, '2026-09-02T00:00:00Z'), null);
});
