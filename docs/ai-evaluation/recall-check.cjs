'use strict';

// Re-read published rankings. This does not call an embedding service.
const fs = require('node:fs');
const path = require('node:path');
const {ASSETS, SEMANTIC_CASES, ACCOUNT_ID, CHARACTER_ID} = require('../../apps/api/eval/memory-recall-regression-cases');
const {rankRelationshipAssets} = require('../../apps/api/src/domain/relationship-recall');
const report = path.resolve(__dirname, '../../development/eval/memory-recall-regression-qwen-2026-09-17.md');

function audit() {
  const rows = fs.readFileSync(report, 'utf8').split(/\r?\n/)
    .filter(s => s.startsWith('| SEM-')).map(s => s.split('|').map(x => x.trim()));
  const valid = ASSETS.filter(a => a.account_id === ACCOUNT_ID &&
    a.character_id === CHARACTER_ID && a.state === 'ACTIVE');
  const forbidden = new Set(ASSETS.filter(a => !valid.includes(a)).map(a => a.asset_id));
  if (rows.length !== SEMANTIC_CASES.length) throw new Error('历史题数和当前用例不一致');
  const history = SEMANTIC_CASES.map(q => {
    const row = rows.find(r => r[1] === q.case_id);
    if (!row || row[2] !== q.query || row[3] !== q.expected_top3_asset_id) {
      throw new Error('历史题目已变化 ' + q.case_id);
    }
    return row[4].split(',').map(x => x.trim());
  });
  // Construct distractors from the synthetic walk shown in the product gallery.
  const extra = ['沿河散步时，喜欢走种着银杏的那一侧。', '周六一起去看落日。', '我来泡一壶桂花乌龙。']
    .map((display_text, i) => ({...valid[0], display_text, asset_id:'extra_' + i}));
  const rank = query => rankRelationshipAssets([...ASSETS, ...extra],
    {accountId:ACCOUNT_ID,characterId:CHARACTER_ID,query,limit:3}).map(a => a.asset_id);
  function score(lists) {
    const ranks = lists.map((list,i) => list.indexOf(SEMANTIC_CASES[i].expected_top3_asset_id) + 1);
    return {top1:ranks.filter(r => r === 1).length, top3:ranks.filter(r => r > 0 && r <= 3).length,
      mrrAt3:Number((ranks.reduce((total,r) => total + (r > 0 && r <= 3 ? 1/r : 0),0)/ranks.length).toFixed(3)),
      forbidden:lists.flat().filter(s => forbidden.has(s)).length, ranks};
  }
  return {history:score(history), fixed:score(history.map(() => history[0])),
    recency:score(history.map(() => rank(''))),
    lexical:score(SEMANTIC_CASES.map(q => rank(q.query)))};
}
if (require.main === module) console.log(JSON.stringify(audit(), null, 2));
module.exports = {audit};
