'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.resolve(__dirname, '../../web/app.js'), 'utf8');

function ui(overrides = {}) {
  const candidate = { candidate_id: 'new', version: 2, type: 'development_note', display_text: '我住在苏州',
    conflicts_with: [{ asset_id: 'old', version: 3, can_replace: true, display_text: '我住在杭州' }] };
  const state = { selectedCandidate: candidate, candidates: [candidate], confirmEdit: candidate.display_text, route: 'candidate' };
  const calls = [];
  const context = vm.createContext({ state, calls, setBusy() {}, setToast: (text) => { state.toast = text; },
    serverMessage: (error) => error.message, uuid: () => 'fixture', candidateId: (c) => c?.candidate_id,
    candidateVersion: (c) => c?.version, characterId: () => 'role', bearerToken: () => 'local',
    refreshMemoryAndAssets: async () => {}, window: { setTimeout: () => 1, clearTimeout() {}, confirm: () => true },
    api: async (path, options) => {
      calls.push({ path, body: options.body });
      if (options.body.preview_only) return { preview: { display_text: options.body.display_text, changed_dimension: true, conflicts_with: [] } };
      return { candidate: { ...candidate, version: 3 }, undo_until: new Date(Date.now() + 10_000).toISOString() };
    }, ...overrides });
  vm.runInContext(source.slice(source.indexOf('async function resolveCandidate('), source.indexOf('async function deleteAsset(')), context);
  vm.runInContext(source.slice(source.indexOf('async function undoCandidateRejection('), source.indexOf('function renderNotifications(')), context);
  return context;
}

test('Web 明确替换携带双方版本，普通确认不捎带许可', async () => {
  const app = ui();
  await app.resolveCandidate('replace');
  assert.deepEqual({ ...app.calls[0].body }, { expected_version: 2, accept_revision: true, replace_asset_id: 'old', expected_asset_version: 3 });
  const ordinary = ui();
  await ordinary.resolveCandidate('confirm');
  assert.deepEqual({ ...ordinary.calls[0].body }, { expected_version: 2 });
});

test('Web 编辑换事先预览，独立提交不携带原授权', async () => {
  const app = ui();
  app.state.selectedCandidate.revision_target = app.state.selectedCandidate.conflicts_with[0];
  app.state.confirmEdit = '我喜欢爬山';
  await app.resolveCandidate('confirm-edited');
  assert.equal(app.calls[0].body.preview_only, true);
  assert.ok(app.state.selectedCandidate);
  await app.resolveCandidate('confirm-edited');
  assert.deepEqual({ ...app.calls[1].body }, { expected_version: 2, display_text: '我喜欢爬山' });
});

test('Web 拒绝附带版本，撤销回读为空时不声称恢复成功', async () => {
  const app = ui();
  await app.resolveCandidate('reject');
  assert.equal(app.calls[0].body.expected_version, 2);
  await app.undoCandidateRejection();
  assert.equal(app.calls[1].body.expected_version, 3);
  assert.doesNotMatch(app.state.toast, /已撤销|恢复成功/);
});

test('Web 过时的单条修订刷新后可恢复同角色草稿', async () => {
  const app = ui({ api: async () => { throw Object.assign(new Error('已变化'), { status: 409 }); } });
  const drafts = [];
  app.window.prompt = (_, value) => { drafts.push(value); return drafts.length === 1 ? '我已搬到苏州' : null; };
  vm.runInContext(source.slice(source.indexOf('async function reviseTimelineAsset('), source.indexOf('async function restoreSession(')), app);
  const entry = { asset_id: 'old', version: 1, display_text: '我住在杭州' };
  await app.reviseTimelineAsset(entry);
  await app.reviseTimelineAsset({ ...entry, version: 2 });
  assert.equal(drafts.at(-1), '我已搬到苏州');
});
