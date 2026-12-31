'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { DevelopmentStore } = require('../src/domain/store');

test('room HTTP persists accepted user turns, isolates private context and makes stop idempotent', async t => {
  const previous = process.env.QIYU_ROOMS; process.env.QIYU_ROOMS = 'enabled';
  t.after(() => { if (previous === undefined) delete process.env.QIYU_ROOMS; else process.env.QIYU_ROOMS = previous; });
  const store = new DevelopmentStore(), accountId = 'acct_dev_alice';
  const account = store.accounts.get(accountId); account.age_status = 'AGE_PASS'; account.required_notice.state='DISPLAYED'; account.required_notice.displayed_at = new Date().toISOString();
  for (const id of ['a', 'b']) store.characters.set(id, { character_id: id, account_id: accountId, status: 'ACTIVE', version: 1 });
  store.conversations.set('private', { account_id: accountId, character_id: 'a' });
  store.messages.set('secret', { conversation_id: 'private', actor: 'USER', text: 'private secret' });
  const server = createApp({ store }); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  let seq = 0;
  const request = async (path, body, key = `room-${++seq}`, token = 'dev-alice-token') => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'idempotency-key': key }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() };
  };
  const made = await request('/rooms', { member_character_ids: ['a', 'b'] }); assert.equal(made.status, 201, JSON.stringify(made));
  const id = made.body.room.room_id;
  const input = { client_message_id: 'm1', text: '一起聊聊周末', mode: 'NATURAL' };
  const accepted = await request(`/rooms/${id}/messages`, input); assert.equal(accepted.status, 202);
  const replay = await request(`/rooms/${id}/messages`, input); assert.equal(replay.body.message_id, accepted.body.message_id);
  assert.equal(store.companionRoomMessages.size, 1);
  const view = await request(`/rooms/${id}`); assert.equal(view.body.messages.length, 1); assert.equal(JSON.stringify(view.body).includes('private secret'), false);
  assert.equal((await request(`/rooms/${id}`, undefined, undefined, 'dev-bob-token')).status, 404);
  const stop = { expected_epoch: accepted.body.epoch };
  const stopped = await request(`/rooms/${id}/stop`, stop, 'same-stop'); assert.equal(stopped.status, 200);
  assert.deepEqual((await request(`/rooms/${id}/stop`, stop, 'same-stop')).body, stopped.body);
  assert.equal(store.companionRoomTurns.get(accepted.body.turn_id).state, 'CANCELLED');
  assert.equal((await request(`/rooms/${id}/stop`, stop)).status, 409);
  const stream=await fetch(`http://127.0.0.1:${server.address().port}/api/v1/rooms/${id}/events`,{headers:{authorization:'Bearer dev-alice-token'}});
  assert.equal(stream.status,200);assert.match(stream.headers.get('content-type'),/text\/event-stream/);
  const replayText=await stream.text();assert.match(replayText,/id: 1\nevent: room.created/);assert.match(replayText,/event: message.committed/);assert.equal(replayText.includes('一起聊聊周末'),false);
  const ids=[...replayText.matchAll(/^id: (\d+)$/gm)].map(match=>Number(match[1]));assert.equal(new Set(ids).size,ids.length);
  const resumed=await fetch(`http://127.0.0.1:${server.address().port}/api/v1/rooms/${id}/events`,{headers:{authorization:'Bearer dev-alice-token','last-event-id':String(ids.at(-1))}});
  assert.equal((await resumed.text()).includes('event: message.committed'),false);
  store.companionRooms.get(id).event_floor_seq=3;
  assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/v1/rooms/${id}/events?after_seq=0`,{headers:{authorization:'Bearer dev-alice-token'}})).status,410);
  process.env.QIYU_ROOMS = 'disabled'; assert.equal((await request(`/rooms/${id}`)).status, 200);
  assert.equal((await request('/rooms', { member_character_ids: ['a', 'b'] })).status, 404);
});

test('room HTTP exposes temporary streamed text only while the turn remains active', async t => {
  const previous = process.env.QIYU_ROOMS; process.env.QIYU_ROOMS = 'enabled';
  t.after(() => { if (previous === undefined) delete process.env.QIYU_ROOMS; else process.env.QIYU_ROOMS = previous; });
  const store = new DevelopmentStore(), accountId = 'acct_dev_alice';
  const account = store.accounts.get(accountId); account.age_status = 'AGE_PASS'; account.required_notice.state='DISPLAYED'; account.required_notice.displayed_at = new Date().toISOString();
  for (const id of ['a', 'b']) store.characters.set(id, { character_id:id, account_id:accountId, name:id, status:'ACTIVE', version:1, active_persona_version:1, persona_history:[{version:1,state:'STABLE',persona:{personality:'calm'}}] });
  let release, ready;
  const blocked = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { ready = resolve; });
  const server = createApp({ store, interactionProviders:{ room:{ generator:async()=>({text:'unused'}), moderator:async()=>({allowed:true}), streamingGenerator:async (_input,push)=>{ await push('临时片段'); ready(); await blocked; return {text:'临时片段'}; } } } });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{ release(); await server.interactionRuntime.drain(); server.closeAllConnections(); await new Promise(resolve=>server.close(resolve)); });
  let seq=0;
  const request=async(path,body,token='dev-alice-token')=>{ const response=await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`,{method:body?'POST':'GET',headers:{authorization:`Bearer ${token}`,'content-type':'application/json','idempotency-key':`stream-${++seq}`},body:body?JSON.stringify(body):undefined}); return {status:response.status,body:await response.json()}; };
  const made=await request('/rooms',{member_character_ids:['a','b']}); assert.equal(made.status,201);
  const id=made.body.room.room_id;
  const accepted=await request(`/rooms/${id}/messages`,{client_message_id:'stream-message',text:'你好',mode:'NATURAL'}); assert.equal(accepted.status,202);
  let timeout;
  try { await Promise.race([started,new Promise((_,reject)=>{ timeout=setTimeout(()=>reject(Error('stream did not start')),3000); })]); }
  finally { clearTimeout(timeout); }
  const preview=await request(`/rooms/${id}/reply-streams`); assert.equal(preview.status,200); assert.equal(preview.body.streams[0].events[0].payload.text,'临时片段');
  assert.equal((await request(`/rooms/${id}/reply-streams`,undefined,'dev-bob-token')).status,404);
  assert.equal((await request(`/rooms/${id}`)).body.messages.length,1);
  assert.equal((await request(`/rooms/${id}/stop`,{expected_epoch:accepted.body.epoch})).status,200);
  assert.deepEqual((await request(`/rooms/${id}/reply-streams`)).body.streams,[]);
  release(); await server.interactionRuntime.drain();
  assert.equal((await request(`/rooms/${id}`)).body.messages.length,1);
});

