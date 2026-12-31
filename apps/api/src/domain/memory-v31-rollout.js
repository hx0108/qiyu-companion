'use strict';
const { createHash } = require('node:crypto');
const switches = Object.freeze({
  turn:'QIYU_MEMORY_V31_TURN', ranking:'QIYU_MEMORY_V31_RANKING',
  events:'QIYU_MEMORY_V31_FINAL_EVENTS', summaryGenerate:'QIYU_MEMORY_SUMMARY_GENERATE',
  summaryRead:'QIYU_MEMORY_SUMMARY_READ', web:'QIYU_MEMORY_V31_WEB'
});

// Without a rollout configuration retain existing endpoint behaviour. In
// particular a V3 allowlist never enables the V3.1 final-event experiment.
function memoryV31Assignment(accountId, env = process.env) {
  const bucket = createHash('sha256').update('qiyu-memory-31:' + accountId).digest().readUInt32BE(0) % 100;
  const allow = env.QIYU_MEMORY_V31_ACCOUNTS?.trim();
  const percent = Number(env.QIYU_MEMORY_V31_PERCENT);
  const assigned = allow ? allow.split(',').some(id => id.trim() === accountId)
    : Number.isInteger(percent) && percent > 0 && percent <= 100 && bucket < percent;
  const group = env.QIYU_MEMORY_V31_MODE === undefined ? 'compat'
    : env.QIYU_MEMORY_V31_MODE === 'active' && accountId && assigned ? 'active' : 'control';
  return { revision:'memory-31-r02', group, bucket };
}

function memoryV31Enabled(accountId, feature, env = process.env) {
  if (!Object.hasOwn(switches, feature)) throw new Error('UNKNOWN_MEMORY_FEATURE');
  const setting = env[switches[feature]];
  if (setting !== undefined && !['1','on','true'].includes(setting)) return false;
  const { group } = memoryV31Assignment(accountId, env);
  if (group === 'compat') return feature !== 'events' || setting === '1';
  return group === 'active';
}
module.exports = { memoryV31Assignment, memoryV31Enabled };
