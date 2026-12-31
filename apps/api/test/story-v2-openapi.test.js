'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { randomUUID } = require('node:crypto');
const { createApp, TOKENS } = require('../src/app');
const { DevelopmentStore } = require('../src/domain/store');
const { storyRoute } = require('../src/production/email-story-policy');

const source = readFileSync(resolve(__dirname, '../../../contracts/openapi.yaml'), 'utf8').replace(/\r\n/g, '\n');
const root = '/api/v1/story-runs';
const run = '/{runId}';
const command = run + '/commands/{commandId}';
const reads = {
  '': 'StoryRunList', '/catalog': 'StoryCatalog', '/grants': 'StoryGrant',
  [run]: 'StoryRun', [run + '/messages']: 'StoryMessages', [run + '/ending']: 'StoryEndingResult',
  [run + '/export']: 'StoryRun', [command]: 'StoryCommand',
  [run + '/deletion-impact']: 'StoryImpact', '/deletion-jobs/{jobId}': 'StoryDeletionJob'
};
const writes = {
  '': ['StoryStart', { 201: 'StoryRun' }],
  '/grants': ['StoryGrantInput', { 200: 'StoryGrant' }],
  [run + '/turns']: ['StoryTurn', { 200: 'StoryRun', 202: 'StoryCommand' }],
  [run + '/actions']: ['StoryAction', { 200: 'StoryRun', 201: 'StoryRun', 202: 'StoryCommand' }],
  [run + '/lookup']: ['StoryReceiptInput', { 200: 'StoryReceipt' }],
  [run + '/stop']: ['StoryReceiptInput', { 200: 'StoryReceipt' }],
  [command + '/cancel']: ['StoryCancel', { 200: 'StoryCommand' }],
  [run + '/forks']: ['StoryFork', { 201: 'StoryRun' }],
  [run + '/journal']: ['StoryJournalInput', { 200: 'StoryRun' }],
  [run + '/journal/remove']: ['StoryJournalRemove', { 200: 'StoryRun' }],
  [run + '/deletion']: ['StoryDeletion', { 202: 'StoryDeletionJob' }]
};

// Use the same zero-dependency block layout as the other OpenAPI checks.
function block(text, name, indent) {
  const pad = ' '.repeat(indent);
  const pieces = text.split('\n' + pad + name + ':\n');
  assert.equal(pieces.length, 2, 'expected one ' + name + ' block');
  return pieces[1].split(new RegExp('\\n {0,' + indent + '}\\S'))[0];
}
const schema = name => block(source, name, 4);
const operation = (path, method) => block('\n' + block(source, root + path, 2), method, 4);
function checkOperation(path, method, input, statuses) {
  const op = operation(path, method);
  assert.match(op, /security: \[\{ storyEmailBearer: \[\] \}\]/);
  for (const name of path.matchAll(/\{(\w+)\}/g)) {
    const id = name[1];
    assert.ok(op.includes('parameters/Story' + id[0].toUpperCase() + id.slice(1)), id);
  }
  if (input) {
    assert.match(op, /requestBody:\n\s+required: true/);
    assert.ok(op.includes('schemas/' + input), path);
    assert.equal(op.includes('parameters/StoryIdempotencyKey'), !path.endsWith('/lookup'), path);
  } else {
    assert.doesNotMatch(op, /requestBody:|StoryIdempotencyKey/);
  }
  for (const [code, shape] of Object.entries(statuses)) {
    const response = block('\n' + op, "'" + code + "'", 8);
    assert.ok(response.includes('schemas/' + shape), method + ' ' + path + ' ' + code);
  }
  for (const code of ['400', '401', '404', 'default']) {
    assert.ok(op.includes((code === 'default' ? code : "'" + code + "'") +
      ": { $ref: '#/components/responses/StoryError' }"), path + ' ' + code);
  }
}

