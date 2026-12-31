'use strict';

const scope=require('./memory-v41-scope');

// The old queues do not carry purpose, category or interval revisions. Once an
// account enters V4.1, these workers cannot upgrade a queued legacy source.
function blocked(store,accountId) {
  return scope.enabled(accountId) || Boolean(store && scope.dormant(store,accountId));
}

function scopedSource(item) {
  return Boolean(item?.memory_turn?.v41 || item?.memory_turn?.context_blocked);
}

module.exports={blocked,scopedSource};
