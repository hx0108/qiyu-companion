'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {build,verify,target,bodyLimit,guard}=require('../scripts/build-role-release.cjs');

test('only the reviewed domestic story ESM files can enter a role candidate',()=>{
  const provider='apps/api/src/providers/email-story-provider.mjs';
  const bytes=fs.readFileSync(path.resolve(__dirname,'../../..',provider));
  guard(provider,bytes);
  assert.throws(()=>guard(provider,Buffer.concat([bytes,Buffer.from('\n// altered')])),/story.*digest/i);
  for(const name of ['providers/another.mjs','domain/story-v2/unknown.mjs','domain/story-v2/engine-copy.mjs']) {
    assert.throws(()=>guard('apps/api/src/'+name,bytes),/Non-runtime dependency/);
  }
});

test('candidate output cannot target a previous release, an arbitrary directory or an existing build',()=>{
  for(const name of [undefined,'output','output/memory-v31-release-6cf69a0e','../role-release-candidate-1',
    'output/role-release-candidate-1/other','output/role-release-candidate-../old']) {
    assert.throws(()=>target(name),/candidate/i);
  }
});

test('gateway plan limits only the two long POST paths and canonical draft PATCH',()=>{
  const id=randomUUID(), base='/api/email-pilot/app/api/v1/';
  for(const [method,suffix] of [['POST','characters/imports'],['POST','role-drafts'],['PATCH','role-drafts/'+id]]) {
    assert.equal(bodyLimit(method,base+suffix),65536);
  }
  for(const [method,suffix] of [['DELETE','role-drafts/'+id],['PATCH','role-drafts/'+'-'.repeat(36)],
      ['POST','role-drafts/'+id+'/commit'],['POST','role-matches'],['POST','characters/imports/extra']]) {
    assert.equal(bodyLimit(method,base+suffix),12288);
  }
});

test('email HTTP parses UTF-8 and escaped JSON only up to the exact method-specific gateway boundary',async t=>{
  const {createApp}=require('../src/app');
  const id=randomUUID(),base='/api/email-pilot/app/api/v1/';
  let seen=0;
  const server=createApp({roleCreation:{enabled:true},publicProfile:'email-companion',
    publicRequestPolicy:()=>true,emailSessionReader:{async resolveSession(){seen++;return null;}},
    summaryEnabled:false,mediaStore:{},imageStore:{}});
  t.after(()=>new Promise(done=>server.close(done)));
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  for(const [method,suffix] of [['POST','characters/imports'],['POST','role-drafts'],['PATCH','role-drafts/'+id],
    ['POST','role-drafts/'+id+'/commit'],['POST','role-matches'],['DELETE','role-drafts/'+id],
    ['PATCH','role-drafts/'+'-'.repeat(36)]]) {
    const limit=bodyLimit(method,base+suffix);
    const header='{"description":"'+(limit===65536?'\\u4e91'.repeat(8000):'云'.repeat(2000));
    for(const delta of [-1,0,1]) {
      const body=header+'x'.repeat(limit+delta-Buffer.byteLength(header)-2)+'"}';
      const before=seen;
      const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/v1/'+suffix,
        {method,body,headers:{'content-type':'application/json'}});
      await response.arrayBuffer();
      assert.equal(response.status,delta>0?413:401,method+' '+suffix+' '+delta);
      assert.equal(seen-before,delta>0?0:1,'oversized requests stop before identity lookup');
    }
  }
});

test('offline candidate is content-addressed, excludes staging, and detects unexpected or altered files',{timeout:120000},()=>{
  const name='output/role-release-candidate-test-'+randomUUID(),dir=target(name);
  const result=build(name);
  assert.deepEqual(verify(name),result);
  assert.equal(result.productionReady,false);
  assert.equal(result.schema,144);
  const manifest=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8'));
  const files=Object.keys(manifest.files);
  const modules=['apps/api/src/providers/email-story-provider.mjs',
    ...['bookshop','engine','input','model','persona','scenes','ticket'].map(name=>'apps/api/src/domain/story-v2/'+name+'.mjs')];
  assert.deepEqual(files.filter(name=>name.endsWith('.mjs')).sort(),modules.sort());
  for(const file of ['apps/api/open-business.js','apps/api/companion-policy.js','apps/api/package-lock.json',
    'apps/api/src/role-creation/formal.js','apps/api/src/providers/email-reply-providers.js',
    'apps/api/scripts/run-role-creation-cleanup.js','apps/api/scripts/run-deletion-ledger-replay.js',
    'sql/144_role_creation.sql','web/index.html','review/gateway-delta.json','review/rollback.json']) {
    assert.ok(files.includes(file),file);
  }
  assert.ok(!files.some(name=>/(?:node_modules|\.env|role-stage|\/test\/|demo|\.mp3|src\/server\.js)/i.test(name)));
  const gateway=JSON.parse(fs.readFileSync(path.join(dir,'review/gateway-delta.json'),'utf8'));
  assert.equal(gateway.business.length,4);
  assert.equal(gateway.verifiedAgainstProduction,false);
  assert.equal(gateway.aliases['/api/email-pilot/app/app.js'],'web/'+result.js);
  assert.equal(gateway.aliases['/api/email-pilot/app/index.html'],'web/index.html');
  assert.throws(()=>build(name),/exist/i);
  const unexpected=path.join(dir,'unexpected.txt');
  fs.writeFileSync(unexpected,'synthetic',{flag:'wx'});
  assert.throws(()=>verify(name),/inventory/i);
  fs.unlinkSync(unexpected);
  const shell=path.join(dir,'web/index.html'),original=fs.readFileSync(shell);
  try {
    fs.appendFileSync(shell,'<!--synthetic corruption-->');
    assert.throws(()=>verify(name),/digest/i);
  } finally {
    fs.writeFileSync(shell,original);
  }
  assert.deepEqual(verify(name),result);
});