test('CN-D1 documents every email allowlisted story verb while legacy activities stay separate', () => {
  const all = [...new Set([...Object.keys(reads), ...Object.keys(writes)])].sort();
  const documented = [...source.matchAll(/^  \/api\/v1\/story-runs([^:]*):$/gm)].map(m => m[1]);
  assert.deepEqual(documented.sort(), all);
  for (const path of all) {
    const concrete = root + path.replace(/\{\w+\}/g, () => randomUUID());
    const stanza = block(source, root + path, 2);
    const methods = [...stanza.matchAll(/^    (get|post|patch|delete|put|head|options|trace):$/gm)].map(m => m[1]);
    const expected = [path in reads && 'get', path in writes && 'post'].filter(Boolean);
    assert.deepEqual(methods.sort(), expected, path);
    for (const method of ['GET', 'POST', 'PATCH', 'DELETE', 'PUT']) {
      assert.equal(storyRoute({ method, pathname: concrete }), expected.includes(method.toLowerCase()), path);
    }
    assert.equal(storyRoute({ method: 'POST', pathname: concrete + '/unexpected' }), false);
  }
  const legacy = '/api/v1/activities/{activityId}/actions';
  assert.equal(storyRoute({ method: 'POST', pathname: legacy.replace('{activityId}', randomUUID()) }), false);
  assert.doesNotMatch(block(source, legacy, 2), /story-runs|StoryTurn|StoryAction/);
});

test('catalog, consent, messages, commands and deletion distinguish read models, cursors and idempotent writes', () => {
  for (const [path, shape] of Object.entries(reads)) checkOperation(path, 'get', null, { 200: shape });
  for (const [path, [input, statuses]] of Object.entries(writes)) checkOperation(path, 'post', input, statuses);
  for (const path of ['', '/catalog']) assert.match(operation(path, 'get'), /parameters\/StoryCharacter/);
  assert.doesNotMatch(operation('', 'get'), /name: cursor/);
  const page = operation(run + '/messages', 'get');
  for (const name of ['after_seq', 'limit', 'version']) assert.ok(page.includes('name: ' + name));
  assert.match(page, /maximum: 50, default: 30/);
  assert.match(schema('StoryIdempotencyKey'), /maxLength: 128/);
  assert.match(block(source, '/api/v1/trial-access', 2), /story_v2:/);
});

test('the web action vocabulary, actual confirmation flow and provider accounting have typed contracts', () => {
  const ui = readFileSync(resolve(__dirname, '../../web/story-ui.js'), 'utf8');
  const action = schema('StoryAction'), turn = schema('StoryTurn');
  assert.match(ui, /const base = '\/story-runs'/);
  for (const hit of ui.matchAll(/\baction\('([A-Z_]+)'/g)) assert.ok(action.includes(hit[1]), hit[1]);
  for (const name of ['CONFIRM', 'DECLINE', 'PREVIEW_ALIAS', 'PREVIEW_NAMED_SOURCE', 'REVOKE_ALIAS']) {
    assert.match(action, new RegExp('\\b' + name + '\\b'));
  }
  assert.doesNotMatch(action, /\bCONFIRM_ALIAS\b/);
  for (const kind of ['SAY', 'ACT', 'ADVANCE', 'CHOOSE', 'WRITE_LETTER', 'WRITE_CAPTION', 'SHARE_NOTE', 'EDIT_LAST', 'REGENERATE']) {
    assert.match(turn, new RegExp('\\b' + kind + '\\b'));
  }
  for (const input of [action, turn]) {
    assert.match(input, /unevaluatedProperties: false/);
    assert.match(input, /client_action_id/);
    assert.match(input, /expected_version/);
  }
  for (const name of ['dispatch_plan', 'generated', 'charged_rounds', 'billing', 'result_ref', 'error_code']) {
    assert.ok(schema('StoryCommand').includes(name + ':'), name);
  }
  assert.match(schema('StoryCommand'), /NONE, RECEIPT, UNKNOWN/);
});

async function fixture(t, enabled, channel) {
  const store = new DevelopmentStore();
  for (const account of store.accounts.values()) {
    account.age_status = 'AGE_PASS';
    account.required_notice.state = 'DISPLAYED';
    account.required_notice.displayed_at = new Date().toISOString();
  }
  const app = createApp({ store, storyV2: enabled ? { channel } : null });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await app.storyRuntime?.shutdown();
    app.closeAllConnections();
    await new Promise(resolve => app.close(resolve));
  });
  const token = TOKENS.keys().next().value;
  async function request(path, status, body, key, signed = true) {
    const headers = { 'content-type': 'application/json' };
    if (signed) headers.authorization = 'Bearer ' + token;
    if (key !== undefined) headers['idempotency-key'] = key;
    const url = 'http://127.0.0.1:' + app.address().port + path;
    const response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST', headers,
      body: typeof body === 'string' ? body : JSON.stringify(body)
    });
    const out = await response.json();
    assert.equal(response.status, status, path + ' ' + (out.error?.code || ''));
    assert.equal(response.headers.get('cache-control'), 'no-store');
    if (status >= 400) {
      assert.equal(out.error.request_id, response.headers.get('x-request-id'));
      assert.equal(typeof out.error.retryable, 'boolean');
      return out.error.code;
    }
    return out;
  }
  request.drain = () => app.storyRuntime.drain();
  return request;
}

