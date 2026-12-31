'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { randomUUID } = require('node:crypto');
const { createApp } = require('../src/app');
const { PostgresStore, DEVELOPMENT_DATABASE_ACCOUNT_IDS } = require('../src/persistence/postgres-store');
const url = process.env.QIYU_PG_TEST_DATABASE_URL;

for (const stream of [false,true]) test('PG ' + (stream ? 'SSE' : 'chat') +
  ' releases locks in flight, rejects duplicate dispatch and stops after revocation', {skip:!url,timeout:30000}, async t => {
  const target = new URL(url);
  assert.ok(target.hostname === '127.0.0.1' && target.pathname.endsWith('_test'));
  const pool = new Pool({connectionString:url, max:5});
  const store = new PostgresStore({pool});
  const accountId = DEVELOPMENT_DATABASE_ACCOUNT_IDS.acct_dev_alice;
  const key = randomUUID();
  let entered, resume, calls = 0;
  const barrier = new Promise(resolve => { entered = resolve; });
  const paused = new Promise(resolve => { resume = resolve; });
  const generator = async (text,context,emit) => {
    calls++; entered(); await paused;
    if (emit) await emit('过时内容。');
    return {reply_text:'过时内容。',provider:'test',model_version:'mock',ai_generated:true};
  };
  const app = createApp({store,replyGenerator:generator,streamingReplyGenerator:{generateStream:generator}});
  await new Promise(resolve => app.listen(0,'127.0.0.1',resolve));
  t.after(async () => {resume(); app.closeAllConnections(); app.close(); await pool.end();});
  const host = 'http://127.0.0.1:' + app.address().port;
  const headers = {authorization:'Bearer dev-alice-token','content-type':'application/json'};
  const request = async (path,body,id=randomUUID()) => {
    const res = await fetch(host+'/api/v1'+path,{headers:{...headers,'idempotency-key':id},method:body?'POST':'GET',body:JSON.stringify(body)});
    return {status:res.status,body:await res.json()};
  };
  const notice = (await request('/required-notices')).body.notices[0];
  await request('/required-notices/'+notice.notice_id+'/displayed',{notice_version:notice.notice_version});
  await request('/age/declarations',{date_of_birth:'1990-01-01',confirmed_18_plus:true});
  const roles = (await request('/characters')).body.characters;
  const role = roles?.[0] || (await request('/characters',{name:'实库回归'})).body.character;
  assert.ok(role);
  const conversation = (await request('/conversations',{character_id:role.character_id})).body.conversation;
  const path = '/conversations/'+conversation.conversation_id+'/messages';
  const send = () => request(path,{content:{text:'我喜欢喝茶'},stream},key);
  const inFlight = stream ? fetch(host+(await send()).body.stream.stream_url,{headers}).then(r=>r.text()) : send();
  await Promise.race([barrier,inFlight.then(value=>assert.fail('provider did not start: '+JSON.stringify(value)))]);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT account_id FROM accounts WHERE account_id=$1 FOR UPDATE NOWAIT',[accountId]);
    await client.query('ROLLBACK');
    const duplicate = await send();
    if (!stream) assert.equal(duplicate.body.error.code,'MEMORY_TURN_IN_PROGRESS');
    else assert.equal(duplicate.status,202);
    assert.equal(calls,1);
    await client.query('UPDATE accounts SET revocation_epoch=revocation_epoch+1 WHERE account_id=$1',[accountId]);
  } finally {
    await client.query('ROLLBACK'); client.release(); resume();
  }
  const result = await inFlight;
  assert.match(JSON.stringify(result),/MEMORY_CONTEXT_CHANGED/);
  assert.doesNotMatch(JSON.stringify(result),/过时内容|message.completed/);
  const usage = await pool.query('SELECT reserved_input_tokens FROM daily_chat_usage WHERE account_id=$1',[accountId]);
  assert.equal(Number(usage.rows[0].reserved_input_tokens),0);
  const replies = await pool.query("SELECT 1 FROM messages WHERE conversation_id=$1 AND actor='ASSISTANT'",[conversation.conversation_id]);
  assert.equal(replies.rowCount,0);
  if (!stream) {
    const retried = await send();
    assert.equal(retried.body.error.code,'MEMORY_TURN_RECONCILIATION_REQUIRED');
    assert.equal(calls,1,'unknown cost cannot be re-dispatched');
  }
});

