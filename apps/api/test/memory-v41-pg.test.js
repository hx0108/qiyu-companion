'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { randomUUID } = require('node:crypto');
const { PostgresStore, DEVELOPMENT_DATABASE_ACCOUNT_IDS: ids } = require('../src/persistence/postgres-store');
const { createApp, TOKENS } = require('../src/app');
const { SENT_MEMORY_REFS, VERIFY_OUTBOUND } = require('../src/domain/memory-reference-service');
const scope = require('../src/domain/memory-v41-scope');
const { PostgresRepository } = require('../src/persistence/postgres-repository');
const account = ids.acct_dev_alice;
const other = ids.acct_dev_bob;
const cfg = process.env.QIYU_V41_DISPOSABLE_PG;
const run = cfg ? test : test.skip;
let pool, store, api, send, first, open, role, settings;
const sent = [];
let onGenerate;
let clipAll=false;

async function outsideRollout(mode,fn) {
  const plan={QIYU_MEMORY_V41_MODE:mode, QIYU_MEMORY_V41_ACCOUNTS:other,
    QIYU_MEMORY_V41_STAGE:'internal', QIYU_MEMORY_V41_POLICY_VERSION:'pg.synthetic.off'};
  const prior=Object.fromEntries(Object.keys(plan).map(k=>[k,process.env[k]]));
  try {
    for (const [k,v] of Object.entries(plan)) {
      if (mode) process.env[k]=v;
      else delete process.env[k];
    }
    assert.equal(scope.enabled(account),false);
    return await fn();
  } finally {
    for (const [k,v] of Object.entries(prior)) {
      if (v===undefined) delete process.env[k];
      else process.env[k]=v;
    }
  }
}

if (cfg) {
  let server;
  test.after(async()=>{server?.closeAllConnections(); server?.close(); await pool?.end();});
  test.before(async () => {
    const spec = JSON.parse(cfg);
    assert.equal(spec.host, '127.0.0.1');
    assert.match(spec.database,/^qiyu_v41_[a-f0-9]{12}_test$/);
    assert.ok(spec.port>1024 && spec.port!==5432 && spec.port<=65535);
    Object.assign(process.env, {QIYU_MEMORY_V41_MODE:'isolated', QIYU_MEMORY_V41_ACCOUNTS:account,
      QIYU_THREE_CHARACTERS:'enabled', QIYU_THREE_CHARACTER_ACCOUNTS:account,
      QIYU_MEMORY_V3_MODE:'active', QIYU_MEMORY_V3_ACCOUNTS:account,QIYU_MEMORY_V41_RELATIONS:'isolated'});
    pool = new Pool({host:spec.host,database:spec.database,user:'postgres',password:spec.password,
      port:spec.port,max:6,ssl:false,connectionTimeoutMillis:3000});
    const {rows:[r]}=await pool.query("SELECT current_database() AS db, NOT EXISTS(SELECT 1 FROM accounts) AS fresh");
    assert.equal(r.db,spec.database);
    assert.equal(r.fresh,true);
    store = new PostgresStore({pool});
    const generate = async (text,pack) => {
      await pack[VERIFY_OUTBOUND]?.();
      sent.push({text, assets:pack.automatic_assets});
      if (onGenerate) await onGenerate(text,pack);
      const reply = text.includes('第一段') ? '第一段可以改为“负责需求梳理”。' :
        text.includes('第二段') ? '第二段可以改为“完成项目验收”。' :
        text.includes('拆解') ? '先写最难的一句，再检查有没有说明结果。' : '我在听。';
      return {provider:'synthetic',model_version:'synthetic',reply_text:reply,ai_generated:true,
        usage:{input_tokens:6,output_tokens:4},[SENT_MEMORY_REFS]:clipAll?[]:(pack.memory_refs ?? [])};
    };
    server = createApp({store, summaryEnabled:false, mediaStore:{},imageStore:{},emailAuthKey:null,
      replyGenerator:generate,streamingReplyGenerator:{generateStream:async(text,pack,emit)=>{
        const r = await generate(text,pack); await emit(r.reply_text); return r;
      }}});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const url = 'http://127.0.0.1:'+server.address().port;
    api = async (path,body,expected=null,key=randomUUID(),method=body?'POST':'GET')=>{
      const response = await fetch(url+(path.startsWith('/')?path:'/api/v1/'+path),{
        method,body:body?JSON.stringify(body):undefined,
        headers:{authorization:'Bearer '+TOKENS.keys().next().value,'idempotency-key':key,'content-type':'application/json','x-memory-scope':'v4.1'}
      });
      if (response.headers.get('content-type')?.includes('text/event-stream')) return response.text();
      const data = await response.json();
      assert.ok(expected ? response.status===expected : response.ok,path+' '+response.status+' '+data?.error?.code);
      return data;
    };
    const notice = (await api('required-notices')).notices[0];
    await api('required-notices/'+notice.notice_id+'/displayed',{notice_version:notice.notice_version});
    await api('age/declarations',{date_of_birth:'1990-01-01',confirmed_18_plus:true});
    role=(await api('characters',{name:'青禾'})).character.character_id;
    open=async()=> (await api('conversations',{character_id:role})).conversation.conversation_id;
    first=await open();
    send=(text,c=first,stream=false)=>api('conversations/'+c+'/messages',{content:{text},stream});
    settings=body=>api('privacy/automatic-memory',body);
  });
}

run('PG V4.1 notice and grant survive a new request, deny scope replay', async()=>{
  const notice = await settings();
  assert.ok(notice.scope_token);
  assert.equal((await settings()).scope_token,notice.scope_token);
  const body={enabled:true,scope_version:'v4.1',scope_token:notice.scope_token,expected_version:notice.version,
    categories:notice.available_categories};
  const updated = await settings(body);
  assert.ok(updated.enabled);
  assert.deepEqual((await settings()).allowed_categories,body.categories);
  await api('privacy/automatic-memory',body,409);
});

run('PG V4.1 forced RLS isolates every table and keeps a legacy account on the old path',async()=>{
  await store.withAccountTransaction(other,async s=>assert.equal(scope.state(s,other),null));
  const c=await pool.connect();
  try {
    const tables = (await c.query("SELECT relname FROM pg_class WHERE relname LIKE 'memory_v41_%' AND relkind='r' AND relrowsecurity AND relforcerowsecurity")).rows;
    assert.ok(tables.length>=6);
    await new PostgresRepository(c).beginAccountScope(other);
    for (const {relname} of tables) {
      assert.match(relname,/^memory_v41_[a-z_]+$/);
      assert.equal((await c.query('SELECT 1 FROM '+relname)).rowCount,0);
    }
    await assert.rejects(c.query('INSERT INTO memory_v41_scope(account_id) VALUES($1)',[account]),{code:'42501'});
  } finally {await c.query('ROLLBACK'); c.release();}
});

