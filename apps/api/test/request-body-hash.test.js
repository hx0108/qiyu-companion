'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { stableHash } = require('../src/domain/request-body-hash');
test('idempotency hash ignores object key order but preserves array order and values', () => {
  assert.equal(stableHash({b:[{y:2,x:1}],a:3}), stableHash({a:3,b:[{x:1,y:2}]}));
  assert.notEqual(stableHash({a:[1,2]}), stableHash({a:[2,1]}));
  assert.notEqual(stableHash({a:1}), stableHash({a:2}));
});
