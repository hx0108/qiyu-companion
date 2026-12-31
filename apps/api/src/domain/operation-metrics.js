'use strict';
const { textReview, runReview } = require('./chat-usage');

// 供应商调用埋点（PRD 6.6 成本埋点）：HTTP 路由与独立 Worker 进程共用同一份
// 实现，保证请求路径与后台任务化路径产出的指标形状一致（可观测性依赖它）。

function recordOperationMetric(store, { accountId, capability = 'CHAT_GENERATION', provider, modelVersion, inputTokens, outputTokens, latencyMs, outcome }) {
  if (!store.operationMetrics) return;
  const metric = { metric_id: store.next('met'), account_id: accountId, capability, provider: provider || 'unknown', model_version: modelVersion || null, input_tokens: Math.max(0, Number(inputTokens) || 0), output_tokens: Math.max(0, Number(outputTokens) || 0), latency_ms: Math.max(0, Number(latencyMs) || 0), outcome, created_at: new Date().toISOString() };
  store.operationMetrics.set(metric.metric_id, metric);
}

function providerName(provider, fallback) { return typeof provider?.provider === 'string' ? provider.provider : fallback || 'development-synthetic'; }
function providerModelVersion(provider, fallback = 'development-synthetic-v1') { return typeof provider?.modelVersion === 'string' ? provider.modelVersion : fallback; }

async function moderateTextWithMetric(store, account, textModerator, { text, conversationId, direction }, {scope, fragment, signal} = {}) {
  if (signal?.aborted) throw Object.assign(new Error('聊天已取消'), {code:'CLIENT_DISCONNECTED'});
  const startedAt = performance.now();
  const measured = scope === 'formal' || scope === 'realtime';
  const review = {sent: !textModerator[Symbol.for('qiyu.review.transport')] && Boolean(typeof text === 'string' && text.trim())};
  let moderation, outcome = 'FAILED', timeout = false;
  try {
    const invoke = () => textModerator({ text, accountId: account.account_id, conversationId, direction,
      ...(scope === 'formal' ? {textDeadlineMs:3000, ...(signal ? {signal} : {})} : {}) });
    moderation = await (measured ? runReview(review,invoke) : invoke());
    outcome = moderation && moderation.decision === 'PASS' ? 'COMPLETED'
      : moderation && ['REVIEW', 'BLOCK'].includes(moderation.decision) ? 'BLOCKED' : 'FAILED';
    return moderation;
  } catch (error) {
    timeout = error?.code === 'TENCENT_TIMEOUT';
    throw error;
  } finally {
    const latencyMs = Math.max(0, Math.round(performance.now()-startedAt));
    if (measured && review.sent) {
      textReview(textModerator, scope, fragment ? 'fragment' : direction === 'INPUT' ? 'input' : 'output', outcome, latencyMs, timeout);
    }
    // Existing DB counters retain their scope. Fragment reviews run outside
    // the account transaction and must not create a write per streamed clause.
    if (!fragment && (!measured || review.sent)) recordOperationMetric(store, { accountId: account.account_id, capability: 'TEXT_MODERATION', provider: providerName(textModerator, 'content-moderation'), modelVersion: moderation?.policyVersion || providerModelVersion(textModerator), inputTokens: 0, outputTokens: 0, latencyMs, outcome });
  }
}

async function moderateImageWithMetric(store, account, imageModerator, { fileUrl, dataId }) {
  const startedAt = Date.now();
  try {
    const moderation = await imageModerator({ fileUrl, dataId });
    const outcome = moderation && moderation.decision === 'PASS' ? 'COMPLETED'
      : moderation && ['REVIEW', 'BLOCK'].includes(moderation.decision) ? 'BLOCKED' : 'FAILED';
    recordOperationMetric(store, { accountId: account.account_id, capability: 'IMAGE_MODERATION', provider: providerName(imageModerator, 'image-moderation'), modelVersion: moderation?.policyVersion || providerModelVersion(imageModerator), inputTokens: 0, outputTokens: 0, latencyMs: Date.now() - startedAt, outcome });
    return moderation;
  } catch (error) {
    recordOperationMetric(store, { accountId: account.account_id, capability: 'IMAGE_MODERATION', provider: providerName(imageModerator, 'image-moderation'), modelVersion: providerModelVersion(imageModerator), inputTokens: 0, outputTokens: 0, latencyMs: Date.now() - startedAt, outcome: 'FAILED' });
    throw error;
  }
}

module.exports = { recordOperationMetric, providerName, providerModelVersion, moderateTextWithMetric, moderateImageWithMetric };
