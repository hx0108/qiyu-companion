'use strict';

const fictional = /故事(?:里|中|里的经历)|剧情(?:里|中)|共同虚构|虚构的|设定中|角色扮演|梦(?:里|中)/u;
const reported = /如果|假如|假设|要是|反话|说反了|开玩笑|转述|[?？]|(?:同事|朋友|闺蜜|同学|别人|他|她)(?:曾经|曾|刚才)?说|没有|没(?:和|跟|去)|并非|不是|并不/u;
const thirdParty = /(?:我(?:今天|昨天)?(?:和|跟|与|陪|同)|和|跟|与)(?:我的?|一位|几个|老)?(?:同事|同学|朋友|闺蜜|家人|父母|妈妈|爸爸|男友|女友|室友|同伴)|(?:同事|朋友|同学|闺蜜|家人)(?:和|跟|与)我/u;
const jointAction = /(?:我们|咱们|一起|共同|我和你|你和我).{0,36}(?:见面|去了|看了|吃了|约在|庆祝|散步|出行|旅行|去过)/u;
const chatInteraction = /(?:我们|咱们|我和你|你和我|和你|跟你).{0,12}(?:聊过|聊了|谈过|讨论过|说起过)/u;

function episodeScope(text) {
  if (fictional.test(text)) return { semantic_domain: 'FICTIONAL_SHARED', participant_scope: 'STORY' };
  if (thirdParty.test(text)) return { semantic_domain: 'REAL_LIFE', participant_scope: 'USER_WITH_OTHERS' };
  if (chatInteraction.test(text)) return { semantic_domain: 'CHAT_INTERACTION', participant_scope: 'CHAT' };
  if (jointAction.test(text)) return { semantic_domain: 'UNKNOWN', participant_scope: 'UNKNOWN' };
  if (/^(?:今天|昨天|前天|上周|上次)?我(?!们|的|朋友|同事|同学|闺蜜)/u.test(text)) {
    return { semantic_domain: 'REAL_LIFE', participant_scope: 'USER' };
  }
  return { semantic_domain: 'UNKNOWN', participant_scope: 'UNKNOWN' };
}

// The private channel is not proof of real-world participation. Recheck old
// records as well as current typed values, including the backing event asset.
function isPrivateRealEvidence(source) {
  if (!source) return false;
  const value = source.value ?? source.normalized_value;
  const domains = [source.domain, source.semantic_domain, value?.semantic_domain, value?.life_event?.domain];
  if (domains.some(domain => ['FICTION', 'FICTIONAL_SHARED', 'ACTIVITY_FICTION', 'UNKNOWN'].includes(domain))) return false;
  if (value?.participant_scope === 'USER_WITH_OTHERS' || value?.participant_scope === 'UNKNOWN') return false;
  for (const text of [source.text, source.display_text, source.title, value?.text, value?.life_event?.title]) {
    if (typeof text !== 'string') continue;
    if (fictional.test(text) || thirdParty.test(text) || reported.test(text) || (jointAction.test(text) && !chatInteraction.test(text))) return false;
  }
  return true;
}

function eligibleEpisodeForRecall(asset, query) {
  const value = asset.value ?? asset.normalized_value;
  const text = value?.text ?? asset.display_text ?? '';
  const domain = value?.semantic_domain ?? value?.life_event?.domain ?? asset.domain;
  if (['UNKNOWN', 'FICTION', 'ACTIVITY_FICTION'].includes(domain) || value?.clarification_required) return false;
  if (domain === 'FICTIONAL_SHARED' || fictional.test(text) || fictional.test(asset.display_text)) {
    return /故事|剧情|虚构|角色扮演/u.test(query) && !/现实|真实|不要.{0,5}(?:故事|剧情)|不是/u.test(query);
  }
  if (asset.type === 'relationship_episode' && !domain) {
    return episodeScope(text.replace(/^关系情节：/u, '')).semantic_domain !== 'UNKNOWN';
  }
  return true;
}

// Candidates never auto-activate. An ambiguous "we" may be used to ask for
// clarification in the same turn, but is not eligible for persistence.
function deriveEpisodeCandidate({ text, characterId, worldState, domain = 'PRIVATE_REAL' }) {
  const value = String(text || '').trim();
  if (domain !== 'PRIVATE_REAL' || value.length < 6 || value.length > 240 || reported.test(value)) return null;
  if (!chatInteraction.test(value) && !/(?:我们|咱们|我和|我跟|一起|约好|第一次|今天|昨天).{0,36}(?:见面|去了|看了|吃了|聊了|约在|庆祝|散步)/u.test(value)) return null;
  const scope = episodeScope(value);
  if (scope.semantic_domain === 'FICTIONAL_SHARED' && !/(?:我们|咱们|我和你|一起|共同)/u.test(value)) return null;
  const label = {
    REAL_LIFE: '你的现实经历', CHAT_INTERACTION: '我们聊过的话题',
    FICTIONAL_SHARED: '故事里的经历', UNKNOWN: '同行人和情境待确认'
  }[scope.semantic_domain];
  return {
    type: 'relationship_episode',
    normalized_value: { text: value, character_id: characterId, world_state_version: worldState?.state_version ?? null,
      ...scope, clarification_required: scope.semantic_domain === 'UNKNOWN' },
    display_text: label + '：' + value,
    confidence: 0.6,
    provenance: 'deterministic-episode-candidate.v2'
  };
}
module.exports = { deriveEpisodeCandidate, isPrivateRealEvidence, eligibleEpisodeForRecall };
