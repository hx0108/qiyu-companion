'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {formatFailure,runProbe}=require('../scripts/verify-room-real-once');
const {QwenAdapter}=require('../src/providers/qwen-adapter');
const {safeQwenErrorCode}=require('../src/providers/qwen-safe-error');
const {createQwenRoomProvider}=require('../src/providers/qwen-room-provider');
test('room real check diagnostics expose only a validated code and HTTP status',()=>{
 assert.equal(formatFailure({code:'QWEN_UPSTREAM_REJECTED',details:{upstream_status:401,secret:'hidden'},message:'private response'}),'ROOM_REAL_CHECK_FAILED QWEN_UPSTREAM_REJECTED upstream_http_status=401');
 assert.equal(formatFailure({code:'sensitive text',details:{upstream_status:'private'}}),'ROOM_REAL_CHECK_FAILED ERROR');
 assert.equal(formatFailure({code:'QWEN_UPSTREAM_REJECTED',details:{upstream_status:403,upstream_code:'AllocationQuota.FreeTierOnly'}}),'ROOM_REAL_CHECK_FAILED QWEN_UPSTREAM_REJECTED upstream_http_status=403 upstream_code=AllocationQuota.FreeTierOnly');
});
test('Qwen-only diagnostic makes one model request and no moderation, including failure',async()=>{
 for(const failed of [false,true]){
  let requests=0,moderations=0;
  const env={NODE_ENV:'development',QIYU_ROOM_QWEN_ENABLED:'true',QIYU_LLM_PROVIDER:'qwen',QWEN_API_KEY:'synthetic'};
  const provider=createQwenRoomProvider(env,{moderateText:async()=>{moderations++;throw Error('unexpected');},diagnosticErrorCode:true,fetchImpl:async()=>{requests++;return failed?new Response(JSON.stringify({error:{code:'AccessDenied',message:'private'}}),{status:403}):new Response(JSON.stringify({choices:[{message:{content:'synthetic'}}]}),{status:200});}});
  if(failed)await assert.rejects(runProbe(provider,{qwenOnly:true}),error=>error.details.upstream_code==='AccessDenied');
  else assert.deepEqual(await runProbe(provider,{qwenOnly:true}),{model:'nonempty'});
  assert.equal(requests,1);assert.equal(moderations,0);
 }
});
test('diagnostic reads only allowlisted Qwen code from bounded synthetic errors',async()=>{
 const response=(text)=>new Response(text,{status:403});
 const adapter=new QwenAdapter({apiKey:'synthetic',diagnosticErrorCode:true,fetchImpl:async()=>response(JSON.stringify({error:{code:'AccessDenied',message:'private response'}}))});
 await assert.rejects(adapter.generateOnce({text:'synthetic'}),error=>error.details.upstream_status===403&&error.details.upstream_code==='AccessDenied'&&!formatFailure(error).includes('private response'));
 assert.equal(await safeQwenErrorCode(response(JSON.stringify({error:{code:'secret-value'}}))),null);
 assert.equal(await safeQwenErrorCode(response('x'.repeat(9000))),null);
});
