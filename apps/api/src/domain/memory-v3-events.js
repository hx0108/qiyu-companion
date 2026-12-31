'use strict';

const { createHash } = require('node:crypto');

const namedEvent = '([\\p{L}\\p{N}]{2,24}(?:面试|考试|比赛|答辩))';
const calendarDate = '(?:[0-9]{4}年[0-9]{1,2}月[0-9]{1,2}[日号]|[0-9]{4}-[0-9]{2}-[0-9]{2})';
const datePrefix = new RegExp(`^我(今天|昨天|前天|${calendarDate})`, 'u');
const timePrefix = `(?:最近|目前|已经|今天|昨天|前天|刚刚|${calendarDate})?`;
const eventStatement = new RegExp(`^我${timePrefix}(?:正在|在)?(准备|计划参加|正在参加|通过了|完成了|结束了|取消了|面完了)${namedEvent}(的(?:[一二三四]面|第[一二三四]轮))?$`, 'u');
const eventOutcome = new RegExp(`^我的${namedEvent}(?:已经|刚刚)?(结束了|完成了|取消了)$`, 'u');
const offerOutcome = new RegExp(`^我${timePrefix}(拿到|收到|接受|拒绝)了${namedEvent}的(?:录用通知|录用|offer)$`, 'iu');
const unsafeAnchor = /^(?:这个|那个|一次|一场|下一场|上一次|这次|那次|两场|多个|第二次|不|没|给|帮|替|如果|假如|模拟|是否)|朋友|同事|转述|假设|取消|不参加|没通过|不确定|放弃|要不要/u;
const stages = new Map([
  ['准备', 'PLANNED'], ['计划参加', 'PLANNED'], ['正在参加', 'IN_PROGRESS'], ['通过了', 'IN_PROGRESS'],
  ['完成了', 'COMPLETED'], ['结束了', 'COMPLETED'], ['面完了', 'COMPLETED'], ['取消了', 'CANCELLED']
]);

function eventSignal(source) {
  if (!source.message_id || !['recent', 'goals'].includes(source.topic_key) || source.memory_revoked_at) return null;
  return eventProgress(source.display_text);
}

// Read-time interpretation does not grant permission to write a new fact.
function eventProgress(text) {
  const action = eventStatement.exec(text);
  const outcome = eventOutcome.exec(text);
  const offer = offerOutcome.exec(text);
  const name = action?.[2] ?? outcome?.[1] ?? offer?.[2];
  if (!name || unsafeAnchor.test(name) || /故事|虚构|扮演|剧情|代替|或者|还是/u.test(name)) return null;
  const round = action?.[3]?.slice(1) ?? null;
  if (round && !['通过了', '完成了', '结束了'].includes(action[1])) return null;
  const stage = offer ? 'COMPLETED' : round ? 'IN_PROGRESS' : stages.get(action?.[1] ?? outcome?.[2]);
  let progress = null;
  if (name.endsWith('面试')) {
    if (offer) progress = ({ 接受: 'OFFER_ACCEPTED', 拒绝: 'OFFER_DECLINED' })[offer[1]] ?? 'OFFER_RECEIVED';
    else if (round) progress = 'ROUND_COMPLETED';
    else if (stage === 'CANCELLED') progress = 'INTERVIEW_CANCELLED';
    else if (stage === 'COMPLETED') progress = 'INTERVIEW_FINISHED';
    else if (action?.[1] === '准备') progress = 'PREPARING';
  } else if (offer || round || action?.[1] === '面完了') return null;
  return { anchor: name.normalize('NFKC').toLowerCase(), stage, round, progress };
}

// This abbreviated result is only meaningful when editing a known record.
// It cannot create a first-person claim in extraction or link a new thread.
const pendingResult = new RegExp(`^(?:我的)?${namedEvent}(?:已|已经)(?:结束|完成)了?[，,](?:结果|成绩)(?:尚未|还未|还没|未)(?:公布|揭晓|出来)$`, 'u');
function sameEventRevision(asset, displayText) {
  if (!asset.value?.fact_key?.startsWith('v2:recent:event:')) return null;
  const parse = text => {
    const clean = text.replace(/[。！!]+$/u, '');
    const pending = pendingResult.exec(clean);
    return eventProgress(pending ? '我完成了' + pending[1] : clean);
  };
  const prior = parse(asset.display_text);
  const next = parse(displayText);
  if (!prior || !next || next.anchor !== prior.anchor || next.round !== prior.round ||
      next.progress !== prior.progress || next.stage !== prior.stage || asset.value.fact_value !== prior.stage ||
      datePrefix.exec(displayText)?.[1] !== datePrefix.exec(asset.display_text)?.[1]) return null;
  const digest = createHash('sha256').update(JSON.stringify([prior.anchor, prior.stage, prior.round])).digest('hex');
  if (asset.value.fact_key !== 'v2:recent:event:' + digest) return null;
  return { text: displayText, fact_key: asset.value.fact_key, fact_value: next.stage };
}