run('PG V4.1 empty model receipt does not add a row, explicit PRAISE persists without training Q8',async()=>{
  const turn=await send('你好',await open());
  const id=turn.assistant_message.message_id;
  const receipt=await api('messages/'+id+'/memory-references',undefined,200);
  assert.deepEqual(receipt.references,[]);
  assert.equal(receipt.message_id,id);
  assert.ok(Number.isInteger(receipt.control_revision));
  await api('messages/'+turn.user_message.message_id+'/memory-references',undefined,404);
  assert.equal((await pool.query('SELECT 1 FROM message_memory_refs WHERE message_id=$1',[id])).rowCount,0);
  await api('messages/'+id+'/feedback',{type:'PRAISE',severity:'LOW'},201);
  const rows=await pool.query('SELECT type FROM message_feedback WHERE message_id=$1 AND account_id=$2',[id,account]);
  assert.deepEqual(rows.rows,[{type:'PRAISE'}]);
  assert.equal((await pool.query("SELECT 1 FROM memory_v41_evidence WHERE payload->>'category'='Q8'")).rowCount,0);
});

run('PG V4.1 chat and SSE retain valid evidence versions after the deferred write',async()=>{
  await send('我喜欢喝咖啡');
  const result=await send('我喜欢喝茶',first,true);
  assert.match(await api(result.stream.stream_url),/message.completed/);
  const check = new PostgresStore({pool});
  await check.withAccountTransaction(account,async s=>{
    const assets = [...s.assets.values()].filter(a=>a.automatic_policy_version==='v4.1');
    assert.equal(assets.length,2);
    for (const a of assets) assert.ok(scope.eligibleTyped(s,a),a.display_text);
  });
  await send('我平时喜欢喝什么？',await open());
  assert.equal(sent.at(-1).assets.length,2);
  await send('我不喜欢喝咖啡了');
  const {rows}=await pool.query("SELECT state,superseded_by,asset_id FROM relationship_assets WHERE value_json->>'fact_key'='user.preference.drink:coffee' ORDER BY created_at");
  assert.deepEqual(rows.map(a=>a.state),['SUPERSEDED','ACTIVE']);
  assert.equal(rows[0].superseded_by,rows[1].asset_id);
});

run('PG V4.1 distinct conversations preserve temporary intervals and reject stale versions', async()=>{
  const c = await open();
  const path='conversations/'+c+'/memory-mode';
  await api(path,{mode:'TEMPORARY',expected_version:0});
  await send('我喜欢喝牛奶',c);
  await send('我喜欢喝什么？',c);
  assert.equal(sent.at(-1).assets.length,0);
  await api(path,{mode:'RESUME',expected_version:0},409);
  await api(path,{mode:'RESUME',expected_version:1});
  await send('我喜欢喝什么？',await open());
  assert.equal(sent.at(-1).assets.some(a=>a.display_text.includes('牛奶')),false);
});

run('PG V4.1 a completed moment has both participants and cannot cross to another character',async()=>{
  await send('帮我改一下简历第一段');
  await send('我们上次一起改了什么？',await open());
  assert.ok(sent.at(-1).assets.some(a=>a.type==='CHAT_MOMENT'));
  const another=(await api('characters',{name:'海风'})).character.character_id;
  const con=(await api('conversations',{character_id:another})).conversation;
  await send('我们上次一起改了什么？',con.conversation_id);
  assert.equal(sent.at(-1).assets.length,0);
});

run('PG V4.1 concurrent visits claim one opportunity and verify only its presentation',async()=>{
  await send('下次来继续改简历第二段');
  const [a,b] = await Promise.all([open(),open()]);
  const replies = await Promise.all([send('我来啦',a),send('我来啦',b)]);
  const asked = replies.filter(r=>!!r.memory_presentation);
  assert.equal(asked.length,1);
  const route='messages/'+asked[0].assistant_message.message_id+'/memory-presentation';
  const receipt=asked[0].memory_presentation;
  await api(route,{...receipt,token:randomUUID()},404);
  assert.equal((await api(route,receipt)).outcome,'PRESENTED');
  assert.equal((await api(route,receipt)).outcome,'PRESENTED');
  assert.equal((await send('我来啦',await open())).memory_presentation,undefined);
});

run('PG V4.1 simultaneous task replies can use a verified feedback item only once',async()=>{
  const c=await open();
  await send('帮我拆解一下工作任务',c);
  await send('刚才你把事情分成两步，对我有用',c);
  const [one,two]=await Promise.all([open(),open()]);
  const at=sent.length;
  let inFlight,answers;
  onGenerate=async (text,pack)=>{
    if (!pack.automatic_assets.some(a=>a.type==='INTERACTION_FEEDBACK')) return;
    const result=await pool.query("SELECT payload FROM memory_v41_attempts WHERE payload->>'kind'='FEEDBACK' AND character_id=$1",[role]);
    inFlight=result.rows[0]?.payload;
  };
  try {answers=await Promise.all([send('帮我梳理任务',one),send('帮我梳理任务',two)]);}
  finally {onGenerate=null;}
  assert.equal(sent.slice(at).filter(x=>x.assets.some(a=>a.type==='INTERACTION_FEEDBACK')).length,1);
  const {rows}=await pool.query("SELECT payload FROM memory_v41_attempts WHERE payload->>'kind'='FEEDBACK' AND character_id=$1",[role]);
  assert.equal(rows.length,1);
  const {outcome,conversation_id,sent_reply_id}=rows[0].payload;
  assert.equal(inFlight?.outcome,'UNKNOWN');
  assert.equal(inFlight.conversation_id,conversation_id);
  assert.equal(outcome,'SENT');
  assert.ok([one,two].includes(conversation_id));
  assert.equal(sent_reply_id,answers[conversation_id===one?0:1].assistant_message.message_id);
});

run('PG V4.1 the same control revision cannot be used to change permissions twice',async()=>{
  const asset=(await api('relationship-assets')).assets.find(a=>a.value.fact_key==='user.preference.drink:tea');
  assert.ok(asset);
  const route='relationship-assets/'+asset.asset_id+'/usage';
  const body={action:'SUPPRESS',expected_version:asset.version,expected_control_revision:(await settings()).control_revision};
  const result=await api(route,body);
  assert.equal(result.usage_state,'SUPPRESSED');
  await api(route,body,409);
  await send('我平时喝什么？',await open());
  assert.equal(sent.at(-1).assets.some(a=>a.asset_id===asset.asset_id),false);
  const list=(await api('memory-controls?character_id='+role)).controls;
  const hold=list.find(c=>c.kind==='SUPPRESS');
  assert.ok(hold);
  await api('memory-controls/'+hold.control_id+'/release',{expected_version:hold.version,expected_control_revision:hold.control_revision});
  await send('我平时喝什么？',await open());
  assert.equal(sent.at(-1).assets.some(a=>a.asset_id===asset.asset_id),true);
});

run('PG V4.1 required Q8 evidence is all-or-nothing across user input, answer and explicit feedback',async()=>{
  const {rows:[feedback]}=await pool.query("SELECT id,payload FROM memory_v41_evidence WHERE payload->>'category'='Q8'");
  assert.equal(feedback.payload.sources.length,3);
  const usable = s => scope.eligibleTyped(s,s.assets.get(feedback.id));
  assert.equal(await store.withAccountTransaction(account,usable),true);
  for (const src of feedback.payload.sources) {
    const client=await pool.connect();
    try {
      await client.query('BEGIN');
      const changed=await client.query('UPDATE messages SET deleted_at=clock_timestamp() WHERE message_id=$1 AND deleted_at IS NULL',[src.id]);
      assert.equal(changed.rowCount,1);
      // Use the actual repository role and loader in this uncommitted test.
      await client.query("SET LOCAL ROLE qiyu_app");
      await client.query("SELECT set_config('app.account_id',$1,true)",[account]);
      const {PostgresRequestStore}=require('../src/persistence/postgres-store');
      const s=await PostgresRequestStore.load(client,account);
      assert.equal(usable(s),false,src.actor+' missing');
      assert.equal([...s.assets.values()].filter(a=>a.type==='CHAT_MOMENT' && scope.eligibleTyped(s,a)).length,1);
    } finally {await client.query('ROLLBACK');client.release();}
  }
  assert.equal(await store.withAccountTransaction(account,usable),true);
});

