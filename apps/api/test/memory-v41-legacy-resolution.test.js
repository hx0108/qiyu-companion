'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable, PassThrough } = require('node:stream');
const { createApp, TOKENS } = require('../src/app');
const { parseDevFlags } = require('../src/development/dev-flags');
const { session } = require('./support/memory-v41-session');

const actions = ['confirm', 'confirm-edited'];
const path = (c, action) => 'memory-candidates/' + c.candidate_id + '/' + action;
const body = (c, action) => ({ expected_version: c.version,
  ...(action === 'confirm-edited' ? { display_text: '我希望你回答简洁一点' } : {}) });

async function legacy(t) {
  const s = await session(t);
  await s.preference({ enabled: true }); // Old opt-in, no expanded grant yet.
  await s.send('我希望你回答直接一点');
  await s.send('我希望你回答简洁一点');
  const [old] = (await s.api('memory-candidates')).candidates;
  assert.equal(old.conflicts_with.length, 1);
  await s.enroll();
  const visible = async capable => (await s.readAs('memory-candidates', capable)).candidates.some(c => c.candidate_id === old.candidate_id);
  assert.ok(await visible(false));
  return { ...s, old, visible };
}

async function refused(s, action, extra = {}) {
  const result = await s.request(path(s.old, action), { ...body(s.old, action), ...extra }, 'POST', undefined, false);
  assert.equal(result.status, 409);
  assert.equal(result.data.error.code, 'MEMORY_REVISION_CHANGED');
  assert.equal(s.store.candidates.get(s.old.candidate_id).state, 'CANDIDATE');
}

for (const action of actions) {
  test('C1 ' + action + ' rejects an old candidate after a newer explicit V4.1 instruction', async t => {
    const s = await legacy(t);
    await s.send('以后回答详细一点');
    const newer = [...s.store.assets.values()].find(a => a.automatic_policy_version === 'v4.1');
    assert.equal(newer.value.fact_value, 'detailed');
    await refused(s, action);
    await refused(s, action, { accept_revision: true, replace_asset_id: newer.asset_id, expected_asset_version: newer.version });
    assert.equal(await s.visible(true), false);
    assert.equal(await s.visible(false), false);
    assert.equal(newer.state, 'ACTIVE');
    assert.equal([...s.store.assets.values()].filter(a => a.state === 'ACTIVE').length, 1);
  });

  test('C1 ' + action + ' keeps valid legacy decisions, versions and idempotent receipts distinct', async t => {
    const s = await legacy(t);
    await s.send('我喜欢喝茶');
    const p = path(s.old, action);
    const data = body(s.old, action);
    const stale = await s.request(p, { ...data, expected_version: s.old.version + 1 });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.error.code, 'VERSION_CONFLICT');
    const [a, b] = await Promise.all([s.request(p, data, 'POST', 'left'), s.request(p, data, 'POST', 'right')]);
    assert.deepEqual([a.status, b.status].sort(), [201, 409]);
    const ok = a.status === 201 ? a : b;
    const key = ok === a ? 'left' : 'right';
    const replay = await s.request(p, data, 'POST', key);
    assert.equal(replay.status, 201);
    assert.equal(replay.data.asset.asset_id, ok.data.asset.asset_id);
    assert.equal((await s.request(p, { ...data, expected_version: 9 }, 'POST', key)).data.error.code, 'IDEMPOTENCY_CONFLICT');
    assert.equal([...s.store.assets.values()].filter(a => a.source_candidate_id === s.old.candidate_id).length, 1);
    assert.ok([...s.store.assets.values()].some(a => a.state === 'ACTIVE' && a.automatic_policy_version === 'v4.1'));
  });
}

test('C1 two submissions with the same idempotency key share one receipt', async t => {
  const s = await legacy(t);
  const submit = () => s.request(path(s.old, 'confirm'), body(s.old, 'confirm'), 'POST', 'duplicate');
  const [first, second, conflict] = await Promise.all([submit(), submit(),
    s.request(path(s.old, 'confirm'), { expected_version: 9 }, 'POST', 'duplicate')]);
  assert.deepEqual([first.status, second.status], [201, 201]);
  assert.equal(conflict.status, 409);
  assert.equal(conflict.data.error.code, 'IDEMPOTENCY_CONFLICT');
  assert.equal(first.data.asset.asset_id, second.data.asset.asset_id);
  assert.equal([...s.store.assets.values()].filter(a => a.source_candidate_id === s.old.candidate_id).length, 1);
});

