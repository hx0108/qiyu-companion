'use strict';

const { lexicalPhrases } = require('./relationship-recall');
const { normalizeFact, sameFact } = require('./memory-fact-controls');

// Only explicit first-person facts are candidates; questions, role-play and
// transient chat do not silently become durable facts.
function explicitFact(text) {
  return normalizeFact(text);
}
function deriveFactCandidate(text, context) {
  const fact = explicitFact(text);
  if (!fact) return null;
  if ((context?.confirmed_assets ?? []).some((asset) => sameFact(asset, fact))) return null;
  return { type: 'development_note', normalized_value: { text: fact.text, fact_key: fact.key, fact_value: fact.value }, display_text: `你提到：“${fact.text}”`, confidence: 0.8 };
}
function unresolvedFactKeys(assets) {
  const values = new Map();
  for (const asset of assets) {
    if (asset.fact_conflict === 'RESOLVED_NEW') continue;
    const fact = normalizeFact(asset);
    if (!fact) continue;
    if (!values.has(fact.key)) values.set(fact.key, new Set());
    values.get(fact.key).add(fact.value);
  }
  return new Set([...values].filter(([, entries]) => entries.size > 1).map(([key]) => key));
}
// Keep a long source only when its last assertion is complete and independent.
// A speaker, condition or correction outside a cut can reverse its meaning.
function boundedEvidence(message) {
  const text = String(message.text ?? '');
  if (text.length <= 100) return text;
  if (message.actor !== 'USER' || /[“”「」『』"‘’：:？?]|如果|假如|假设|要是|要不|反话|玩笑|说反|纠正|更正|故事|剧情|扮演|同事|闺蜜|朋友|别人|他说|她说|转述|原话|例如|比如|其实|之前|以前|曾经|不是|并非|可能|暂时/u.test(text)) return null;
  const suffix = text.slice(-100).match(/我(?:现在)?(?:最)?(?:不喜欢|讨厌|喜欢|住在|居住在)[^，,。！!；;\n我]{1,60}[。！]?$/u)?.[0];
  if (!suffix || !explicitFact(suffix)) return null;
  const prefix = text.slice(0, -suffix.length);
  if (/我|你|(?<!其)他|她|说|却|但|没|不|否|喜欢|讨厌|住在/u.test(prefix)) return null;
  return suffix;
}

function correctedSources(messages) {
  const corrected = new Set();
  let prior = null;
  for (const item of messages) {
    if (item.actor !== 'USER') continue;
    if (prior && /(?:刚才|前面|上面|上一句|那句|刚刚|我)(?:我)?(?:说反了|说错了|是反话|是开玩笑|只是转述|说的是反话|说的是假设|是同事说的)/u.test(item.text)) {
      corrected.add(prior.message_id);
    }
    prior = item;
  }
  return corrected;
}

function contextBridge(messages, recentLimit, query, { requireMatch = false } = {}) {
  const older = messages.slice(0, Math.max(0, messages.length - recentLimit));
  if (!older.length) return [];
  const corrected = correctedSources(messages);
  const queryGrams = [...lexicalPhrases(query)];
  const selected = [];
  for (const [index, message] of older.entries()) {
    if (message.memory_revoked_at || message.deleted_at || message.revoked_at || corrected.has(message.message_id)) continue;
    const text = boundedEvidence(message);
    if (!text) continue;
    const lower = text.toLowerCase();
    const score = queryGrams.reduce((total, term) => total + Number(lower.includes(term)), 0);
    if (requireMatch && !score) continue;
    selected.push({ index, score, source_message_id: message.message_id, actor: message.actor, text });
  }
  return selected.sort((a, b) => b.score - a.score || b.index - a.index).slice(0, 40)
    .sort((a, b) => a.index - b.index).map(({ source_message_id, actor, text }) => ({ source_message_id, actor, text }));
}
// Qwen selects exact quotations, not paraphrased facts. Even a plausible model
// invention is rejected unless its quote belongs to the cited source message.
// A substring alone is not semantically grounded: it can omit negation,
// conditions or a reported speaker. Retain the entire bounded source message.
function groundedSummary(raw, messages, previousSummary) {
  let parsed;
  try { parsed = JSON.parse(raw); } catch { throw new TypeError('summary must return source-grounded excerpts'); }
  if (!Array.isArray(parsed.excerpts) || !parsed.excerpts.length || parsed.excerpts.length > 12) throw new TypeError('invalid summary excerpts');
  if (messages.some(message => message.memory_revoked_at || message.deleted_at || message.revoked_at)) throw new TypeError('summary source revoked');
  const source = new Map(messages.map((message) => [message.message_id, message]));
  const corrected = correctedSources(messages);
  const latestFacts = new Map();
  for (const message of messages) {
    if (corrected.has(message.message_id)) continue;
    const fact = message.actor === 'USER' ? explicitFact(message.text) : null;
    if (fact) latestFacts.set(fact.key, { fact, message });
  }
  const excerpts = parsed.excerpts.map((item) => {
    const message = source.get(item.message_id);
    if (!message || typeof item.quote !== 'string' || !item.quote.trim() || item.quote.length > 180 || !message.text.includes(item.quote)) throw new TypeError('summary excerpt does not match source');
    if (message.text.length > 600) throw new TypeError('summary source is too long to retain complete context');
    if (corrected.has(message.message_id)) return null;
    // Keep one source per physical line so incremental summaries do not drop
    // a continuation containing negation or a reported speaker.
    return `[${message.message_id}/${message.actor === 'USER' ? '用户' : '助手'}] ${message.text.replace(/[\r\n]+/g, ' ')}`;
  });
  const priorLines = previousSummary ? String(previousSummary).split('\n').filter((line) => /^\[[^\]]+\/(?:用户|助手)\] /.test(line)).slice(-6) : [];
  // Old v1 summaries remain available as explicitly unverified historical
  // context; they are never relabelled as source-verified v2 quotations.
  const newerFacts = new Map([...latestFacts].map(([key, { fact }]) => [key, fact.value]));
  const currentExcerpts = excerpts.filter((line) => {
    if (!line) return false;
    const fact = explicitFact(line.replace(/^\[[^\]]+\/(?:用户|助手)\] /, ''));
    return !fact || !newerFacts.has(fact.key) || newerFacts.get(fact.key) === fact.value;
  });
  const corrections = [...latestFacts.values()].slice(-6).map(({ fact, message }) => `[${message.message_id}/用户] ${fact.text}`);
  const prior = priorLines.length ? priorLines.filter((line) => {
    const fact = explicitFact(line.replace(/^\[[^\]]+\/(?:用户|助手)\] /, ''));
    return !fact || !newerFacts.has(fact.key) || newerFacts.get(fact.key) === fact.value;
  }) : previousSummary && String(previousSummary).length <= 450 ? [`[旧版摘要/语义未核对] ${String(previousSummary)}`] : [];
  // Never truncate a verified source line mid-sentence to meet the budget.
  // Prefer corrections and this batch before inherited excerpts.
  const lines = [];
  let length = 0;
  for (const line of new Set([...corrections, ...currentExcerpts, ...prior])) {
    const nextLength = length + (lines.length ? 1 : 0) + line.length;
    if (nextLength > 1200) continue;
    lines.push(line);
    length = nextLength;
  }
  if (!lines.length) throw new TypeError('summary has no complete source excerpt within budget');
  return lines.join('\n');
}
module.exports = { explicitFact, deriveFactCandidate, unresolvedFactKeys, contextBridge, groundedSummary };
