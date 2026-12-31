'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {Readable,PassThrough}=require('node:stream');
const {createApp,TOKENS}=require('../src/app');
const {DevelopmentStore}=require('../src/domain/store');
const {deriveFactCandidate}=require('../src/domain/memory-quality');
async function openSession(options = {}){
 const store=new DevelopmentStore();let ctx,i=0;
 const reply=async(text,context)=>{ctx=context;return {provider:'synthetic',model_version:'synthetic',reply_text:'我在听。',ai_generated:true,usage:{input_tokens:5,output_tokens:5},memory_candidate:deriveFactCandidate(text,context)}};
 const server=createApp({store,summaryEnabled:false,...options,mediaStore:{},imageStore:{},emailAuthKey:null,replyGenerator:reply,streamingReplyGenerator:{generateStream:async (text,c,on)=>{let r=await reply(text,c);await on(r.reply_text);return r}}});
 const req=(url,body,method=body?'POST':'GET',key)=>new Promise((ok,fail)=>{
  const r=Object.assign(Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]),{method,url:url.startsWith('/')?url:'/api/v1/'+url,headers:{authorization:'Bearer '+TOKENS.keys().next().value,'idempotency-key':key??'review-only-'+(++i),'content-type':'application/json'}});
  const res=new PassThrough();let str='';res.writeHead=(status)=>res.statusCode=status;res.on('data',d=>str+=d);res.on('end',()=>{try{if(res.statusCode>=400)throw Error('status '+res.statusCode+' '+JSON.parse(str).error?.code);if(str.startsWith('event: ')){if(!str.includes('event: message.completed'))throw Error('stream incomplete');return ok(true)}ok(JSON.parse(str));}catch(e){fail(e)}});server.emit('request',r,res);
 });
 const n=(await req('required-notices')).notices[0];
 await req('required-notices/'+n.notice_id+'/displayed',{notice_version:n.notice_version});await req('age/declarations',{date_of_birth:'1990-01-01',confirmed_18_plus:true});
 const ch=(await req('characters',{name:'雨声'})).character;const con=(await req('conversations',{character_id:ch.character_id})).conversation;
 const send=(text,stream=false)=>req('conversations/'+con.conversation_id+'/messages',{content:{text},stream});
 const action=(c,act='confirm',rest={})=>req('memory-candidates/'+c.candidate_id+'/'+act,{expected_version:c.version,...rest});
 const pref=enabled=>req('privacy/automatic-memory',{enabled});
 return {store,req,send,action,pref,con,ch,context:()=>ctx,close:()=>server.emit('close')};
}

