'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const cases = require('../../../development/eval/memory-v3-event-development-bank.json');
const { eventSignal, validateEventOperations } = require('../src/domain/memory-v3-events');
const { packConsolidation } = require('../src/domain/memory-v3-input');

for (const sample of cases) test(sample.id, () => {
  const sources = sample.turns.map((display_text, index) => ({ asset_id: `asset-${index}`,
    message_id: sample.missingSourceAt === index ? null : `message-${index}`, topic_key: 'recent', display_text }));
  const signals = sources.map((source) => eventSignal(source)).map((signal) => signal && [signal.anchor, signal.stage]);
  assert.deepEqual(signals, sample.signals);
  const output = [{ operation: 'LINK_EVENT', asset_ids: sources.map((source) => source.asset_id) }];
  assert.equal(Boolean(validateEventOperations(output, sources)), sample.link);
});

test('a named event keeps its related stages in the same budgeted request', () => {
  const asset = (index, display_text, topic_key = 'recent') => ({ asset_id: `asset-${index}`, message_id: `message-${index}`, topic_key, display_text });
  const latest = asset(0, '我完成了腾讯产品经理面试');
  const earlier = asset(9, '我准备腾讯产品经理面试');
  const unrelated = Array.from({ length: 8 }, (_, i) => asset(i + 1, '完整证据'.repeat(58), 'interests'));
  const batch = packConsolidation([latest, ...unrelated, earlier], []);
  assert.deepEqual(batch.sources.slice(0, 2), [latest, earlier]);
  assert.ok(batch.more);
  assert.ok(batch.inputBound <= 6000);
});
