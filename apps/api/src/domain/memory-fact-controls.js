'use strict';
const { withinAssetWindow, retentionExpired } = require('./memory-validity');

const { normalizeMemoryFact } = require('./automatic-memory-normalization');
const { createHash, createHmac, timingSafeEqual } = require('node:crypto');

const resave = /^(?:请|麻烦)?(?:你)?(?:帮我)?(?:重新|再次|再)(?:记住|保存|记下|记一下)[，,：:\s]*/;
const styleKeys = new Map([['直接', 'direct'], ['直白', 'direct'], ['简洁', 'concise'], ['简短', 'concise'], ['详细', 'detailed'], ['细致', 'detailed']]);
function unwrap(text) {
  return String(text ?? '').trim().replace(/^你提到[：:]?[“"]?/, '').replace(/[”"]$/, '').trim();
}

function isMemoryRefusal(text) {
  return /(?:不要|别|不用|不许|不必|不准|无需|禁止|不想让你)(?:再|给我|帮我|把.{0,20}?)?(?:保存|记录|记下|记住|记入|存入|存档|留存|写入|记(?!得)|存(?!在))|(?:忘掉|忘了)(?:我)?(?:刚才|刚刚|这句|那句|这件|那件)/.test(String(text ?? ''));
}

function isExplicitResave(text) {
  return resave.test(unwrap(text)) && !isMemoryRefusal(text);
}

