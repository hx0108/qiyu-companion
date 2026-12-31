'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { createRequire } = require('node:module');
const vm = require('node:vm');

const root = resolve(__dirname, '../../..');
const web = readFileSync(resolve(root, 'development/.email-release/candidate/apps/web/app.js'), 'utf8');
const policyFile = resolve(root, 'deploy/email-pilot/companion-policy.js');
const overlay = { exports: {} };
// Only remap the container mount. Run both production policies unmodified.
vm.runInNewContext(readFileSync(policyFile, 'utf8'), {
  module: overlay,
  require(name) {
    assert.equal(name, 'node:module');
    return { createRequire(file) {
      assert.equal(file, '/app/apps/api/package.json');
      return createRequire(resolve(__dirname, '../package.json'));
    } };
  }
}, { filename: policyFile });
const allowed = (method, path) => overlay.exports.companionPolicy({ method, pathname: '/api/v1/' + path, staticFile: false });
const id = '11111111-1111-4111-8111-111111111111';
for (const kind of ['conversations', 'relationship-assets', 'life-events']) {
  test('email companion allows preview before deletion only for a single ' + kind + ' resource', () => {
    const path = kind + '/' + id;
    assert.equal(allowed('GET', path + '/deletion-impact'), true);
    assert.equal(allowed('DELETE', path), true);
    for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) assert.equal(allowed(method, path + '/deletion-impact'), false);
    for (const invalid of ['all', id + '/x', id + '%2f', '..', id + 'a']) {
      assert.equal(allowed('GET', kind + '/' + invalid + '/deletion-impact'), false);
    }
  });
}

test('email companion supports versioned conflict decisions without opening other administrative actions', () => {
  const path = 'relationship-assets/' + id + '/resolve-conflict';
  assert.equal(allowed('POST', path), true);
  for (const method of ['GET', 'PUT', 'DELETE', 'PATCH']) assert.equal(allowed(method, path), false);
  assert.equal(allowed('POST', 'relationship-assets/all/resolve-conflict'), false);
  assert.equal(allowed('DELETE', 'life-events/all'), false);
  assert.equal(allowed('GET', 'characters/' + id + '/deletion-impact'), false);
  assert.equal(allowed('DELETE', 'characters/' + id), false);
  assert.equal(allowed('GET', 'deletion-jobs/latest-memory'), true);
  for (const method of ['GET', 'POST']) assert.equal(allowed(method, 'privacy/automatic-memory'), true);
});

function methods(names, env) {
  const ctx = vm.createContext(env);
  for (const name of names) {
    const match = web.match(new RegExp('^(?:async )?function ' + name + '\\([^\\n]*[\\s\\S]*?^}', 'm'));
    assert.ok(match, 'email entry missing ' + name);
    vm.runInContext(match[0], ctx);
  }
  return ctx;
}

test('email chat binds a consent choice to the current conversation and re-reads the account version', async () => {
  const calls = [];
  const state = { character:{character_id:'a'}, conversation:{conversation_id:'c'} };
  const ui = methods(['noteMemoryDecision','memoryNoticeMarkup','setAutomaticMemory'], {
    state, bearerToken: () => 'synthetic', characterId: () => state.character.character_id,
    conversationId: () => state.conversation.conversation_id,
    setToast() {}, setBusy() {}, uuid: () => 'request', api: async (path, opts) => {
      calls.push([path, opts?.body]);
      return opts ? {} : {version:8, enabled:false, source:'USER'};
    }
  });
  ui.noteMemoryDecision({automatic_memory_prompt:{version:7}});
  assert.match(ui.memoryNoticeMarkup(), /accept-memory-choice/);
  state.conversation = {conversation_id:'other'};
  assert.equal(ui.memoryNoticeMarkup(), '');
  await ui.setAutomaticMemory(true, true);
  assert.equal(calls.length, 0);
  state.conversation = {conversation_id:'c'};
  await ui.setAutomaticMemory(false, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0][1].expected_version, 7);
  assert.equal(calls[0][1].enabled, false);
  assert.equal(calls[1][0], '/privacy/automatic-memory');
  assert.equal(state.automaticMemoryVersion, 8);
  assert.equal(state.memoryNotice, null);
  ui.noteMemoryDecision({memory_control:{clarification_required:true}});
  assert.match(ui.memoryNoticeMarkup(), /哪句话/);
});

