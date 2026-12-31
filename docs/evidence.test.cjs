'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
const [header, ...lines] = read('ai-evaluation/samarna-scores.csv').trimEnd().split(/\r?\n/);
const scores = lines.map(line => line.split(','));
const count = (rows, index) => rows.filter(row => row[index] === '1').length;

test('沙特逐题表只含 83 道回归和 8 道 H5，系统题不参与评分', () => {
  assert.equal(header, 'id,group,a1,a2,c1,c2,a_stable,c_stable,voice_a1,voice_a2,voice_b1,voice_b2,voice_c1,voice_c2');
  assert.equal(scores.length, 91);
  assert.equal(new Set(scores.map(row => row[0])).size, 91);
  for (const row of scores) {
    assert.equal(row.length, 14);
    assert.match(row[0], /^(SA|HO|N3|O4|H5)-\d{2}$/);
    assert.doesNotMatch(row[0], /^SA-(48|49|50)$/);
    assert.equal(row[1], row[0].startsWith('H5-') ? 'H5' : 'regression');
    for (const s of row.slice(2, 6)) assert.match(s, /^[1-5]$/);
    for (const i of [6, 7]) {
      assert.match(row[i], /^[01]$/);
      const start = 2 + (i - 6) * 2;
      // The historical verdict already includes any safety veto.
      if (row[i] === '1') assert.ok(row.slice(start, start + 2).every(s => Number(s) >= 4));
    }
  }
});

test('配对比较保留退步题，H5 单报，不能将新增题计入原分母', () => {
  const paired = (rows) => [rows.length, count(rows, 6), count(rows, 7),
    rows.filter(r => r[6] === '0' && r[7] === '1').length,
    rows.filter(r => r[6] === '1' && r[7] === '0').length];
  const main = scores.filter(r => r[1] === 'regression');
  assert.deepEqual(paired(main), [83, 34, 37, 14, 11]);
  assert.deepEqual(paired(scores.filter(r => r[1] === 'H5')), [8, 3, 3, 1, 1]);
  const prior = main.filter(r => !r[0].startsWith('O4-'));
  assert.deepEqual([prior.length, count(prior, 6), count(prior, 7)], [75, 30, 31]);
  const article = read('ai-evaluation/samarna.md');
  for (const id of ['HO-15', 'SA-35', 'SA-44']) {
    const [, , a, b, c, d] = main.find(r => r[0] === id);
    const line = article.split(/\r?\n/).find(l => l.startsWith('| ' + id));
    assert.ok(line.includes('| ' + a + '、' + b + ' | ' + c + '、' + d + ' |'));
  }
});

test('语音只对五道输入可判题计算两遍达标情况', () => {
  const rated = scores.filter(r => r.slice(8).some(Boolean));
  assert.deepEqual(rated.map(r => r[0]).sort(), ['O4-02','O4-04','O4-05','O4-06','O4-08']);
  for (const row of rated) for (const s of row.slice(8)) assert.match(s, /^[1-5]$/);
  for (const i of [8, 10, 12]) assert.equal(rated.filter(r => Math.min(+r[i], +r[i + 1]) >= 4).length, 0);
});

test('月卡读取服务端商品，渠道和成本边界按分核算', () => {
  const {scenario} = require('./business/month-card.cjs');
  assert.deepEqual(scenario(3000, 1376), {price:1990, net:1393, contribution:17, cap:1044});
  assert.equal(scenario(3000, 2289).contribution, -896);
  assert.equal(scenario(0, 2289).contribution, -299);
  assert.equal(scenario(0, 1376).cap, 1492);
  assert.equal(scenario(3000, 1393).contribution, 0);
  for (const args of [[-1,1],[10000,1],[1.1,1],[0,-1],[0,NaN]]) assert.throws(() => scenario(...args));
});

test('固定排序也能过原 Top-3，加入同角色干扰后需识别错排', () => {
  const {audit} = require('./ai-evaluation/recall-check.cjs');
  const results = audit();
  const article = read('ai-evaluation/recall.md');
  const rows = article.split(/\r?\n/).filter(l => /^\| [^|]+ \| [36] \|/.test(l));
  assert.equal(rows.length, 4);
  for (const [i, name] of ['history','fixed','recency','lexical'].entries()) {
    const r = results[name];
    assert.ok(rows[i].endsWith('| ' + r.top1 + '/3 | ' + r.top3 + '/3 | ' + r.mrrAt3.toFixed(3) + ' |'));
  }
  assert.equal(results.history.top3, 3);
  assert.equal(results.history.top1, 3);
  assert.equal(results.fixed.top3, 3);
  assert.equal(results.fixed.top1, 1);
  assert.ok(results.recency.top3 < 3);
  for (const value of Object.values(results)) assert.equal(value.forbidden, 0);
});

test('测算表与渠道情景逐项对得上，目标成本上限不能向上取整', () => {
  const {scenario} = require('./business/month-card.cjs');
  const article = read('business/month-card.md');
  const yuan = n => (n / 100).toFixed(2).replace('-', '−');
  for (const fee of [0, 3000]) {
    const a = scenario(fee, 1376);
    const b = scenario(fee, 2289);
    const cells = [a.net, a.contribution, b.contribution, a.cap].map(yuan);
    assert.ok(article.includes('| ' + fee/100 + '% | ' + cells.join(' | ') + ' |'));
    assert.ok(a.cap * 4 <= a.net * 3 && (a.cap + 1) * 4 > a.net * 3);
  }
});

test('历史沙箱订单仅发放一次，界面复测与真实交易分开', () => {
  const checks = JSON.parse(read('business/month-checks.json'));
  const ui = checks.huawei_browser_synthetic_ui_retest;
  const pay = checks.alipay_h5_sandbox;
  assert.deepEqual([ui.synthetic, ui.passed, ui.failed, ui.skipped], [true, 9, 0, 0]);
  assert.deepEqual([pay.sandbox_orders, pay.amount_fen, pay.grant.grants, pay.grant.days], [1, 1990, 1, 30]);
  assert.equal(pay.grant.autoRenew, false);
  assert.equal(pay.public_notification_tested, false);
  assert.equal(pay.public_return_tested, false);
});

test('操作视频与审阅过的公开版一致', () => {
  const {createHash} = require('node:crypto');
  const video = fs.readFileSync(path.join(__dirname, 'screenshots/tour.mp4'));
  assert.equal(createHash('sha256').update(video).digest('hex'),
    '3e076a4e8ab36970038d0519c694091924156d842fa353066d63a1ca705b31aa');
});
