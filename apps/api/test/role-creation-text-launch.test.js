'use strict';
// Synthetic bindings only. No release approvals, live provider or audio files.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { createApp } = require('../src/app');
const { DevelopmentStore } = require('../src/domain/store');
const { RealtimeCallRegistry } = require('../src/domain/realtime-call');
const { createVolcengineRealtimeAdapterFromEnvironment } = require('../src/providers/volcengine-realtime-adapter');
const { emailRoleCreation } = require('../src/role-creation/config');
const { catalog, assets } = require('../src/role-creation/content');
const { publicPresentation } = require('../src/role-creation/formal');

const names = ['周叙','林屿','陆野','知秋','许宁','苏禾','沈砚'];
const fixtures = require('../src/role-creation/content/catalog-v3').map(({template_id,revision}) => ({
  template_id, revision, status:'APPROVED', expires_at:'2099-01-01T00:00:00Z',
  review_ref:'synthetic-content-'+template_id, asset_ref:'synthetic-art-'+template_id
}));
function settings(rows=fixtures) {
  const env = {
    QIYU_ROLE_CREATION:'enabled', QIYU_ROLE_CREATION_ALL:'enabled', QIYU_ROLE_CREATION_COMMIT:'enabled',
    QIYU_ROLE_CREATION_CLEANUP:'enabled', QIYU_ROLE_CREATION_PRIVACY_APPROVED:'enabled',
    QIYU_ROLE_CREATION_CATALOG:JSON.stringify(rows), VOLCENGINE_REALTIME_API_KEY:'synthetic-local-only'
  };
  for (const key of ['ACCOUNT_CALL_LIMIT','HOURLY_CALL_LIMIT','DAILY_CALL_LIMIT']) env['QIYU_ROLE_CREATION_'+key]='20';
  for (const key of ['HOURLY_CALL_LIMIT','DAILY_CALL_LIMIT','MAX_CONCURRENT','COST_MICROS',
    'HOURLY_BUDGET_MICROS','DAILY_BUDGET_MICROS']) env['QIYU_ROLE_CREATION_MODERATION_'+key]='20';
  return env;
}
function noPreview(value) {
  assert.doesNotMatch(JSON.stringify(value), /"(audio_id|audio_sha256|voice_id|voice_ref|review_ref|asset_ref)"\s*:|demo-\d/);
}

test('七张纯文字角色卡按真实目录规则读取，撤销、过期、重复、缺素材引用和空目录仍拦截', () => {
  const load = rows => emailRoleCreation(settings(rows), assert.fail);
  const config = load(fixtures);
  assert.ok(!config.demo && config.commit && config.enabled);
  assert.deepEqual(catalog(config).map(c=>c.fields.name),names);
  assert.equal(assets(config).art_ids.length,7);
  assert.deepEqual(assets(config).voices,[]);
  noPreview(catalog(config));
  const [first,...rest] = fixtures;
  for (const invalid of [{revoked_at:'2024-01-01'}, {status:'PENDING'}, {expires_at:'2020-01-01'},
    {review_ref:''}, {asset_ref:''}, {revision:99}]) {
    assert.deepEqual(catalog(load([{...first,...invalid},...rest])).map(c=>c.fields.name), names.slice(1));
  }
  assert.equal(catalog(load([...fixtures,first])).length,6);
  assert.throws(()=>load([]),/No reviewed role catalog available/);
});

test('兼容读取保留原授权音色映射，未挂载录音时无试听，新目录不会重新暴露旧音色', () => {
  const old = {...fixtures[0],voice_id:'old-voice',voice_ref:'synthetic-rights',audio_id:'old-recording'};
  const read = rows => emailRoleCreation({QIYU_ROLE_CREATION_READ_EXISTING:'enabled',
    QIYU_ROLE_CREATION_CATALOG:JSON.stringify(rows)}, null);
  const previous = read([old]);
  assert.ok(previous.readExisting && !previous.enabled);
  assert.equal(catalog(previous)[0].audio_id, undefined);
  assert.equal(assets(previous).voices[0].audio_id, undefined);
  const saved = {voice_id:old.voice_id,art_id:'male-02'};
  const view = config => publicPresentation(saved, 'synthetic-conversation', assets(config));
  assert.equal(view(previous).voice_id,old.voice_id);
  for (const config of [read(fixtures),read([{...old,revoked_at:'2024-01-01'},...fixtures.slice(1)])]) {
    noPreview(view(config));
    noPreview(catalog(config));
  }
  assert.equal(view(read(fixtures)).art_id,saved.art_id);
  assert.equal(saved.voice_id,old.voice_id);
});