run('PG V4.1 a user-stated Q6 link reaches a Q5 moment across requests',async()=>{
  await send('我最近的目标是找工作');
  await send('上次一起改简历第一段就是为了找工作');
  const {rows:[edge]}=await pool.query("SELECT payload FROM memory_v41_relations WHERE payload->>'kind'='WORKED_ON'");
  assert.ok(edge);
  await send('我最近在忙什么？',await open());
  assert.deepEqual(sent.at(-1).assets.map(a=>a.asset_id),[edge.payload.from_id,edge.payload.to_id]);
});

run('PG V4.1 Q5 and Q7 with the same target remain independently deletable',async()=>{
  await send('下次来继续改简历第一段');
  const assets=async()=> (await api('relationship-assets')).assets;
  const before=await assets();
  const moment=before.find(a=>a.type==='CHAT_MOMENT' && a.value.checkpoint==='第一段');
  const task=before.find(a=>a.type==='CHAT_CONTINUATION' && a.value.target==='第一段');
  assert.ok(moment && task);
  const remove=async row=>{
    const path='relationship-assets/'+row.asset_id;
    const preview=await api(path+'/deletion-impact');
    assert.equal(preview.affected.assets,1);
    await api(path,{impact_version:preview.impact_version},null,randomUUID(),'DELETE');
  };
  await remove(task);
  assert.ok((await assets()).some(a=>a.asset_id===moment.asset_id));
  await send('上次我们一起改了什么？',await open());
  assert.ok(sent.at(-1).assets.some(a=>a.asset_id===moment.asset_id));
  await remove(moment);
  assert.ok(!(await assets()).some(a=>a.asset_id===moment.asset_id));
  await send('上次我们一起改了什么？',await open());
  assert.equal(sent.at(-1).assets.some(a=>a.type==='CHAT_MOMENT'),false);
  await send('帮我改一下简历第二段');
  const next=await assets();
  const second=next.find(a=>a.type==='CHAT_MOMENT' && a.value.checkpoint==='第二段');
  const pending=next.find(a=>a.type==='CHAT_CONTINUATION' && a.value.target==='第二段');
  assert.ok(second && pending);
  await remove(second);
  assert.ok((await assets()).some(a=>a.asset_id===pending.asset_id));
  assert.equal((await pool.query('SELECT payload FROM memory_v41_continuations WHERE id=$1',[pending.asset_id])).rows[0].payload.task,'OPEN');
});

run('PG V4.1 scoped clear preview survives a request; a rolled back cleanup cannot leak partial changes',async()=>{
  const {rows:[otherRole]}=await pool.query('SELECT character_id FROM characters WHERE account_id=$1 AND character_id<>$2',[account,role]);
  const character_id=otherRole.character_id;
  const con=(await api('conversations',{character_id})).conversation;
  await send('我喜欢喝热茶',con.conversation_id);
  const args={scope:'CHARACTER',character_id};
  const preview=await api('memory-clear/preview',args);
  const body={...args,confirm:true,impact_version:preview.impact_version,preview_token:preview.preview_token};
  assert.equal(preview.affected.assets,1);
  const count=async()=>Number((await pool.query("SELECT count(*) FROM relationship_assets WHERE account_id=$1 AND character_id=$2 AND state='ACTIVE'",[account,character_id])).rows[0].count);
  assert.equal(await count(),1);
  await assert.rejects(store.withAccountTransaction(account,async s=>{
    require('../src/domain/memory-v41-controls').clear(s,s.account(account),body,true);
    await s.flush();
    throw new Error('synthetic commit failure');
  },{lockMemory:true}),/synthetic commit failure/);
  assert.equal(await count(),1);
  await api('memory-clear/commit',body);
  assert.equal(await count(),0);
  assert.equal((await settings()).read_paused,false);
  const controls=(await api('memory-controls?character_id='+character_id)).controls;
  assert.ok(controls.some(c=>c.kind==='ROLE_PAUSE'));
  await send('我平时喝什么？',await open());
  assert.ok(sent.at(-1).assets.some(a=>a.display_text.includes('茶')));
});

run('PG V4.1 prepared multi-thread read preserves an invalid latest stage without reviving a prior stage',async()=>{
  const c=await pool.connect();
  try {
    await c.query('BEGIN');
    const threads=[randomUUID(),randomUUID()];
    for (const [i,id] of threads.entries()) {
      await c.query('INSERT INTO memory_threads(thread_id,account_id,character_id,anchor_digest) VALUES($1,$2,$3,$4)',
        [id,account,role,String(i).repeat(64)]);
    }
    const rows=[];
    for (const [i,thread] of [threads[0],threads[0],threads[1]].entries()) {
      const msg=randomUUID(),asset=randomUUID();
      rows.push({msg,asset});
      await c.query("INSERT INTO messages(message_id,conversation_id,actor,content_ciphertext,retention_expires_at,created_at) "+
        "VALUES($1,$2,'USER',convert_to('合成事件','UTF8'),now()+interval '1 day',now()-make_interval(mins=>$3))",[msg,first,3-i]);
      const value={fact_key:'v2:recent:event:'+String(i).repeat(64),fact_value:'PLANNED'};
      await c.query("INSERT INTO relationship_assets(asset_id,account_id,character_id,type,value_json,display_text,state,activation_actor,"+
        "automatic_policy_version,automatic_source_message_id,valid_until) "+
        "VALUES($1,$2,$3,'PREFERENCE',$4,'合成事件','ACTIVE','SYSTEM','v2',$5,now()+interval '1 day')",[asset,account,role,value,msg]);
      await c.query("INSERT INTO memory_thread_entries(thread_id,account_id,character_id,asset_id,asset_version,message_id,message_version,stage) "+
        "VALUES($1,$2,$3,$4,1,$5,1,'PLANNED')",[thread,account,role,asset,msg]);
    }
    await c.query('SET LOCAL ROLE qiyu_app');
    await c.query("SELECT set_config('app.account_id',$1,true)",[account]);
    const {PostgresRequestStore}=require('../src/persistence/postgres-store');
    const s=await PostgresRequestStore.load(c,account);
    const read=async matchedAssetIds=>(await s.loadMemoryV3Recall({accountId:account,characterId:role,matchedAssetIds})).threads;
    const targets=[rows[0].asset,rows[2].asset];
    assert.deepEqual(await read([]),[]);
    const valid=await read(targets);
    assert.equal(valid.length,2);
    const head=valid.find(x=>x.asset_id===rows[1].asset);
    assert.equal(head.asset_version,'1');
    assert.deepEqual(head.prior_asset_ids,[rows[0].asset]);
    assert.equal((await c.query("SELECT FROM pg_prepared_statements WHERE name='qiyu-memory-v41-recall-v1'")).rowCount,1);
    await c.query('UPDATE messages SET memory_revoked_at=clock_timestamp() WHERE message_id=$1',[rows[1].msg]);
    const changed=await read(targets);
    assert.equal(changed.find(x=>x.asset_id===rows[1].asset).asset_version,null);
    assert.equal(changed.find(x=>x.asset_id===rows[2].asset).asset_version,'1');
  } finally {await c.query('ROLLBACK');c.release();}
});