test('email deletion fails closed on bad scope, switched character, cancellation and outdated impact', async () => {
  for (const mode of ['mismatch','switch','cancel','changed','approved']) {
    let role = 'a';
    const calls = [];
    const preview = {
      scope: 'LIFE_EVENT', target_id: mode === 'mismatch' ? 'other' : id, history_visible:true, impact_version:'a'.repeat(64),
      affected:{messages:0,candidates:0,assets:0,life_events:1,followups:0,plans:0}, retained:{assets:1,life_events:0}
    };
    const state = {};
    const ui = methods(['confirmMemoryDeletion','memoryDeletionStatus'], {
      state, characterId: () => role, bearerToken: () => 'synthetic', uuid: () => 'request', setToast() {},
      window: {confirm: () => mode !== 'cancel'}, api: async (path, opts) => {
        calls.push([path, opts]);
        if (!opts) { if (mode === 'switch') role = 'b'; return preview; }
        if (mode === 'changed') throw {status:409,payload:{error:{code:'DELETION_IMPACT_CHANGED'}}};
        return {deletion_job:{scope:'LIFE_EVENT',deletion_job_id:'job'}, deletion_receipt:{online_disabled_at:new Date().toISOString()}};
      }
    });
    const promise = ui.confirmMemoryDeletion('life-events', id);
    if (mode === 'mismatch') await assert.rejects(promise, /无法核实/);
    else if (mode === 'changed') await assert.rejects(promise, /范围已变化/);
    else assert.equal(await promise, mode === 'approved');
    assert.equal(calls[0][0], '/life-events/' + id + '/deletion-impact');
    assert.equal(calls.length, ['approved','changed'].includes(mode) ? 2 : 1);
    if (calls[1]) {
      assert.equal(calls[1][1].method, 'DELETE');
      assert.equal(calls[1][1].body.impact_version, preview.impact_version);
    }
    assert.equal(Boolean(state.deletionJob), mode === 'approved');
  }
});

test('only the email companion profile enables bootstrap and it requires the session reader and policy', () => {
  const { createApp } = require('../src/app');
  for (const options of [{ publicRequestPolicy: overlay.exports.companionPolicy }, { emailSessionReader: {resolveSession() {}} }]) {
    assert.throws(() => createApp({publicProfile:'email-companion', ...options}), /requires an email session reader/);
  }
});

test('email bootstrap respects account, role and provider consent before chat', async t => {
  const { createApp } = require('../src/app');
  const { DevelopmentStore } = require('../src/domain/store');
  const { randomUUID } = require('node:crypto');
  const store = new DevelopmentStore();
  const features = new Map();
  store.client = { async query(sql, [account, feature, notice_version, enabled]) {
    assert.match(sql, /companion_feature_access/);
    if (sql.startsWith('INSERT')) features.set(account, [{feature, notice_version, enabled}]);
    const rows = features.get(account) || [];
    return {rows, rowCount:rows.filter(r => r.feature === feature && r.notice_version === notice_version && r.enabled).length};
  }};
  const emailSessionReader = { resolveSession: value => ['alice','bob'].includes(value)
    ? {account_id:'acct_dev_' + value, has_trial_access:false} : null };
  const server = createApp({store, emailSessionReader, publicProfile:'email-companion',
    publicRequestPolicy:overlay.exports.companionPolicy, summaryEnabled:false, mediaStore:{}, imageStore:{},
    realtimeCallEnabled:true, realtimeProvider:{}, textModerator:async () => ({})});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const request = async (route, body, user = 'alice', status = 200) => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/v1/' + route, {
      method:body ? 'POST' : 'GET', body:body ? JSON.stringify(body) : undefined,
      headers:{'content-type':'application/json', authorization:'Bearer ' + user, 'idempotency-key':randomUUID()}
    });
    const json = await response.json();
    assert.equal(response.status, status, route + ' ' + (json.error?.code || ''));
    return json;
  };
  await request('home-bootstrap', null, 'invalid', 401);
  const home = await request('home-bootstrap');
  assert.equal(home.access.public_profile, 'email-companion');
  assert.equal(home.access.realtime_call.enabled, true);
  assert.equal((await request('trial-access',null,'invalid')).realtime_call.enabled, false);
  assert.deepEqual(home.features, {text:false,voice:false});
  assert.equal(home.character, undefined);
  const n = home.notices[0];
  await request('required-notices/' + n.notice_id + '/displayed',{notice_version:n.notice_version});
  await request('age/declarations',{adult:true});
  const {character} = await request('characters',{name:'雨声'},'alice',201);
  const {conversation} = await request('conversations',{character_id:character.character_id},'alice',201);
  const snapshot = await request('home-bootstrap?character_id=' + character.character_id);
  assert.equal(snapshot.conversation.conversation_id,conversation.conversation_id);
  assert.deepEqual(snapshot.candidates,[]);
  await request('home-bootstrap?character_id=unknown',null,'alice',404);
  for (const kind of ['messages','realtime-calls']) {
    const denied = await request('conversations/' + conversation.conversation_id + '/' + kind, {}, 'alice',403);
    assert.equal(denied.error.code,'FEATURE_NOT_ENABLED');
  }
  await request('conversation-streams/unavailable',null,'alice',403);
  const pref = 'privacy/companion-features';
  await request(pref,{feature:'text',enabled:true,version:'old'},'alice',400);
  await request(pref,{feature:'text',enabled:true,version:'bailian-tencent-v1'});
  assert.deepEqual((await request('home-bootstrap')).features,{text:true,voice:false});
  const other = await request('home-bootstrap',null,'bob');
  assert.equal(other.character,undefined);
  assert.deepEqual(other.features,{text:false,voice:false});
  assert.equal((await request('privacy/automatic-memory')).version,0);
  await request('privacy/automatic-memory',{enabled:true,expected_version:5},'alice',409);
});