test('PG resumes a prior-day reservation without spending the current day or resurrecting consent',
  {skip:!url,timeout:30000}, async t => {
  const target = new URL(url);
  assert.ok(target.hostname === '127.0.0.1' && target.pathname.endsWith('_test'));
  const pool = new Pool({connectionString:url,max:1});
  t.after(() => pool.end());
  const { reserveDailyChatUsage, commitDailyChatUsage } = require('../src/domain/daily-chat-usage');
  const { stableHash } = require('../src/domain/request-body-hash');
  const store = new PostgresStore({pool});
  const id = randomUUID(), role = randomUUID(), conversationId = randomUUID();
  await pool.query("INSERT INTO accounts(account_id,age_status,automatic_memory_enabled,automatic_memory_preference_source,automatic_memory_preference_version) VALUES ($1,'AGE_PASS',true,'USER',1)",[id]);
  await pool.query("INSERT INTO account_interaction_controls(account_id) VALUES ($1)",[id]);
  await pool.query("INSERT INTO required_notices(account_id,type,notice_version,state,displayed_at) VALUES ($1,'AI_IDENTITY','test','DISPLAYED',now())",[id]);
  await pool.query("INSERT INTO characters(character_id,account_id) VALUES ($1,$2)",[role,id]);
  await pool.query("INSERT INTO conversations(conversation_id,account_id,character_id,retention_expires_at) VALUES ($1,$2,$3,now()+interval '1 day')",[conversationId,id,role]);
  await store.withAccountTransaction(id,async scoped => {
    const reservation = reserveDailyChatUsage(scoped,{accountId:id,now:new Date(Date.now()-86400000)});
    scoped.turnIdentity = {key:stableHash(randomUUID()),hash:stableHash('synthetic')};
    await scoped.runMemoryProvider({reservation,conversationId},async () => {
      await pool.query('UPDATE accounts SET automatic_memory_enabled=false, automatic_memory_preference_version=2 WHERE account_id=$1',[id]);
      await scoped.verifyTurnContext();
    });
    assert.equal(scoped.account(id).automatic_memory_enabled,false);
    commitDailyChatUsage(scoped,reservation,{billedInputTokens:123});
  },{lockDailyUsage:true});
  const {rows} = await pool.query('SELECT chat_rounds,billed_input_tokens,reserved_input_tokens FROM daily_chat_usage WHERE account_id=$1 ORDER BY usage_date',[id]);
  assert.deepEqual(rows.map(r=>[Number(r.chat_rounds),Number(r.billed_input_tokens),Number(r.reserved_input_tokens)]),[[1,123,0],[0,0,0]]);
});