// T18 uses the real request handler, including version and idempotency checks.
// Only the V2 extractor and job lease are synthetic.
async function rejectionFixture(t,kind){
  const now=Date.parse('2026-12-25T04:12:13.739Z');
  t.mock.timers.enable({apis:['Date'],now});
  // V2 runs after the turn, with no duplicate candidate in the chat response.
  const s=await openSession();
  t.after(s.close);
  let item;
  if(kind==='ordinary'){
    item=(await s.send('我住在杭州')).memory_candidate;
  }else{
    const {runAutomaticMemoryJob}=require('../src/domain/automatic-memory-v2');
    await s.pref(true);
    await s.send('今天我在做饭，我喜欢清淡饮食。');
    const msg=[...s.store.messages.values()].find(m=>m.actor==='USER');
    const account=s.store.account(s.con.account_id ?? [...s.store.accounts.keys()][0]);
    const job={account_id:account.account_id,message_id:msg.message_id,preference_version:account.automatic_memory_preference_version,
      revocation_epoch:account.revocation_epoch||0,attempts:1,mode:'active'};
    const scoped=Object.assign(Object.create(s.store),{client:{async query(sql){
      return sql.includes('RETURNING')?{rows:[job]}:{rowCount:1};
    }}});
    const state=await runAutomaticMemoryJob({store:{withAccountTransaction:async(_id,fn)=>fn(scoped)},
      accountId:job.account_id,mode:'active',extract:async()=>({modelVersion:'test-model',
      candidates:[{quote:'我喜欢清淡饮食',topic:'饮食',category:'preference',subject:'self',assertion:'explicit'}]})});
    assert.equal(state,'COMPLETED');
    item=[...s.store.candidates.values()].find(c=>c.normalized_value?.extraction_model==='test-model');
    assert.ok(item,'V2 extraction should publish a review candidate');
  }
  assert.ok(item?.source_message_id);
  const current=s.store.candidates.get(item.candidate_id);
  const expires=Date.parse(current.expires_at);
  assert.equal(expires-now,(kind==='v2'?7:30)*86400000);
  const path='memory-candidates/'+item.candidate_id+'/';
  const reject=()=>s.req(path+'reject',{}); // old client, no version on first rejection
  const undo=(key)=>s.req(path+'undo-reject',{expected_version:2},'POST',key);
  const read=async()=> (await s.req('memory-candidates')).candidates.filter(c=>c.candidate_id===item.candidate_id);
  return {s,now,current,expires,path,reject,undo,read};
}
// Separate application and database time from elapsed time. No request
// observes the intervening 30s before both wall clocks roll back.
for (const ms of [29999,30000,30001,62000]) {
  test('T18 elapsed '+ms+'ms across requests even if both clocks now show 15s', async t=>{
    const {s,current,now,reject,undo,read}=await rejectionFixture(t,'ordinary');
    const {PostgresRequestStore}=require('../src/persistence/postgres-store');
    let tick=9876543210123456n;
    t.mock.method(process.hrtime,'bigint',()=>tick);
    const {candidate}=await reject();
    const {rejectionStamp}=require('../src/domain/memory-turn');
    const stamp=rejectionStamp(current);
    assert.ok(stamp);
    assert.doesNotMatch(JSON.stringify(candidate),/rejection_clock|tick_ns|clock_id/);
    const hydrated=structuredClone(current);
    hydrated.rejected_at=hydrated.rejected_at.replace('Z','+00:00');
    hydrated.rejection_undo_until=hydrated.rejection_undo_until.replace('Z','+00:00');
    s.store.candidates.set(current.candidate_id,hydrated);
    tick+=BigInt(ms)*1000000n;
    t.mock.timers.setTime(now+15000);
    const scoped=new PostgresRequestStore({query:async (sql,values)=>{
      assert.match(sql,/clock_timestamp\(\)/);
      assert.match(sql,/rejection_clock/);
      assert.deepEqual(values,[current.account_id,current.candidate_id,current.version]);
      return {rows:[{observed_at:new Date(),rejection_clock:structuredClone(stamp)}]};
    }},current.account_id);
    s.store.rejectionClock=scoped.rejectionClock.bind(scoped);
    if(ms<30000){
      assert.equal((await undo()).candidate.version,3);
      assert.equal((await read()).length,1);
    }else{
      await assert.rejects(undo(),/409 MEMORY_REJECTION_UNDO_EXPIRED/);
      assert.deepEqual(await read(),[]);
    }
  });
}

test('T18 elapsed proof is private, bounded by the original window and scoped to one rejection',t=>{
  const {startRejection,rejectionStamp,restoreRejectionClock,rejectionElapsed}=require('../src/domain/memory-turn');
  const now=Date.parse('2026-12-25T04:12:13.739Z');
  t.mock.timers.enable({apis:['Date'],now});
  let tick=10000000000000000n;
  t.mock.method(process.hrtime,'bigint',()=>tick);
  const item={candidate_id:'id',account_id:'a',version:1,expires_at:new Date(now+515).toISOString()};
  startRejection(item,now);
  const stamp=structuredClone(rejectionStamp(item));
  assert.doesNotMatch(JSON.stringify(item),/tick_ns|clock_id/);
  for(const invalid of [null,{}, {...stamp,clock_id:'unrelated'}, {...stamp,tick_ns:'-1'},
    {...stamp,tick_ns:String(tick+1n)}, {...stamp,tick_ns:'9'.repeat(128)}]){
    const candidate=structuredClone(item);
    restoreRejectionClock(candidate,invalid);
    assert.equal(rejectionElapsed(candidate,null,now),true);
  }
  for(const changes of [{version:4},{candidate_id:'other'},{account_id:'b'},{rejected_at:new Date(now+5).toISOString()}]){
    const candidate={...item,...changes};
    restoreRejectionClock(candidate,stamp);
    assert.equal(rejectionElapsed(candidate,null,now+10),true);
  }
  const fresh=structuredClone(item);
  restoreRejectionClock(fresh,stamp);
  tick+=514999999n;
  assert.equal(rejectionElapsed(fresh,null,now),false);
  tick++;
  assert.equal(rejectionElapsed(fresh,null,now),true);
});

