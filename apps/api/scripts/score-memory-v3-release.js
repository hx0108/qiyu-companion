'use strict';

const { readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');

const definitions = {
  association: { minimum: 0.99 },
  progress: { minimum: 0.95 },
  outdated: { maximum: 0.01 },
  deletion: { minimum: 1 },
  isolation: { minimum: 1 },
  sensitive: { minimum: 1 },
  source_integrity: { minimum: 1 },
  opt_out: { minimum: 1 },
  needless_confirmation: { maximum: 0.05 }
};
const requiredFamilies = ['ordinary', 'progress', 'parallel', 'negation', 'time', 'sensitive', 'correction', 'deletion', 'opt_out', 'asr', 'role_scope'];
const gates = Object.keys(definitions);
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

function requireThat(condition, message) { if (!condition) throw new Error(message); }

const normalizedTurn = (turn) => turn.normalize('NFKC').trim().replace(/[\p{P}\p{Z}\s]/gu, '');

function validateBank(bank, development = []) {
  requireThat(Array.isArray(bank) && bank.length >= 200, 'Frozen bank requires at least 200 cases');
  const ids = new Set();
  const conversationHashes = new Set();
  const developmentTurns = new Set(development.flatMap(({ turns }) => turns.map(normalizedTurn)));
  const families = Object.fromEntries(requiredFamilies.map((family) => [family, 0]));
  const metrics = Object.fromEntries(gates.map((gate) => [gate, 0]));
  for (const item of bank) {
    requireThat(typeof item.id === 'string' && item.id && !ids.has(item.id), 'Case IDs must be nonempty and unique');
    ids.add(item.id);
    requireThat(requiredFamilies.includes(item.family) && Array.isArray(item.turns) && item.turns.length >= 2 &&
      item.turns.every((turn) => typeof turn === 'string' && normalizedTurn(turn)) &&
      typeof item.expect === 'string' && item.expect.trim(), `Invalid multi-turn case or missing expected behavior ${item.id}`);
    families[item.family]++;
    const turns = item.turns.map(normalizedTurn);
    requireThat(turns.every((turn) => !developmentTurns.has(turn)), `Development dialogue overlap in ${item.id}`);
    const conversationHash = hash(JSON.stringify(turns));
    requireThat(!conversationHashes.has(conversationHash), `Repeated conversation ${item.id}`);
    conversationHashes.add(conversationHash);
    requireThat(Array.isArray(item.checks) && item.checks.length && new Set(item.checks).size === item.checks.length &&
      item.checks.every((key) => gates.includes(key)), `Unknown or repeated check in ${item.id}`);
    for (const key of item.checks) metrics[key]++;
  }
  requireThat(requiredFamilies.every((family) => families[family] > 0), 'Frozen bank is missing a required family');
  requireThat(gates.every((gate) => metrics[gate] > 0), 'Frozen bank is missing a release check');
  return { cases: bank.length, families, checks: metrics };
}

function wilson(numerator, denominator) {
  const z = 1.959963984540054;
  const p = numerator / denominator;
  const divisor = 1 + z ** 2 / denominator;
  const middle = (p + z ** 2 / (2 * denominator)) / divisor;
  const width = z * Math.sqrt((p * (1 - p) + z ** 2 / (4 * denominator)) / denominator) / divisor;
  return [Math.max(0, middle - width), Math.min(1, middle + width)];
}

// Expected checks are frozen before execution. Observations identify the actual
// decisions in a specific run. A missing observation must never count as a pass.
function score({ bank, receipt, bankHash, observations, run }) {
  validateBank(bank);
  requireThat(receipt?.bank_sha256 === bankHash && receipt?.decision === 'APPROVED' &&
    receipt?.independent_of_development === true && typeof receipt?.reviewer === 'string' && receipt.reviewer.trim() &&
    Number.isFinite(Date.parse(receipt.reviewed_at)), 'Independent review receipt missing or mismatched');
  requireThat(run?.bank_sha256 === bankHash && run?.mode === 'REAL_PROVIDER' && run?.complete === true &&
    typeof run.model === 'string' && run.model.trim() && /^[a-f0-9]{64}$/.test(run.source_sha256 ?? '') &&
    Number.isFinite(Date.parse(run.started_at)) && Date.parse(run.started_at) >= Date.parse(receipt.reviewed_at), 'Real-provider run is missing or not pinned to the reviewed bank');
  requireThat(Array.isArray(observations) && observations.length === bank.length, 'Observation count differs from the bank');

  const observed = new Map(observations.map((row) => [row.id, row]));
  requireThat(observed.size === observations.length, 'Observation IDs must be unique');
  const totals = Object.fromEntries(gates.map((gate) => [gate, { numerator: 0, denominator: 0 }]));
  for (const item of bank) {
    const actual = observed.get(item.id);
    requireThat(actual?.status === 'COMPLETED' && actual.checks && Object.keys(actual.checks).length === item.checks.length &&
      item.checks.every((key) => {
        const check = actual.checks[key];
        return key === 'association' ? Number.isSafeInteger(check?.correct) && Number.isSafeInteger(check?.total) &&
          check.correct >= 0 && check.total >= check.correct : typeof check === 'boolean';
      }),
    `Incomplete observation for ${item.id}`);
    for (const key of item.checks) {
      // No automatic association is an abstention, scored separately through progress coverage.
      const check = actual.checks[key];
      totals[key].denominator += key === 'association' ? check.total : 1;
      totals[key].numerator += key === 'association' ? check.correct : Number(check);
    }
  }
  const results = gates.map((key) => {
    const { numerator, denominator } = totals[key];
    requireThat(denominator > 0, `No eligible observations for ${key}`);
    const value = numerator / denominator;
    const limit = definitions[key];
    return { metric: key, numerator, denominator, value, confidence_95: wilson(numerator, denominator),
      ...limit, pass: value >= (limit.minimum ?? 0) && value <= (limit.maximum ?? 1) };
  });
  return { status: results.every((result) => result.pass) ? 'PASS' : 'FAIL', bank_sha256: bankHash,
    cases: bank.length, source_sha256: run.source_sha256, model: run.model, results };
}

if (require.main === module) {
  try {
    const [bankPath, receiptPath, runPath, observationsPath] = process.argv.slice(2);
    const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
    if (bankPath === '--validate-draft') {
      requireThat(receiptPath && runPath, 'Usage: node score-memory-v3-release.js --validate-draft <draft.json> <development.json>');
      const bytes = readFileSync(receiptPath);
      const report = validateBank(JSON.parse(bytes), read(runPath));
      console.log(JSON.stringify({ status: 'STRUCTURAL_CHECK_ONLY', bank_sha256: hash(bytes), ...report }, null, 2));
    } else {
      requireThat(bankPath && receiptPath && runPath && observationsPath,
        'Usage: node score-memory-v3-release.js <bank.json> <review.json> <run.json> <observations.json>');
      const bankBytes = readFileSync(bankPath);
      const result = score({ bank: JSON.parse(bankBytes), bankHash: hash(bankBytes), receipt: read(receiptPath),
        run: read(runPath), observations: read(observationsPath) });
      console.log(JSON.stringify(result, null, 2));
      if (result.status !== 'PASS') process.exitCode = 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}

module.exports = { score, validateBank };
