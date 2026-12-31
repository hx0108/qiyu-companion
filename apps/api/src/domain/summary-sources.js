'use strict';

const { memoryV31Enabled } = require('./memory-v31-rollout');
const legacy = require('./legacy-memory-worker-scope');

function generationAllowed(accountId) {
  return !legacy.blocked(null,accountId) && process.env.QIYU_MEMORY_SUMMARY_GENERATE !== 'off' && (!accountId || memoryV31Enabled(accountId,'summaryGenerate'));
}
function summaryReadAllowed(accountId) {
  return !legacy.blocked(null,accountId) && process.env.QIYU_MEMORY_SUMMARY_READ !== 'off' && (!accountId || memoryV31Enabled(accountId,'summaryRead'));
}

// Pair by source id, even if two streams finish in the opposite order.
// Legacy conversations have no id. Only adjacent user/assistant pairs qualify.
function completedSources(messages) {
  const users = new Map();
  const result = [];
  let previous = null;
  for (const item of messages) {
    const stamp = item.memory_turn;
    if (item.deleted_at || item.memory_refused || item.memory_revoked_at ||
        item.shared_dependencies?.length || item.attachments?.length || !item.text?.trim() ||
        (stamp && !stamp.completed)) {
      previous = null;
      continue;
    }
    if (item.actor === 'USER') {
      previous = !stamp ? item : null;
      if (stamp?.source_id === item.message_id) users.set(item.message_id,item);
      continue;
    }
    const question = stamp ? users.get(stamp.source_id) : previous;
    if (question && item.actor === 'ASSISTANT' && item.ai_generated !== false &&
        question.conversation_id === item.conversation_id && question.call_session_id === item.call_session_id) {
      result.push(question,item);
      users.delete(question.message_id);
    }
    previous = null;
  }
  return result;
}

function messageTime(value) {
  // PostgreSQL returns Date objects. Parsing their display strings discards
  // milliseconds and can interleave two separate turns in the same second.
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

function compareMessages(a,b) {
  const t = messageTime(a.created_at) - messageTime(b.created_at);
  return t || Number(a.actor === 'ASSISTANT') - Number(b.actor === 'ASSISTANT') ||
    String(a.message_id).localeCompare(String(b.message_id));
}

module.exports = { generationAllowed, summaryReadAllowed, completedSources, compareMessages };