run('PG V4.1 rescheduling closes the old opportunity before inserting a new revision',async()=>{
  const {rows:[prior]}=await pool.query("SELECT t.id,t.payload,a.version FROM memory_v41_continuations t JOIN relationship_assets a ON a.asset_id=t.id "+
    "WHERE t.character_id=$1 AND t.payload->>'task'='OPEN' AND a.value_json->>'target'='第二段'",[role]);
  assert.ok(prior);
  const route='relationship-assets/'+prior.id+'/continuation-actions';
  const body={action:'RESCHEDULE',expected_version:Number(prior.version),expected_continuation_revision:prior.payload.revision,
    expected_control_revision:(await settings()).control_revision,scheduled_at:new Date(Date.now()+3600000).toISOString()};
  const saved=await api(route,body);
  assert.notEqual(saved.asset_id,prior.id);
  await api(route,body,409);
  await store.withAccountTransaction(account,async s=>{
    const p=scope.state(s,account);
    assert.equal(s.assets.get(prior.id).superseded_by,saved.asset_id);
    assert.equal(s.assets.get(prior.id).state,'SUPERSEDED');
    assert.equal(p.continuations.get(prior.id).opportunity,'CLOSED');
    assert.equal(p.continuations.get(prior.id).task,'SUPERSEDED');
    assert.equal(p.continuations.get(saved.asset_id).start,Date.parse(body.scheduled_at));
    assert.equal(p.continuations.get(saved.asset_id).opportunity,'WAITING');
    assert.equal(scope.eligibleTyped(s,s.assets.get(saved.asset_id)),true);
  });
});

run('PG V4.1 provider checks see committed mode changes while a rolled back change stays invisible',async()=>{
  const c=await open();
  const info=await store.withAccountTransaction(account,async s=>({
    accountId:account,characterId:role,conversationId:c,characterVersion:s.characters.get(role).version,
    revocationEpoch:s.account(account).revocation_epoch,realtimeContextVersion:s.account(account).realtime_context_version
  }));
  assert.ok(info.realtimeContextVersion!=null);
  assert.equal(await store.checkRealtimeAccess(info),true);
  await assert.rejects(store.withAccountTransaction(account,async s=>{
    scope.setMode(s,s.account(account),s.conversations.get(c),{mode:'TEMPORARY',expected_version:0});
    await s.flush();
    throw new Error('synthetic rollback');
  },{lockMemory:true}),/synthetic rollback/);
  assert.equal(await store.checkRealtimeAccess(info),true);
  await api('conversations/'+c+'/memory-mode',{mode:'TEMPORARY',expected_version:0});
  await assert.rejects(store.checkRealtimeAccess(info),{code:'REALTIME_CONTEXT_CHANGED'});
});

run('PG V4.1 activation without complete proof is rejected at commit',async()=>{
  const c=await pool.connect();
  try {
    await new PostgresRepository(c).beginAccountScope(account);
    await c.query("INSERT INTO relationship_assets(account_id,character_id,type,value_json,display_text,state,activation_actor,"+
      "automatic_policy_version,automatic_source_message_id,valid_until) "+
      "SELECT $1,$2,'CHAT_MOMENT',$3,'合成经历','ACTIVE','SYSTEM','v4.1',message_id,now()+interval '1 day' "+
      "FROM messages WHERE conversation_id=$4 AND actor='USER' LIMIT 1",
      [account,role,{fact_key:'moment:test:unknown',fact_value:'DISCUSSED',semantic_domain:'CHAT_INTERACTION'},first]);
    await assert.rejects(c.query('SET CONSTRAINTS v41_activation IMMEDIATE'),{code:'23514'});
  } finally {await c.query('ROLLBACK');c.release();}
});

run('PG V4.1 deleting coffee blocks its source text without losing tea from the same sentence',async()=>{
  const {rows:[otherRole]}=await pool.query('SELECT character_id FROM characters WHERE account_id=$1 AND character_id<>$2',[account,role]);
  const character_id=otherRole.character_id;
  const controls=(await api('memory-controls?character_id='+character_id)).controls;
  const hold=controls.find(c=>c.kind==='ROLE_PAUSE');
  await api('memory-controls/'+hold.control_id+'/release',{expected_version:hold.version,expected_control_revision:hold.control_revision});
  const con=async()=> (await api('conversations',{character_id})).conversation.conversation_id;
  const c=await con();
  const statement=await send('茶和咖啡我都喜欢。',c);
  const source=statement.user_message.message_id;
  const {rows}=await pool.query("SELECT asset_id,value_json FROM relationship_assets WHERE state='ACTIVE' AND automatic_source_message_id=$1",[source]);
  assert.equal(rows.length,2);
  const tea=rows.find(a=>a.value_json.object==='茶');
  const coffee=rows.find(a=>a.value_json.object==='咖啡');
  const path='relationship-assets/'+coffee.asset_id;
  const preview=await api(path+'/deletion-impact');
  assert.equal(preview.affected.assets,1);
  await api(path,{impact_version:preview.impact_version},null,randomUUID(),'DELETE');
  await store.withAccountTransaction(account,async s=>{
    const message=s.messages.get(source);
    assert.equal(message.memory_turn.context_blocked,true);
    assert.equal(scope.eligibleTyped(s,s.assets.get(tea.asset_id)),true);
    assert.equal(scope.state(s,account).evidence.get(tea.asset_id).sources[0].version,message.source_version);
    assert.equal(scope.readableAsset(s,s.assets.get(coffee.asset_id)),false);
    assert.equal(require('../src/domain/memory-v41-controls').historyFilter(s,s.account(account),s.conversations.get(c))(message),false);
  });
  await send('我平时喜欢喝什么？',await con());
  assert.deepEqual(sent.at(-1).assets.map(a=>a.asset_id),[tea.asset_id]);
  assert.equal(JSON.stringify(sent.at(-1).assets).includes('咖啡'),false);
});

