'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const source = readFileSync(path.join(__dirname, '../../web/app.js'), 'utf8');

const scopes = { 'relationship-assets': 'RELATIONSHIP_ASSET', 'life-events': 'LIFE_EVENT', conversations: 'CONVERSATION' };
function web(kind, { confirm = true, missing = false, switched = false } = {}) {
  const calls = [], prompts = [], notices = [];
  const state = { character: { character_id: 'one' }, conversation: { conversation_id: 'item' }, audioUrls: new Map(), route: 'assets' };
  const job = { deletion_job_id: 'job', state: 'IN_PROGRESS', scope: scopes[kind] };
  const receipt = { state: 'IN_PROGRESS', progress_verified: true, online_disabled_at: '2026-10-10T00:00:00Z',
    backup_deadline: '2026-11-09T00:00:00Z', completed_targets: 0, failed_targets: 0,
    targets: [{ target_type: 'RELATIONSHIP_ASSET_EMBEDDINGS', state: 'PENDING' }] };
  const app = vm.createContext({ state, calls, notices, prompts, receipt, job, DELETION_STATE_LABELS: {},
    window: { confirm: message => { prompts.push(message); return confirm; } }, escapeHtml: String, uuid: () => 'idempotency-key',
    setBusy: busy => { state.busy = busy; }, setToast: toast => notices.push(toast), render() {}, clearGeneratedImage() {},
    characterId: () => state.character.character_id, bearerToken: () => 'synthetic', conversationId: () => state.conversation?.conversation_id,
    assetId: asset => asset.asset_id, refreshMemoryAndAssets: async () => {}, serverMessage: error => error.message,
    api: async (route, options = {}) => {
      calls.push({ route, options });
      if (route.endsWith('/deletion-impact')) {
        if (switched) state.character = { character_id: 'two' };
        if (missing) return {};
        return { scope: scopes[kind], target_id: 'item', impact_version: 'a'.repeat(64),
          affected: { messages: 3, candidates: 1, assets: 2, life_events: 1, followups: 1, plans: 0 },
          retained: { assets: 4, life_events: 3 }, history_visible: kind !== 'conversations' };
      }
      return { deletion_job: job, deletion_receipt: receipt };
    }
  });
  const functions = [...source.matchAll(/^(?:async )?function (\w+)\([^\n]+\{\r?\n[\s\S]*?^\}/gm)];
  for (const [body, name] of functions) {
    if (/^(?:deleteAsset|deleteLifeEventAction|deleteCurrentConversation)$|[Dd]eletion/.test(name)) vm.runInContext(body, app);
  }
  app.submit = () => kind === 'relationship-assets' ? app.deleteAsset({ asset_id: 'item' }) :
    kind === 'life-events' ? app.deleteLifeEventAction({ event_id: 'item' }) : app.deleteCurrentConversation();
  return app;
}

for (const kind of Object.keys(scopes)) {
  test('Web previews and submits only the confirmed version for ' + kind, async () => {
    const app = web(kind);
    await app.submit();
    assert.equal(app.calls[0].route, '/' + kind + '/item/deletion-impact');
    assert.equal(app.prompts.length, 1);
    assert.match(app.prompts[0], /2 条记忆/);
    assert.match(app.prompts[0], /保留/);
    assert.equal(app.calls[1].route, '/' + kind + '/item');
    assert.equal(app.calls[1].options.method, 'DELETE');
    assert.equal(app.calls[1].options.body.impact_version, 'a'.repeat(64));
    assert.doesNotMatch(app.deletionMarkup(), /清理完成/);
    assert.match(app.deletionMarkup(), /备份/);
  });
}

for (const refusal of [{ confirm: false }, { missing: true }, { switched: true }]) {
  test('Web refuses to submit after ' + JSON.stringify(refusal), async () => {
    const app = web('relationship-assets', refusal);
    await app.submit();
    assert.ok(app.calls.every(call => call.options.method !== 'DELETE'));
  });
}

test('Web reads the latest receipt on a fresh session, rejects contradictory success and refreshes failures', async () => {
  const app = web('relationship-assets');
  await app.refreshDeletionJob(true);
  assert.equal(app.calls[0].route, '/deletion-jobs/latest-memory');
  app.job.state = app.receipt.state = 'COMPLETED';
  assert.match(app.deletionMarkup(), /核实/);
  assert.doesNotMatch(app.deletionMarkup(), /清理完成/);
  app.receipt.targets[0].state = app.job.state = app.receipt.state = 'FAILED';
  app.receipt.failed_targets = 1;
  await app.refreshDeletionJob();
  assert.equal(app.calls[1].route, '/deletion-jobs/job');
  assert.match(app.deletionMarkup(), /失败/);
  assert.doesNotMatch(app.deletionMarkup(), /正在重试/);
});
