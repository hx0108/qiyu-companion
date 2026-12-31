'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {Readable,PassThrough}=require('node:stream');
const {session}=require('./support/memory-v41-session');
const controls=require('../src/domain/memory-v41-controls');
const {journalSourceResolver}=require('../src/domain/interaction-journal-sources');
const {resolveShareSource}=require('../src/domain/companion-share-grants');
const {createEmailInteractionServer}=require('../src/production/email-interaction-server');

async function legacy(t) {
  const s=await session(t);
  delete process.env.QIYU_MEMORY_V41_MODE;
  s.store.memoryV41State?.clear();
  const path='conversations/'+s.first.conversation_id+'/messages';
  const submit=()=>s.request(path,{content:{text:'我参加了社区读书会'}},'POST','legacy');
  const {status,data}=await submit();
  assert.equal(status,201);
  const user=s.store.messages.get(data.user_message.message_id);
  const reply=s.store.messages.get(data.assistant_message.message_id);
  for(const row of [user,reply]) {
    assert.ok(!row.memory_turn?.v41);
    assert.equal(controls.mayReuseMessage(s.store,s.accountId,row),true);
  }
  return {...s,user,reply,path,submit,data};
}

test('无模式独立读端发现已有范围后不再复用旧消息作手记、分享或模型上下文，仍可查看原会话',async t=>{
  const s=await legacy(t);
  const journal=journalSourceResolver(s.store,{accountId:s.accountId,characterId:s.role.character_id});
  const share=()=>resolveShareSource(s.store,s.accountId,'MESSAGE',s.user.message_id);
  assert.ok(journal('MESSAGE',s.user.message_id));
  assert.ok(share());
  s.store.memoryV41GuardedId=s.accountId;
  assert.equal(journal('MESSAGE',s.user.message_id),null);
  assert.equal(share(),null);
  const allow=controls.historyFilter(s.store,s.store.account(s.accountId),s.first);
  for (const item of [s.user,s.reply]) {
    assert.equal(allow(item),false);
    assert.equal(controls.mayReuseMessage(s.store,s.accountId,item),false);
  }
  assert.ok((await s.api(s.path)).messages.some(m=>m.message_id===s.user.message_id&&m.text===s.user.text));
});

test('发现已有范围后旧回复不得朗读、再读关联媒体或幂等回放',async t=>{
  const s=await legacy(t);
  s.store.mediaAssets.set('cached',{asset_id:'cached',job_id:'job',account_id:s.accountId,state:'AVAILABLE'});
  s.store.mediaJobs.set('job',{source_message_id:s.reply.message_id});
  s.store.memoryV41GuardedId=s.accountId;
  for(const result of [await s.request('messages/'+s.reply.message_id+'/tts-stream',{}),
    await s.request('media-assets/cached/content'),await s.submit()]) {
    assert.equal(result.status,410);
    assert.equal(result.data.error.code,'CONTENT_REVOKED');
  }
  assert.equal(s.requests.length,1);
});

test('账号退出灰度后旧回复的流式回放令牌不可继续使用',async t=>{
  const s=await legacy(t);
  process.env.QIYU_MEMORY_V41_MODE='isolated';
  await s.enroll();
  delete process.env.QIYU_MEMORY_V41_MODE;
  const result=await s.request(s.data.stream.stream_url);
  assert.equal(result.status,410);
  assert.equal(result.data.error.code,'CONTENT_REVOKED');
  assert.equal(controls.mayReuseMessage(s.store,s.accountId,s.reply),false);
});

test('旧流式请求受理后检测到已有范围，在出站前终止，新的无历史请求可继续',async t=>{
  const s=await legacy(t);
  const pending=await s.send('你还记得吗',s.first,true);
  s.store.memoryV41GuardedId=s.accountId;
  const result=await s.request(pending.stream.stream_url);
  assert.equal(result.status,409);
  assert.equal(result.data.error.code,'MEMORY_CONTEXT_CHANGED');
  assert.equal(s.requests.length,1);
  const fresh=await s.send('你好',s.first,true);
  assert.match(await s.api(fresh.stream.stream_url),/message.completed/);
  assert.equal(s.requests.length,2);
  assert.doesNotMatch(JSON.stringify(s.context()),/读书会/);
});

test('旧流式请求在新增授权边界后也必须重新发送',async t=>{
  const s=await legacy(t);
  const pending=await s.send('上次的话题',s.first,true);
  process.env.QIYU_MEMORY_V41_MODE='isolated';
  await s.enroll();
  const result=await s.request(pending.stream.stream_url);
  assert.equal(result.status,409);
  assert.equal(result.data.error.code,'MEMORY_CONTEXT_CHANGED');
  assert.equal(s.requests.length,1);
});

test('原生语音受理后、握手前发现持久化范围，禁止把旧上下文发送给语音服务',async t=>{
  const s=await legacy(t);
  let outbound=0;
  const server=require('../src/app').createApp({store:s.store,summaryEnabled:false,trialAuthEnabled:true,
    trialAuth:{resolveAccessToken:async token=>token==='local-only'?s.accountId:null},
    realtimeCallEnabled:true,textModerator:async()=>({decision:'PASS'}),
    realtimeProvider:{model:'synthetic',async createSession(){outbound++;throw Error('UNEXPECTED_HANDSHAKE');}}});
  t.after(()=>server.emit('close'));
  async function call(url,body) {
    const req=Object.assign(Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]),{
      url,method:body?'POST':'GET',headers:{authorization:'Bearer local-only','content-type':'application/json',
        'x-memory-scope':'v4.1','idempotency-key':'local-test'}});
    const res=new PassThrough();
    res.writeHead=status=>{res.statusCode=status;};
    server.emit('request',req,res);
    let wire='';
    for await(const chunk of res)wire+=chunk;
    return {status:res.statusCode,wire};
  }
  const created=await call('/api/v1/conversations/'+s.first.conversation_id+'/realtime-calls',{});
  assert.equal(created.status,201);
  s.store.memoryV41GuardedId=s.accountId;
  const stream=await call(JSON.parse(created.wire).stream_url);
  assert.equal(outbound,0);
  assert.match(stream.wire,/REALTIME_CONTEXT_CHANGED/);
});