run('T78 PG16 restores a real synthetic archive offline, replays revocation and rejects a pre-clear task',async t=>{
  const {restore,replay}=require('../../../development/memory-v41/restore.cjs');
  const character_id=(await api('characters',{name:'晓雾'})).character.character_id;
  const c=(await api('conversations',{character_id})).conversation.conversation_id;
  const fresh=(await api('conversations',{character_id})).conversation.conversation_id;
  await send('我喜欢喝气泡水',c);
  await send('下次来继续改简历第二段',c);
  const {rows:[evidence]}=await pool.query("SELECT id,payload FROM memory_v41_evidence WHERE character_id=$1 AND payload->>'category'='Q7'",[character_id]);
  assert.ok(evidence);
  const old=await store.withAccountTransaction(account,async s=>{
    const user=s.messages.get(evidence.payload.sources[0].id);
    const reply=[...s.messages.values()].find(m=>m.actor==='ASSISTANT' && m.memory_turn?.source_id===user.message_id);
    assert.ok(reply);
    return structuredClone({user,reply});
  });
  const controlOnly=randomUUID();
  await new PostgresRepository(pool).seedDevelopmentAccount(controlOnly,randomUUID());
  await pool.query("UPDATE accounts SET automatic_memory_enabled=true, automatic_memory_preference_source='USER',"+
    " automatic_memory_preference_version=1 WHERE account_id=$1",[controlOnly]);
  await pool.query(`INSERT INTO memory_v41_scope(account_id,grant_version,categories,category_grants)
    VALUES($1,1,ARRAY['Q1','Q2'],'{"Q1":1,"Q2":1}')`,[controlOnly]);
  const temp=await open();
  const target=await restore(JSON.parse(cfg),pool);
  t.after(()=>target.pool.end());
  await pool.query(`UPDATE memory_v41_scope SET grant_version=2,categories=ARRAY['Q1'],category_grants='{"Q1":1}',
    paused=true,revision=1,boundary=1,lock_version=lock_version+1 WHERE account_id=$1`,[controlOnly]);
  await pool.query(`UPDATE memory_v41_scope SET grant_version=3,categories=ARRAY['Q1','Q2'],category_grants='{"Q1":1,"Q2":3}',
    revision=2,boundary=2,lock_version=lock_version+1 WHERE account_id=$1`,[controlOnly]);
  assert.equal((await pool.query('SELECT 1 FROM deletion_jobs WHERE account_id=$1',[controlOnly])).rowCount,0);
  await api('conversations/'+temp+'/memory-mode',{mode:'TEMPORARY',expected_version:0});
  const ids=async db=>(await db.query("SELECT asset_id FROM relationship_assets WHERE character_id=$1 AND state='ACTIVE' ORDER BY asset_id",[character_id])).rows;
  const active=await ids(pool);
  assert.equal(active.length,2);
  assert.deepEqual(await ids(target.pool),active);
  const args={scope:'CHARACTER',character_id};
  const preview=await api('memory-clear/preview',args);
  const cleared=await api('memory-clear/commit',{...args,confirm:true,impact_version:preview.impact_version,preview_token:preview.preview_token});
  assert.deepEqual(await ids(pool),[]);
  // A recovery worker cannot depend on the source API's rollout config.
  // Observe the restored task before the separate control reconciliation.
  await outsideRollout(null,async()=>{
    const {loadLedgerJobs,replayIntoStore}=require('../scripts/run-deletion-ledger-replay');
    const ledgerJobs=(await loadLedgerJobs(pool)).filter(job=>cleared.deletion_jobs.some(j=>j.deletion_job_id===job.deletion_job_id));
    assert.equal(ledgerJobs.length,cleared.deletion_jobs.length);
    const report=await replayIntoStore({targetStore:target,ledgerJobs,apply:true});
    assert.deepEqual(report.skipped,[]);
    assert.deepEqual(await ids(target.pool),[]);
    const {rows:[task]}=await target.pool.query('SELECT payload FROM memory_v41_continuations WHERE id=$1',[evidence.id]);
    assert.equal(task.payload.task,'CANCELLED');
    assert.equal(task.payload.opportunity,'CLOSED');
  });
  for (let i=0;i<2;i++) {
    const jobs=await outsideRollout(null,()=>replay(store,target));
    assert.ok(cleared.deletion_jobs.every(job=>jobs.includes(job.deletion_job_id)));
    const {rows:[restored]}=await target.pool.query('SELECT categories,category_grants,paused FROM memory_v41_scope WHERE account_id=$1',[controlOnly]);
    assert.deepEqual(restored,{categories:['Q1'],category_grants:{Q1:1},paused:true});
    const {rows:[mode]}=await target.pool.query('SELECT payload FROM memory_v41_modes WHERE id=$1',[temp]);
    assert.equal(mode.payload.mode,'TEMPORARY');
    const restarted=new PostgresStore({pool:target.pool});
    await restarted.withAccountTransaction(account,async s=>{
      const a=s.account(account);
      const p=scope.state(s,account);
      assert.equal(scope.snapshot(s,a,s.conversations.get(c)).readable,false);
      assert.equal(p.continuations.get(evidence.id).opportunity,'CLOSED');
      assert.ok([...s.assets.values()].some(row=>row.character_id===role && scope.readableAsset(s,row)));
      const stale=require('../src/domain/memory-v41-write');
      stale.publish(s,a,s.conversations.get(c),old.user,old.reply,old.user.memory_turn);
      assert.equal(stale.activeRows(s,account,character_id).length,0);
      const pack={character:s.characters.get(character_id),confirmed_assets:[]};
      assert.equal(require('../src/domain/memory-v41-interactions').reservePrompt(s,a,s.conversations.get(fresh),'我来啦',pack),null);
    },{lockMemory:true});
    assert.deepEqual(await ids(target.pool),[]);
  }
  t.diagnostic('PG16 pg_dump -Fc / pg_restore in a new template0 database. Synthetic loopback data only.');
});

run('PG V4.1 regrant cannot resurrect a stale preference, a fresh statement may replace it',async()=>{
  const grant=async allowed=>{
    const notice=await settings();
    await settings({enabled:true,expected_version:notice.version,scope_token:notice.scope_token,scope_version:'v4.1',
      categories:notice.available_categories.filter(allowed)});
  };
  const key='user.preference.drink:tea';
  const {rows:[tea]}=await pool.query("SELECT e.id,e.payload FROM memory_v41_evidence e JOIN relationship_assets a ON a.asset_id=e.id "+
    "WHERE a.value_json->>'fact_key'=$1 AND a.state='ACTIVE' AND a.character_id=$2",[key,role]);
  await grant(q=>q!==tea.payload.category);
  await grant(()=>true);
  const ready=s=>scope.eligibleTyped(s,s.assets.get(tea.id));
  assert.equal(await store.withAccountTransaction(account,ready),false);
  await send('我喜欢喝茶');
  const {rows}=await pool.query("SELECT asset_id FROM relationship_assets WHERE value_json->>'fact_key'=$1 AND state='ACTIVE' AND character_id=$2",[key,role]);
  assert.equal(rows.length,1);
  assert.notEqual(rows[0].asset_id,tea.id);
  assert.equal(await store.withAccountTransaction(account,s=>scope.eligibleTyped(s,s.assets.get(rows[0].asset_id))),true);
});

