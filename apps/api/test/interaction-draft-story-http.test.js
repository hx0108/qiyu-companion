'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createApp} = require('../src/app');
const {DevelopmentStore} = require('../src/domain/store');

test('development story catalog can start and complete a draft through HTTP', async t => {
  const old = process.env.QIYU_ACTIVITIES;
  process.env.QIYU_ACTIVITIES = 'enabled';
  t.after(() => { if (old === undefined) delete process.env.QIYU_ACTIVITIES; else process.env.QIYU_ACTIVITIES = old; });
  const store = new DevelopmentStore();
  const account = store.accounts.get('acct_dev_alice');
  account.age_status = 'AGE_PASS';
  account.required_notice.state = 'DISPLAYED';
  account.required_notice.displayed_at = new Date().toISOString();
  const server = createApp({store});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  let sequence = 0;
  async function request(path, body) {
    const response = await fetch(base + path, {method: body ? 'POST' : 'GET', headers: {authorization:'Bearer dev-alice-token','content-type':'application/json','idempotency-key':`draft-story-${++sequence}`}, body: body ? JSON.stringify(body) : undefined});
    return {status:response.status, body:await response.json()};
  }
  const character = (await request('/characters',{name:'合成角色'})).body.character;
  const catalog = await request('/activities/catalog');
  assert.equal(catalog.status, 200);
  assert.equal(catalog.body.development, true);
  assert.ok(catalog.body.catalog.some(item => item.type === 'STORY' && item.content_id === 'rain-bookstore'));
  const created = await request('/activities',{character_id:character.character_id,type:'STORY',content_id:'rain-bookstore'});
  assert.equal(created.status, 201, JSON.stringify(created));
  let activity = created.body.activity;
  for (const choice of ['next','quiet','next','farewell']) {
    const result = await request(`/activities/${activity.activity_id}/actions`,{client_action_id:`choice-${sequence}`,expected_version:activity.version,action:'CHOOSE',payload:{choice_id:choice}});
    assert.equal(result.status, 200, JSON.stringify(result));
    activity = result.body.activity;
  }
  assert.equal(activity.state, 'COMPLETED');
  assert.equal(activity.result.domain, 'FICTION');
});