async function pgSessions(t) {
  const target = new URL(url);
  assert.ok(target.hostname === '127.0.0.1' && target.pathname.endsWith('_test'));
  const pool = new Pool({connectionString:url, max:3});
  const apps = [];
  t.after(async () => {
    for (const app of apps) { app.closeAllConnections(); app.close(); }
    await pool.end();
  });
  async function session(devFlags) {
    const app = createApp({store:new PostgresStore({pool}),summaryEnabled:false,devFlags,
      replyGenerator: async (text, ctx) => ({
        provider:'synthetic',model_version:'mock',reply_text:'收到。',ai_generated:true,
        usage:{input_tokens:1,output_tokens:1},
        memory_candidate:require('../src/domain/memory-quality').deriveFactCandidate(text,ctx)
      })});
    apps.push(app);
    await new Promise(resolve => app.listen(0,'127.0.0.1',resolve));
    const base = 'http://127.0.0.1:' + app.address().port + '/api/v1/';
    return async (path,body,expected=200,key=randomUUID()) => {
      const res = await fetch(base+path,{method:body?'POST':'GET',body:JSON.stringify(body),
        headers:{authorization:'Bearer dev-alice-token','content-type':'application/json','idempotency-key':key}});
      const data = await res.json();
      if (expected) assert.equal(res.status,expected,path.split('/')[0]+' '+res.status+' '+(data.error?.code || ''));
      else assert.equal(res.ok,true,path.split('/')[0]+' '+res.status+' '+(data.error?.code || ''));
      return data;
    };
  }
  const a = await session();
  for (const n of (await a('required-notices')).notices)
    await a('required-notices/'+n.notice_id+'/displayed',{notice_version:n.notice_version},null);
  await a('age/declarations',{date_of_birth:'1990-01-01',confirmed_18_plus:true},null);
  const role = (await a('characters')).characters[0] || (await a('characters',{name:'时钟'},null)).character;
  return {session,a,pool,role};
}

async function rejectionSessions(t, texts) {
  const {session,a,pool,role}=await pgSessions(t);
  const c = (await a('conversations',{character_id:role.character_id},null)).conversation;
  const send = async text => (await a('conversations/'+c.conversation_id+'/messages',{content:{text}},null)).memory_candidate;
  const first = await send(texts[0]);
  const other = await send(texts[1]);
  const path = item => 'memory-candidates/'+item.candidate_id+'/';
  const deny = async item => a(path(item)+'reject',{expected_version:item.version});
  const r = await deny(first);
  const second = await deny(other);
  assert.equal(second.candidate.version,r.candidate.version);
  assert.doesNotMatch(JSON.stringify([r,second]),/tick_ns|rejection_clock|clock_id/);
  return {session,a,first,other,path,r,pool};
}

test('T18 PG an observed expiry survives a fresh store and a rollback into the original window',
  {skip:!url,timeout:30000}, async t => {
  const {session,a,first,other,path,r}=await rejectionSessions(t,['我住在杭州','我喜欢喝咖啡']);
  const undo = path(first)+'undo-reject';
  const body = {expected_version:r.candidate.version};
  const key = randomUUID();
  const clock = t.mock.method(Date,'now',()=>Date.parse(r.undo_until));
  try {
    assert.equal((await a(undo,body,409,key)).error.code,'MEMORY_REJECTION_UNDO_EXPIRED');
  } finally { clock.mock.restore(); }
  const b = await session();
  assert.ok(Date.now()<Date.parse(r.undo_until));
  assert.equal((await b(undo,body,409)).error.code,'MEMORY_REJECTION_UNDO_EXPIRED');
  assert.equal((await b(undo,body,409,key)).error.code,'MEMORY_REJECTION_UNDO_EXPIRED');
  assert.equal((await b(path(other)+'undo-reject',body)).candidate.state,'CANDIDATE');
  const list = (await b('memory-candidates')).candidates;
  assert.equal(list.some(x=>x.candidate_id===first.candidate_id),false);
  assert.equal(list.some(x=>x.candidate_id===other.candidate_id),true);
});

