'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { continuityReport } = require('../scripts/run-continuity-d30-report');

const day = (offset, minutes = 0) =>
  new Date(Date.parse('2026-11-01T00:00:00+08:00') + offset * 86400000 + minutes * 60000).toISOString();

const participant = (accountKey, group, rest = {}) => ({
  account_key: accountKey, group, age_passed_at: day(0), character_ready_at: day(0),
  assigned_at: day(0, 1), first_interaction_at: day(0, 2), coverage_complete: true,
  effective_turns: [], relationship_actions: [], ...rest
});

const turn = (key, sessionKey, offset, minutes, role = 'role') => ({
  turn_key: key, session_key: sessionKey, role_key: role,
  started_at: day(offset, minutes), completed_at: day(offset, minutes + 1)
});

const evidence = assignments => ({
  experiment_key: 'CONTINUITY_A', evidence_type: 'SYNTHETIC',
  recruitment_end: day(1), observation_end: day(37), assignments
});

test('ITT 保留未首聊用户，按第六轮与关系动作后两轮判断 D30', () => {
  const six = Array.from({ length: 6 }, (_, index) => turn('turn' + index, 'session', index < 5 ? 28 : 29, 60 + index));
  const report = continuityReport(evidence([
    participant('control-active', 'CONTROL', { effective_turns: six }),
    participant('control-idle', 'CONTROL', { first_interaction_at: null }),
    participant('enhanced-active', 'ENHANCED', {
      relationship_actions: [{ surface: 'REAL_LIFE', role_key: 'role', occurred_at: day(35, 60) }],
      effective_turns: [turn('first', 'one', 35, 61), turn('second', 'two', 35, 80)]
    })
  ]));
  assert.equal(report.status, 'REPLAY_COMPLETE');
  assert.deepEqual(report.groups.map(group => [group.assigned_accounts, group.no_first_interaction_accounts, group.d30_itt_rate]),
    [[2, 1, 0.5], [1, 0, 1]]);
  assert.equal(report.absolute_lift, 0.5);
  assert.equal(report.relative_lift, 1);
  assert.equal(report.absolute_lift_ci95.method, 'NEWCOMBE_HYBRID_SCORE_10');
  assert.ok(report.absolute_lift_ci95.lower < 0 && report.absolute_lift_ci95.upper > 0.5);
});

test('重复终稿、错角色和跨午夜的回复不凑成两轮', () => {
  const first = turn('first', 'one', 34, 1437);
  const report = continuityReport(evidence([
    participant('control', 'CONTROL', { first_interaction_at: null }),
    participant('enhanced', 'ENHANCED', {
      relationship_actions: [{ surface: 'TIMELINE', role_key: 'role', occurred_at: day(34, 1435) }],
      effective_turns: [first, { ...first, completed_at: day(34, 1439) },
        turn('wrong-role', 'two', 34, 1438, 'other'), turn('cross-midnight', 'three', 34, 1439)]
    })
  ]));
  assert.equal(report.groups[1].d30_itt_rate, 0);
  assert.equal(report.relative_lift, null);
  const expected = 1.959963984540054 ** 2 / (1 + 1.959963984540054 ** 2);
  assert.ok(Math.abs(report.absolute_lift_ci95.lower + expected) < 1e-12);
  assert.ok(Math.abs(report.absolute_lift_ci95.upper - expected) < 1e-12);
});

test('覆盖缺失、尾部未成熟和无对照组时保留各分母并暂停计算', () => {
  const control = participant('control', 'CONTROL', { coverage_complete: false, first_interaction_at: null });
  const late = participant('enhanced', 'ENHANCED', { first_interaction_at: day(3) });
  const report = continuityReport(evidence([control, late]));
  assert.equal(report.status, 'AWAITING_COMPLETE_OBSERVATION');
  assert.equal(report.groups[0].d30_itt_rate, null);
  assert.equal(report.absolute_lift_ci95, null);
  assert.equal(report.groups[0].incomplete_coverage_accounts, 1);
  assert.equal(report.groups[1].immature_accounts, 1);
  assert.equal(continuityReport({ ...evidence([control]), observation_end: day(20) }).recruitment_tail_complete, false);
});

test('重复分组、分组前已互动和未互动账户有响应时显式失败', () => {
  const baseline = participant('same', 'CONTROL');
  assert.throws(() => continuityReport(evidence([baseline, { ...baseline, group: 'ENHANCED' }])), /分组证据重复/);
  assert.throws(() => continuityReport(evidence([{ ...baseline, first_interaction_at: day(0) }])), /首次互动必须/);
  assert.throws(() => continuityReport(evidence([{ ...baseline, first_interaction_at: null,
    effective_turns: [turn('first', 'one', 35, 61)] }])), /未互动账户存在/);
});

test('上海第 35 天仍在观察中，第 36 天零点才发布回放结果', () => {
  const entries = [participant('control', 'CONTROL', { first_interaction_at: null }), participant('enhanced', 'ENHANCED', {
    first_interaction_at: day(1, 1439),
    effective_turns: Array.from({ length: 6 }, (_, index) => turn(`late-${index}`, 'late-session', 36, 1432 + index))
  })];
  const before = continuityReport({ ...evidence(entries), observation_end: day(36, 1439) });
  assert.equal(before.groups[1].immature_accounts, 1);
  assert.deepEqual(before.groups.map(group => group.d30_itt_rate), [null, null]);
  const atMidnight = continuityReport(evidence(entries));
  assert.equal(atMidnight.status, 'REPLAY_COMPLETE');
  assert.deepEqual(atMidnight.groups.map(group => group.d30_itt_rate), [0, 1]);
});

test('拒绝 JavaScript 会自动滚入下月或次日的回放时间', () => {
  const entries = [participant('control', 'CONTROL'), participant('enhanced', 'ENHANCED')];
  for (const value of ['2026-11-31T01:00:00+08:00', '2026-12-07T24:00:00+08:00']) {
    assert.throws(() => continuityReport({ ...evidence(entries), observation_end: value }), /观察截止.*有效/);
  }
});