test('T18 a missing database row never authorizes a stale undo',async()=>{
  const {PostgresRequestStore}=require('../src/persistence/postgres-store');
  const store=new PostgresRequestStore({query:async()=>({rows:[]})},'test');
  await assert.rejects(store.rejectionClock({candidate_id:'stale',version:2}),{status:409,code:'VERSION_CONFLICT'});
});

test('T18 a wall clock rollback cannot reopen an elapsed undo in the same process',async t=>{
  const {now,reject,undo,read}=await rejectionFixture(t,'ordinary');
  await reject();
  t.mock.timers.setTime(now+30001);
  await assert.rejects(undo(),/409 MEMORY_REJECTION_UNDO_EXPIRED/);
  t.mock.timers.setTime(now+15000);
  await assert.rejects(undo(),/409 MEMORY_REJECTION_UNDO_EXPIRED/);
  assert.deepEqual(await read(),[]);
});

test('T18 reloading both the candidate and receipts cannot reopen an observed deadline',async t=>{
  const {s,now,current,reject,undo,read}=await rejectionFixture(t,'v2');
  await reject();
  t.mock.timers.setTime(now+30000);
  await assert.rejects(undo('at-deadline'),/409 MEMORY_REJECTION_UNDO_EXPIRED/);
  s.store.candidates.set(current.candidate_id, structuredClone(current));
  s.store.idempotency = structuredClone(s.store.idempotency);
  t.mock.timers.setTime(now+1);
  await assert.rejects(undo('different-key'),/409 MEMORY_REJECTION_UNDO_EXPIRED/);
  await assert.rejects(undo('at-deadline'),/409 MEMORY_REJECTION_UNDO_EXPIRED/);
  assert.deepEqual(await read(),[]);
  const receipts=[...s.store.idempotency.values()].filter(e=>e.result?.status===409);
  assert.equal(receipts.length,1);
  assert.deepEqual(receipts[0].result.body.error.details,{candidate_version:2});
  assert.doesNotMatch(JSON.stringify(receipts),/清淡饮食/);
});

test('T18 a pre-start clock reading alone cannot close a valid future interval',async t=>{
  const {now,reject,undo}=await rejectionFixture(t,'ordinary');
  await reject();
  t.mock.timers.setTime(now-1);
  await assert.rejects(undo(),/409 MEMORY_REJECTION_UNDO_EXPIRED/);
  t.mock.timers.setTime(now+100);
  assert.equal((await undo()).candidate.state,'CANDIDATE');
});

test('T18 a later database reading blocks undo even when the application thinks one millisecond remains',async t=>{
  const {s,now,reject,undo,read}=await rejectionFixture(t,'ordinary');
  let databaseTime=now;
  s.store.rejectionClock=async()=>databaseTime;
  await reject();
  t.mock.timers.setTime(now+29999);
  databaseTime=now+30000;
  await assert.rejects(undo(),/409 MEMORY_REJECTION_UNDO_EXPIRED/);
  assert.deepEqual(await read(),[]);
});

test('T18 the request store obtains a fresh database instant and fails closed without it',async()=>{
  const {PostgresRequestStore}=require('../src/persistence/postgres-store');
  const dates=[new Date(1000739),new Date(1000740),new Date(NaN)];
  const store=new PostgresRequestStore({query:async sql=>{
    assert.equal(sql,'SELECT clock_timestamp() AS observed_at');
    return {rows:[{observed_at:dates.shift()}]};
  }},'fixture');
  assert.equal(await store.rejectionClock(),1000739);
  assert.equal(await store.rejectionClock(),1000740);
  await assert.rejects(store.rejectionClock(),/Invalid database rejection clock/);
});

