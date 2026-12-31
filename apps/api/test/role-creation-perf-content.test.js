'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fields = require('../src/role-creation/content/fields');
const cards = require('../src/role-creation/content/catalog-v3');

test('内置卡只做一次字段校验，逐次检查审批和录音，返回值互不共享', t => {
  const validation=t.mock.method(fields,'validateFields');
  const {catalog}=require('../src/role-creation/content/catalog');
  const now=Date.UTC(2026,11,25);
  const approvals=cards.map(({template_id,revision})=>({
    template_id,revision,asset_ref:'asset',review_ref:'review',expires_at:new Date(now+1000).toISOString()
  }));
  const first=approvals[0];
  Object.assign(first,{voice_id:'voice',voice_ref:'license',audio_id:'clip'});
  const config={now,approvals,verifiedAudio:new Set(['clip'])};
  const initial=catalog(config);
  assert.equal(initial.length,cards.length);
  assert.equal(initial[0].audio_id,'clip');
  assert.equal(validation.mock.callCount(),cards.length);
  const expected=structuredClone(initial);
  for (const card of initial) {
    card.fields.name='私有改动';
    for(const value of [...Object.values(card),...Object.values(card.fields)]) {
      if(Array.isArray(value))value.push('私有改动');
    }
  }
  assert.deepEqual(catalog(config),expected);
  config.verifiedAudio.clear();
  assert.equal(catalog(config)[0].audio_id,undefined);
  first.voice_ref='';
  assert.equal(catalog(config)[0].fields.voice_id,undefined);
  first.revoked_at=new Date(now).toISOString();
  assert.deepEqual(catalog(config),expected.slice(1));
  delete first.revoked_at;
  assert.deepEqual(catalog({...config,approvals:[...approvals,first]}),expected.slice(1));
  assert.deepEqual(catalog({...config,now:now+1000}),[]);
  assert.equal(validation.mock.callCount(),cards.length);
});

test('只有上架卡和实际展示的图声版本相同才复用目录摘要，改动返回值不影响下一位用户',t=>{
  const hashes=require('../src/domain/request-body-hash');
  const actualHash=hashes.stableHash;
  const digest=t.mock.method(hashes,'stableHash');
  const {catalogSnapshot}=require('../src/role-creation/content/catalog');
  const now=Date.UTC(2026,11,25);
  const approvals=cards.slice(0,2).map(({template_id,revision})=>({
    template_id,revision,asset_ref:'art',review_ref:'review',expires_at:new Date(now+1000).toISOString()
  }));
  const config={now,approvals,verifiedAudio:new Set(['a-clip','b-clip'])};
  const first=approvals[0];
  Object.assign(first,{voice_id:'a-voice',voice_ref:'license',audio_id:'a-clip'});
  function read(count){
    const {catalog,catalogVersion}=catalogSnapshot(config);
    assert.equal(catalogVersion,actualHash(catalog).slice(0,16));
    assert.equal(digest.mock.callCount(),count);
    return catalog;
  }
  const copy=read(1);
  copy[0].fields.name='用户改动';
  copy[0].tags.push('私有标签');
  const next=read(1);
  assert.equal(next[0].fields.name,cards[0].fields.name);
  assert.deepEqual(next[0].tags,cards[0].tags);
  first.audio_id='b-clip';
  assert.equal(read(2)[0].audio_id,'b-clip');
  first.voice_id='b-voice';
  assert.equal(read(3)[0].fields.voice_id,'b-voice');
  config.verifiedAudio.clear();
  assert.equal(read(4)[0].audio_id,undefined);
  first.revoked_at=new Date(now).toISOString();
  assert.equal(read(5).length,1);
  config.now+=1000;
  assert.deepEqual(read(6),[]);
});
