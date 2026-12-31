'use strict';

const { readFile } = require('node:fs/promises');

const groups = ['CONTROL', 'ENHANCED'];
const relationshipSurfaces = new Set(['TIMELINE', 'REAL_LIFE', 'SHARED_EXPERIENCE']);
const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
});
const dayMs = 86_400_000;

function time(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
      !Number.isFinite(Date.parse(value))) throw new TypeError(`${label} 需要有效的带时区时间`);
  const date = value.slice(0, 10);
  if (new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date ||
      value.slice(11, 13) === '24') throw new TypeError(`${label} 需要有效的带时区时间`);
  return Date.parse(value);
}

function shanghaiDay(milliseconds) {
  const fields = Object.fromEntries(dayFormat.formatToParts(milliseconds).map(({ type, value }) => [type, value]));
  return Date.UTC(Number(fields.year), Number(fields.month) - 1, Number(fields.day)) / dayMs;
}

function identifier(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}

function wilsonLimits(rate, count) {
  const score = 1.959963984540054;
  const scoreSquared = score ** 2;
  const denominator = 1 + scoreSquared / count;
  const center = (rate + scoreSquared / (2 * count)) / denominator;
  const radius = score * Math.sqrt((rate * (1 - rate) + scoreSquared / (4 * count)) / count) / denominator;
  return [Math.max(0, center - radius), Math.min(1, center + radius)];
}

function liftInterval(control, enhanced, lift) {
  const [controlLow, controlHigh] = wilsonLimits(control.d30_itt_rate, control.assigned_accounts);
  const [enhancedLow, enhancedHigh] = wilsonLimits(enhanced.d30_itt_rate, enhanced.assigned_accounts);
  return {
    method: 'NEWCOMBE_HYBRID_SCORE_10',
    lower: Math.max(-1, lift - Math.hypot(enhanced.d30_itt_rate - enhancedLow, controlHigh - control.d30_itt_rate)),
    upper: Math.min(1, lift + Math.hypot(enhancedHigh - enhanced.d30_itt_rate, control.d30_itt_rate - controlLow))
  };
}

function coreInteractionInWindow(participant, first, cutoff) {
  const startDay = shanghaiDay(first);
  const turns = new Map();
  for (const turn of participant.effective_turns) {
    const started = time(turn.started_at, '有效轮开始');
    const completed = time(turn.completed_at, '有效轮完成');
    if (!identifier(turn.turn_key) || !identifier(turn.session_key) || !identifier(turn.role_key) ||
        started < first || completed < started || completed >= cutoff) throw new TypeError('有效轮与观察范围不一致');
    const previous = turns.get(turn.turn_key);
    if (previous && (previous.started !== started || previous.session !== turn.session_key || previous.role !== turn.role_key)) {
      throw new TypeError('有效轮重复键内容冲突');
    }
    if (!previous || completed < previous.completed) {
      turns.set(turn.turn_key, { started, completed, session: turn.session_key, role: turn.role_key });
    }
  }

  const actions = [];
  for (const action of participant.relationship_actions) {
    const occurred = time(action.occurred_at, '关系动作时间');
    if (!identifier(action.role_key) || !relationshipSurfaces.has(action.surface) || occurred < first || occurred >= cutoff) {
      throw new TypeError('关系动作与观察范围不一致');
    }
    actions.push({ role: action.role_key, occurred, day: shanghaiDay(occurred) });
  }
  const inWindow = day => day >= startDay + 29 && day <= startDay + 35;
  const bySession = new Map();
  const byDayRole = new Map();
  for (const turn of turns.values()) {
    const day = shanghaiDay(turn.completed);
    const session = JSON.stringify([turn.role, turn.session]);
    if (!bySession.has(session)) bySession.set(session, []);
    bySession.get(session).push(turn.completed);
    if (inWindow(day)) {
      const key = JSON.stringify([day, turn.role]);
      if (!byDayRole.has(key)) byDayRole.set(key, []);
      byDayRole.get(key).push(turn.started);
    }
  }
  const sixRounds = [...bySession.values()].some(completions => {
    if (completions.length < 6) return false;
    completions.sort((left, right) => left - right);
    return inWindow(shanghaiDay(completions[5]));
  });
  const relationshipThenTwo = actions.some(action => inWindow(action.day) &&
    (byDayRole.get(JSON.stringify([action.day, action.role])) ?? [])
      .filter(started => started > action.occurred).length >= 2);
  return sixRounds || relationshipThenTwo;
}