test('discovery is public, but a disabled branch or absent auth never grants access', async t => {
  const disabled = await fixture(t, false);
  assert.equal(Object.hasOwn(await disabled('/api/v1/trial-access', 200), 'story_v2'), false);
  assert.equal(await disabled(root + '/grants', 404), 'ROUTE_NOT_FOUND');
  const api = await fixture(t, true);
  assert.equal((await api('/api/v1/trial-access', 200, undefined, undefined, false)).story_v2, true);
  assert.equal(await api(root + '/grants', 401, undefined, undefined, false), 'AUTH_REQUIRED');
  assert.equal(await api(root + '/grants', 400, '{"decision":1,"decision":2}', randomUUID()), 'INVALID_JSON');
  assert.equal(await api(root + '/grants', 413, { text: 'x'.repeat(16384) }, randomUUID()), 'PAYLOAD_TOO_LARGE');
});

test('only messages accept a cursor, and the next page must bind to the current version', async t => {
  const api = await fixture(t, true);
  const character = (await api('/api/v1/characters', 201, { name: '合成同伴' }, randomUUID())).character.character_id;
  const query = '?character_id=' + character;
  const catalog = await api(root + '/catalog' + query, 200);
  assert.equal(await api(root + query + '&cursor=old', 400), 'VALIDATION_ERROR');
  assert.equal(await api(root + query + '&character_id=' + character, 400), 'VALIDATION_ERROR');
  const grant = await api(root + '/grants', 200, {
    notice_version: catalog.notice_version, expected_revision: catalog.revision, decision: 'ACCEPT'
  }, randomUUID());
  const run = await api(root, 201, {
    character_id: character, content_id: 'ticket', content_version: 1,
    player_role: '读者', play_mode: 'FREE', grant_revision: grant.revision
  }, randomUUID());
  const path = root + '/' + run.run_id;
  assert.equal((await api(root + query, 200)).runs[0].run_id, run.run_id);
  assert.equal(await api(path + '/export?cursor=old', 400), 'VALIDATION_ERROR');
  const first = await api(path + '/messages?limit=1', 200);
  assert.equal(first.next, first.messages[0].seq);
  assert.equal(await api(path + '/messages?limit=51', 400), 'VALIDATION_ERROR');
  const after = path + '/messages?after_seq=' + first.next;
  assert.equal(await api(after, 409), 'VERSION_CONFLICT');
  const second = await api(after + '&version=' + first.version, 200);
  assert.ok(second.messages[0].seq > first.next);
  const target = { client_action_id: randomUUID() };
  assert.equal((await api(path + '/lookup', 200, target)).status, 'NOT_FOUND');
  assert.equal(await api(path + '/stop', 400, target), 'IDEMPOTENCY_KEY_INVALID');
  assert.equal((await api(path + '/stop', 200, target, randomUUID())).status, 'CANCELLED');
  assert.equal((await api(path + '/lookup', 200, target)).status, 'CANCELLED');
  const turn = { ...target, kind: 'CHOOSE', expected_version: run.version, generation_ceiling: 0, option_ref: 'look' };
  assert.equal(await api(path + '/turns', 400, turn, randomUUID()), 'IDEMPOTENCY_KEY_INVALID');
  assert.equal(await api(path + '/turns', 409, turn, target.client_action_id), 'ACTION_STOPPED');
});


