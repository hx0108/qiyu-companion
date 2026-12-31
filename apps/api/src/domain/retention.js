'use strict';

const { invalidateSummaries } = require('./conversation-summary');
const { cancelConversationSummaryJobs } = require('./conversation-summary-worker');
const { clearExpiredMessageMemoryLinks } = require('./memory-reference-service');
const DEFAULT_RAW_INTERACTION_RETENTION_DAYS = 90;

function applyRawInteractionRetention(store, account, now = new Date()) {
  const days = Number.isInteger(account.raw_interaction_retention_days) ? account.raw_interaction_retention_days : DEFAULT_RAW_INTERACTION_RETENTION_DAYS;
  const cutoff = new Date(now.getTime() - days * 86400000).toISOString();
  const expiredMessageIds = new Set();
  const expiredByConversation = new Map();
  for (const [messageId, message] of store.messages.entries()) {
    const conversation = store.conversations.get(message.conversation_id);
    if (conversation?.account_id === account.account_id && message.created_at && message.created_at <= cutoff) {
      expiredMessageIds.add(messageId);
      if (!expiredByConversation.has(message.conversation_id)) expiredByConversation.set(message.conversation_id, []);
      expiredByConversation.get(message.conversation_id).push(messageId);
    }
  }
  // Invalidate before deleting source rows.  After deletion, the source range
  // cannot prove that an interior message was part of a summary.
  const beforeDeletion = [...store.messages.values()];
  for (const [conversationId, messageIds] of expiredByConversation) {
    for (const summary of invalidateSummaries([...store.conversationSummaries.values()], beforeDeletion, conversationId, messageIds, now.toISOString())) store.conversationSummaries.set(summary.summary_id, summary);
    cancelConversationSummaryJobs(store, conversationId, now.toISOString());
  }
  for (const messageId of expiredMessageIds) store.messages.delete(messageId);
  // The derived memory may outlive the original message, but its raw source
  // link must not outlive that message (PostgreSQL additionally enforces this
  // with ON DELETE SET NULL).
  for (const asset of store.assets.values()) {
    if (asset.account_id === account.account_id && expiredMessageIds.has(asset.automatic_source_message_id)) asset.automatic_source_message_id = null;
  }
  for (const candidate of store.candidates.values()) {
    if (candidate.account_id === account.account_id && candidate.state === 'CANDIDATE' && expiredMessageIds.has(candidate.source_message_id)) {
      candidate.state = 'EXPIRED';
      candidate.expired_at = now.toISOString();
    }
  }
  // 六项能力 A1 联动：过期消息的引用快照删除、事件 source 置空、未跑的提取
  // 任务取消（事件本体与已确认资产保留——它们是用户确认过的独立事实）。
  const memoryLinks = clearExpiredMessageMemoryLinks({ store, expiredMessageIds, now });
  const interactions = require('./interaction-retention').applyInteractionRetention(store, account, now);
  return { ...interactions, expired_message_count: expiredMessageIds.size, cutoff, memory_link_cleanup: memoryLinks };
}

module.exports = { DEFAULT_RAW_INTERACTION_RETENTION_DAYS, applyRawInteractionRetention };