function continuityReport(evidence) {
  if (!evidence || !identifier(evidence.experiment_key) ||
      !['SYNTHETIC', 'REPLAY'].includes(evidence.evidence_type) ||
      !Array.isArray(evidence.assignments) || evidence.assignments.length === 0) {
    throw new TypeError('缺少实验标识或随机分组证据');
  }
  const cutoff = time(evidence.observation_end, '观察截止');
  const recruitmentEnd = time(evidence.recruitment_end, '招募截止');
  if (cutoff <= recruitmentEnd) throw new TypeError('观察截止须晚于招募截止');
  const totals = Object.fromEntries(groups.map(group => [group, {
    assigned_accounts: 0, no_first_interaction_accounts: 0, immature_accounts: 0,
    incomplete_coverage_accounts: 0, observed_retained_accounts: 0
  }]));
  const seen = new Set();
  for (const entry of evidence.assignments) {
    if (!entry || !identifier(entry.account_key) || seen.has(entry.account_key) || !groups.includes(entry.group) ||
        !Array.isArray(entry.effective_turns) || !Array.isArray(entry.relationship_actions)) {
      throw new TypeError('分组证据重复或字段无效');
    }
    seen.add(entry.account_key);
    const assigned = time(entry.assigned_at, '随机分组');
    if (time(entry.age_passed_at, '年龄准入') > assigned || time(entry.character_ready_at, '角色就绪') > assigned ||
        assigned >= recruitmentEnd) throw new TypeError('分组时间与年龄、角色或招募范围冲突');
    const counts = totals[entry.group];
    counts.assigned_accounts++;
    if (entry.coverage_complete !== true) counts.incomplete_coverage_accounts++;
    if (entry.first_interaction_at === null) {
      if (entry.effective_turns.length || entry.relationship_actions.length) throw new TypeError('未互动账户存在互动证据');
      counts.no_first_interaction_accounts++;
      continue;
    }
    const first = time(entry.first_interaction_at, '首次角色互动');
    if (first <= assigned || first >= cutoff) throw new TypeError('首次互动必须在分组后、观察截止前');
    const retained = coreInteractionInWindow(entry, first, cutoff);
    if (shanghaiDay(cutoff) < shanghaiDay(first) + 36) counts.immature_accounts++;
    else if (retained) counts.observed_retained_accounts++;
  }
  const rows = groups.map(group => ({ group, ...totals[group] }));
  const tailWindowComplete = shanghaiDay(cutoff) >= shanghaiDay(recruitmentEnd) + 36;
  const hasCompleteReadout = tailWindowComplete && rows.every(row =>
    row.assigned_accounts > 0 && row.immature_accounts === 0 && row.incomplete_coverage_accounts === 0);
  const results = rows.map(row => ({
    ...row,
    d30_itt_rate: hasCompleteReadout ? row.observed_retained_accounts / row.assigned_accounts : null
  }));
  const [control, enhanced] = results;
  const lift = hasCompleteReadout ? enhanced.d30_itt_rate - control.d30_itt_rate : null;
  return {
    experiment_key: evidence.experiment_key,
    evidence_type: evidence.evidence_type,
    observation_end: new Date(cutoff).toISOString(),
    recruitment_tail_complete: tailWindowComplete,
    status: hasCompleteReadout ? 'REPLAY_COMPLETE' : 'AWAITING_COMPLETE_OBSERVATION',
    groups: results,
    absolute_lift: lift,
    absolute_lift_ci95: hasCompleteReadout ? liftInterval(control, enhanced, lift) : null,
    relative_lift: hasCompleteReadout && control.d30_itt_rate > 0
      ? enhanced.d30_itt_rate / control.d30_itt_rate - 1 : null
  };
}

if (require.main === module) {
  (async () => {
    if (process.argv.length !== 3) throw new TypeError('用法：node run-continuity-d30-report.js <实验回放 JSON>');
    const evidence = JSON.parse(await readFile(process.argv[2], 'utf8'));
    process.stdout.write(JSON.stringify(continuityReport(evidence), null, 2) + '\n');
  })().catch(error => {
    console.error(error instanceof TypeError ? error.message : '无法读取实验回放证据');
    process.exitCode = 1;
  });
}

module.exports = { continuityReport };