test('T18 only rejection and undo read the additional clock and stale versions do not mutate state',async t=>{
  const {s,now,current,path,reject,undo,read}=await rejectionFixture(t,'ordinary');
  let samples=0;
  s.store.rejectionClock=async()=>{samples++;return now;};
  await read();
  await assert.rejects(s.req(path+'reject',{expected_version:4}),/409 VERSION_CONFLICT/);
  assert.equal(samples,0);
  await reject();
  assert.equal(samples,1);
  await assert.rejects(s.req(path+'undo-reject',{expected_version:1}),/409 VERSION_CONFLICT/);
  assert.equal(current.state,'REJECTED');
  await undo('same-undo');
  await undo('same-undo');
  await read();
  assert.equal(samples,2);
  assert.equal(current.version,3);
});

for(const kind of ['ordinary','v2']){
  for(const cutoff of ['candidate','message','conversation']){
    test('T18 '+kind+' cannot list or confirm after observed '+cutoff+' expiry and clock rollback',async t=>{
      const {s,now,current,path,read}=await rejectionFixture(t,kind);
      const message=s.store.messages.get(current.source_message_id);
      const conversation=s.store.conversations.get(message.conversation_id);
      const row={candidate:current,message,conversation}[cutoff];
      row[cutoff==='candidate'?'expires_at':'retention_expires_at']=new Date(now+20000).toISOString();
      assert.equal((await read()).length,1);
      t.mock.timers.setTime(now+20000);
      assert.deepEqual(await read(),[]);
      t.mock.timers.setTime(now+10000);
      const listed=(await read()).length;
      const assets=s.store.assets.size;
      const [confirmation]=await Promise.allSettled([s.req(path+'confirm',{expected_version:current.version})]);
      assert.deepEqual({listed,confirmed:confirmation.status==='fulfilled',added:s.store.assets.size-assets},
        {listed:0,confirmed:false,added:0});
      assert.match(confirmation.reason.message,/409 (STATE_TRANSITION_INVALID|MEMORY_REVISION_CHANGED)/);
    });
  }
  for(const sourceKind of ['message','conversation']){
    test('T18 '+kind+' rejection advertises the earlier '+sourceKind+' deadline',async t=>{
      const {s,now,current,reject,undo,read}=await rejectionFixture(t,kind);
      const message=s.store.messages.get(current.source_message_id);
      const source=sourceKind==='message'?message:s.store.conversations.get(message.conversation_id);
      source.retention_expires_at=new Date(now+1433).toISOString();
      const receipt=await reject();
      assert.equal(Date.parse(receipt.undo_until),now+1433);
      t.mock.timers.setTime(now+1433);
      await assert.rejects(undo(),/409 MEMORY_REJECTION_UNDO_EXPIRED/);
      assert.deepEqual(await read(),[]);
    });
  }
  for(const ms of [29999,30000,30001,-1]){
    test('T18 '+kind+' undo at '+ms+'ms obeys the server interval',async t=>{
      const {now,current,expires,reject,undo,read}=await rejectionFixture(t,kind);
      const {candidate,undo_until}=await reject();
      assert.equal(candidate.version,2);
      assert.equal(Date.parse(undo_until),now+30000);
      assert.deepEqual(await read(),[]);
      t.mock.timers.setTime(now+ms);
      if(ms===29999){
        const restored=await undo('undo-once');
        assert.equal(restored.candidate.version,3);
        assert.deepEqual(await undo('undo-once'),restored);
        assert.equal(current.version,3);
        assert.equal(Date.parse((await read())[0].expires_at),expires);
        await assert.rejects(reject(),/409 VERSION_CONFLICT/);
      }else{
        await assert.rejects(undo(),/409 MEMORY_REJECTION_UNDO_EXPIRED/);
        assert.equal(current.state,'REJECTED');
        assert.equal(current.version,2);
        assert.deepEqual(await read(),[]);
      }
    });
  }
  for(const mode of ['source','expiry','stale-confirm']){
    test('T18 '+kind+' '+mode+' cannot bypass the remaining deadline or version',async t=>{
      const {s,now,current,path,reject,undo,read}=await rejectionFixture(t,kind);
      if(mode==='expiry') current.expires_at=new Date(now+515).toISOString();
      const {undo_until}=await reject();
      if(mode==='expiry')assert.equal(Date.parse(undo_until),now+515);
      t.mock.timers.setTime(now+515);
      if(mode==='source')s.store.messages.get(current.source_message_id).memory_revoked_at=new Date().toISOString();
      if(mode==='stale-confirm'){
        const [fresh,old]=await Promise.allSettled([undo(),s.req(path+'confirm',{expected_version:1})]);
        assert.equal(fresh.status,'fulfilled');
        assert.equal(old.status,'rejected');
        assert.match(old.reason.message,/409 (STATE_TRANSITION_INVALID|VERSION_CONFLICT)/);
        assert.equal((await read())[0].version,3);
        assert.equal(s.store.assets.size,0);
      }else{
        await assert.rejects(undo(),/409 MEMORY_REJECTION_UNDO_EXPIRED/);
        assert.deepEqual(await read(),[]);
      }
    });
  }
}