test('C1 a later same-key manual revision invalidates the pending older decision', async t => {
  const s = await legacy(t);
  const target = s.old.conflicts_with[0];
  const updated = await s.api('relationship-assets/' + target.asset_id,
    { expected_version: target.version, display_text: '我希望你回答详细一点' }, 'PATCH');
  assert.equal(updated.revision.origin, 'USER_CONFIRMED');
  assert.equal(await s.visible(false), false);
  for (const action of actions) await refused(s, action);
});

test('C1 pausing and rolling back V4.1 cannot bypass a prior control on the legacy endpoint', async t => {
  const s = await legacy(t);
  const current = await s.preference();
  await s.preference({ enabled: true, expected_version: current.version, read_paused: true });
  assert.equal(await s.visible(false), false);
  await refused(s, 'confirm');
  process.env.QIYU_MEMORY_V41_MODE = 'off';
  assert.equal(await s.visible(true), false);
  await refused(s, 'confirm-edited');
});

test('C1 edited preview and commit cannot switch to a V4.1 fact by changing the dimension', async t => {
  const s = await legacy(t);
  await s.send('我喜欢喝咖啡');
  const edit = { display_text: '我不喜欢喝咖啡', normalized_value: { fact_key: 'untrusted' } };
  await refused(s, 'confirm-edited', { ...edit, preview_only: true });
  await refused(s, 'confirm-edited', edit);
  assert.ok(await s.visible(false));
});

test('C1 deleting the newer fact does not revive a stale request from an older client', async t => {
  const s = await legacy(t);
  await s.send('以后回答详细一点');
  const current = [...s.store.assets.values()].find(a => a.automatic_policy_version === 'v4.1');
  await s.api('relationship-assets/' + current.asset_id, undefined, 'DELETE');
  assert.equal(current.state, 'DELETED');
  assert.equal(await s.visible(false), false);
  await refused(s, 'confirm');
  await refused(s, 'confirm-edited');
});

test('C1 an outdated V3 binding cannot be laundered through an unrelated edit', async t => {
  const s = await legacy(t);
  const item = s.store.candidates.get(s.old.candidate_id);
  const source = s.store.messages.get(item.source_message_id);
  const target = s.store.assets.get(item.conflicts_with[0].asset_id);
  item.v3_revision = { asset_id: target.asset_id, asset_version: String(target.version),
    message_version: String(source.source_version ?? source.version ?? 1) };
  target.version++;
  await refused(s, 'confirm-edited', { display_text: '我喜欢喝茶' });
  assert.equal(target.state, 'ACTIVE');
});

test('C1 revoked source and stale extraction proof are checked before editing or mutation', async t => {
  const s = await legacy(t);
  const item = s.store.candidates.get(s.old.candidate_id);
  const source = s.store.messages.get(item.source_message_id);
  source.revoked_at = new Date().toISOString();
  assert.equal(await s.visible(true), false);
  await refused(s, 'confirm');
  delete source.revoked_at;
  Object.assign(item.normalized_value, { extraction_policy: 'v2', source_id: source.message_id, source_version: 'obsolete' });
  assert.equal(await s.visible(false), false);
  for (const action of actions) await refused(s, action);
});

test('C1 a different role with the same fact key cannot cancel a valid legacy decision', async t => {
  const s = await legacy(t);
  const other = (await s.api('characters', { name: '星河' })).character;
  await s.send('以后回答详细一点', await s.open(other.character_id));
  assert.equal(await s.visible(false), true);
  assert.equal((await s.request(path(s.old, 'confirm'), body(s.old, 'confirm'))).status, 201);
  assert.ok([...s.store.assets.values()].some(a => a.character_id === other.character_id && a.state === 'ACTIVE'));
});