test('revoking a shared source removes an in-flight room preview and rejects the late reply', async t => {
  const previous=process.env.QIYU_ROOMS; process.env.QIYU_ROOMS='enabled';
  t.after(()=>{ if(previous===undefined) delete process.env.QIYU_ROOMS; else process.env.QIYU_ROOMS=previous; });
  const store=new DevelopmentStore(), accountId='acct_dev_alice', account=store.accounts.get(accountId);
  account.age_status='AGE_PASS'; account.required_notice.state='DISPLAYED'; account.required_notice.displayed_at=new Date().toISOString();
  for(const id of ['a','b']) store.characters.set(id,{character_id:id,account_id:accountId,name:id,status:'ACTIVE',version:1,active_persona_version:1,persona_history:[{version:1,state:'STABLE',persona:{personality:'calm'}}]});
  store.conversations.set('origin',{conversation_id:'origin',account_id:accountId,character_id:'a'});
  store.messages.set('source',{message_id:'source',conversation_id:'origin',actor:'USER',text:'私人来源',version:1});
  let release,ready; const blocked=new Promise(r=>{release=r;}), started=new Promise(r=>{ready=r;});
  const server=createApp({store,interactionProviders:{room:{generator:async()=>({text:'unused'}),moderator:async()=>({allowed:true}),streamingGenerator:async(input,push)=>{assert.ok(JSON.stringify(input).includes('私人来源'));await push('基于来源的片段');ready();await blocked;return{text:'基于来源的片段'};}}}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{release();await server.interactionRuntime.drain();server.closeAllConnections();await new Promise(r=>server.close(r));});
  let seq=0;const request=async(path,body)=>{const response=await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`,{method:body?'POST':'GET',headers:{authorization:'Bearer dev-alice-token','content-type':'application/json','idempotency-key':`revoke-stream-${++seq}`},body:body?JSON.stringify(body):undefined});return{status:response.status,body:await response.json()};};
  const room=await request('/rooms',{member_character_ids:['a','b']});assert.equal(room.status,201);const id=room.body.room.room_id;
  const grant=await request('/share-grants',{source_type:'MESSAGE',source_id:'source',expected_source_version:1,target_room_id:id});assert.equal(grant.status,201,JSON.stringify(grant));
  assert.equal((await request(`/rooms/${id}/messages`,{client_message_id:'shared-stream',text:'聊聊',mode:'NATURAL'})).status,202);
  let timeout;try{await Promise.race([started,new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('stream did not start')),3000);})]);}finally{clearTimeout(timeout);}
  assert.equal((await request(`/rooms/${id}/reply-streams`)).body.streams[0].events[0].payload.text,'基于来源的片段');
  assert.equal((await request(`/share-grants/${grant.body.grant.grant_id}/revoke`,{expected_version:1})).status,200);
  assert.deepEqual((await request(`/rooms/${id}/reply-streams`)).body.streams,[]);
  release();await server.interactionRuntime.drain();assert.equal((await request(`/rooms/${id}`)).body.messages.length,1);
});
