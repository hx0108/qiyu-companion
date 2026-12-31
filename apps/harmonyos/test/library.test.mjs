import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Library } from '../entry/src/main/ets/data/Library.ts';

function setup(...responses) {
  const requests = [];
  const net = {
    async request(...args) {
      requests.push(args);
      const result = responses.shift();
      if (result instanceof Error) throw result;
      return typeof result === 'string' ? result : JSON.stringify(result);
    }
  };
  return { library: new Library(net), detailed: new Library(net, true), requests };
}

const book = {
  content_id: 'ticket', content_version: 1, title: '书店', description: '明天的车票',
  total: 5, player_roles: ['读者'], scene: '不显示存档', draft: '不显示草稿'
};
const pref = { scope_version: 'v4.1', read_paused: false, control_revision: 3 };
const asset = {
  character_id: 'role', asset_id: 'a', category: 'Q2', state: 'ACTIVE',
  source_status: 'AVAILABLE', usage_state: 'ACTIVE', control_revision: 3,
  display_text: '不显示原文', evidence: '不显示私聊依据'
};

test('同意剧情之前只取当前角色目录，退回和重选会重新查询，不开局、不发授权', async () => {
  const { library, requests } = setup({ decision: 'REVOKE', catalog: [book] }, { catalog: [] });
  assert.deepEqual(await library.stories('test', 'role'), [{ title: '书店', detail: '明天的车票' }]);
  assert.deepEqual(await library.stories('test', 'role'), []);
  assert.deepEqual(requests, Array(2).fill(['GET', '/story-runs/catalog?character_id=role', 'test', '', '']));
});

test('回忆只显示当前角色有效记录的分组计数，不带原文、证据或标识', async () => {
  const { library, requests } = setup({ memory_preference: pref, assets: [
    asset,
    { ...asset, asset_id: 'b', category: 'Q3' },
    { ...asset, asset_id: 'c', category: 'LEGACY', type: 'life_event' },
    { ...asset, asset_id: 'd', category: 'Q5' },
    { ...asset, asset_id: 'e', value: { semantic_domain: 'FICTIONAL_SHARED' } }
  ] });
  assert.deepEqual(await library.memories('test', 'role'), [
    { title: '关于你', detail: '1 条回忆' },
    { title: '最近的事', detail: '2 条回忆' },
    { title: '我们的故事', detail: '2 条回忆' }
  ]);
  assert.deepEqual(requests, [['GET', '/relationship-assets?character_id=role', 'test', '', '']]);
});

test('隐藏跨角色、已失效、权限受限和状态不清的记录，重新读取后不沿用过期结果', async () => {
  const invalid = [
    { character_id: 'another' }, { usage_state: 'SUPPRESSED' }, { usage_state: 'NO_PROMPT' },
    { usage_state: 'PAUSED' }, { source_status: 'UNAVAILABLE' }, { state: 'REVOKED' },
    { deleted_at: '2020-01-01' }, { revoked_at: '2020-01-01' }, { source_invalidated: true },
    { valid_from: '2999-01-01' }, { valid_until: '2020-01-01' }, { valid_until: 'invalid' },
    { control_revision: 2 }, { fact_conflict: 'OPEN' }, { text: null }, { asset_id: '' }
  ];
  const { library } = setup(
    { memory_preference: pref, assets: [asset] },
    { memory_preference: pref, assets: invalid.map(patch => ({ ...asset, ...patch })) },
    { memory_preference: { ...pref, read_paused: true }, assets: [asset] }
  );
  assert.equal((await library.memories('test', 'role')).length, 1);
  assert.deepEqual(await library.memories('test', 'role'), []);
  assert.deepEqual(await library.memories('test', 'role'), []);
});

test('缺少登录或角色时不退回账号总览，查询值不能扩展其他参数', async () => {
  const { library, requests } = setup({ catalog: [] });
  await assert.rejects(library.memories('test', ' '));
  await assert.rejects(library.stories('', 'role'));
  assert.equal(requests.length, 0);
  await library.stories('test', 'role&unrelated=1');
  assert.equal(requests[0][1], '/story-runs/catalog?character_id=role%26unrelated%3D1');
});

test('网络失败、旧端和协议异常均不伪造空列表或暴露响应正文', async () => {
  const { library } = setup(new Error('离线'), 'invalid private body', { catalog: [null] },
    { assets: [], upgrade_required: true }, { assets: [asset] });
  await assert.rejects(library.memories('test', 'role'), /离线/);
  await assert.rejects(library.stories('test', 'role'), /数据格式/);
  await assert.rejects(library.stories('test', 'role'), /数据格式/);
  await assert.rejects(library.memories('test', 'role'), /回忆范围/);
  await assert.rejects(library.memories('test', 'role'), /回忆范围/);
});