test('T18 PG a new store detects an unobserved elapsed interval with both wall clocks inside it',
  {skip:!url,timeout:30000}, async t => {
  const {session,first,other,path,r,pool}=await rejectionSessions(t,['我喜欢吃西瓜','我喜欢喝酸奶']);
  const inspect=async item=>(await pool.query(`SELECT state,version,rejection_clock IS NOT NULL AS timer,
    clock_timestamp() < rejection_undo_until AS wall_open FROM memory_candidates WHERE candidate_id=$1`,
    [item.candidate_id])).rows[0];
  const denied=await inspect(first);
  assert.equal(denied.state,'REJECTED');
  assert.ok(denied.timer && denied.wall_open);
  const b=await session();
  const body={expected_version:r.candidate.version};
  const realTick=process.hrtime.bigint;
  const tick=t.mock.method(process.hrtime,'bigint',()=>realTick()+31000000000n);
  try {
    assert.ok(Date.now()<Date.parse(r.undo_until));
    const late=await b(path(first)+'undo-reject',body,409);
    assert.equal(late.error.code,'MEMORY_REJECTION_UNDO_EXPIRED');
    assert.equal(late.error.details.candidate_version,body.expected_version);
  } finally { tick.mock.restore(); }
  assert.deepEqual(await inspect(first),denied);
  assert.equal((await b(path(first)+'undo-reject',body,409)).error.code,'MEMORY_REJECTION_UNDO_EXPIRED');
  const restored=await b(path(other)+'undo-reject',body);
  assert.equal(restored.candidate.state,'CANDIDATE');
  assert.equal((await inspect(other)).timer,false);
  assert.doesNotMatch(JSON.stringify(restored),/tick_ns|rejection_clock|clock_id/);
});

test('T18 PG refusal reads only its replay evidence and preserves cross-session retries and conflicts',
  {skip:!url,timeout:30000}, async t => {
  const {PostgresRequestStore}=require('../src/persistence/postgres-store');
  const proto=PostgresRequestStore.prototype;
  const readClock=proto.rejectionClock;
  const receipts=[];
  t.mock.method(proto,'rejectionClock',function (candidate) {
    receipts.push(this.idempotency.size);
    return readClock.call(this,candidate);
  });
  const {session,a,first,path,r}=await rejectionSessions(t,['我喜欢喝绿茶','我喜欢吃苹果']);
  const b=await session();
  const undo=path(first)+'undo-reject';
  const reject=path(first)+'reject';
  const key='decision:'+randomUUID();
  const body={expected_version:r.candidate.version};
  const restored=await a(undo,body,200,key);
  const next={expected_version:restored.candidate.version};
  const refused=await b(reject,next,200,key);
  assert.deepEqual(await b(undo,body,200,key),restored);
  assert.deepEqual(await a(reject,next,200,key),refused);
  assert.equal((await b(reject,body,409,key)).error.code,'IDEMPOTENCY_CONFLICT');
  assert.equal((await a(undo,next,409,key)).error.code,'IDEMPOTENCY_CONFLICT');
  // Four first attempts, no prior expiry. Do not fetch unrelated response bodies.
  assert.deepEqual(receipts,[0,0,0,0]);
});

test('T18 PG rejects an expired pending candidate and its source across API sessions with a slow application clock',
  {skip:!url,timeout:30000}, async t => {
  const {session,a,first,other,path,r,pool}=await rejectionSessions(t,['我喜欢喝花茶','我喜欢吃香蕉']);
  const restore=item=>a(path(item)+'undo-reject',{expected_version:r.candidate.version});
  await restore(first);
  const second=(await restore(other)).candidate;
  const b=await session();
  const listed=async item=>(await b('memory-candidates')).candidates.some(c=>c.candidate_id===item.candidate_id);
  assert.ok(await listed(first));
  assert.ok(await listed(other));
  const {rows:[expired]}=await pool.query(`UPDATE memory_candidates SET expires_at=clock_timestamp()
    WHERE candidate_id=$1 RETURNING version, expires_at`,[first.candidate_id]);
  t.mock.method(Date,'now',()=>expired.expires_at.getTime()-60000);
  assert.equal(await listed(first),false);
  assert.equal(await listed(other),true);
  assert.equal((await a(path(first)+'confirm',{expected_version:Number(expired.version)},409)).error.code,
    'STATE_TRANSITION_INVALID');
  const changed=await pool.query(`UPDATE messages SET retention_expires_at=clock_timestamp()
    WHERE message_id=$1 RETURNING conversation_id`,[other.source_message_id]);
  assert.equal(changed.rowCount,1);
  assert.equal(await listed(other),false);
  assert.equal((await b(path(other)+'confirm',{expected_version:second.version},409)).error.code,
    'MEMORY_REVISION_CHANGED');
  const {retentionExpired}=require('../src/domain/memory-validity');
  const store=new PostgresStore({pool});
  const conversationId=changed.rows[0].conversation_id;
  const check=async closed=>store.withAutomaticMemoryTransaction(second.account_id,async tx=>{
    const batch=await tx.loadSources([first.source_message_id,other.source_message_id]);
    const one=await tx.loadSource(other.source_message_id);
    for(const source of [batch.get(other.source_message_id),one]){
      assert.equal(retentionExpired(source.messages.get(other.source_message_id)),true);
      assert.equal(retentionExpired(source.conversations.get(conversationId)),closed);
    }
    assert.equal(retentionExpired(batch.get(first.source_message_id).messages.get(first.source_message_id)),false);
  });
  await check(false);
  assert.equal((await pool.query('UPDATE conversations SET retention_expires_at=clock_timestamp() WHERE conversation_id=$1',
    [conversationId])).rowCount,1);
  await check(true);
});

