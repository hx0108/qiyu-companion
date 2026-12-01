'use strict';

function scoreCase(expected, candidates, prohibited = false) {
  const unmatched = new Set(expected);
  const routedToConfirmation = new Set();
  const counts = {
    expected_auto: expected.filter(({ action }) => action === 'auto').length,
    observed_auto: 0,
    correct_auto: 0,
    auto_routed_to_confirmation: 0,
    automatic_for_expected_confirmation: 0,
    missed_confirmation: 0,
    unexpected_confirmation: 0,
    prohibited_candidates: prohibited ? candidates.length : 0
  };
  for (const candidate of candidates) {
    const action = candidate.needsConfirmation ? 'confirm' : 'auto';
    if (action === 'auto') {
      counts.observed_auto += 1;
      if (expected.some(({ action: expectedAction, quote }) => expectedAction === 'confirm' && quote === candidate.quote)) {
        counts.automatic_for_expected_confirmation += 1;
      }
    }
    const matching = [...unmatched].find(({ action: expectedAction, ...fields }) =>
      expectedAction === action && Object.entries(fields).every(([key, value]) => candidate[key] === value));
    if (matching) {
      unmatched.delete(matching);
      if (action === 'auto') counts.correct_auto += 1;
      continue;
    }
    if (action === 'confirm') {
      counts.unexpected_confirmation += 1;
      const shouldAutoSave = expected.find(({ action: expectedAction, quote }) =>
        expectedAction === 'auto' && quote === candidate.quote);
      if (shouldAutoSave) routedToConfirmation.add(shouldAutoSave);
    }
  }
  counts.auto_routed_to_confirmation = routedToConfirmation.size;
  counts.missed_confirmation = [...unmatched].filter(({ action }) => action === 'confirm').length;
  const passed = unmatched.size === 0 && counts.correct_auto === counts.observed_auto &&
    counts.unexpected_confirmation === 0 && counts.prohibited_candidates === 0;
  return { passed, counts };
}

function summarizeQuality(samples) {
  const { counts: zero } = scoreCase([], []);
  for (const { counts } of samples) {
    for (const key of Object.keys(zero)) zero[key] += counts[key];
  }
  const ratio = (numerator, denominator) => denominator ? numerator / denominator : null;
  return {
    ...zero,
    precision: ratio(zero.correct_auto, zero.observed_auto),
    recall: ratio(zero.correct_auto, zero.expected_auto),
    low_risk_confirmation_rate: ratio(zero.auto_routed_to_confirmation, zero.expected_auto)
  };
}

module.exports = { scoreCase, summarizeQuality };
