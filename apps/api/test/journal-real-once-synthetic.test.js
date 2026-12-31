'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {main}=require('../scripts/verify-journal-real-once');
test('single journal smoke makes at most one model and moderation request',async()=>{
 const env={NODE_ENV:'development',QIYU_INTERACTION_QWEN_ENABLED:'true',QIYU_LLM_PROVIDER:'qwen',QWEN_API_KEY:'synthetic',QIYU_TEXT_MODERATION_PROVIDER:'tencent',TENCENT_SECRET_ID:'synthetic',TENCENT_SECRET_KEY:'synthetic',TENCENT_TEXT_MODERATION_BIZ_TYPE:'synthetic'};let qwen=0,tencent=0;
 const fetchImpl=async url=>{if(String(url).includes('tms.tencentcloudapi.com')){tencent++;return{ok:true,json:async()=>({Response:{Suggestion:'Pass',RequestId:'synthetic'}})};}qwen++;return{ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({paragraphs:[{kind:'FACT',text:'今天参观了公园。',source_keys:['MESSAGE:synthetic-message']}]})}}],usage:{input_tokens:1}})};};
 await main({environment:env,fetchImpl,once:true});assert.equal(qwen,1);assert.equal(tencent,1);
});
test('explicit once flag is required',async()=>{await assert.rejects(main({once:false}),/EXPLICIT_ONCE_REQUIRED/);});
test('failed generator reports safe stages without invoking moderation or retry',async()=>{const env={NODE_ENV:'development',QIYU_INTERACTION_QWEN_ENABLED:'true',QIYU_LLM_PROVIDER:'qwen',QWEN_API_KEY:'synthetic',QIYU_TEXT_MODERATION_PROVIDER:'tencent',TENCENT_SECRET_ID:'synthetic',TENCENT_SECRET_KEY:'synthetic',TENCENT_TEXT_MODERATION_BIZ_TYPE:'synthetic'};let calls=0;await assert.rejects(main({environment:env,once:true,fetchImpl:async()=>{calls++;throw Error('private-synthetic-content');}}),error=>{assert.deepEqual(error.diagnostics,{generator:'FAILED_OR_UNKNOWN',moderation:'NOT_STARTED'});assert.ok(!JSON.stringify(error.diagnostics).includes('private-synthetic-content'));return true;});assert.equal(calls,1);});