test('active, completed and deleted runs distinguish command, snapshot, journal and job responses', async t => {
  const reviews = [];
  const api = await fixture(t, true, {
    market: 'cn', live: true,
    review: async (_, stage) => { reviews.push(stage); },
    generate: async () => assert.fail('static choices and alias previews require no generation')
  });
  const actor = (await api('/api/v1/characters', 201, { name: '合成搭档' }, randomUUID())).character;
  const info = await api(root + '/grants', 200);
  const grant = await api(root + '/grants', 200, {
    notice_version: info.notice_version, expected_revision: info.revision, decision: 'ACCEPT'
  }, randomUUID());
  let run = await api(root, 201, {
    character_id: actor.character_id, content_id: 'island', content_version: 1,
    player_role: '临时值守员', play_mode: 'GUIDED', grant_revision: grant.revision
  }, randomUUID());
  const path = () => root + '/' + run.run_id;
  const post = (suffix, code, body, key = randomUUID()) =>
    api(path() + suffix, code, { expected_version: run.version, client_action_id: key, ...body }, key);
  const old = run.run_id;
  run = await post('/actions', 201, { action: 'RESTART', confirm: true, grant_revision: grant.revision });
  assert.notEqual(run.run_id, old);
  assert.equal((await api(root + '/' + old, 200)).state, 'CANCELLED');
  assert.equal(await api(path() + '/ending', 409), 'STORY_NOT_COMPLETED');

  const preview = await post('/actions', 202, {
    action: 'PREVIEW_ALIAS', target_id: 'log', text: '雨册', expected_alias_revision: run.alias_revision
  });
  assert.equal(preview.status, 'PENDING');
  await api.drain();
  const receipt = await api(path() + '/commands/' + preview.command_id, 200);
  assert.equal(receipt.status, 'SUCCEEDED');
  assert.equal(receipt.dispatch_plan, 'REVIEW_ONLY');
  assert.equal(receipt.billing, 'UNKNOWN');
  assert.equal(receipt.charged_rounds, 0);
  assert.deepEqual(reviews, ['in']);
  run = await api(path(), 200);
  run = await post('/actions', 200, { action: 'DECLINE', proposal_id: run.proposal.proposal_id });

  const source_ids = [run.lines[0].message_id];
  run = await api(path() + '/journal', 200, {
    expected_version: run.version, text: '第一眼', source_ids
  }, randomUUID());
  const { entry_id, revision } = run.journals[0];
  run = await api(path() + '/journal', 200, {
    expected_version: run.version, entry_id, revision, source_ids, text: '第二眼'
  }, randomUUID());
  run = await api(path() + '/journal/remove', 200, {
    expected_version: run.version, entry_id, revision: run.journals[0].revision
  }, randomUUID());
  assert.equal(run.journal_count, 0);

  for (const option_ref of ['count', 'sea', 'both', 'verify']) {
    run = await post('/turns', 200, { kind: 'CHOOSE', option_ref, generation_ceiling: 0 });
    if (run.proposal) run = await post('/actions', 200, { action: 'CONFIRM', proposal_id: run.proposal.proposal_id });
  }
  const result = await api(path() + '/ending', 200);
  assert.deepEqual(result, { ending: run.ending, count: 1 });
  const branch = await post('/forks', 201, { checkpoint_ref: run.checkpoint_ref, grant_revision: grant.revision });
  assert.equal(branch.expires_at, run.expires_at);
  const impact = await api(path() + '/deletion-impact', 200);
  assert.equal(impact.branches, 1);
  const request = { impact_version: impact.impact_version, confirm: true }, key = randomUUID();
  const job = await api(path() + '/deletion', 202, request, key);
  assert.deepEqual(await api(path() + '/deletion', 202, request, key), job);
  assert.equal(await api(path() + '/deletion', 409, { ...request, impact_version: '0'.repeat(64) }, key),
    'IDEMPOTENCY_CONFLICT');
  assert.deepEqual(await api(root + '/deletion-jobs/' + job.job_id, 200), job);
  assert.equal(await api(root + '/' + branch.run_id, 404), 'RESOURCE_NOT_FOUND');
});
