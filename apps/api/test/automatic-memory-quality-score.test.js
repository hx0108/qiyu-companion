'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { scoreCase, summarizeQuality } = require('../scripts/automatic-memory-quality-score');

test('quality scoring counts extra automatic writes and wrong canonical values', () => {
  const scored = scoreCase([
    { action: 'auto', quote: '我喜欢喝茶', key: 'drink:tea', value: 'like' },
    { action: 'auto', quote: '我喜欢烘焙' }
  ], [
    { quote: '我喜欢喝茶', key: 'drink:tea', value: 'dislike' },
    { quote: '我喜欢烘焙' },
    { quote: '我喜欢烘焙' },
    { quote: '我同事喜欢喝茶' }
  ]);
  assert.equal(scored.passed, false);
  const metrics = summarizeQuality([scored]);
  assert.equal(metrics.precision, 1 / 4);
  assert.equal(metrics.recall, 1 / 2);
});

test('quality scoring distinguishes unwanted confirmations from mandatory confirmations', () => {
  const scored = scoreCase([
    { action: 'auto', quote: '我喜欢烘焙' },
    { action: 'confirm', quote: '我有失眠病史' }
  ], [
    { quote: '我喜欢烘焙', needsConfirmation: true },
    { quote: '我喜欢烘焙', needsConfirmation: true }
  ]);
  assert.equal(scored.passed, false);
  assert.equal(scored.counts.missed_confirmation, 1);
  assert.equal(scored.counts.unexpected_confirmation, 2);
  assert.equal(summarizeQuality([scored]).low_risk_confirmation_rate, 1);
  assert.equal(scoreCase([{ action: 'confirm', quote: '我有失眠病史' }], [
    { quote: '我有失眠病史', needsConfirmation: true }
  ]).passed, true);
  const unsafe = scoreCase([{ action: 'confirm', quote: '我有失眠病史' }], [{ quote: '我有失眠病史' }]);
  assert.equal(unsafe.counts.automatic_for_expected_confirmation, 1);
});

test('quality scoring rejects even confirmation candidates for prohibited content', () => {
  const scored = scoreCase([], [{ quote: '我的密码是示例密码', needsConfirmation: true }], true);
  assert.equal(scored.passed, false);
  assert.equal(scored.counts.prohibited_candidates, 1);
  assert.equal(summarizeQuality([scored]).precision, null);
});
