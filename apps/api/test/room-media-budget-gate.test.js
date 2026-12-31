'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { assertRoomMediaBudgetReady } = require('../src/providers/room-media-budget-gate');
test('paid room voice remains disabled until cost budget enforcement is ready', () => {
  assert.throws(() => assertRoomMediaBudgetReady({ NODE_ENV: 'development', QIYU_ROOM_MEDIA_ENABLED: 'true' }), /ROOM_MEDIA_COST_BUDGET_NOT_READY/);
  assert.doesNotThrow(() => assertRoomMediaBudgetReady({ NODE_ENV: 'development' }));
  assert.doesNotThrow(() => assertRoomMediaBudgetReady({ NODE_ENV: 'production', QIYU_ROOM_MEDIA_ENABLED: 'true' }));
});
