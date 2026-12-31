'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DevelopmentStore } = require('../src/domain/store');
const { enqueueConversationSummary, runNextConversationSummaryJob } = require('../src/domain/conversation-summary-worker');

function fixture(turns) {
  const store = new DevelopmentStore({accountIds:['a']});
  const account = store.account('a');
  const conversation = {account_id:'a', conversation_id:'c', character_id:'ch', status:'OPEN'};
  store.characters.set('ch',{account_id:'a',status:'ACTIVE',version:1});
  store.conversations.set('c', conversation);
  function add(id, actor, pair, completed=true) {
    store.messages.set(id,{ message_id:id, conversation_id:'c', text:'合成'+id, actor,
      created_at:new Date(1000*store.messages.size).toISOString(), ai_generated:actor==='ASSISTANT',
      memory_turn:{ source_id:pair, completed } });
  }
  for(let k=0;k<turns;k++) {
    add('u'+k,'USER','u'+k);
    if(k===1) add('incomplete','USER','incomplete',false);
    add('a'+k,'ASSISTANT','u'+k);
  }
  return { store, account, conversation };
}

test('T07 只按完整对计数，严格超过预算才提前入队，重复调度复用同一边界',()=>{
  for(const [count,used,expected] of [[29,79,null],[29,80,null],[29,81,'a28'],[30,79,'a29'],[31,80,'a29']]){
    const input = {...fixture(count), estimatedTokens:used, budgetTokens:100};
    assert.equal(enqueueConversationSummary(input)?.source_to_id ?? null,expected);
    enqueueConversationSummary(input);
    assert.equal(input.store.conversationSummaryJobs.size,expected?1:0);
  }
});

test('T07 积压两批逐批追赶，每批 30 对，不含断流消息',async()=>{
  const input = fixture(61);
  const {store} = input;
  enqueueConversationSummary(input);
  const batches=[];
  const summaryGenerator=async({messages})=>{
    batches.push(messages);
    return {text:'合成摘要', provider:'fixture', modelVersion:'local'};
  };
  for(let i=0;i<2;i++) assert.equal((await runNextConversationSummaryJob({store,summaryGenerator})).state,'COMPLETED');
  assert.deepEqual(batches.map(b=>[b.length,b.at(-1).message_id]),[[60,'a29'],[60,'a59']]);
  assert.equal(batches.flat().some(m=>m.message_id==='incomplete'),false);
});

test('T19 停生成禁止入队和执行，生成中停用阻止提交',async t=>{
  const old=process.env.QIYU_MEMORY_SUMMARY_GENERATE;
  t.after(()=>{if(old===undefined) delete process.env.QIYU_MEMORY_SUMMARY_GENERATE; else process.env.QIYU_MEMORY_SUMMARY_GENERATE=old;});
  const input=fixture(30);
  process.env.QIYU_MEMORY_SUMMARY_GENERATE='off';
  assert.equal(enqueueConversationSummary(input),null);
  delete process.env.QIYU_MEMORY_SUMMARY_GENERATE;
  enqueueConversationSummary(input);
  const {store}=input;
  let calls=0;
  const summaryGenerator=async()=>{
    calls++;
    process.env.QIYU_MEMORY_SUMMARY_GENERATE='off';
    return {text:'迟到结果',provider:'fixture',modelVersion:'local'};
  };
  process.env.QIYU_MEMORY_SUMMARY_GENERATE='off';
  assert.equal((await runNextConversationSummaryJob({store,summaryGenerator})).state,'DISABLED');
  assert.equal(calls,0);
  delete process.env.QIYU_MEMORY_SUMMARY_GENERATE;
  assert.equal((await runNextConversationSummaryJob({store,summaryGenerator})).state,'CANCELLED');
  assert.equal(calls,1);
  assert.equal(store.conversationSummaries.size,0);
});

test('T19 禁读不复用前次正文，新的完整范围仍能生成且不能重复收费', async () => {
  const input = fixture(60);
  enqueueConversationSummary({...input,allowPrevious:false});
  const ranges = [];
  const summaryGenerator = async ({ previousSummary, messages }) => {
    assert.equal(previousSummary, null);
    ranges.push([messages[0].message_id, messages.at(-1).message_id]);
    return {text:'本段',provider:'fixture',modelVersion:'local'};
  };
  const run = () => runNextConversationSummaryJob({store:input.store,summaryGenerator});
  assert.equal((await run()).state,'COMPLETED');
  assert.equal((await run()).state,'COMPLETED');
  assert.equal((await run()).state,'IDLE');
  assert.deepEqual(ranges,[['u0','a29'],['u30','a59']]);
});
