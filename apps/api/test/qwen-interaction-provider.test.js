'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {createQwenInteractionProviders}=require('../src/providers/qwen-interaction-provider');
test('development providers use one generation call and account-scoped output moderation',async()=>{
 const env={NODE_ENV:'development',QIYU_INTERACTION_QWEN_ENABLED:'true',QIYU_LLM_PROVIDER:'qwen',QWEN_API_KEY:'synthetic'};let calls=0,seen;const requests=[];
 const fetchImpl=async(_url,options)=>{requests.push(JSON.parse(options.body));return {ok:true,json:async()=>({choices:[{message:{content:++calls===1?'续写':'{"paragraphs":[{"kind":"FACT","text":"今天散步","source_keys":["MESSAGE:1"]}]}'}}],usage:{total_tokens:3}})};};
 const providers=createQwenInteractionProviders(env,{fetchImpl,moderateText:async value=>(seen=value,{decision:'PASS'})});
 assert.equal((await providers.chain.generator({turns:[]})).text,'续写');assert.equal((await providers.journal.generator({sources:[]})).paragraphs[0].text,'今天散步');
 const system=requests[1].messages.filter(item=>item.role==='system').map(item=>item.content).join('\n');assert.match(system,/手记 JSON/);assert.doesNotMatch(system,/companion_reply\.v1/);
 assert.deepEqual(await providers.chain.moderator('续写',{accountId:'a'}),{allowed:true});assert.equal(seen.accountId,'a');assert.equal(calls,2);
 assert.equal(createQwenInteractionProviders({...env,NODE_ENV:'production'},{moderateText:async()=>({decision:'PASS'})}),null);
 assert.throws(()=>createQwenInteractionProviders(env,{}),/INTERACTION_MODERATOR_REQUIRED/);
});
test('chain generation honors cancellation before contacting Qwen',async()=>{
 const env={NODE_ENV:'development',QIYU_INTERACTION_QWEN_ENABLED:'true',QIYU_LLM_PROVIDER:'qwen',QWEN_API_KEY:'synthetic'};
 let calls=0;const providers=createQwenInteractionProviders(env,{fetchImpl:async()=>{calls++;throw Error('unexpected');},moderateText:async()=>({decision:'PASS'})});
 const controller=new AbortController();controller.abort();
 await assert.rejects(providers.chain.generator({turns:[]},{signal:controller.signal}));
 assert.equal(calls,0);
});