for (const chain of [[false,false], [false,true], [true,false], [true], [true,false,true]]) {
  test('T13 连续授权才可从流式终稿自动保存 ' + chain.join(' → '), async t => {
    const s = await openSession();
    t.after(s.close);
    await s.pref(chain[0]);
    const result = await s.send('我喜欢喝茶',true);
    for (const setting of chain.slice(1)) await s.pref(setting);
    await s.req(result.stream.stream_url);
    const assets = [...s.store.assets.values()].filter(x => x.origin === 'AUTOMATIC');
    assert.equal(assets.length, chain.every(Boolean) ? 1 : 0);
    assert.equal(s.context().recent_context.length,0);
    assert.equal(s.context().user_message,'我喜欢喝茶');
  });
}

test('T18 到期先于撤销窗口时不恢复，旧版拒绝请求只能作用于初始版本', async t => {
  const s = await openSession();
  t.after(s.close);
  const c = (await s.send('我住在杭州')).memory_candidate;
  await assert.rejects(s.action(c,'reject',{expected_version:2}),/409 VERSION_CONFLICT/);
  const { candidate } = await s.action(c,'reject');
  s.store.candidates.get(c.candidate_id).expires_at = new Date(0).toISOString();
  await assert.rejects(s.action(candidate,'undo-reject'),/409 MEMORY_REJECTION_UNDO_EXPIRED/);
  assert.equal(s.store.candidates.get(c.candidate_id).state,'REJECTED');
});

for (const stream of [false,true]) test('T06 共同虚构与摘要在完整回合独立生效 stream=' + stream,async t=>{
  const s=await openSession({summaryEnabled:true,summaryGenerator:async()=>assert.fail('入口不得调用摘要模型')});
  t.after(s.close);
  await s.pref(true);
  for(let k=1;k<=30;k++){
    const reply=await s.send(k===1?'在我们的故事里，今天一起去了旧书店，约好下周再来':'第'+k+'轮继续说',stream);
    if(stream) await s.req(reply.stream.stream_url);
    assert.equal(s.store.conversationSummaryJobs.size,k===30?1:0);
  }
  const episodes=[...s.store.candidates.values()].filter(x=>x.type==='relationship_episode');
  assert.equal(episodes.length,1);
  assert.equal(episodes[0].normalized_value.semantic_domain,'FICTIONAL_SHARED');
});

test('T13 默认值没有授权证据时不得自动保存',async t=>{
  const s=await openSession();
  t.after(s.close);
  const a=s.store.account(s.ch.account_id || 'acct_dev_alice');
  a.automatic_memory_enabled=true;
  a.automatic_memory_preference_source='DEFAULT';
  assert.equal((await s.req('privacy/automatic-memory')).enabled,false);
  await s.send('我喜欢喝茶');
  assert.equal(s.store.assets.size,0);
});

