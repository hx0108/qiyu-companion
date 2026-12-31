'use strict';

const { createHash } = require('node:crypto');

function assignedMode(accountId, env) {
  const mode = env.QIYU_MEMORY_V3_MODE;
  if (mode !== 'shadow' && mode !== 'active') return 'off';
  const allowlist = env.QIYU_MEMORY_V3_ACCOUNTS?.trim();
  if (allowlist) return allowlist.split(',').some((id) => id.trim() === accountId) ? mode : 'off';
  if (mode === 'shadow') return 'off';
  const percent = Number(env.QIYU_MEMORY_V3_PERCENT ?? 0);
  if (!Number.isInteger(percent) || percent < 1 || percent > 100) return 'off';
  const bucket = createHash('sha256').update(accountId).digest().readUInt32BE(0) % 100;
  return bucket < percent ? mode : 'off';
}

function memoryV3Mode(accountId, env = process.env) {
  return env.QIYU_MEMORY_V3_WRITE === 'off' ? 'off' : assignedMode(accountId, env);
}

function memoryV3ReadEnabled(accountId, env = process.env) {
  return env.QIYU_MEMORY_V3_RECALL !== 'off' && assignedMode(accountId, env) === 'active';
}

module.exports = { memoryV3Mode, memoryV3ReadEnabled };
