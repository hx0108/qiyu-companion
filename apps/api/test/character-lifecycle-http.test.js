'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');

async function start(t, options = {}) {
  const server = createApp(options);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

async function request(base, path, { method = 'GET', token = 'dev-alice-token', key, body } = {}) {
  const headers = { authorization: `Bearer ${token}` };
  if (key) headers['idempotency-key'] = key;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}

async function passAge(base, prefix, token = 'dev-alice-token') {
  const notices = await request(base, '/api/v1/required-notices', { token });
  const notice = notices.body.notices[0];
  await request(base, `/api/v1/required-notices/${notice.notice_id}/displayed`, { method: 'POST', token, key: `${prefix}-n`, body: { notice_version: notice.notice_version } });
  await request(base, '/api/v1/age/declarations', { method: 'POST', token, key: `${prefix}-a`, body: { date_of_birth: '1990-01-01', confirmed_18_plus: true } });
}

test('archive and restore preserve history, reject writes and replay idempotently', async t => {
 const previous = process.env.QIYU_CHARACTER_LIFECYCLE;
 process.env.QIYU_CHARACTER_LIFECYCLE = 'enabled';
 t.after(() => { if (previous === undefined) delete process.env.QIYU_CHARACTER_LIFECYCLE; else process.env.QIYU_CHARACTER_LIFECYCLE = previous; });
 const store = new (require('../src/domain/store').DevelopmentStore)();
 const base = await start(t, {store}); await passAge(base, 'lifecycle');
 const made = await request(base, '/api/v1/characters', {method:'POST',key:'create',body:{name:'A'}});
 const id = made.body.character.character_id;
 const conversation = await request(base,'/api/v1/conversations',{method:'POST',key:'chat',body:{character_id:id}});
 const call = require('../src/domain/call-session').createCall(store,{accountId:'acct_dev_alice',characterId:id,conversationId:conversation.body.conversation.conversation_id});
 const url = `/api/v1/characters/${id}/archive`;
 const stale = await request(base,url,{method:'POST',key:'stale-archive',body:{expected_version:999}});
 assert.equal(stale.status,409); assert.equal(call.state,'ACTIVE');
 const first = await request(base,url,{method:'POST',key:'archive',body:{expected_version:1}});
 assert.equal(call.state,'ENDED');
 assert.equal(first.status,200); assert.equal(first.body.character.status,'ARCHIVED');
 const replay = await request(base,url,{method:'POST',key:'archive',body:{expected_version:1}});
 assert.equal(replay.status,200); assert.equal(replay.body.character.version,2);
 assert.equal((await request(base,`/api/v1/characters/${id}`)).status,200);
 assert.equal((await request(base,'/api/v1/conversations',{method:'POST',key:'blocked',body:{character_id:id}})).status,409);
 const restored = await request(base,`/api/v1/characters/${id}/restore`,{method:'POST',key:'restore',body:{expected_version:2}});
 assert.equal(restored.status,200); assert.equal(restored.body.character.status,'ACTIVE');
});


test('allowlisted account creates three independent characters and reuses archived slot', async t => {
 const names=['QIYU_CHARACTER_LIFECYCLE','QIYU_THREE_CHARACTERS','QIYU_THREE_CHARACTER_ACCOUNTS'];
 const before=names.map(n=>process.env[n]);
 t.after(()=>names.forEach((n,i)=>{if(before[i]===undefined)delete process.env[n];else process.env[n]=before[i];}));
 process.env.QIYU_CHARACTER_LIFECYCLE='enabled'; process.env.QIYU_THREE_CHARACTERS='enabled'; process.env.QIYU_THREE_CHARACTER_ACCOUNTS='acct_dev_alice';
 const base=await start(t);await passAge(base,'three');const characters=[];
 assert.deepEqual((await request(base,'/api/v1/characters')).body.character_management,{active_capacity:3,active_count:0,available_slots:3,lifecycle_enabled:true});
 assert.equal((await request(base,'/api/v1/characters',{token:'dev-bob-token'})).body.character_management.active_capacity,1);
 for(let i=1;i<=3;i++){
  const result=await request(base,'/api/v1/characters',{method:'POST',key:`c${i}`,body:{name:`角色${i}`}});
  assert.equal(result.status,201);assert.equal(result.body.character.active_slot,i);characters.push(result.body.character);
 }
 assert.equal((await request(base,'/api/v1/characters')).body.character_management.available_slots,0);
 const fourth=await request(base,'/api/v1/characters',{method:'POST',key:'fourth',body:{name:'满额'}});
 assert.equal(fourth.status,409);assert.equal(fourth.body.error.code,'CHARACTER_CAPACITY_REACHED');
 const archived=await request(base,`/api/v1/characters/${characters[1].character_id}/archive`,{method:'POST',key:'archive-second',body:{expected_version:1}});
 assert.equal(archived.status,200);
 assert.equal((await request(base,'/api/v1/characters')).body.character_management.available_slots,1);
 const restored=await request(base,`/api/v1/characters/${characters[1].character_id}/restore`,{method:'POST',key:'restore-second',body:{expected_version:2}});
 assert.equal(restored.status,200);assert.equal(restored.body.character.active_slot,2);
 process.env.QIYU_THREE_CHARACTERS='disabled';
 const closed=(await request(base,'/api/v1/characters')).body;
 assert.equal(closed.characters.length,3);
 assert.deepEqual(closed.character_management,{active_capacity:1,active_count:3,available_slots:0,lifecycle_enabled:true});
});
