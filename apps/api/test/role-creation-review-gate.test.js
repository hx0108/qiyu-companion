'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {DevelopmentStore}=require('../src/domain/store');
const {createApp}=require('../src/app');
const {createRoleCreationState}=require('../src/persistence/postgres-role-creation');
const raw='待复核的合成内容。';
async function exercise(t,{stream=false,legacy=false,finalReview=false,inputReview=false,fail=false,noModerator=false,photo=false}={}){
  const store=new DevelopmentStore(),aid='acct_dev_alice';
  const roles=createRoleCreationState();
  store.roleCreationAccounts=new Map([[aid,roles]]);
  const calls=[];
  const textModerator=async({direction,text})=>{
    calls.push(direction);
    const review=direction==='INPUT'?inputReview:!finalReview||text===raw;
    return {decision:review?'REVIEW':'PASS',providerRequestId:'synthetic',policyVersion:'synthetic'};
  };
  const response={reply_text:raw,provider:'test',model_version:'syn',ai_generated:true};
  const sent=[];
  const imageReply=photo&&require('../src/providers/email-reply-providers').emailReplyProviders(
    {QWEN_API_KEY:'offline'},{enabled:true},{fetchImpl:async(url,init)=>{
      const body=JSON.parse(init.body);sent.push(body);
      const reply={schema_version:'companion_reply.v1',reply_text:'看到了。',style_tags:[],emotion:'calm',
        speech:{eligible:false,style:null},image_suggestion:{eligible:false,scene_code:null},
        world_state_patch_candidate:null,reality_action_candidate:null};
      return Response.json({model:body.model,id:'local',usage:{prompt_tokens:40,completion_tokens:9,total_tokens:49},
        choices:[{finish_reason:'stop',message:{content:JSON.stringify(reply)}}]});
    }});
  const server=createApp({store,roleCreation:{enabled:true,demo:true},textModerator:noModerator?null:textModerator,
    imageStore:{readImage:async()=>Buffer.from('synthetic-image')},
    replyGenerator:photo?imageReply.replyGenerator:async()=>{calls.push('sync');return {...response}},
    streamingReplyGenerator:{async generateStream(text,ctx,push){
      calls.push('stream');
      if(fail)throw Error('disconnected');
      // A provider may ignore the callback's return. It must not decide publication.
      await push(raw.slice(0,3));await push(raw.slice(3));
      return {...response};
    }}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
  const base='http://127.0.0.1:'+server.address().port;
  const headers={'content-type':'application/json',authorization:'Bearer dev-alice-token'};
  async function api(path,body,expectedStatus){
    const r=await fetch(base+'/api/v1'+path,{method:body?'POST':'GET',headers:{...headers,'idempotency-key':randomUUID()},body:JSON.stringify(body)});
    const x=await r.json();
    if(expectedStatus)assert.equal(r.status,expectedStatus,path+' '+x.error?.code);
    else assert.ok(r.ok,path+' '+x.error?.code);
    return x;
  }
  const n=(await api('/required-notices')).notices[0];
  await api('/required-notices/'+n.notice_id+'/displayed',{notice_version:n.notice_version});
  await api('/age/declarations',{date_of_birth:'1990-01-01',confirmed_18_plus:true});
  const {character_id}= (await api('/characters',{name:'合成角色'})).character;
  const {conversation_id}= (await api('/conversations',{character_id})).conversation;
  roles.presentations.set(character_id,{account_id:aid,character_id,origin:legacy?'legacy':'custom',style_options:{},ext_rev:1});
  calls.length=0;
  const path='/conversations/'+conversation_id+'/messages';
  const request={content:{text:'现在几点啦'},stream};
  if(photo){
    const asset_id='img_synthetic';
    store.mediaAssets.set(asset_id,{asset_id,account_id:aid,conversation_id,type:'USER_CONTEXT_IMAGE',
      state:'AVAILABLE',object_key:'synthetic',mime_type:'image/png'});
    request.attachments=[{asset_id,purpose:'CONTEXT_IMAGE'}];
  }
  const out=await api(path,request,noModerator&&!legacy?503:undefined);
  if(noModerator&&!legacy){
    assert.equal(out.error.code,'DEPENDENCY_UNAVAILABLE');
    assert.equal(store.messages.size,0);
    return {calls};
  }
  let result=JSON.stringify(out);
  if(stream&&!inputReview&&!photo){
    assert.equal(out.stream?.mode,'live');
    result+=await(await fetch(base+out.stream.stream_url,{headers})).text();
  }
  result+=JSON.stringify(await api(path));
  return {result,calls,sent};
}
for(const stream of [false,true])test('V3 Qwen blocks '+(stream?'SSE admission':'sync')+' when moderation is missing',async t=>{
  const {calls}=await exercise(t,{stream,noModerator:true});assert.deepEqual(calls,[]);
});
test('legacy roles still support offline generators without a moderator',async t=>{
  const {calls,result}=await exercise(t,{legacy:true,noModerator:true});
  assert.deepEqual(calls,['sync']);assert.ok(result.includes(raw));
});
test('V3 Qwen keeps approved photos on the existing multimodal path and moderates both directions',async t=>{
  const {sent,calls,result}=await exercise(t,{photo:true,stream:true,finalReview:true});
  assert.deepEqual(calls,['INPUT','OUTPUT']);assert.equal(sent.length,1);
  assert.equal(sent[0].model,'qwen3.8-flash');
  assert.ok(sent[0].messages.at(-1).content.some(x=>x.image_url?.url==='data:image/png;base64,'+Buffer.from('synthetic-image').toString('base64')));
  assert.ok(result.includes('看到了。'));
});
test('new role sync REVIEW never displays or persists the proposed text',async t=>{
 const x=await exercise(t);assert.ok(x.calls.includes('sync'));assert.ok(!x.result.includes(raw));
});
test('new role blocks an input awaiting review before model dispatch',async t=>{
 const x=await exercise(t,{inputReview:true});assert.deepEqual(x.calls,['INPUT']);
});
test('legacy role preserves existing REVIEW behavior',async t=>{
 const x=await exercise(t,{legacy:true});assert.ok(x.result.includes(raw));
});
test('a completed stream rejected by full-text review cannot leak even its early chunks',async t=>{
 const x=await exercise(t,{stream:true,finalReview:true});assert.ok(x.calls.includes('stream'));
 assert.doesNotMatch(x.result,/待复核|合成内容|event: message\.chunk/);
});
test('a failed V3 stream does not repeat a paid request as sync fallback',async t=>{
 const x=await exercise(t,{stream:true,fail:true});assert.ok(x.calls.includes('stream'));assert.ok(!x.calls.includes('sync'));
});
