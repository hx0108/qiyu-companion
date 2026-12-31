'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ageInShanghai } = require('../src/domain/declared-age');

test('age changes on the eighteenth birthday at midnight in Shanghai', () => {
  assert.equal(ageInShanghai('2008-11-26', new Date('2026-11-25T15:59:59Z')), 17);
  assert.equal(ageInShanghai('2008-11-26', new Date('2026-11-25T16:00:00Z')), 18);
});

test('birth date must be an actual calendar date on or before today', () => {
  const now = new Date('2026-11-26T01:00:00Z');
  for (const value of ['2009-02-29', '0000-10-10', '2026-11-27', '', null]) {
    assert.equal(ageInShanghai(value, now), null);
  }
  assert.equal(ageInShanghai('2008-02-29', now), 18);
});
