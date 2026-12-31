'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { memoryV31Enabled, memoryV31Assignment } = require('../src/domain/memory-v31-rollout');

test('V3.1 stable assignment is independent of V3, and explicit allowlists override percentages', () => {
  const env = { QIYU_MEMORY_V3_MODE:'active', QIYU_MEMORY_V3_PERCENT:'100' };
  assert.equal(memoryV31Assignment('a', env).group, 'compat');
  Object.assign(env, { QIYU_MEMORY_V31_MODE:'active', QIYU_MEMORY_V31_PERCENT:'20' });
  const first = Array.from({length:100}, (_,i)=>memoryV31Enabled('id-' + i, 'ranking', env));
  assert.ok(first.includes(true) && first.includes(false));
  assert.deepEqual(first, first.map((_,i)=>memoryV31Enabled('id-' + i, 'web', env)));
  Object.assign(env, { QIYU_MEMORY_V31_ACCOUNTS:' a, b ', QIYU_MEMORY_V31_PERCENT:'100' });
  assert.equal(memoryV31Enabled('a','turn',env), true);
  assert.equal(memoryV31Enabled('c','turn',env), false);
  assert.equal(memoryV31Enabled('a','events',env), true);
  env.QIYU_MEMORY_V31_RANKING='off';
  assert.equal(memoryV31Enabled('a','ranking',env), false);
  assert.equal(memoryV31Enabled('a','summaryRead',env), true);
  assert.equal(memoryV31Enabled('a','summaryGenerate',env), true);
});

test('bad configuration and rollback fail closed, privacy controls cannot be assigned', () => {
  for (const mode of ['off','typo','shadow','active']) {
    const env = { QIYU_MEMORY_V31_MODE:mode, QIYU_MEMORY_V31_PERCENT:'101' };
    assert.equal(memoryV31Enabled('a','ranking',env),false);
    assert.equal(memoryV31Enabled('a','summaryGenerate',env),false);
    assert.equal(memoryV31Enabled('a','events',env),false);
  }
  assert.throws(() => memoryV31Enabled('a','deletion',{}), /UNKNOWN/);
  assert.equal(memoryV31Enabled('a','events',{}), false);
  assert.equal(memoryV31Enabled('a','events',{QIYU_MEMORY_V31_FINAL_EVENTS:'1'}),true);
  assert.equal(memoryV31Enabled('a','summaryRead',{QIYU_MEMORY_SUMMARY_READ:'off'}),false);
});