test('D01 首次选择只提示一次，旧设备不能覆盖另一设备的显式设置', async t => {
  const s=await openSession();
  t.after(s.close);
  assert.equal((await s.send('今天天气不错')).automatic_memory_prompt,undefined);
  const first=await s.send('我喜欢喝茶');
  assert.equal(first.automatic_memory_prompt.version,0);
  assert.equal(s.store.assets.size,0);
  assert.equal((await s.send('我喜欢喝咖啡')).automatic_memory_prompt,undefined);
  await s.pref(false);
  await assert.rejects(s.req('privacy/automatic-memory',{enabled:true,expected_version:0}),/409 VERSION_CONFLICT/);
  assert.equal((await s.req('privacy/automatic-memory')).enabled,false);
});

test('T13 受限入口不能展示无权提交的自动记忆选择', async t => {
  const s=await openSession({publicRequestPolicy:({pathname})=>pathname!=='/api/v1/privacy/automatic-memory'});
  t.after(s.close);
  assert.equal((await s.send('我喜欢喝茶')).automatic_memory_prompt,undefined);
});

test('T02 刚才那句别记可撤下待确认，原本已保存的记录须另行删除', async t => {
  const s=await openSession();
  t.after(s.close);
  await s.send('我住在杭州');
  await s.send('刚才那句别记');
  assert.equal((await s.req('memory-candidates')).candidates.length,0);
  await s.pref(true);
  await s.send('我喜欢喝茶');
  const result=await s.send('刚才那句别记');
  assert.deepEqual(result.memory_control.saved_asset_ids,[...s.store.assets.keys()]);
  assert.equal(s.store.assets.size,1);
});

test('T06 新版受理 SSE 不排生活事件任务，消费终稿后排一次', async t => {
  const old=process.env.QIYU_MEMORY_V31_FINAL_EVENTS;
  process.env.QIYU_MEMORY_V31_FINAL_EVENTS='1';
  t.after(()=>{if(old===undefined)delete process.env.QIYU_MEMORY_V31_FINAL_EVENTS;else process.env.QIYU_MEMORY_V31_FINAL_EVENTS=old;});
  const devFlags=require('../src/development/dev-flags').parseDevFlags({QIYU_DEV_FLAGS:'LIFE_EVENTS'});
  const s=await openSession({devFlags});
  t.after(s.close);
  const answer=await s.send('下周我要去面试',true);
  assert.equal(s.store.lifeEventExtractionJobs.size,0);
  await s.req(answer.stream.stream_url);
  assert.equal(s.store.lifeEventExtractionJobs.size,1);
  await assert.rejects(s.req(answer.stream.stream_url),/409 STATE_TRANSITION_INVALID/);
  assert.equal(s.store.lifeEventExtractionJobs.size,1);
});

test('T19 关闭生成时，只有独立读取授权允许使用有效摘要',async t=>{
  const {createSummary}=require('../src/domain/conversation-summary');
  for(const summaryReadEnabled of [true,false]){
    const s=await openSession({summaryEnabled:false,summaryReadEnabled});
    t.after(s.close);
    await s.send('上次去看了雪');
    const account=s.store.account(s.con.account_id);
    s.store.conversationSummaries.set('s',createSummary({
      summaryId:'s',accountId:account.account_id,conversationId:s.con.conversation_id,
      messages:[...s.store.messages.values()],revocationEpoch:account.revocation_epoch,
      text:'那天看雪',modelRouteId:'test',promptVersion:'local',retentionExpiresAt:new Date(Date.now()+86400000).toISOString()
    }));
    await s.send('那天呢');
    assert.equal(Boolean(s.context().conversation_summary),summaryReadEnabled);
    assert.equal(s.store.conversationSummaryJobs.size,0);
  }
});

test('T16 已受理未消费时发生删除，旧令牌不得生成新回复',async t=>{
  const s=await openSession();
  t.after(s.close);
  const {asset}=await s.action((await s.send('我住在杭州')).memory_candidate);
  const old=await s.send('我平时住在哪里？',true);
  await s.req('relationship-assets/'+asset.asset_id,undefined,'DELETE');
  await assert.rejects(s.req(old.stream.stream_url),/409 MEMORY_CONTEXT_CHANGED|stream incomplete/);
  assert.equal(s.store.messages.size,3);
});
