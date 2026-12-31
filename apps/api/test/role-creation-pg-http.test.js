'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createRequire } = require('node:module');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const vm = require('node:vm');
const { createApp } = require('../src/app');
const { PostgresStore } = require('../src/persistence/postgres-store');
const { completedSources } = require('../src/domain/summary-sources');
const { startEmailDatabase } = require('./helpers/email-database');

// Exercise the deployed allow-list itself, remapping just the Linux package
// root to this checkout. No production database, delivery service or secrets.
function companionPolicy() {
  const source = resolve(__dirname,'../../../deploy/email-pilot/companion-policy.js');
  const overlay = { exports:{} };
  vm.runInNewContext(readFileSync(source, 'utf8'), {
    module:overlay,
    require(name) {
      assert.equal(name,'node:module');
      return { createRequire(root) {
        assert.equal(root, '/app/apps/api/package.json');
        return createRequire(resolve(__dirname,'../package.json'));
      }};
    }
  }, {filename:source});
  return overlay.exports.companionPolicy;
}

test('email companion + isolated SQL: real V3 routes, durable transfer and retry, provider output synthetic', {
  skip: !process.env.QIYU_ANALYTICS_PGLITE_MODULE && '需要本地隔离 PGlite 运行时',
  timeout:150_000
}, async t => {
  const pool = await startEmailDatabase(t);
  const policy = companionPolicy();
  let host, server, providerCalls = 0;
  const audits = [];
  const prompts = [];
  function formalReply(text,pack) {
    prompts.push(pack);
    return {
      provider:'synthetic',model_version:'synthetic-v1',ai_generated:true,
      reply_text:pack.role_intro?.carried?'我听见了合成试聊标记。':'今天很安静。',
      usage:{input_tokens:10,output_tokens:6},
      memory_candidate:pack.role_intro?.carried ? {
        type:'development_note',normalized_value:{text},display_text:text
      } : null
    };
  }
  const config = {
    enabled:true, demo:true, maxExternalCalls:30, hourlyLimit:80, dailyLimit:160,
    callLimits:Object.fromEntries(['model','moderation'].map(kind=>[kind,{
      hourlyLimit:40,dailyLimit:80,maxConcurrent:1,
      hourlyBudgetMicros:500,dailyBudgetMicros:1000,costMicros:kind==='model'?10:2
    }])),
    onFailure: event => audits.push(event),
    moderate:async () => ({ decision:'PASS',providerRequestId:'synthetic-moderation' }),
    generate:async ({text}) => {
      // This fixture has a single database connection. If a provider is
      // called inside the request transaction the independent query times out.
      const { rows } = await pool.query("SELECT id FROM role_operations WHERE phase='RUNNING'");
      assert.equal(rows.length,1);
      assert.deepEqual((await pool.query('SELECT channel FROM role_call_leases')).rows,[{channel:'model'}]);
      assert.equal(JSON.parse(text).user_text,'合成试聊标记');
      providerCalls++;
      return {
        text:JSON.stringify({schema:'reply-preview.v1',lines:['先坐一会儿，我听你说。']}),
        usage:{prompt_tokens:100,completion_tokens:8,total_tokens:108},
        providerRequestId:'synthetic-model',modelVersion:'synthetic-v1'
      };
    }
  };
  async function stop() {
    if (!server) return;
    await new Promise(done=>server.close(done));
    server = null;
  }
  async function start() {
    const store = new PostgresStore({pool});
    const reader = {resolveSession:token=>['alice','bob'].includes(token)
      ? { account_id:store.resolveAccountId('acct_dev_'+token),has_trial_access:false } : null};
    server = createApp({
      store,publicRequestPolicy:policy,emailSessionReader:reader,publicProfile:'email-companion',
      replyGenerator:formalReply,textModerator:config.moderate,
      streamingReplyGenerator:{ async generateStream(text,pack,onFragment) {
        const reply=formalReply(text,pack);
        await onFragment(reply.reply_text);
        return reply;
      }},
      roleCreation:config,summaryEnabled:false,mediaStore:{},imageStore:{}
    });
    await new Promise(done=>server.listen(0,'127.0.0.1',done));
    host = 'http://127.0.0.1:'+server.address().port+'/api/v1';
  }
  async function api(path, body, {as='alice',status=200,method=body===undefined?'GET':'POST',key=randomUUID()}={}) {
    const response = await fetch(host+path,{
      method,body:JSON.stringify(body),headers:{
        'content-type':'application/json',authorization:'Bearer '+as,'idempotency-key':key
      }
    });
    const result = await response.json();
    assert.equal(response.status,status,method+' '+path+' '+response.status+' '+(result.error?.code||''));
    return result;
  }
  async function pass(as) {
    const home = await api('/home-bootstrap',undefined,{as});
    // The real home bootstrap does not reveal role state before both gates.
    assert.equal(home.role_creation,undefined);
    const notice = home.notices[0];
    await api('/required-notices/'+notice.notice_id+'/displayed',{notice_version:notice.notice_version},{as});
    await api('/age/declarations',{adult:true},{as});
    assert.equal((await api('/home-bootstrap',undefined,{as})).role_creation.enabled,true);
  }
  t.after(stop);
  await start();
  await t.test('an enabled route requires an authenticated email session', async () => {
    await api('/role-catalog',undefined,{as:'anonymous',status:401});
  });
  await pass('alice');
  await pass('bob');
  await t.test('email business POST rejects oversized role bytes before reading a draft or OC', async () => {
    for(const path of ['/role-drafts','/characters/imports']) {
      await api(path,{source_text:'云'.repeat(23000)},{status:413});
    }
    await api('/role-matches',{text:'云'.repeat(4500)},{status:413});
  });
  const {items} = await api('/role-catalog');
  await t.test('catalog uses the same SQL round trips for one card and seven without loading private history', async t => {
    // A single connection serves the fixture. Count its actual queries and
    // let them through unchanged. The timings are local observations only.
    const client=await pool.connect();
    const query=t.mock.method(client,'query');
    client.release();
    const counts=new Set();
    const timings=[];
    for(let i=0;i<10;i++) {
      const limit=i%2?7:1;
      const before=query.mock.callCount();
      const start=performance.now();
      const page=await api('/role-catalog?limit='+limit);
      const elapsed=performance.now()-start;
      assert.equal(page.items.length,limit);
      counts.add(query.mock.callCount()-before);
      if(limit===7) timings.push(elapsed);
    }
    assert.ok(query.mock.calls.some(c=>String(c.arguments[0]).includes('READ ONLY')));
    assert.ok(!query.mock.calls.some(c=>/FOR UPDATE/i.test(String(c.arguments[0]))));
    assert.equal(counts.size,1);
    assert.ok([...counts][0]>0);
    assert.ok([...counts][0]<=4,'catalog should require at most four database round trips');
    for(const {arguments:args} of query.mock.calls) {
      const sql=typeof args[0]==='string'?args[0]:args[0].text;
      assert.doesNotMatch(sql,/\b(?:role_drafts|role_rehearsals|role_rehearsal_turns|conversation_intro_items|messages)\b/i);
    }
    t.diagnostic('catalog SQL calls per request='+[...counts][0]+', seven-card HTTP ms (loopback, serial)='+timings.map(ms=>ms.toFixed(1)));
  });
  await t.test('matching is idempotent and does not load all prior suggestions or unrelated draft turns',async t=>{
    const key=randomUUID();
    const b={text:'想找一个会倾听的男生，不要摄影师',tags:[],catalog_version:(await api('/role-catalog')).catalog_version};
    const client=await pool.connect();
    const calls=t.mock.method(client,'query');
    client.release();
    const first=await api('/role-matches',b,{key});
    assert.ok(first.matches.length);
    // Exclude the three test-only development account seed statements.
    const sql=calls.mock.calls.map(c=>String(c.arguments[0].text ?? c.arguments[0])).filter(text=>!/^INSERT INTO (accounts|account_interaction_controls|required_notices)\b/.test(text));
    assert.ok(sql.length<=6,'rule match round trips: '+sql.length);
    const lock=sql.findIndex(s=>/FROM accounts WHERE account_id = \$1 FOR UPDATE/.test(s));
    const read=sql.findIndex(s=>s.includes('companion_feature_access'));
    assert.ok(lock>=0 && read>lock,'take the account lock before reading a fresh snapshot');
    assert.ok(sql.some(s=>s.includes('INSERT INTO role_match_results')&&s.includes('INSERT INTO role_operations')));
    t.diagnostic('fresh match SQL calls excluding fixture seeding='+sql.length);
    calls.mock.restore();
    assert.deepEqual(await api('/role-matches',b,{key}),first);
    await api('/role-matches',{...b,text:'想找个话少的朋友'},{key,status:409});
    const row=(await pool.query("SELECT account_id,id FROM role_operations WHERE payload->>'route_ref'='/role-matches'")).rows[0];
    const repo=new PostgresStore({pool});
    await repo.withAccountTransaction(row.account_id,async store=>{
      assert.equal(store.roleCreation.matches.size,0);
      assert.equal(store.roleCreation.operations.has(row.id),false);
    },{roleCreationScope:{mode:'session',matchKey:'e'.repeat(64)}});
    await repo.withAccountTransaction(row.account_id,async store=>{
      assert.equal(store.roleCreation.matches.size,1);
      assert.ok(store.roleCreation.operations.has(row.id));
    },{roleCreationScope:{mode:'session',matchKey:row.id}});
  });
  const {template_id,revision} = items[0];
  const d = await api('/role-drafts',{origin:'official',template_ref:{template_id,revision}},{status:201});
  const base = '/role-drafts/'+d.draft_id;
  const grantText = enabled=>api('/privacy/companion-features',{feature:'text',version:'bailian-tencent-v1',enabled});
  const body = { expected_rev:d.rev,opening_ref:d.opening_ref,declarations:[] };
  await api(base,undefined,{as:'bob',status:404});
  await api(base+'/rehearsals',body,{status:403});
  await grantText(true);
  const r = await api(base+'/rehearsals',body,{status:201});
  const room = '/role-rehearsals/'+r.rehearsal_id;
  const turn = { draft_rev:d.rev,expected_version:r.version,text:'合成试聊标记' };
  const key = randomUUID();
  const operation = await api(room+'/turns',turn,{status:202,key});
  let receipt;
  for (let i=0;i<60;i++) {
    receipt = await api('/role-operations/'+operation.operation_id);
    if (!['RESERVED','RUNNING'].includes(receipt.phase)) break;
    await delay(25);
  }
  assert.deepEqual(audits,[]);
  assert.equal(receipt.phase,'SUCCEEDED',JSON.stringify(receipt.error));
  assert.equal(receipt.result_ref,room);
  const replay = await api(room+'/turns',turn,{status:202,key});
  assert.equal(replay.operation_id, operation.operation_id);
  const lookup = await api('/role-operations/lookup?method=POST&path='+encodeURIComponent(room+'/turns'),undefined,{key});
  assert.equal(lookup.operation_id,operation.operation_id);
  assert.equal(lookup.phase,'SUCCEEDED');
  assert.equal(providerCalls,1);
  assert.equal((await pool.query('SELECT 1 FROM role_call_leases')).rowCount,0);
  assert.deepEqual((await pool.query('SELECT channel,sum(calls)::int AS calls,sum(cost_micros)::int AS reserved FROM role_channel_usage GROUP BY channel ORDER BY channel')).rows,
    [{channel:'model',calls:1,reserved:10},{channel:'moderation',calls:2,reserved:4}]);
  const trial = await api(room);
  assert.equal(trial.remaining,5);
  assert.deepEqual((await api('/role-catalog')).remaining,{creative:10,rehearsal:11});
  assert.equal(trial.turns.length,1);
  assert.equal(trial.turns[0].user_text,turn.text);
  assert.equal(trial.turns[0].assistant_text,'先坐一会儿，我听你说。');
  for (const table of ['characters','conversations','messages','memory_candidates','daily_chat_usage']) {
    assert.equal((await pool.query('SELECT 1 FROM '+table)).rowCount,0,table);
  }
  const commit = {...body,mode:'carry',rehearsal_ref:{id:r.rehearsal_id,version:trial.version}};
  const commitKey=randomUUID();
  await t.test('failed final prefix insert rolls back the entire commit and preserves the same retry key', async () => {
    // A fault in the disposable fixture only, after the first two prefix
    // items and all formal entities have been inserted into the transaction.
    await pool.query('ALTER TABLE conversation_intro_items ADD CONSTRAINT isolated_final_item_fault CHECK(position<2)');
    try {
      const result=await api(base+'/commit',commit,{status:500,key:commitKey});
      assert.equal(result.error.code,'23514');
    } finally {
      await pool.query('ALTER TABLE conversation_intro_items DROP CONSTRAINT isolated_final_item_fault');
    }
    for(const table of ['characters','character_world_states','user_preferences','conversations','messages',
      'role_commits','character_presentation','conversation_intro_items']) {
      assert.equal((await pool.query('SELECT 1 FROM '+table)).rowCount,0,table);
    }
    assert.equal((await api(base)).rev,d.rev);
    assert.deepEqual((await api(room)).turns,trial.turns);
  });
  const committed = await api(base+'/commit',commit,{status:201,key:commitKey});
  assert.equal(committed.carried_turns,1);
  const prefix = '/conversations/'+committed.conversation_id+'/intro';
  const {items:history} = await api(prefix);
  assert.deepEqual(history.map(v=>v.text),[d.fields.opening,turn.text,trial.turns[0].assistant_text]);
  await stop();
  await start();
  assert.equal((await api(base+'/commit',commit)).character_id,committed.character_id);
  assert.equal((await api(base+'/commit')).conversation_id,committed.conversation_id);
  const home = await api('/home-bootstrap');
  assert.equal(home.character.character_id,committed.character_id);
  assert.equal(home.role_presentation.has_intro,true);
  await api(prefix,undefined,{as:'bob',status:404});
  for (const table of ['role_drafts','role_rehearsals','role_rehearsal_turns','messages','daily_chat_usage','memory_candidates']) {
    assert.equal((await pool.query('SELECT 1 FROM '+table)).rowCount,0,table);
  }
  await t.test('ordinary and live chat use the current preference, expire carried context after three turns and keep echoes out of memory', async () => {
    await api('/privacy/trial-behavior',{enabled:true});
    // Simulate a separately reviewed opt-in. No user-facing analytics grant exists yet.
    const owner=new PostgresStore({pool}).resolveAccountId('acct_dev_alice');
    await pool.query("INSERT INTO role_creation_consent(account_id,id,payload) VALUES ($1,'analytics',$2)",[owner,
      {account_id:owner,id:'analytics',version:'role-analytics-v1',enabled:true}]);
    const path='/conversations/'+committed.conversation_id+'/messages';
    async function say(text,stream=false) {
      const res=await api(path,{content:{text},stream},{status:stream?202:201});
      assert.equal(res.memory_candidate,null);
      if(!stream) return;
      assert.equal(res.stream.mode,'live');
      const streamUrl=new URL(res.stream.stream_url,host);
      assert.equal(streamUrl.origin,new URL(host).origin);
      const response=await fetch(streamUrl,{headers:{authorization:'Bearer alice',accept:'text/event-stream'}});
      const events=await response.text();
      assert.equal(response.status,200);
      assert.match(events,/event: ?message\.completed/);
      assert.doesNotMatch(events,/event: ?message\.failed/);
    }
    const target={character_id:committed.character_id};
    const initial=await api('/characters/'+target.character_id+'/adjustment-state');
    await say('你好呀，别记住这句话');
    const firstTurnEvents=()=>pool.query("SELECT 1 FROM role_creation_events WHERE payload->>'event'='first_formal_turn'");
    const recordedAtFirst=(await firstTurnEvents()).rowCount;
    assert.equal(prompts[0].role_intro?.carried,true);
    assert.equal(prompts[0].role_style.advice,initial.fields.advice);
    const proposal=await api('/role-proposals',{target,kind:'tune',instruction:'少讲道理',
      base_versions:initial.base_versions},{status:201});
    const applied=await api('/role-proposals/'+proposal.proposal_id+'/apply',{
      base_versions:proposal.base_versions,accepted_paths:proposal.changes.map(c=>c.field)
    });
    assert.equal(applied.fields.advice,'less');
    await say('聊聊天吧',true);
    assert.equal(prompts[1].role_style.advice,'less');
    const undone=await api('/role-adjustments/'+applied.last_adjustment.change_id+'/undo',{
      expected_versions:applied.base_versions,confirm:true
    });
    assert.equal(undone.fields.advice,initial.fields.advice);
    await say('现在呢');
    assert.equal(prompts[2].role_style.advice,initial.fields.advice);
    await say('嗯嗯',true);
    assert.equal(prompts.length,4);
    for(const prompt of prompts.slice(0,3)) {
      assert.deepEqual(prompt.role_intro.items.map(i=>i.text),history.map(i=>i.text));
      assert.ok(!JSON.stringify(prompt.recent_context).includes(turn.text));
    }
    assert.equal(prompts[3].role_intro,undefined);
    assert.ok(!JSON.stringify(prompts[3]).includes(turn.text));
    const {rows}=await pool.query(`SELECT m.message_id,m.conversation_id,m.actor,m.ai_generated,m.memory_turn,
      m.memory_refused,convert_from(m.content_ciphertext,'UTF8') AS text FROM messages m ORDER BY m.created_at`);
    assert.equal(rows.length,8);
    assert.equal(rows[0].actor,'USER');
    assert.equal(rows[0].memory_refused,true);
    const responses=rows.filter(row=>row.actor==='ASSISTANT');
    assert.equal(responses.length,4);
    for(const row of responses.slice(0,3)) {
      assert.ok(row.text.includes(turn.text));
      assert.equal(row.memory_turn?.role_intro_derived,true);
      assert.equal(row.memory_refused,true);
    }
    assert.deepEqual(completedSources(rows).map(m=>m.text),['嗯嗯','今天很安静。']);
    assert.equal((await pool.query('SELECT 1 FROM memory_candidates')).rowCount,0);
    assert.equal(recordedAtFirst,1);
    assert.equal((await firstTurnEvents()).rowCount,1);
  });
  await grantText(false);
  assert.deepEqual((await api(prefix)).items,history);
  await api(prefix+'/'+history[1].id,{}, {method:'DELETE'});
  assert.deepEqual((await api(prefix)).items.map(v=>v.id),[history[0].id,history[2].id]);
  const {rows:[peer]} = await pool.query('SELECT payload FROM conversation_intro_items WHERE id=$1',[history[2].id]);
  assert.equal(peer.payload.context_disabled,true);
  for (const table of ['role_drafts','role_rehearsals','role_rehearsal_turns','memory_candidates']) {
    assert.equal((await pool.query('SELECT 1 FROM '+table)).rowCount,0,table);
  }
  for (const table of ['characters','conversations','role_commits','character_presentation']) {
    assert.equal((await pool.query('SELECT 1 FROM '+table)).rowCount,1,table);
  }
  assert.ok(!(await pool.query('SELECT payload FROM role_operations')).rows.some(r=>JSON.stringify(r).includes(turn.text)));
  assert.deepEqual(audits,[]);

  await t.test('consent revocation during a model call wins, even after re-enabling before completion', async () => {
    const as = 'bob';
    const textConsent = enabled => api('/privacy/companion-features',{feature:'text',version:'bailian-tencent-v1',enabled},{as});
    const draft = await api('/role-drafts',{origin:'official',template_ref:{template_id,revision}},{as,status:201});
    await textConsent(true);
    const startBody = { expected_rev:draft.rev,opening_ref:draft.opening_ref,declarations:[] };
    const rehearsal = await api('/role-drafts/'+draft.draft_id+'/rehearsals',startBody,{as,status:201});
    const path = '/role-rehearsals/'+rehearsal.rehearsal_id;
    const started = Promise.withResolvers(), gate = Promise.withResolvers();
    config.generate = async () => {
      started.resolve();
      await gate.promise;
      return { text:JSON.stringify({schema:'reply-preview.v1',lines:['迟到的合成内容']}),
        providerRequestId:'synthetic-late',modelVersion:'synthetic-v1' };
    };
    const job = await api(path+'/turns',{draft_rev:draft.rev,expected_version:rehearsal.version,text:'合成延迟输入'},{as,status:202});
    try {
      await Promise.race([started.promise,delay(5000,false,{ref:false}).then(()=>assert.fail('synthetic provider did not start'))]);
      await textConsent(false);
      await textConsent(true);
    } finally { gate.resolve(); }
    let finished;
    for(let i=0;i<60;i++) {
      finished=await api('/role-operations/'+job.operation_id,undefined,{as});
      if(!['RESERVED','RUNNING'].includes(finished.phase)) break;
      await delay(25);
    }
    assert.equal(finished.phase,'FAILED');
    assert.equal(finished.result_ref,undefined);
    assert.equal((await pool.query('SELECT 1 FROM role_call_leases')).rowCount,0);
    await api(path,undefined,{as,status:404});
    assert.equal((await pool.query('SELECT 1 FROM role_rehearsal_turns')).rowCount,0);
    assert.deepEqual((await api('/role-catalog',undefined,{as})).remaining,{creative:10,rehearsal:12});
    assert.deepEqual(audits,[]);
  });
  await t.test('generated and hand-written roles survive review, trial, adjustment and formal chat in distinct email slots', async t=>{
    const as='bob';
    for(const k of ['QIYU_THREE_CHARACTERS','QIYU_THREE_CHARACTER_EMAIL_ROLLOUT']) {
      const previous=process.env[k];process.env[k]='enabled';
      t.after(()=>{if(previous===undefined)delete process.env[k];else process.env[k]=previous;});
    }
    const get=path=>api(path,undefined,{as});
    const post=(path,body,status=200)=>api(path,body,{as,status});
    async function completed(ack) {
      for(let i=0;i<80;i++) {
        const op=await get('/role-operations/'+ack.operation_id);
        if(['RESERVED','RUNNING'].includes(op.phase)){await delay(25);continue;}
        assert.equal(op.phase,'SUCCEEDED',op.error?.code);
        return get(op.result_ref);
      }
      assert.fail('No receipt for the isolated role request');
    }
    const fields={name:'小棠',age_years:30,gender:'female',occupation:'花店店主',relationship_to_user:'朋友',opening:'今天的花开了。'};
    config.generate=async({system})=>({text:JSON.stringify(system.includes('reply-preview.v1')?
      {schema:'reply-preview.v1',lines:['先歇会儿吧。']}:
      {schema:'role-patch.v1',changes:Object.entries(fields).map(([field,value])=>({field,value,op:'set'})),unresolved:[]})});
    await post('/privacy/role-creation',{version:'role-creation-v1',enabled:true});
    const ids=new Set();
    for(const origin of ['generated','custom']) {
      let current=await post('/role-drafts',origin==='generated'?{origin,description:'30岁花店店主'}:
        {origin,fields:{...fields,name:'小叶',opening:'看看窗外。'}},201);
      const root='/role-drafts/'+current.draft_id;
      const target={draft_id:current.draft_id};
      const apply=p=>post('/role-proposals/'+p.proposal_id+'/apply',{base_versions:p.base_versions,accepted_paths:p.changes.map(c=>c.field)});
      if(origin==='generated') {
        const proposal=await completed(await post('/role-proposals',{target,kind:'generate',base_versions:current.base_versions},202));
        current=await apply(proposal);
      } else current=await completed(await post(root+'/review',{expected_rev:current.rev},202));
      assert.equal(current.status,'READY');
      const declarations=[{kind:'creative_rights',version:'v1',accepted:true}];
      const trial=await post(root+'/rehearsals',{declarations,expected_rev:current.rev,opening_ref:current.opening_ref},201);
      const sample=await completed(await post('/role-rehearsals/'+trial.rehearsal_id+'/turns',
        {text:'合成的花店试聊',draft_rev:current.rev,expected_version:trial.version},202));
      const adjusted=await apply(await post('/role-proposals',{target,kind:'tune',instruction:'少讲道理',base_versions:sample.base_versions},201));
      const result=await post(root+'/commit',{mode:origin==='generated'?'carry':'fresh',declarations:[],
        expected_rev:adjusted.rev,opening_ref:adjusted.opening_ref,rehearsal_ref:{id:sample.rehearsal_id,version:sample.version}},201);
      assert.equal(result.carried_turns,origin==='generated'?1:0);
      const v='/conversations/'+result.conversation_id;
      assert.equal((await get(v+'/intro')).items.length,origin==='generated'?3:1);
      const role=await get('/characters/'+result.character_id+'/adjustment-state');
      assert.equal(role.fields.name,origin==='generated'?'小棠':'小叶');
      assert.equal(role.fields.advice,'less');
      assert.ok(role.last_adjustment);
      await post(v+'/messages',{content:{text:'今天有花吗？'}},201);
      assert.equal(prompts.at(-1).role_intro.carried,origin==='generated');
      assert.equal(prompts.at(-1).role_style.advice,'less');
      ids.add(result.character_id);
    }
    assert.equal(ids.size,2);
    assert.equal((await get('/home-bootstrap')).character_management.available_slots,1);
    assert.equal((await get('/role-catalog')).remaining.rehearsal,10);
    // Two requests enter the same local HTTP server. This fixture serializes
    // its single SQL connection, so it cannot certify multi-instance locking.
    const create=()=>post('/role-drafts',{origin:'official',template_ref:{template_id,revision}},201);
    const pending=await Promise.all([create(),create()]);
    const outcomes=await Promise.all(pending.map(async d=>{
      const path='/role-drafts/'+d.draft_id;
      const res=await fetch(host+path+'/commit',{method:'POST',headers:{authorization:'Bearer '+as,
        'content-type':'application/json','idempotency-key':randomUUID()},body:JSON.stringify({mode:'direct',
          declarations:[],expected_rev:d.rev,opening_ref:d.opening_ref})});
      return {path,status:res.status,body:await res.json()};
    }));
    assert.deepEqual(outcomes.map(v=>v.status).sort(),[201,409]);
    const conflict=outcomes.find(v=>v.status===409);
    assert.equal(conflict.body.error.code,'CHARACTER_CAPACITY_REACHED');
    assert.equal((await get(conflict.path)).status,'READY');
    assert.equal((await get('/home-bootstrap')).character_management.available_slots,0);
    assert.deepEqual(audits,[]);
  });
});
