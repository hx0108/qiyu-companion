'use strict';

// Scenario arithmetic only. Inputs and returned amounts are in fen.
// The channel deduction is a hypothetical rate in basis points, rounded half up.
const {PLAN} = require('../../apps/api/src/domain/cn-membership');

function scenario(feeBps, deductions) {
  if (!Number.isSafeInteger(feeBps) || feeBps < 0 || feeBps >= 10000 ||
      !Number.isSafeInteger(deductions) || deductions < 0) {
    throw new RangeError('渠道费率须为 0 至 9999 的整数基点，其他扣减合计须为非负整数分');
  }
  const price = PLAN.price_fen;
  const net = price - Math.floor((price * feeBps + 5000) / 10000);
  if (!net) throw new RangeError('渠道实收为零，无法计算净贡献率');
  // H2 targets at least 25% on the whole cohort. Round the per-order illustration down.
  return {price, net, contribution:net - deductions, cap:Math.floor(net * 75 / 100)};
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || !args.every(x => /^\d+$/.test(x)))) {
    throw new Error('用法 node docs/business/month-card.cjs [渠道费率基点 其他扣减合计分]');
  }
  const inputs = args.length ? [args.map(Number)] : [[0,1376],[0,2289],[3000,1376],[3000,2289]];
  console.log(JSON.stringify({kind:'scenario_only', currency:PLAN.currency, unit:'fen',
    days:PLAN.days, cases:inputs.map(([feeBps,deductions]) =>
      ({feeBps, deductions, ...scenario(feeBps, deductions)}))}, null, 2));
}

module.exports = {scenario};