// Keep one identity across quoted manual candidates, whitelist assets and V2
// suggestions. A textual edit always starts from its own evidence.
function parseFact(text) {
  const source = unwrap(text);
  if (!source || source.length > 240 || isMemoryRefusal(source) ||
      /[?？“”"「」]|假如|如果|假设|扮演|编个|故事里|以前|过去|曾经|也许|可能|这次|本次|暂时|仅限|才怪|开玩笑|要是|我刚才说反了/.test(source)) return null;
  const input = source.replace(resave, '').replace(/^(?:其实|更正一下|纠正一下|更正|纠正|现在)[，,：:\s]*/, '').replace(/[。！!]+$/, '');
  const identified = (key, value) => ({ key, value, text: source });
  let match = input.match(/^我(?:现在|目前|已经)?(?:住在?|居住在|搬到|搬来|搬去了?)([\p{L}\p{N}·\- ]{1,40}?)了?$/u);
  if (match && !/哪里|哪儿|什么|多久|过$|吗$|呢$|吧$|的话|的时候|想|朋友|同事|故事|工作|以后|之前|医院|酒店|酒店里|宾馆|一晚/.test(match[1])) {
    return identified('user.residence', match[1].trim());
  }
  match = input.match(/^我(?:叫|的名字是)([\p{L}\p{N}·\- ]{1,30})$/u);
  if (match && !/什么|谁|吗$/.test(match[1])) return identified('user.name', match[1].trim());
  match = input.match(/^(?:(?:今后|以后|往后|此后)(?:都)?(?:请你?|希望你)?(?:回答|答复|回复|说话)?(?:都)?|(?:我(?:希望|喜欢|更喜欢)你|希望你)(?:回答|答复|回复|说话)(?:都)?)(?:更|再)?(直接|直白|简洁|简短|详细|细致)(?:一?点|一些|些)?$/);
  if (match) return identified('communication.response_style', styleKeys.get(match[1]));
  const preference = normalizeMemoryFact('preference', input.replace(/^我(?:现在|目前)/, '我'));
  if (preference && !/吗$|呢$|的话|的时候|曾经|说过|并不|不再/.test(input)) return identified(preference.key, preference.value);
  match = input.match(/^我(?:是|的工作是)([\p{L}\p{N}]{1,40})$/u);
  if (match && /(?:工程师|教师|老师|医生|设计师|产品经理|学生|程序员|会计)$/.test(match[1])) return identified('user.occupation', match[1]);
  if (/^(?:我?最近在|我正在)准备面试$/.test(input)) return identified('recent.activity.interview', 'preparing');
  return null;
}

function normalizeFact(item) {
  if (typeof item === 'string') return parseFact(item);
  if (!item || typeof item !== 'object') return null;
  const data = item.normalized_value || item.value_json || (typeof item.value === 'object' && item.value) || item;
  const domain = data.semantic_domain ?? item.semantic_domain ?? data.domain ?? item.domain;
  const subject = data.subject ?? item.subject;
  if ((subject && !['USER', 'self'].includes(subject)) || (domain && !['PRIVATE_REAL', 'REAL_LIFE'].includes(domain)) ||
      (data.temporal_scope && data.temporal_scope !== 'CURRENT') || data.conditions || item.room_id || item.activity_id) return null;
  const text = item.display_text || data.text || item.quote || item.text || '';
  const parsed = parseFact(text);
  if (parsed) return parsed;
  let key = data.fact_key || item.key;
  const value = data.fact_value ?? item.value;
  if (typeof key !== 'string' || typeof value !== 'string' || !value) return null;
  const legacy = /^(?:user\.preference|v2:preference):(.+)$/.exec(key);
  if (legacy) key = normalizeMemoryFact('preference', '我喜欢' + legacy[1])?.key || key;
  return { key, value, text };
}

function normalizedFactValue(displayText) {
  const fact = parseFact(displayText);
  return fact ? { text: fact.text, fact_key: fact.key, fact_value: fact.value } : { text: displayText };
}

function sameFact(left, right) {
  const a = normalizeFact(left);
  const b = normalizeFact(right);
  return Boolean(a && b && a.key === b.key && a.value === b.value);
}

function hasFactConflict(left, right) {
  const a = normalizeFact(left);
  const b = normalizeFact(right);
  return Boolean(a && b && a.key === b.key && a.value !== b.value);
}

function active(asset, now = Date.now()) {
  return asset.state === 'ACTIVE' && !asset.deleted_at && withinAssetWindow(asset, now);
}

function conflictingAssets(store, accountId, characterId, proposal) {
  const fact = normalizeFact(proposal);
  if (!fact) return [];
  return [...store.assets.values()].filter((asset) => asset.account_id === accountId && asset.character_id === characterId &&
    active(asset) && asset.fact_conflict !== 'RESOLVED_NEW' && hasFactConflict(asset, fact));
}

function validFactSource(store, candidate) {
  const source = store.messages.get(candidate.source_message_id);
  const conversation = source && store.conversations.get(source.conversation_id);
  return Boolean(source && source.actor === 'USER' && !source.deleted_at && !source.memory_revoked_at && !source.memory_refused && !isMemoryRefusal(source.text) &&
    (!source.safety_level || source.safety_level === 'R0') && !retentionExpired(source) &&
    conversation && conversation.account_id === candidate.account_id && conversation.character_id === candidate.character_id &&
    !conversation.deleted_at && conversation.status !== 'DELETED' && !retentionExpired(conversation));
}

// A cleared V4.1 preference has no recoverable body. Compare the proposed
// fact against the scoped deletion proof, never against retained chat text.
function redactedPreferenceBlocked(store, asset, target) {
  if (asset.state!=='DELETED' || !asset.deleted_at || asset.type!=='PREFERENCE' ||
      asset.automatic_policy_version!=='v4.1' || asset.display_text || Object.keys(asset.value || {}).length ||
      !target || !['like','dislike'].includes(target.value)) return false;
  // Older extraction paths can keep the sentence-final 了 in the key.
  const legacy=/^v2:preference:(.+)了$/u.exec(target.key);
  const key=legacy ? normalizeMemoryFact('preference','我喜欢'+legacy[1])?.key : target.key;
  if (!key?.startsWith('user.preference.drink:')) return false;
  const secret=process.env.QIYU_FACT_GUARD_KEY;
  if (!/^[a-f0-9]{64}$/.test(secret || '')) return true;
  const binding=createHash('sha256').update([asset.account_id,asset.character_id,asset.asset_id].join('/')).digest('hex');
  const sign=payload=>createHmac('sha256',Buffer.from(secret,'hex')).update(payload).digest();
  for (const row of store.deletionTargets?.values() || []) {
    if (row.account_id!==asset.account_id || row.target_ref!==asset.asset_id ||
        row.target_type!=='RELATIONSHIP_ASSET' || row.state!=='COMPLETED') continue;
    let proof;
    try { proof=JSON.parse(row.provider_receipt); } catch { continue; }
    if (proof?.checked!=='POSTGRES_ASSET_BODY' || !proof.display_removed || !proof.value_removed ||
        ![proof.control_v1,proof.control_check].every(v=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v))) continue;
    if (!timingSafeEqual(sign('qiyu.memory.check.v1/'+binding+'/'+proof.control_v1),Buffer.from(proof.control_check,'hex'))) continue;
    return timingSafeEqual(sign('qiyu.memory.block.v1/'+binding+'/'+key+'/'+target.value),Buffer.from(proof.control_v1,'hex'));
  }
  // Missing metadata must not silently turn a prior deletion into consent.
  return true;
}

function isFactBlocked(store, accountId, characterId, item, { allowReview = false, correctedVersions } = {}) {
  const scoped = (row) => row.account_id === accountId && row.character_id === characterId;
  if (item?.memory_refused || isMemoryRefusal(item?.quote || item?.display_text || item?.text || item)) return true;
  if (item?.source_message_id && store.messages?.get(item.source_message_id)?.memory_refused) return true;
  const target = normalizeFact(item);
  // V4.1 has already classified the drink and its modifiers. An older
  // parser can classify the same label as an unrelated free-form hobby.
  const structured = typeof item?.value?.fact_key==='string' && item.value.fact_key.startsWith('user.preference.drink:')
    ? {key:item.value.fact_key,value:item.value.fact_value} : null;
  const text = unwrap(item?.display_text || item?.quote || item?.text || (typeof item === 'string' ? item : ''));
  const matches = (row) => target ? sameFact(row, target) : Boolean(text && unwrap(row.display_text) === text);
  for (const candidate of store.candidates?.values() || []) {
    if (scoped(candidate) && candidate.state === 'REJECTED' && matches(candidate)) return true;
  }
  for (const asset of store.assets?.values() || []) {
    if (scoped(asset) && (redactedPreferenceBlocked(store, asset, target) ||
        (structured && (structured.key!==target?.key || structured.value!==target?.value) &&
          redactedPreferenceBlocked(store, asset, structured)))) return true;
    // A superseded automatic suggestion can be offered for review when its
    // *different* replacement was deleted. The deleted value stays blocked.
    const successor = allowReview && asset.origin === 'AUTOMATIC' && asset.superseded_by && store.assets.get(asset.superseded_by);
    if (successor && scoped(successor) && successor.state === 'DELETED' && hasFactConflict(asset, successor)) continue;
    // A new explicit statement may return to a value that was previously
    // changed, provided the entire automatic correction chain is intact.
    if (asset.state==='SUPERSEDED' && asset.automatic_policy_version==='v4.1' && !asset.deleted_at &&
        asset.fact_conflict!=='RESOLVED_NEW' && correctedVersions?.has(asset)) continue;
    if (scoped(asset) && (asset.state === 'DELETED' || asset.state === 'SUPERSEDED' || asset.fact_conflict === 'RESOLVED_NEW') && matches(asset)) return true;
  }
  return false;
}

// Refusal is independent of a successful reply. Replaying the same control
// cannot reject a different message or turn a saved asset into a deletion.
function applyMemoryFactControls(store, accountId, conversation, message) {
  const result = { refused: false, blockedSourceIds: [], savedAssetIds: [], ambiguous: false };
  if (!message || (message.actor && message.actor !== 'USER') || !conversation || conversation.account_id !== accountId ||
      (message.conversation_id && message.conversation_id !== conversation.conversation_id)) return result;
  const characterId = conversation.character_id;
  const scoped = (row) => row.account_id === accountId && row.character_id === characterId;
  const text = String(message.text || '').trim();
  if (!isMemoryRefusal(text)) {
    const fact = parseFact(text);
    if (fact && (fact.key !== 'communication.response_style' || /以后|今后|往后|更正|纠正/.test(text))) {
      for (const asset of conflictingAssets(store, accountId, characterId, fact)) asset.fact_conflict = 'OPEN';
    }
    return result;
  }
  result.refused = true;
  message.memory_refused = true;
  const blocked = new Set(message.message_id ? [message.message_id] : []);
  const retrospective = /(?:刚才|刚刚|上[一条句轮]|前一|前面|之前|刚说的|刚说过的|那[句条件])/;
  const ambiguous = /^(?:请)?(?:这件事|这件|那件事|那个|这个|前面那个|之前那个)?[，, ]*(?:别|不要|不用)(?:记|记录|保存|记住)[。！!]*$/;
  if (retrospective.test(text) || ambiguous.test(text)) {
    const prior = [...store.messages.values()].filter((row) => row.conversation_id === conversation.conversation_id &&
      row.actor === 'USER' && row.message_id !== message.message_id && !row.deleted_at &&
      (!message.created_at || !row.created_at || Date.parse(row.created_at) <= Date.parse(message.created_at)))
      .sort((a, b) => (Date.parse(a.created_at) || 0) - (Date.parse(b.created_at) || 0));
    const previous = prior.at(-1);
    result.ambiguous = !previous || !/(?:刚才|刚刚|上一|前一|刚说)/.test(text);
    if (previous) {
      previous.memory_refused = true;
      blocked.add(previous.message_id);
    }
  }
  for (const reply of store.messages.values()) {
    if (reply.actor !== 'ASSISTANT' || reply.conversation_id !== conversation.conversation_id || !blocked.has(reply.memory_turn?.source_id)) continue;
    reply.memory_refused = true;
    blocked.add(reply.message_id);
  }
  result.blockedSourceIds = [...blocked];
  for (const item of store.candidates.values()) {
    if (!scoped(item) || item.state !== 'CANDIDATE' || (!blocked.has(item.source_message_id) && !blocked.has(item.normalized_value?.context_message_id))) continue;
    item.state = 'REJECTED';
    item.version += 1;
    item.rejected_at = null;
    item.rejection_undo_until = null;
  }
  for (const asset of store.assets.values()) {
    if (!scoped(asset) || !active(asset)) continue;
    const source = asset.automatic_source_message_id || store.candidates.get(asset.source_candidate_id)?.source_message_id;
    if (blocked.has(source) || blocked.has(asset.value?.context_message_id)) result.savedAssetIds.push(asset.asset_id);
  }
  return result;
}

function keepOriginalFact(store, asset) {
  if (!asset || !active(asset) || asset.fact_conflict !== 'OPEN' || !normalizeFact(asset)) return false;
  const others = conflictingAssets(store, asset.account_id, asset.character_id, asset);
  asset.fact_conflict = 'RESOLVED_OLD';
  asset.version += 1;
  asset.index_state = 'PENDING';
  for (const other of others) {
    if (other.fact_conflict === 'OPEN') other.version += 1;
    other.fact_conflict = 'RESOLVED_NEW';
  }
  return true;
}

function factRecallFilter(store, accountId, characterId, text) {
  const scoped = [...store.assets.values()].filter((asset) => asset.account_id === accountId && (!characterId || asset.character_id === characterId));
  const current = parseFact(text);
  const conflictedKeys = new Set();
  const values = new Map();
  const hidden = new Set();
  const oldValues = new Set();
  for (const asset of scoped) {
    const fact = normalizeFact(asset);
    if (!fact) continue;
    if (asset.fact_conflict === 'RESOLVED_NEW' || asset.state === 'SUPERSEDED') {
      hidden.add(asset.asset_id);
      oldValues.add(fact.value);
      continue;
    }
    if (!active(asset)) continue;
    if (asset.fact_conflict === 'OPEN' || (current && hasFactConflict(current, fact)) ||
        (values.has(fact.key) && values.get(fact.key) !== fact.value)) conflictedKeys.add(fact.key);
    values.set(fact.key, fact.value);
  }
  if (conflictedKeys.size) for (const asset of scoped) {
    const fact = normalizeFact(asset);
    if (fact && conflictedKeys.has(fact.key)) oldValues.add(fact.value);
  }
  const allowAsset = (asset) => !hidden.has(asset.asset_id) && asset.fact_conflict !== 'OPEN' &&
    asset.fact_conflict !== 'RESOLVED_NEW' && !conflictedKeys.has(normalizeFact(asset)?.key);
  const allowMessage = (message) => {
    if (message.memory_refused || isMemoryRefusal(message.text)) return false;
    const fact = parseFact(message.text);
    if (fact && (conflictedKeys.has(fact.key) || (values.has(fact.key) && values.get(fact.key) !== fact.value))) return false;
    if (message.actor === 'ASSISTANT' && [...oldValues].some((value) => String(message.text).includes(value))) return false;
    return true;
  };
  return { allowAsset, allowMessage, conflictedKeys, suppressSummary: conflictedKeys.size > 0 || hidden.size > 0 };
}

module.exports = {
  normalizeFact, normalizedFactValue, sameFact, hasFactConflict, conflictingAssets, validFactSource,
  isMemoryRefusal, isExplicitResave, isFactBlocked, applyMemoryFactControls, keepOriginalFact, factRecallFilter
};