run('PG V4.1 chat loads role-scoped state in one query, administration retains the full account',async t=>{
  const c=await pool.connect();
  try {
    await new PostgresRepository(c).beginAccountScope(account);
    const {PostgresRequestStore}=require('../src/persistence/postgres-store');
    const s=await PostgresRequestStore.load(c,account,{lockDailyUsage:true,shareGrantScope:{conversationId:first}});
    const p=scope.state(s,account);
    assert.ok(p.evidence.size);
    assert.ok([...p.evidence.values()].every(x=>x.character_id===role));
    assert.ok((await c.query("SELECT FROM pg_prepared_statements WHERE name='qiyu-memory-v41-role-v1'")).rowCount);
    const adapter=require('../src/persistence/postgres-memory-v41');
    const groups={role:[],account:[]};
    for (let i=0;i<42;i++) {
      const narrow=i%2===0;
      const samples=narrow?groups.role:groups.account;
      const sample={roundTrips:0};
      const client={query:async q=>{
        sample.roundTrips++;
        const start=performance.now();
        const result=await c.query(q);
        sample.query=performance.now()-start;
        sample.rows=result.rowCount;
        sample.bytes=Buffer.byteLength(JSON.stringify(result.rows));
        return result;
      }};
      const target={client,accountId:account,account:()=>s.account(account),messages:new Map(s.messages),conversations:s.conversations};
      const start=performance.now();
      await adapter.load(target,narrow?first:undefined);
      sample.elapsed=performance.now()-start;
      assert.equal(sample.roundTrips,1);
      if (i>=2) samples.push(sample);
    }
    const report={source:'isolated PG16, synthetic snapshot, one warm-up per path, no provider'};
    for (const [key,values] of Object.entries(groups)) {
      const ms=(k,n)=>+values.map(v=>v[k]).sort((a,b)=>a-b)[n].toFixed(2);
      report[key]={samples:values.length,rows:values[0].rows,json_bytes:values[0].bytes,round_trips:values[0].roundTrips,
        query_p50_ms:ms('query',9),query_p95_ms:ms('query',18),adapter_p50_ms:ms('elapsed',9),adapter_p95_ms:ms('elapsed',18)};
    }
    assert.ok(report.role.rows<report.account.rows);
    t.diagnostic(JSON.stringify(report));
  } finally {await c.query('ROLLBACK'); c.release();}
});

run('PG V4.1 archive preserves role metadata and a soft delete purges only the deleted role',async()=>{
  const c=await pool.connect();
  try {
    await new PostgresRepository(c).beginAccountScope(account);
    const counts=async()=>{
      const results=[];
      for (const key of ['modes','controls','evidence','attempts','continuations','relations']) {
        const sql='SELECT count(*) FILTER (WHERE character_id=$1)::int AS mine,count(*) FILTER (WHERE character_id<>$1)::int AS others '+
          'FROM memory_v41_'+key+' WHERE account_id=$2';
        results.push((await c.query(sql,[role,account])).rows[0]);
      }
      return results;
    };
    const before=await counts();
    assert.ok(before.every(row=>row.mine>0));
    assert.ok(before.some(row=>row.others>0));
    await c.query("UPDATE characters SET status='ARCHIVED',active_slot=NULL WHERE account_id=$1 AND character_id=$2",[account,role]);
    assert.deepEqual(await counts(),before);
    await c.query("UPDATE characters SET status='DELETED',deleted_at=clock_timestamp() WHERE account_id=$1 AND character_id=$2",[account,role]);
    assert.deepEqual(await counts(),before.map(row=>({...row,mine:0})));
  } finally {await c.query('ROLLBACK');c.release();}
});

run('PG V4.1 Q3 consecutive stages preserve evidence and Q5 names do not require a fabricated second source',async()=>{
  await api('proactive-preferences',{timezone_offset_minutes:480},null,randomUUID(),'PUT');
  const c=await open();
  const checkProgress=async (expected,count)=>{
    await store.withAccountTransaction(account,async s=>{
      assert.equal(s.account(account).memory_timezone_offset_minutes,480,'timezone confirmation lost');
      const p=scope.state(s,account);
      const rows=[...s.assets.values()].filter(a=>a.character_id===role && a.display_text?.includes('星云') &&
        a.state==='ACTIVE' && p.evidence.get(a.asset_id)?.category==='Q3');
      assert.equal(rows.length,1,'active Q3 count '+expected);
      assert.equal(rows[0].value.event.progress,expected);
      const sources=p.evidence.get(rows[0].asset_id).sources;
      assert.equal(sources.length,count);
      assert.deepEqual(sources.map(src=>src.version),sources.map(src=>s.messages.get(src.id)?.source_version));
      assert.ok(scope.eligibleTyped(s,rows[0]),'Q3 ineligible '+expected);
    });
  };
  await send('我下周一星云一面',c);
  await checkProgress('SCHEDULED',1);
  await send('面完了，还没消息',c);
  await checkProgress('RESULT_PENDING',2);
  await send('星云面试进展怎么样了？',await open());
  assert.ok(sent.at(-1).assets.some(a=>a.display_text.includes('星云')), 'Q3 progress missing from recall');
  await send('我们把周五晚上叫放空时间',c);
  await store.withAccountTransaction(account,async s=>{
    const evidence=scope.state(s,account).evidence;
    const match=(category,predicate)=>[...s.assets.values()].find(a=>a.character_id===role &&
      a.state==='ACTIVE' && evidence.get(a.asset_id)?.category===category && predicate(a));
    const stage=match('Q3',a=>a.value.event?.progress==='RESULT_PENDING' && a.display_text.includes('星云'));
    const ritual=match('Q5',a=>a.display_text.includes('放空时间'));
    for (const [asset,count] of [[stage,2],[ritual,1]]) {
      assert.ok(asset);
      assert.equal(evidence.get(asset.asset_id).sources.length,count);
      assert.equal(scope.eligibleTyped(s,asset),true);
    }
  });
});

run('T26 PG V4.1 daily restrictions have a local cutoff and do not reverse the underlying preference',async()=>{
  await api('proactive-preferences',{timezone_offset_minutes:480},null,randomUUID(),'PUT');
  const c=await open();
  await send('我喜欢喝咖啡',c);
  const result=await send('今天不想喝咖啡',c);
  const keys=async()=>store.withAccountTransaction(account,async s=>{
    const current=key=>[...s.assets.values()].find(row=>row.character_id===role && row.value?.fact_key===key &&
      scope.eligibleTyped(s,row));
    const day=current('restriction.drink:coffee:TODAY');
    const coffee=current('user.preference.drink:coffee');
    const tea=current('user.preference.drink:tea');
    assert.ok(day && coffee && tea);
    assert.equal(day.value.fact_value,'avoid');
    assert.equal(day.value.daypart,'TODAY');
    assert.equal(day.automatic_source_message_id,result.user_message.message_id);
    assert.equal(scope.state(s,account).evidence.get(day.asset_id).sources.length,1);
    const at=Date.parse(s.messages.get(day.automatic_source_message_id).created_at);
    const midnight=(Math.floor((at+480*60000)/86400000)+1)*86400000-480*60000;
    assert.equal(Date.parse(day.valid_until),midnight);
    return {coffee,day,tea};
  });
  const {coffee,day,tea}=await keys();
  assert.equal(coffee.value.fact_value,'like');
  await send('今晚推荐什么喝的？',await open());
  const selected=sent.at(-1).assets.map(row=>row.asset_id);
  assert.ok(selected.includes(tea.asset_id));
  assert.ok(selected.includes(day.asset_id));
  assert.ok(!selected.includes(coffee.asset_id));
  await send('不喜欢喝咖啡了',c);
  const updated=await keys();
  assert.equal(updated.coffee.value.fact_value,'dislike');
  assert.equal(updated.tea.asset_id,tea.asset_id);
});