test('已有范围的独立读端仍记质量反馈，但不再从旧消息提炼行为建议',async t=>{
  const s=await legacy(t);
  s.store.memoryV41GuardedId=s.accountId;
  const result=await s.api('messages/'+s.reply.message_id+'/feedback',{type:'PRAISE',severity:'LOW'});
  assert.equal(result.feedback.type,'PRAISE');
  assert.equal(result.skill_candidate,null);
  assert.equal([...s.store.candidates.values()].filter(c=>c.type==='SKILL').length,0);
});

for (const scoped of [false,true]) test((scoped?'授权范围内':'无历史范围的旧账号')+'点赞只生成建议，另行明确确认后才可修改人格',async t=>{
  const s=scoped?await session(t):await legacy(t);
  if (scoped) await s.enroll();
  const reply=scoped?(await s.send('我们试着列个计划吧')).assistant_message:s.reply;
  const result=await s.api('messages/'+reply.message_id+'/feedback',{type:'PRAISE',severity:'LOW'});
  const candidate=result.skill_candidate;
  assert.equal(candidate.type,'SKILL');
  const role=()=>s.store.characters.get(s.role.character_id);
  assert.equal(role().version,s.role.version);
  assert.equal(s.store.assets.size,0);
  await s.api('memory-candidates/'+candidate.candidate_id+'/confirm',{expected_version:candidate.version});
  assert.equal(role().version,s.role.version+1);
  assert.equal(role().persona.example_behaviors.at(-1),candidate.display_text);
  assert.equal(s.store.assets.size,0);
});

test('来源停用后点赞幂等回放、列表和确认均不可继续使用先前生成的行为建议',async t=>{
  const s=await session(t);
  const p=await s.enroll();
  const turn=await s.send('我参加了社区读书会');
  const praise=key=>s.api('messages/'+turn.assistant_message.message_id+'/feedback',
    {type:'PRAISE',severity:'LOW'},'POST',key);
  const before=await praise('first-praise');
  const candidate=before.skill_candidate;
  assert.equal(candidate.type,'SKILL');
  assert.ok((await s.api('memory-candidates')).candidates.some(c=>c.candidate_id===candidate.candidate_id));
  await s.preference({enabled:true,read_paused:true,expected_version:p.version});
  const replay=await praise('first-praise');
  assert.equal(replay.feedback.feedback_id,before.feedback.feedback_id);
  assert.equal(replay.skill_candidate,null);
  assert.equal((await praise('another-praise')).skill_candidate,null);
  assert.equal((await s.api('memory-candidates')).candidates.some(c=>c.candidate_id===candidate.candidate_id),false);
  const confirm=await s.request('memory-candidates/'+candidate.candidate_id+'/confirm',{expected_version:candidate.version});
  assert.equal(confirm.status,409);
  assert.equal(confirm.data.error.code,'MEMORY_REVISION_CHANGED');
  assert.equal(s.store.characters.get(s.role.character_id).version,s.role.version);
});

test('互动、私聊朗读和上传独立启动器在初始化读取器前核实灰度策略、角色与 145 结构',async()=>{
  const rollout={QIYU_MEMORY_V41_MODE:'rollout',QIYU_MEMORY_V41_STAGE:'internal',
    QIYU_MEMORY_V41_POLICY_VERSION:'reader-v1',QIYU_MEMORY_V41_ACCOUNTS:'acct_dev_alice'};
  const sequence=['BEGIN READ ONLY','SET LOCAL ROLE qiyu_app','guard','ROLLBACK','release'];
  async function probe(environment,fields,code,expected) {
    const events=[];
    const client={async query(sql) {
      if(!sql.includes('145_memory_v41.sql')) { events.push(sql); return {rows:[]}; }
      events.push('guard');
      return {rows:[{role_ready:true,migration_ready:true,tables_ready:true,policies_ready:true,
        functions_ready:true,triggers_ready:true,constraints_ready:true,...fields}]};
    },release(){events.push('release');}};
    const pool={connect:async()=>client};
    const readerPool={async query(){events.push('reader');throw Object.assign(Error('TEST_STOP'),{code:'TEST_STOP'});}};
    await assert.rejects(createEmailInteractionServer({environment,pool,readerPool}),{code});
    assert.deepEqual(events,expected);
  }
  await probe({}, {},'TEST_STOP',['reader']);
  await probe({QIYU_MEMORY_V41_MODE:'off'}, {},'TEST_STOP',['reader']);
  await probe({QIYU_MEMORY_V41_MODE:'isolated'}, {},'MEMORY_V41_MODE_INVALID',[]);
  await probe({QIYU_MEMORY_V41_MODE:'rollout'}, {},'MEMORY_V41_POLICY_INVALID',[]);
  for(const config of [rollout,{...rollout,QIYU_EMAIL_UPLOADS:'enabled'}]) {
    await probe(config,{role_ready:false},'MEMORY_V41_ROLE_UNAVAILABLE',sequence);
    await probe(config,{migration_ready:false},'MEMORY_V41_MIGRATION_UNAVAILABLE',sequence);
    await probe(config,{policies_ready:false},'MEMORY_V41_POLICIES_UNAVAILABLE',sequence);
    await probe(config,{},'TEST_STOP',[...sequence,'reader']);
  }
});