function eventEffectiveDate({ display_text, expressed_at, source_utc_offset_minutes }) {
  const prefix = datePrefix.exec(display_text)?.[1];
  if (!prefix) return null;
  const relative = { 今天: 0, 昨天: 1, 前天: 2 }[prefix];
  if (relative !== undefined) {
    if (!Number.isInteger(source_utc_offset_minutes) || source_utc_offset_minutes < -720 ||
        source_utc_offset_minutes > 840 || !expressed_at) return null;
    const timestamp = new Date(expressed_at).getTime();
    return Number.isFinite(timestamp) ? new Date(timestamp + source_utc_offset_minutes * 60000 - relative * 86400000)
      .toISOString().slice(0, 10) : null;
  }
  const date = prefix.replace(/[年月]/gu, '-').replace(/[日号]/gu, '')
    .split('-').map((part, index) => index ? part.padStart(2, '0') : part).join('-');
  const instant = new Date(`${date}T00:00:00.000Z`);
  return date.startsWith('0000-') || !Number.isFinite(instant.getTime()) || instant.toISOString().slice(0, 10) !== date ? null : date;
}

function validateEventOperations(output, sources) {
  const available = new Map(sources.map((source) => [source.asset_id, source]));
  const seen = new Set();
  const proposals = [];
  for (const item of output) {
    if (!item || Object.keys(item).some((key) => !['operation', 'asset_ids'].includes(key)) ||
        !['LINK_EVENT', 'APPEND_PROGRESS'].includes(item.operation) || !Array.isArray(item.asset_ids) ||
        item.asset_ids.length < 1 || item.asset_ids.length > 5) return null;
    const entries = [];
    for (const id of item.asset_ids) {
      const source = available.get(id);
      const signal = source && eventSignal(source);
      if (!signal || seen.has(id) || (entries.length && entries[0].anchor !== signal.anchor)) return null;
      seen.add(id);
      entries.push({ ...signal, source });
    }
    proposals.push({ entries, operation: item.operation });
  }
  return proposals;
}

async function publishEventEntries(client, job, proposal) {
  const digest = createHash('sha256').update(`${job.account_id}:${job.character_id}:${proposal.entries[0].anchor}`).digest('hex');
  const { rows: [existing] } = await client.query(`SELECT t.thread_id,
    (SELECT e.stage FROM recallable_memory_thread_entries e
      JOIN relationship_assets s ON s.asset_id = e.asset_id AND s.account_id = e.account_id AND s.character_id = e.character_id
      JOIN messages m ON m.message_id = e.message_id AND m.version = e.message_version
      WHERE e.thread_id = t.thread_id AND e.account_id = t.account_id AND e.character_id = t.character_id
        AND NOT m.memory_refused AND m.memory_revoked_at IS NULL
        AND COALESCE(s.fact_conflict, '') NOT IN ('OPEN', 'RESOLVED_NEW')
      ORDER BY e.chronology_date DESC, e.expressed_at DESC, e.message_id DESC LIMIT 1) AS current_stage
    FROM memory_threads t WHERE t.account_id = $1 AND t.character_id = $2 AND t.anchor_digest = $3 FOR UPDATE OF t`,
  [job.account_id, job.character_id, digest]);
  if (!existing && proposal.operation === 'APPEND_PROGRESS') return;
  // A later occurrence may reuse an identical name. Keep it as an independent
  // V2 fact until the user can explicitly distinguish it from the closed thread.
  if (['COMPLETED', 'CANCELLED'].includes(existing?.current_stage) && proposal.entries.some((entry) => entry.stage === 'PLANNED')) return;
  const threadId = existing?.thread_id || (await client.query(`INSERT INTO memory_threads (account_id, character_id, anchor_digest)
    VALUES ($1, $2, $3) RETURNING thread_id`, [job.account_id, job.character_id, digest])).rows[0].thread_id;
  let changes = 0;
  for (const { source, stage } of proposal.entries) {
    const { rowCount } = await client.query(`INSERT INTO memory_thread_entries
      (thread_id, account_id, character_id, asset_id, asset_version, message_id, message_version, stage, effective_date, source_utc_offset_minutes)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      ON CONFLICT (account_id, character_id, asset_id) DO UPDATE SET asset_version = EXCLUDED.asset_version,
        message_id = EXCLUDED.message_id, message_version = EXCLUDED.message_version, stage = EXCLUDED.stage,
        effective_date = EXCLUDED.effective_date, source_utc_offset_minutes = EXCLUDED.source_utc_offset_minutes
      WHERE memory_thread_entries.thread_id = EXCLUDED.thread_id
        AND ROW(memory_thread_entries.asset_version, memory_thread_entries.message_id, memory_thread_entries.message_version,
          memory_thread_entries.stage, memory_thread_entries.effective_date, memory_thread_entries.source_utc_offset_minutes)
          IS DISTINCT FROM ROW(EXCLUDED.asset_version, EXCLUDED.message_id, EXCLUDED.message_version,
            EXCLUDED.stage, EXCLUDED.effective_date, EXCLUDED.source_utc_offset_minutes)`,
    [threadId, job.account_id, job.character_id, source.asset_id, source.version, source.message_id, source.message_version, stage,
      eventEffectiveDate(source), source.source_utc_offset_minutes ?? null]);
    changes += rowCount;
  }
  if (changes) await client.query(`UPDATE memory_threads SET version = version + 1, updated_at = statement_timestamp()
    WHERE thread_id = $1`, [threadId]);
}

module.exports = { eventSignal, eventProgress, eventEffectiveDate, sameEventRevision, validateEventOperations, publishEventEntries };