run('T60 PG V4.1 two independent evaluations rank only one new opportunity and keep the old use receipt',async t=>{
  const flag='QIYU_MEMORY_V41_FEEDBACK_RANKING',old=process.env[flag];
  process.env[flag]='isolated';
  t.after(()=>{if(old===undefined)delete process.env[flag];else process.env[flag]=old;});
  const c=await open();
  await send('帮我拆解论文任务',c);
  const response=await send('刚才你把事情分成两步，对我有用',c);
  const result=await send('这一堆事从哪儿下手',await open());
  const feedback=sent.at(-1).assets.filter(a=>a.type==='INTERACTION_FEEDBACK');
  assert.equal(feedback.length,1);
  assert.match(feedback[0].display_text,/本轮可优先尝试分步说明/u);
  const receipts=await api('messages/'+result.assistant_message.message_id+'/memory-references');
  assert.deepEqual(receipts.references.filter(r=>r.available).map(r=>r.id),[feedback[0].asset_id]);
  await store.withAccountTransaction(account,async s=>{
    const p=scope.state(s,account);
    const a=s.assets.get(feedback[0].asset_id);
    assert.equal(a.automatic_source_message_id,response.user_message.message_id);
    assert.doesNotMatch(a.display_text,/本轮可优先/u);
    assert.equal([...p.attempts.values()].filter(v=>v.kind==='FEEDBACK' && v.outcome==='SENT').length,2);
  });
  await send('这一堆事从哪儿下手',await open());
  assert.ok(!sent.at(-1).assets.some(a=>a.type==='INTERACTION_FEEDBACK'));
});

run('T72 PG V4.1 busy archive preserves the opportunity, real archive closes it, explicit renewal alone permits asking',async()=>{
  const {transition}=require('../src/production/email-character-archive');
  const c=await open();
  const title='下次继续改简历项目经历';
  await send(title,c);
  const latest=()=>store.withAccountTransaction(account,async s=>{
    const row=[...s.assets.values()].find(a=>a.character_id===role && a.type==='CHAT_CONTINUATION' &&
      a.state==='ACTIVE' && a.value.target==='项目经历');
    assert.ok(row);
    return structuredClone(scope.state(s,account).continuations.get(row.asset_id));
  });
  const change=(action,busy=false)=>store.withAccountTransaction(account,async s=>{
    const sessions=busy?new Map([['call',{accountId:account,conversationId:c,closed:false}]]):new Map();
    return transition({store:s,body:{expected_version:s.characters.get(role).version},
      realtimeRegistry:{sessions},url:{pathname:'/api/v1/characters/'+role+'/'+action}},
      account,3,new Map(),(status,code)=>Object.assign(new Error(code),{status,code}));
  },{lockMemory:true});
  const before=await latest();
  assert.equal(before.opportunity,'WAITING');
  await assert.rejects(change('archive',true),{code:'CHARACTER_BUSY'});
  assert.deepEqual(await latest(),before);
  assert.equal((await change('archive')).status,'ARCHIVED');
  const closed=await latest();
  assert.equal(closed.task,'OPEN');
  assert.equal(closed.opportunity,'CLOSED');
  assert.equal(closed.revision,before.revision+1);
  await change('archive');
  assert.deepEqual(await latest(),closed);
  assert.equal((await change('restore')).status,'ACTIVE');
  assert.equal((await send('我回来啦',await open())).memory_presentation,undefined);
  await send(title,await open());
  const renewed=await latest();
  assert.notEqual(renewed.id,closed.id);
  assert.equal(renewed.opportunity,'WAITING');
  const asked=await send('我回来啦',await open());
  assert.ok(asked.memory_presentation);
  assert.match(asked.assistant_message.text,/项目经历/u);
  assert.equal((await send('我回来啦',await open())).memory_presentation,undefined);
});

run('T23 PG V4.1 independent Q2 proofs rotate on withdrawal without extending deadlines or changing the fact id',async()=>{
  const chats=[await open(),await open(),await open()];
  const read=async()=> (await pool.query("SELECT a.asset_id,a.version,a.automatic_source_message_id AS source,a.valid_until,"+
    "a.display_text,e.payload FROM relationship_assets a JOIN memory_v41_evidence e ON a.asset_id=e.id "+
    "WHERE a.character_id=$1 AND a.state='ACTIVE' AND a.value_json->>'fact_key'='user.preference.drink:lemon_water'",[role])).rows;
  const drop=async(index,affected)=>{
    const path='conversations/'+chats[index];
    const preview=await api(path+'/deletion-impact');
    assert.equal(preview.affected.assets,affected);
    await api(path,{impact_version:preview.impact_version},null,randomUUID(),'DELETE');
  };
  const a=await send('我爱喝柠檬水',chats[0]);
  const [first]=await read();
  assert.equal(first.source,a.user_message.message_id);
  const accepted=await send('我喜欢喝柠檬水',chats[1],true);
  assert.match(await api(accepted.stream.stream_url),/message.completed/);
  const [second]=await read();
  assert.equal(second.asset_id,first.asset_id);
  assert.equal(second.payload.alternatives?.length,1);
  assert.equal(second.payload.alternatives[0].id,first.source);
  assert.notEqual(second.source,first.source);
  const q=await open(),qkey=randomUUID();
  const ask=(key,expected)=>api('conversations/'+q+'/messages',{content:{text:'我喜欢喝什么？'},stream:false},expected,key);
  const secondRef=(await ask(qkey,201)).assistant_message.message_id;
  const includesLemon=async id=>(await api('messages/'+id+'/memory-references')).references.some(
    r=>r.id===first.asset_id && r.available);
  assert.equal(await includesLemon(secondRef),true);
  await assert.rejects(pool.query("UPDATE memory_v41_evidence SET payload=jsonb_set(payload,'{alternatives,0,until}',"+
    "to_jsonb('2099-01-01T00:00:00Z'::text)) WHERE id=$1",[first.asset_id]),{code:'23514'});
  const c=await send('我喜欢柠檬水',chats[2]);
  assert.equal((await read())[0].source,c.user_message.message_id);
  const ckey=randomUUID(),thirdRef=(await ask(ckey,201)).assistant_message.message_id;
  assert.equal(await includesLemon(thirdRef),true);
  assert.equal((await ask(qkey,201)).assistant_message.message_id,secondRef);
  await drop(1,0);
  const revoked=async id=>(await pool.query('SELECT memory_revoked_at IS NOT NULL AS revoked FROM messages WHERE message_id=$1',[id])).rows[0].revoked;
  assert.equal(await revoked(secondRef),true);
  assert.equal((await ask(qkey,410)).error.code,'CONTENT_REVOKED');
  assert.equal(await revoked(thirdRef),false);
  assert.equal((await ask(ckey,201)).assistant_message.message_id,thirdRef);
  assert.equal((await read())[0].payload.alternatives.length,1);
  await drop(2,0);
  assert.equal(await revoked(thirdRef),true);
  assert.equal((await ask(ckey,410)).error.code,'CONTENT_REVOKED');
  const only=await read();
  assert.equal(only.length,1);
  assert.equal(only[0].asset_id,first.asset_id);
  assert.equal(only[0].source,first.source);
  assert.equal(only[0].display_text,first.display_text);
  assert.equal(+only[0].valid_until,+first.valid_until);
  assert.ok(Number(only[0].version)>Number(second.version));
  await send('我喜欢喝什么？',await open());
  assert.ok(sent.at(-1).assets.some(row=>row.asset_id===first.asset_id));
  await drop(0,1);
  assert.equal((await read()).length,0);
});

