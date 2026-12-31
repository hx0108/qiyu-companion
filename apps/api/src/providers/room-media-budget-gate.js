'use strict';
// Actual cost reservation and reconciliation are not implemented yet.
function assertRoomMediaBudgetReady(env) {
  if (env.NODE_ENV === 'development' && env.QIYU_ROOM_MEDIA_ENABLED === 'true') {
    throw new Error('ROOM_MEDIA_COST_BUDGET_NOT_READY');
  }
}
module.exports = { assertRoomMediaBudgetReady };
