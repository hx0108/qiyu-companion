'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { DevelopmentStore } = require('../src/domain/store');

test('HTTP memory lists isolate explicit characters while retaining archived read access', async t => {
  const store = new DevelopmentStore();
  const now = new Date().toISOString();
  for (const [id, account, status] of [
    ['a', 'acct_dev_alice', 'ACTIVE'], ['b', 'acct_dev_alice', 'ARCHIVED'],
    ['foreign', 'acct_dev_bob', 'ACTIVE'], ['deleted', 'acct_dev_alice', 'DELETED'],
  ]) {
    store.characters.set(id, { character_id: id, account_id: account, status, version: 1 });
    if (status === 'DELETED') continue;
    store.assets.set(`asset-${id}`, { asset_id: `asset-${id}`, account_id: account, character_id: id,
      state: 'ACTIVE', type: 'preference', display_text: `synthetic-${id}`, created_at: now, version: 1 });
    store.candidates.set(`candidate-${id}`, { candidate_id: `candidate-${id}`, account_id: account, character_id: id,
      state: 'CANDIDATE', type: 'preference', display_text: `candidate-${id}`, expires_at: new Date(Date.now() + 60000).toISOString() });
  }
  const server = createApp({ store });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const get = async route => {
    const response = await fetch(base + route, { headers: { authorization: 'Bearer dev-alice-token' } });
    return { status: response.status, body: await response.json() };
  };
  for (const [route, key] of [['memory-candidates', 'candidates'], ['relationship-assets', 'assets'], ['timeline', 'entries']]) {
    const all = await get(`/${route}`);
    assert.equal(all.status, 200, JSON.stringify(all.body));
    assert.deepEqual(all.body[key].map(row => row.character_id).sort(), ['a', 'b']);
    for (const id of ['a', 'b']) {
      const result = await get(`/${route}?character_id=${id}`);
      assert.equal(result.status, 200);
      assert.deepEqual(result.body[key].map(row => row.character_id), [id]);
    }
    for (const id of ['foreign', 'deleted', 'missing', '']) {
      const result = await get(`/${route}?character_id=${id}`);
      assert.equal(result.status, 404, `${route}:${id}`);
      assert.equal(result.body.error.code, 'RESOURCE_NOT_FOUND');
    }
  }
});
