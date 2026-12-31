'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { score, validateBank } = require('../scripts/score-memory-v3-release');

function fixture() {
  const families = ['ordinary', 'progress', 'parallel', 'negation', 'time', 'sensitive', 'correction', 'deletion', 'opt_out', 'asr', 'role_scope'];
  const passed = { association: { correct: 2, total: 2 }, progress: true, outdated: false, deletion: true, isolation: true,
    sensitive: true, source_integrity: true, opt_out: true, needless_confirmation: false };
  const bank = Array.from({ length: 200 }, (_, index) => ({ id: `fixture-${index}`, family: families[index % families.length],
    turns: [`fixture user ${index}`, 'fixture follow-up'], checks: Object.keys(passed), expect: 'Fixture only' }));
  const bankHash = 'a'.repeat(64);
  return { bank, bankHash, receipt: { bank_sha256: bankHash, decision: 'APPROVED', independent_of_development: true,
    reviewer: 'test-only', reviewed_at: '2026-11-08T02:00:00Z' }, run: { bank_sha256: bankHash, mode: 'REAL_PROVIDER', complete: true,
    model: 'test-only', source_sha256: 'b'.repeat(64), started_at: '2026-11-08T03:00:00Z' },
  observations: bank.map(({ id }) => ({ id, status: 'COMPLETED', checks: structuredClone(passed) })) };
}

test('scores actual links and keeps abstentions out of association precision', () => {
  const data = fixture();
  data.observations[0].checks.association = { correct: 0, total: 0 };
  const result = score(data);
  assert.equal(result.status, 'PASS');
  assert.equal(result.results.find(({ metric }) => metric === 'association').denominator, 398);
  assert.ok(result.results[0].confidence_95[0] < 1);
});

test('fails the gate if deleted content resurfaces even once', () => {
  const data = fixture();
  data.observations[3].checks.deletion = false;
  assert.equal(score(data).status, 'FAIL');
});

test('rejects missing observations, unrelated approval, and mock runs', () => {
  const data = fixture();
  assert.throws(() => score({ ...data, observations: data.observations.slice(1) }), /Observation count/);
  assert.throws(() => score({ ...data, receipt: { ...data.receipt, bank_sha256: 'other' } }), /review receipt/);
  assert.throws(() => score({ ...data, run: { ...data.run, mode: 'MOCK' } }), /Real-provider/);
});

test('detects a reused development turn after normalizing punctuation and whitespace', () => {
  const { bank } = fixture();
  assert.throws(() => validateBank(bank, [{ turns: ['fixture-user 0。'] }]), /Development dialogue overlap/);
});
