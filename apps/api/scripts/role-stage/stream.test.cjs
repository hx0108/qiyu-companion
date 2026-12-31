'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {request,hosts}=require('./guard.cjs');
const {liveGenerators}=require('./providers.cjs');
const {catalog,rehearse}=require('../../src/role-creation/content');
const {SENT_MEMORY_REFS,VERIFY_OUTBOUND}=require('../../src/domain/memory-reference-service');
const model='kimi-k3',id='raw-provider-id';
const usage={prompt_tokens:143,completion_tokens:13,total_tokens:156};
const companion={schema_version:'companion_reply.v1',reply_text:'收工啦。',style_tags:[],emotion:'calm',
  speech:{eligible:false,style:null},image_suggestion:{eligible:false,scene_code:null},
  world_state_patch_candidate:null,reality_action_candidate:null};
const chunk=(content,extra={})=>({model,id,choices:[{delta:{content}}],...extra});
const tail=[{id,model,choices:[{delta:{},finish_reason:'stop'}]},{choices:[],usage},'[DONE]'];
const encode=frames=>Buffer.from(frames.map(x=>'data: '+(typeof x==='string'?x:JSON.stringify(x))+'\r\n\r\n').join(''));
function stream(frames) {
  const bytes=encode(frames);
  return new Response(new ReadableStream({
    start(controller){
      for(let i=0;i<bytes.length;i+=7)controller.enqueue(bytes.subarray(i,i+7));
      controller.close();
    }
  }),{headers:{'content-type':'text/event-stream'}});
}
function json(payload,actual=model){
  return Response.json({model:actual,id,usage,choices:[{finish_reason:'stop',message:{content:JSON.stringify(payload)}}]});
}
function fixture(respond){
  const holds=[],receipts=[],bodies=[];
  const book={blind:true,reserve(kind,stats){
    holds.push({kind,...stats});
    return receipt=>receipts.push(receipt);
  }};
  const generators=liveGenerators(book,{QIYU_LLM_PROVIDER:'qwen',QWEN_API_KEY:'offline'},async (url,init)=>{
    assert.equal(url,hosts.model);
    assert.equal(init.redirect,'error');
    assert.ok(init.signal instanceof AbortSignal);
    assert.equal(holds.length,bodies.length+1);
    bodies.push(JSON.parse(init.body));
    return respond(bodies.at(-1),init);
  });
  return {...generators,holds,receipts,bodies};
}
const run=(fn,slot=1)=>request.run({slot},fn);
test('trial and replay share Kimi, retain moderation and usage, settings stay on Qwen',async()=>{
  const {generate,bodies}=fixture(b=>b.model===model?json({schema:'reply-preview.v1',lines:['收工啦。']}):json({},b.model));
  const fields=catalog({demo:true})[0].fields;
  const checks=[],versions=[];
  const options={fields,text:'桌子终于装好了',generate,
    moderate:async ({direction})=>{checks.push(direction);return {decision:'PASS'};},
    onUsage:async e=>{if(e.kind==='model')versions.push(e.modelVersion);}};
  for(const replayAfterTune of [false,true]){
    const {reply}=await run(()=>rehearse({...options,replayAfterTune}),replayAfterTune?56:8);
    assert.equal(reply,'收工啦。');
  }
  const setting=await run(()=>generate({system:'role-patch.v1',text:'{}'}),59);
  assert.equal(setting.modelVersion,'qwen3.8-flash');
  assert.deepEqual(bodies.map(x=>x.model),[model,model,'qwen3.8-flash']);
  assert.deepEqual(versions,[model,model]);
  assert.deepEqual(checks,['INPUT','OUTPUT','INPUT','OUTPUT']);
});
test('formal synchronous and streaming calls preserve memory receipts and report verified identity and usage',async()=>{
  const {replyGenerator,streamingReplyGenerator,receipts,bodies,holds}=fixture(b=>b.stream?
    stream([{choices:[{delta:{}}]},chunk('收工'),chunk('啦。'),...tail]):json(companion));
  let verified=0;
  const context={memory_refs:[],[VERIFY_OUTBOUND]:async()=>{verified++;}};
  const output=[];
  const sync=await run(()=>replyGenerator('终于好了',context),57);
  const streamed=await run(()=>streamingReplyGenerator.generateStream('终于好了',context,s=>output.push(s)),58);
  for(const result of [sync,streamed]){
    assert.equal(result.provider,'kimi');
    assert.equal(result.model_version,model);
    assert.match(result.disclaimer,/Kimi K3/);
    assert.equal(result.ai_generated,true);
    assert.deepEqual(result[SENT_MEMORY_REFS],[]);
    assert.deepEqual(result.usage,usage);
  }
  assert.equal(verified,2);
  assert.deepEqual(output,['收工啦。']);
  assert.ok(bodies.every(b=>b.model===model&&b.max_completion_tokens===384));
  assert.equal(bodies[1].stream_options.include_usage,true);
  assert.ok(holds.every(h=>h.costMicros>=160000));
  assert.equal(receipts.length,2);
  assert.ok(receipts.every(r=>r.model===model&&r.state==='returned'&&r.finish==='stop'&&r.total_tokens===156&&r.ref));
  assert.doesNotMatch(JSON.stringify([holds,receipts]),/终于|收工|raw-provider-id/);
});
test('unverified model or wrong slot fails closed, schema fallback is never labeled AI generated',async()=>{
  const bad=fixture(()=>json(companion,'qwen3.8-flash'));
  await assert.rejects(run(()=>bad.replyGenerator('合成样例',{})));
  assert.equal(bad.holds.length,1);
  assert.equal(bad.receipts[0].state,'unverified');
  for(const slot of [0,9,51,53,54,55,60,undefined]){
    await assert.rejects(request.run({slot},()=>bad.replyGenerator('合成样例',{})));
  }
  assert.equal(bad.holds.length,1);
  const fallback=fixture(()=>json({}));
  const result=await run(()=>fallback.replyGenerator('合成样例',{}));
  assert.equal(result.ai_generated,false);
  assert.equal(result.provider,'kimi-schema-fallback');
  assert.equal(fallback.holds.length,2);
});
test('a missing, changed, or conflicting identity never reaches the fragment callback',async()=>{
  for(const extra of [{model:undefined},{model:'other'},{id:'other'},{error:{message:'synthetic'}}]){
    const {streamingReplyGenerator,receipts}=fixture(()=>stream([chunk('已核验。'),chunk('未核验。',extra),...tail]));
    const output=[];
    await assert.rejects(run(()=>streamingReplyGenerator.generateStream('测试',{},s=>output.push(s))));
    assert.deepEqual(output,['已核验。']);
    assert.deepEqual(receipts.map(r=>r.state),['unverified']);
    assert.doesNotMatch(JSON.stringify(receipts),/核验|raw-provider-id|synthetic/);
  }
});
test('empty, invalid, unterminated and unmetered streams cannot be committed',async()=>{
  for(const frames of [tail,[chunk('话'),'{',...tail],[chunk('话'),...tail.slice(0,2)],
    [chunk('话'),tail[0],'[DONE]'],[chunk('话'),tail[1],'[DONE]'],[chunk('话'),...tail,chunk('多余内容')]]){
    const {streamingReplyGenerator,receipts}=fixture(()=>stream(frames));
    await assert.rejects(run(()=>streamingReplyGenerator.generateStream('测试',{},()=>true)));
    assert.deepEqual(receipts.map(r=>r.state),['unverified']);
  }
});
test('moderation rejection and caller abort close the stream without retry or a second receipt',async()=>{
  for(const reject of [true,false]){
    const controller=new AbortController();
    const {streamingReplyGenerator,receipts,holds}=fixture(()=>stream([chunk('第一句。'),chunk('第二句。'),...tail]));
    const output=[];
    await assert.rejects(run(()=>streamingReplyGenerator.generateStream('测试',{},s=>{
      output.push(s);
      if(reject)return false;
      controller.abort();
    },controller.signal)),{code:reject?'QWEN_STREAM_INTERCEPTED':'QWEN_TIMEOUT'});
    assert.deepEqual(output,['第一句。']);
    assert.equal(holds.length,1);
    assert.equal(receipts.length,1);
    assert.notEqual(receipts[0].state,'returned');
  }
});
