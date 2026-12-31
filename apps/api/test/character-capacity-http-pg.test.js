'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const {randomUUID}=require('node:crypto');
const {Pool}=require('pg');const {PostgresStore}=require('../src/persistence/postgres-store');const {createApp}=require('../src/app');
const url=process.env.QIYU_CHARACTER_CAPACITY_PG_URL;
test('HTTP PG capacity, restore and account isolation use application RLS', {skip:!url&&'dedicated PG URL not configured'},async t=>{
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.match(parsed.pathname,/^\/qiyu_character_capacity_test_/);
 const pool=new Pool({connectionString:url}); const a=randomUUID(),b=randomUUID();
 const names=['QIYU_THREE_CHARACTERS','QIYU_THREE_CHARACTER_ACCOUNTS','QIYU_CHARACTER_LIFECYCLE']; const old=names.map(n=>process.env[n]);
 process.env.QIYU_THREE_CHARACTERS='enabled';process.env.QIYU_THREE_CHARACTER_ACCOUNTS=a;process.env.QIYU_CHARACTER_LIFECYCLE='enabled';
 let server;
 try {
 for(const id of [a,b]){
  await pool.query("INSERT INTO accounts(account_id,age_status) VALUES($1,'AGE_PASS')",[id]);
  await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[id]);
  await pool.query("INSERT INTO required_notices(account_id,type,notice_version,state,displayed_at) VALUES($1,'AI_IDENTITY','ai_identity_m1.0','DISPLAYED',now())",[id]);
 }
 server=createApp({store:new PostgresStore({pool}),trialAuthEnabled:true,trialAuth:{resolveAccessToken:async token=>token==='alice'?a:token==='bob'?b:null}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}/api/v1`;let key=0;
 const request=async(path,method='GET',body,token='alice')=>{
  const response=await fetch(base+path,{method,headers:{authorization:`Bearer ${token}`,'content-type':'application/json','idempotency-key':`test-${++key}`},body:body===undefined?undefined:JSON.stringify(body)});
  return {status:response.status,body:await response.json()};
 };
 const create=()=>request('/characters','POST',{name:'合成角色'});
 assert.equal((await create()).status,201);assert.equal((await create()).status,201);
 const race=await Promise.all([create(),create()]);assert.deepEqual(race.map(r=>r.status).sort(),[201,409]);
 assert.equal(race.find(r=>r.status===409).body.error.code,'CHARACTER_CAPACITY_REACHED');
 const list=(await request('/characters')).body.characters;assert.deepEqual(list.map(c=>c.active_slot).sort(),[1,2,3]);
 assert.equal((await request('/characters','GET',undefined,'bob')).body.characters.length,0);
 assert.equal((await request(`/characters/${list[0].character_id}`,'GET',undefined,'bob')).status,404);
 const foreignArchive=await request(`/characters/${list[0].character_id}/archive`,'POST',{expected_version:list[0].version},'bob');
 assert.equal(foreignArchive.status,404);
 assert.equal((await request(`/characters/${list[0].character_id}`)).body.character.status,'ACTIVE');
 const target=list.find(c=>c.active_slot===2);
 const archived=await request(`/characters/${target.character_id}/archive`,'POST',{expected_version:target.version});assert.equal(archived.status,200);
 const restored=await request(`/characters/${target.character_id}/restore`,'POST',{expected_version:archived.body.character.version});assert.equal(restored.status,200);assert.equal(restored.body.character.active_slot,2);
 assert.equal((await request('/characters')).body.characters.find(c=>c.character_id===target.character_id).active_slot,2);
 process.env.QIYU_THREE_CHARACTERS='disabled';
 const retained=await request('/characters');assert.equal(retained.status,200);assert.equal(retained.body.characters.length,3);
 assert.equal((await create()).body.error.code,'ACTIVE_CHARACTER_EXISTS');
 }finally{if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}await pool.end();names.forEach((n,i)=>{if(old[i]===undefined)delete process.env[n];else process.env[n]=old[i];});}
});