run('T23 PG dormant deletion loads all proofs only for cleanup and keeps unrelated model reads closed',async()=>{
  const chats=[await open(),await open(),await open()];
  const sources=[];
  for (const c of chats) sources.push((await send('我喜欢喝美式',c)).user_message.message_id);
  const read=async()=> (await pool.query("SELECT a.asset_id,a.automatic_source_message_id AS source,e.payload "+
    "FROM relationship_assets a JOIN memory_v41_evidence e ON e.id=a.asset_id "+
    "WHERE a.character_id=$1 AND a.state='ACTIVE' AND a.value_json->>'object'='美式'",[role])).rows;
  const [original]=await read();
  assert.equal(original.source,sources[2]);
  assert.equal(original.payload.alternatives.length,2);
  for (const [index,mode] of [[1,'rollout'],[2,'off']]) {
    await outsideRollout(mode,async()=>{
      await store.withAccountTransaction(account,async s=>{
        assert.equal(scope.dormant(s,account),true);
        assert.equal(s.memoryV41State?.has(account),undefined);
      });
      await store.withAccountTransaction(account,async s=>{
        const row=s.assets.get(original.asset_id);
        assert.ok(s.memoryV41State.get(account).evidence.has(original.asset_id));
        assert.equal(scope.state(s,account),null);
        assert.equal(scope.eligibleTyped(s,row),false);
        assert.equal(scope.readableAsset(s,row),false);
        const current=scope.snapshot(s,s.account(account),s.conversations.get(chats[0]));
        assert.equal(current.readable,false);
        assert.equal(current.writable,false);
      },{memoryDeletionScope:true});
      const path='conversations/'+chats[index];
      const preview=await api(path+'/deletion-impact');
      assert.equal(preview.affected.assets,0);
      await api(path,{impact_version:preview.impact_version},null,randomUUID(),'DELETE');
      assert.deepEqual((await api('memory-recall')).assets,[]);
      const [kept]=await read();
      assert.equal(kept.asset_id,original.asset_id);
      assert.equal(kept.payload.alternatives.length,2-index);
      assert.equal(kept.source,index===1?sources[2]:sources[0]);
    });
  }
  assert.ok((await api('memory-recall')).assets.some(a=>a.asset_id===original.asset_id));
  await api('conversations/'+chats[0],undefined,null,randomUUID(),'DELETE');
  assert.deepEqual(await read(),[]);
});

run('T23 PG V4.1 deleting a correction retires both versions and never rewrites the previous receipt',async()=>{
  const corrected=await open();
  await send('我喜欢喝拿铁',await open());
  await send('我爱喝拿铁',await open());
  await send('我不喜欢喝拿铁了',corrected);
  const read=async()=> (await pool.query("SELECT a.state,e.payload->>'stopped' AS stopped FROM relationship_assets a "+
    "JOIN memory_v41_evidence e ON a.asset_id=e.id WHERE a.character_id=$1 AND a.value_json->>'object'='拿铁' "+
    "ORDER BY a.created_at",[role])).rows;
  assert.deepEqual(await read(),[{state:'SUPERSEDED',stopped:'CHANGED'},{state:'ACTIVE',stopped:null}]);
  const path='conversations/'+corrected;
  const preview=await api(path+'/deletion-impact');
  assert.equal(preview.affected.assets,2);
  await api(path,{impact_version:preview.impact_version},null,randomUUID(),'DELETE');
  assert.deepEqual(await read(),[{state:'DELETED',stopped:'CHANGED'},{state:'DELETED',stopped:'DELETED'}]);
  await send('我喜欢喝什么？',await open());
  assert.ok(!sent.at(-1).assets.some(a=>a.value?.object==='拿铁'));
});

run('T70 PG V4.1 verified empty receipt persists loss counts only, with no phantom references',async()=>{
  const c=await open();
  let result;
  clipAll=true;
  try { result=await send('我喜欢喝什么？',c); } finally {clipAll=false;}
  const id=result.assistant_message.message_id;
  const {rows:[saved]}=await pool.query("SELECT memory_turn->'recall_delivery' AS d FROM messages WHERE message_id=$1",[id]);
  assert.ok(saved.d?.selected>0);
  assert.deepEqual(saved.d,{v:1,stage:'SYNC',outcome:'VERIFIED',selected:saved.d.selected,sent:0,clipped:saved.d.selected});
  const receipt=await api('messages/'+id+'/memory-references');
  assert.deepEqual(receipt.references,[]);
  assert.doesNotMatch(JSON.stringify([result,receipt]),/recall_delivery|clipped/);
});

run('PG V4.1 domestic rollout separates registration, category limits and account consent across reloads',async t=>{
  for(const [key,value] of Object.entries({QIYU_MEMORY_V41_MODE:'rollout',QIYU_MEMORY_V41_STAGE:'internal',
      QIYU_MEMORY_V41_POLICY_VERSION:'pg.synthetic.1',QIYU_MEMORY_V41_WRITE_CATEGORIES:'Q2'})){
    const old=process.env[key];
    t.after(()=>{ if(old===undefined)delete process.env[key];else process.env[key]=old; });
    process.env[key]=value;
  }
  const before=await settings();
  assert.ok(before.allowed_categories.includes('Q2'));
  assert.equal(scope.enabled(account),true);
  assert.equal(scope.enabled(other),false);
  const c=await open();
  const a=await send('我喜欢摄影',c);
  const b=await send('我们把周五晚上叫放空时间',c);
  const from=async id=>(await pool.query('SELECT count(*)::int AS n FROM relationship_assets WHERE automatic_source_message_id=$1',[id])).rows[0].n;
  assert.equal(await from(a.user_message.message_id),1);
  assert.equal(await from(b.user_message.message_id),0);
  const stream=await send('我喜欢羽毛球',c,true);
  process.env.QIYU_MEMORY_V41_POLICY_VERSION='pg.synthetic.2';
  await api(stream.stream.stream_url,undefined,409);
  assert.equal(await from(stream.user_message.message_id),0);
  process.env.QIYU_MEMORY_V41_WRITE_CATEGORIES='';
  const suppressed=await send('我喜欢游泳',c);
  assert.equal(await from(suppressed.user_message.message_id),0);
  assert.deepEqual((await settings()).allowed_categories,before.allowed_categories);
});

run('PG V4.1 pause during generation invalidates the outbound ticket and leaves no new fact',async()=>{
  const pref=await settings();
  const c=await open();
  onGenerate=async()=>{await settings({enabled:true,read_paused:true,expected_version:pref.version});};
  try {await api('conversations/'+c+'/messages',{content:{text:'我喜欢喝豆浆'}},409);}
  finally {onGenerate=null;}
  assert.equal((await settings()).read_paused,true);
  assert.equal((await pool.query("SELECT 1 FROM relationship_assets WHERE value_json->>'fact_key'='user.preference.drink:soy_milk'")).rowCount,0);
});