// Only acknowledge Doubao connection and session setup, without a remote socket or microphone.
function mockWire(start) {
  const wire = new EventEmitter();
  wire.readyState = 1;
  wire.bufferedAmount = 0;
  wire.terminate = () => { wire.readyState=3; wire.emit('close'); };
  wire.send = bytes => {
    const event = bytes.readUInt32BE(4);
    if (event!==1 && event!==100) return;
    const id = event===1 ? Buffer.from('local') : bytes.subarray(12,12+bytes.readUInt32BE(8));
    if (event===100) start.push(JSON.parse(bytes.subarray(16+id.length).toString()));
    const integer = n => { const b=Buffer.alloc(4); b.writeUInt32BE(n); return b; };
    const ack = Buffer.concat([Buffer.from([0x11,0x94,0x10,0]),integer(event===1?50:150),
      integer(id.length),id,integer(2),Buffer.from('{}')]);
    queueMicrotask(()=>wire.emit('message',ack,true));
  };
  queueMicrotask(()=>wire.emit('open'));
  return wire;
}

for (const name of names) {
  test(name+' 在目录、匹配和提交均无试听，保存的角色仍能按性别建立模拟豆包会话', async t => {
    const voice=['知秋','许宁','苏禾'].includes(name) ? 'zh_female_vv_jupiter_bigtts' : 'zh_male_yunzhou_jupiter_bigtts';
    const env=settings(), start=[], store=new DevelopmentStore();
    const provider=createVolcengineRealtimeAdapterFromEnvironment(env,{wsFactory:()=>mockWire(start)});
    const moderate=async()=>({decision:'PASS'});
    const roleCreation=emailRoleCreation(env,moderate);
    const server=createApp({store,roleCreation:{...roleCreation,textConsent:true},textModerator:moderate});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(()=>new Promise(resolve=>server.close(resolve)));
    const api=async (path,body) => {
      const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/v1'+path,{
        method:body===undefined?'GET':'POST',body:JSON.stringify(body),redirect:'error',
        headers:{authorization:'Bearer dev-alice-token','content-type':'application/json','idempotency-key':randomUUID()}});
      const value=await r.json();
      assert.ok(r.ok,path+' '+r.status+' '+value.error?.code);
      return value;
    };
    for (const n of (await api('/required-notices')).notices) {
      await api('/required-notices/'+n.notice_id+'/displayed',{notice_version:n.notice_version});
    }
    await api('/age/declarations',{date_of_birth:'1990-01-01',confirmed_18_plus:true});
    const first=await api('/role-catalog'), second=await api('/role-catalog?cursor='+first.next_cursor);
    const items=[...first.items,...second.items];
    assert.deepEqual(items.map(item=>item.fields.name),names);
    const {template_id,revision,fields}=items.find(item=>item.fields.name===name);
    const matches=await api('/role-matches',{text:fields.occupation,tags:[],catalog_version:first.catalog_version});
    assert.ok(matches.matches.some(item=>item.template_ref.template_id===template_id));
    const draft=await api('/role-drafts',{origin:'official',template_ref:{template_id,revision}});
    const receipt=await api('/role-drafts/'+draft.draft_id+'/commit',{
      mode:'direct',expected_rev:draft.rev,opening_ref:draft.opening_ref,declarations:[]});
    const character=store.characters.get(receipt.character_id);
    assert.equal(character.name,name);
    noPreview([first,second,matches,draft,receipt,character]);
    assert.equal(start.length,0);
    const actions=[],events=[];
    const registry=new RealtimeCallRegistry({provider,transact:async(_,action)=>{actions.push(action);}});
    const item=registry.create({accountId:character.account_id,conversationId:receipt.conversation_id,
      context:{character},reservation:{}});
    await registry.connect(item,event=>{
      events.push(event);
      if (event==='realtime.ready') void registry.close(item);
    });
    assert.ok(events.includes('realtime.ready'));
    assert.deepEqual(actions,['check','settle']);
    assert.equal(start.length,1);
    assert.equal(start[0].dialog.bot_name,name);
    assert.equal(start[0].dialog.extra.model,'1.2.1.1');
    assert.equal(start[0].dialog.extra.strict_audit,true);
    assert.equal(start[0].tts.speaker,voice);
  });
}