const allow = { decision: 'ACCEPT', text_enabled: true, notice_version: 'CN-STORY-PUBLIC-1',
  revision: 2, live: true, catalog: [book] };
const run = { character_id: 'role', content_id: 'ticket', state: 'COMPLETED', domain: 'FICTION',
  stage: 5, total: 5, expires_at: '2999-01-01T00:00:00Z', reuse_blocked: false, journal_count: 2,
  card: true, ending: { title: '一人一半', text: '不显示结局原文' }, lines: ['不显示私聊'] };

test('完整剧目卡只附带服务端公开元数据，不读取私密进度', async () => {
  const { detailed, requests } = setup({ ...allow, decision:'UNKNOWN' });
  const cards = await detailed.stories('test','role');
  assert.equal(cards[0].book.id, 'ticket');
  assert.equal(cards[0].book.identities, '读者');
  assert.equal(cards[0].book.live, true);
  assert.equal(requests.length, 1);
  assert.doesNotMatch(JSON.stringify(cards), /不显示/);
});

test('未授权或告知版本不符时不请求存档', async () => {
  for (const override of [{decision:'REVOKE'},{decision:'UNKNOWN'},{text_enabled:false},{notice_version:'other'}]) {
    const { detailed, requests } = setup({ ...allow, ...override });
    await assert.rejects(detailed.archive('test','role'), /授权/);
    assert.equal(requests.length, 1);
  }
});

test('存档按角色、目录、类型、期限与复用权限过滤，读取后再次核实授权版本', async () => {
  const invalid = [{character_id:'else'},{content_id:'photo'},{domain:'SHARED'},{expires_at:'2001-01-01'},
    {state:'INVALIDATED'},{reuse_blocked:true},{reuse_blocked:undefined},{expires_at:'bad'}];
  const { detailed, requests } = setup(allow, { runs:[run,...invalid.map(p => ({ ...run,...p }))] }, allow);
  const rows = await detailed.archive('test','role');
  assert.equal(rows.length,1);
  assert.equal(rows[0].title,'书店');
  assert.equal(rows[0].archive.card,true);
  assert.equal(rows[0].archive.journals,2);
  assert.doesNotMatch(JSON.stringify(rows), /不显示/);
  assert.deepEqual(requests[1],['GET','/story-runs?character_id=role','test','','']);
  assert.equal(requests.length,3);
  const changed = setup(allow, {runs:[run]}, { ...allow, revision:3 });
  await assert.rejects(changed.detailed.archive('test','role'), /授权/);
});

test('详情仅增加分组内有效的分类、来源和日期，不含用户原文与记录 ID', async () => {
  const { detailed } = setup({ memory_preference:pref, assets:[
    { ...asset, origin:'AUTOMATIC', asset_id:'sensitive-id', created_at:'2026-12-29T10:00:00Z' },
    { ...asset, usage_state:'SUPPRESSED' }, { ...asset, character_id:'other' }
  ] });
  const rows = await detailed.memories('test','role');
  assert.equal(rows[0].records.length, 1);
  assert.equal(rows[0].records[0].label,'兴趣与偏好');
  assert.match(rows[0].records[0].source,/自动记住/);
  assert.doesNotMatch(JSON.stringify(rows), /不显示|sensitive-id/);
});

test('主动查看才重新获取可显示摘要，不接受失效记录、其他角色、原文和历史缓存', async () => {
  const payload = {memory_preference:pref, assets:[
    {...asset, display_text:'偏爱红茶', text:'私聊原文', evidence:'引用'},
    {...asset, display_text:'不显示', source_status:'UNAVAILABLE'},
    {...asset, display_text:'不显示', usage_state:'SUPPRESSED'},
    {...asset, display_text:'不显示', character_id:'other'},
    {...asset, display_text:'不显示', control_revision:2}
  ]};
  const { detailed, requests } = setup(payload, payload, { ...payload, memory_preference:{...pref, read_paused:true} });
  assert.doesNotMatch(JSON.stringify(await detailed.memories('test','role')), /偏爱红茶/);
  const rows = await detailed.displayedMemories('test', 'role');
  assert.equal(rows[0].records[0].summary, '偏爱红茶');
  assert.doesNotMatch(JSON.stringify(rows), /不显示|私聊原文|引用/);
  assert.deepEqual(await detailed.displayedMemories('test', 'role'), []);
  assert.equal(requests.length,3);
});
