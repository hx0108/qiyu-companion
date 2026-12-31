'use strict';

const { lexicalPhrases } = require('./relationship-recall');
const { eventProgress } = require('./memory-v3-events');

const followup = /^(?:那|然后|所以)?(?:后来呢|后来怎么样了|结果呢|有进展吗|现在呢|最初怎么准备的|当初怎么准备的|它怎么样了)[?？。！!]*$/u;
const past = /当初|最初|当时|以前|一开始|怎么准备|准备阶段|第一轮|第二轮|第三轮|第四轮|[一二三四]面/u;
const normalize = text => String(text ?? '').normalize('NFKC').toLowerCase();

function recallSubject(query, recentContext = []) {
  if (!followup.test(query)) return query;
  const last = recentContext.findLast(item => item.actor === 'USER' && item.text && item.text !== query &&
    !item.memory_revoked_at && !item.deleted_at && !item.revoked_at);
  return last && !followup.test(last.text) ? last.text : '';
}

function scoreAnchor(subject, anchor) {
  if (!anchor) return 0;
  if (subject.includes(anchor)) return 100 + anchor.length;
  const terms = lexicalPhrases(anchor);
  let matches = 0;
  for (const term of terms) if (subject.includes(term)) matches++;
  return matches;
}

// The database returns stages in fact-time order, newest first. Do not let
// stale rows or a lexical/vector fallback put excluded stages back into play.
function selectThreadEvidence(threads, byId, query, subject) {
  const threadIds = new Set();
  const choices = [];
  for (const row of threads) {
    const ids = [row.asset_id, ...(row.prior_asset_ids ?? [])];
    for (const id of ids) threadIds.add(id);
    const current = byId.get(row.asset_id);
    const anchor = ids.map(id => eventProgress(byId.get(id)?.display_text)?.anchor).find(Boolean);
    const score = scoreAnchor(normalize(subject), anchor);
    if (!score && !(followup.test(query) && !subject)) continue;
    let evidence = current;
    if (!current || String(current.version) !== String(row.asset_version)) evidence = null;
    else if (past.test(query)) {
      const round = query.match(/第([一二三四])轮|([一二三四])面/u);
      const requestedRound = round?.[1] ?? round?.[2];
      const matching = ids.map((id, index) => {
        const asset = byId.get(id);
        if (!asset || (index && row.prior_asset_versions && String(row.prior_asset_versions[index - 1]) !== String(asset.version))) return null;
        const progress = eventProgress(asset.display_text);
        if (requestedRound && !progress?.round?.includes(requestedRound)) return null;
        if (/准备/u.test(query) && progress?.stage !== 'PLANNED') return null;
        return asset;
      }).filter(Boolean);
      evidence = matching.at(-1);
    }
    choices.push({ score, evidence });
  }
  choices.sort((a, b) => b.score - a.score);
  const unique = choices.length && choices[0].score !== choices[1]?.score;
  return { threadIds, selected: unique ? choices[0].evidence : null };
}

// Rank fusion compares positions, never raw cosine scores with term counts.
// A precise phrase stays ahead of vector-only matches. Low-confidence vectors
// cannot elevate unrelated memories when the V3 read gate is enabled.
function fuseRankings({ lexical, vectors, topicAssets, byId, phrases, strict }) {
  const scores = new Map();
  function add(id, rank) {
    if (byId.has(id)) scores.set(id, (scores.get(id) ?? 0) + 1 / (60 + rank));
  }
  lexical.forEach((asset, i) => {
    if (!strict || phrases.has(asset.asset_id) || asset.value?.fact_key?.startsWith('communication.')) add(asset.asset_id, i + 1);
  });
  vectors.forEach(({ asset_id, score }, i) => {
    if (Number.isFinite(score) && (!strict || score >= 0.5)) add(asset_id, i + 1);
  });
  const topics = new Set(topicAssets.filter(row => String(byId.get(row.asset_id)?.version) === String(row.version))
    .map(row => row.asset_id));
  lexical.filter(asset => topics.has(asset.asset_id) && phrases.has(asset.asset_id)).slice(0, 2)
    .forEach((asset, i) => add(asset.asset_id, i + 1));
  const ordered = [...scores.keys()].sort((a, b) =>
    (phrases.get(b) ?? 0) - (phrases.get(a) ?? 0) || scores.get(b) - scores.get(a));
  return ordered.map(id => byId.get(id));
}

function boundedAssets(candidates, limit, budget = 1200) {
  const seen = new Set();
  const selected = [];
  let bytes = 2;
  for (const asset of candidates) {
    if (!asset || seen.has(asset.asset_id)) continue;
    const { asset_id, type, display_text, version, origin, valid_until } = asset;
    const payload = { asset_id, type, display_text, version };
    if (origin === 'AUTOMATIC') Object.assign(payload, { origin, valid_until: valid_until || null });
    const size = Buffer.byteLength(JSON.stringify(payload)) + (selected.length ? 1 : 0);
    if (bytes + size > budget) continue;
    seen.add(asset_id);
    selected.push(asset);
    bytes += size;
    if (selected.length === limit) break;
  }
  return selected;
}

module.exports = { recallSubject, selectThreadEvidence, fuseRankings, boundedAssets };