test('T06 T18 PG event worker skips an expired message or conversation with a slow application clock, preserving a valid source',
  {skip:!url,timeout:30000}, async t => {
  const {session,role,pool}=await pgSessions(t);
  const {runNextLifeEventExtractionJob}=require('../src/domain/life-event-extraction-worker');
  const {mockLifeEventExtractor}=require('../src/domain/mock-adapter');
  const old=process.env.QIYU_MEMORY_V31_FINAL_EVENTS;
  process.env.QIYU_MEMORY_V31_FINAL_EVENTS='1';
  t.after(()=>{if(old===undefined) delete process.env.QIYU_MEMORY_V31_FINAL_EVENTS; else process.env.QIYU_MEMORY_V31_FINAL_EVENTS=old;});
  const api=await session(require('../src/development/dev-flags').parseDevFlags({QIYU_DEV_FLAGS:'LIFE_EVENTS'}));
  const store=new PostgresStore({pool});
  const sent=[];
  for(const kind of ['message','conversation','valid']){
    const {conversation}=await api('conversations',{character_id:role.character_id},null);
    const text={message:'下周一我要去面试',conversation:'下周二我要去面试',valid:'下周三我要去面试'}[kind];
    const {user_message}=await api('conversations/'+conversation.conversation_id+'/messages',{content:{text}},null);
    const id=user_message.message_id;
    if(kind==='message') assert.equal((await pool.query(
      'UPDATE messages SET retention_expires_at=clock_timestamp() WHERE message_id=$1',[id])).rowCount,1);
    if(kind==='conversation') assert.equal((await pool.query(
      'UPDATE conversations SET retention_expires_at=clock_timestamp() WHERE conversation_id=$1',[conversation.conversation_id])).rowCount,1);
    const slow=Date.now()-60_000;
    const clock=t.mock.method(Date,'now',()=>slow);
    const result=await store.withAccountTransaction(DEVELOPMENT_DATABASE_ACCOUNT_IDS.acct_dev_alice, scoped=>runNextLifeEventExtractionJob({
      store:scoped, extractionGenerator: async input=>{sent.push(input.text);return mockLifeEventExtractor(input);}
    }));
    clock.mock.restore();
    assert.equal(result.state,kind==='valid'?'COMPLETED':'CANCELLED',kind);
    const {rows}=await pool.query('SELECT state FROM life_event_extraction_jobs WHERE message_id=$1',[id]);
    assert.deepEqual(rows,[{state:result.state}]);
    const saved=await pool.query("SELECT candidate_id FROM memory_candidates WHERE source_message_id=$1 AND type='life_event'",[id]);
    assert.equal(saved.rowCount,kind==='valid'?1:0);
    assert.deepEqual(sent,kind==='valid'?[text]:[]);
  }
});