// The standard fixture intentionally leaves development routes off. Reuse the
// same store across flag changes and dispatch through the actual HTTP handler.
function withFlags(t, store, flags) {
  const app = createApp({ store, devFlags: parseDevFlags({ QIYU_DEV_FLAGS: flags }),
    mediaStore: {}, imageStore: {}, emailAuthKey: null, summaryEnabled: false });
  t.after(() => app.emit('close'));
  return (route, data, key) => new Promise((resolve, reject) => {
    const req = Object.assign(Readable.from(data ? [Buffer.from(JSON.stringify(data))] : []), {
      method: data ? 'POST' : 'GET', url: '/api/v1/' + route,
      headers: { authorization: 'Bearer ' + TOKENS.keys().next().value, 'content-type': 'application/json', 'idempotency-key': key }
    });
    const res = new PassThrough();
    let payload = '';
    res.writeHead = status => { res.statusCode = status; };
    res.on('data', chunk => { payload += chunk; });
    res.on('end', () => {
      try { resolve({ status: res.statusCode, data: JSON.parse(payload) }); } catch (err) { reject(err); }
    });
    app.emit('request', req, res);
  });
}

for (const enabled of [false, true]) for (const action of actions) {
  test('C2 ' + action + ' keeps a single confirmed asset and projects only when LIFE_EVENTS=' + enabled, async t => {
    const s = await session(t);
    const { user_message } = await s.send('周五有一场面试');
    const event = { title: '周五面试', domain: 'REAL_LIFE', event_kind: 'INTERVIEW', timezone: 'Asia/Shanghai',
      scheduled_at: '2030-10-04T09:00:00Z' };
    const candidate = { candidate_id: 'legacy-event', account_id: s.accountId, character_id: s.role.character_id,
      source_message_id: user_message.message_id, version: 2, state: 'CANDIDATE', type: 'life_event',
      display_text: event.title, normalized_value: { life_event: event }, expires_at: new Date(Date.now() + 86400000).toISOString() };
    s.store.candidates.set(candidate.candidate_id, candidate);
    const on = withFlags(t, s.store, 'LIFE_EVENTS,ARTIFACT_CARDS');
    const off = withFlags(t, s.store, 'ARTIFACT_CARDS');
    const send = enabled ? on : off;
    const route = path(candidate, action);
    const edited = action === 'confirm-edited';
    const data = { expected_version: 2, ...(edited ? { life_event: { ...event, title: '复试' } } : {}) };
    assert.equal((await send(route, { ...data, expected_version: 1 }, 'version')).data.error.code, 'VERSION_CONFLICT');
    if (edited) {
      const missing = await send(route, { ...data, life_event: { title: '改标题' } }, 'partial');
      assert.equal(missing.status, 400);
      assert.deepEqual(missing.data.error.details.missing_fields, ['domain', 'event_kind']);
      assert.equal(s.store.assets.size, 0);
    }
    const [a, b, duplicateA, duplicateB] = await Promise.all(['a', 'b', 'a', 'b'].map(key => send(route, data, key)));
    assert.deepEqual([a.status, b.status].sort(), [201, 409]);
    assert.equal(a.status, duplicateA.status);
    assert.equal(b.status, duplicateB.status);
    const ok = a.status === 201 ? a : b;
    const key = a.status === 201 ? 'a' : 'b';
    assert.equal(ok.data.asset.value.life_event.title, edited ? '复试' : event.title);
    assert.equal(ok.data.asset.source_candidate_id, candidate.candidate_id);
    assert.equal(ok.data.asset.state, 'ACTIVE');
    assert.equal(ok.data.asset.origin, 'USER_CONFIRMED');
    assert.equal(ok.data.asset.index_state, 'PENDING');
    assert.equal(Boolean(ok.data.event), enabled);
    assert.equal(Boolean(ok.data.card), enabled);
    const replay = await (enabled ? off : on)(route, data, key);
    assert.equal(replay.status, 201);
    assert.equal(replay.data.asset.asset_id, ok.data.asset.asset_id);
    assert.ok(!replay.data.event && !replay.data.card);
    assert.equal((await off('life-events')).status, 404);
    assert.equal((await on('life-events')).data.events.length, Number(enabled));
    assert.equal(s.store.assets.size, 1);
    assert.equal(s.store.lifeEvents.size, Number(enabled));
    assert.equal(s.store.artifactCards.size, Number(enabled));
  });
}
