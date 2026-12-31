'use strict';
const path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
const {parseEnv}=require('node:util');
const {createRoleGenerator}=require('../../src/role-creation/content');
const {createQwenReplyGenerator,createQwenStreamingReplyGenerator,QwenProviderError}=require('../../src/providers/qwen-adapter');
const {createTencentTextModeratorFromEnvironment}=require('../../src/providers/tencent-moderation-adapter');
const {ledger,transport,liveTransport,costs}=require('./guard.cjs');
const {KIMI_MODEL}=require('./stream.cjs');
const root=path.resolve(__dirname,'../../../..');
const stage=path.join(root,'output/qiyu-v3-stage-20261225');
function binding(){
  // This evaluation uses an explicit DashScope binding.
  const keys=['DASHSCOPE_API_KEY','TENCENT_SECRET_ID','TENCENT_SECRET_KEY','TENCENT_TEXT_MODERATION_BIZ_TYPE'];
  const raw=fs.readFileSync(path.join(root,'.env'),'utf8').split(/\r?\n/);
  const env=parseEnv(raw.filter(line=>keys.includes(line.split('=',1)[0])).join('\n'));
  if(!keys.every(k=>env[k]?.trim()))throw Error('STAGE_BINDING_MISSING');
  return {...env,QWEN_API_KEY:env.DASHSCOPE_API_KEY,QIYU_LLM_PROVIDER:'qwen',QIYU_TEXT_MODERATION_PROVIDER:'tencent'};
}
function blindProviders(model){
  const book=ledger(path.join(stage,'live-ledger'),'live','v9');
  const fetchImpl=transport('model',book,globalThis.fetch,model);
  const env=binding();
  const generate=createRoleGenerator({bailianKey:env.QWEN_API_KEY,fetchImpl});
  generate.modelVersion=model;
  const tms=createTencentTextModeratorFromEnvironment(env,{fetchImpl:transport('moderation',book)});
  const moderate=Object.assign(input=>tms({...input,accountId:crypto.randomUUID()}),tms);
  return {book,generate,moderate};
}
function liveGenerators(book,env,fetchImpl){
  const send=liveTransport('model',book,fetchImpl,KIMI_MODEL);
  const model={fetchImpl:async (...args)=>{
    try{return await send(...args);}
    catch(error){
      // A guard refusal or unverified receipt is never a retryable network error.
      if(error?.code==='STAGE_LIMIT')throw new QwenProviderError(error.code,error.message,error.status);
      throw error;
    }
  }};
  const settings=createRoleGenerator({bailianKey:env.QWEN_API_KEY,fetchImpl:liveTransport('model',book,fetchImpl)});
  const preview=createRoleGenerator({bailianKey:env.QWEN_API_KEY,...model});
  const generate=Object.assign(async input=>{
    const dialogue=input.dialogue===true;
    const result=await (dialogue?preview:settings)(input);
    return {...result,provider:dialogue?'kimi':'qwen'};
  },{promptVersion:settings.promptVersion});
  const sync=createQwenReplyGenerator(env,model);
  const stream=createQwenStreamingReplyGenerator(env,model);
  // The shared adapter labels streams with its configured default. Both
  // transport paths above require a verified Kimi receipt before returning.
  const label=reply=>({...reply,model_version:KIMI_MODEL,provider:reply.ai_generated?'kimi':'kimi-schema-fallback',
    disclaimer:reply.ai_generated?'这是由 Kimi K3 生成的 AI 内容，不代表真人或专业意见。':'本次未能生成有效的 AI 回复。'});
  const metadata={provider:'kimi',modelVersion:KIMI_MODEL};
  const replyGenerator=Object.assign(async (...args)=>label(await sync(...args)),metadata,{promptVersion:sync.promptVersion});
  const streamingReplyGenerator={...metadata,generateStream:async (...args)=>label(await stream.generateStream(...args))};
  return {generate,replyGenerator,streamingReplyGenerator};
}
function providers(mode){
  if(!['test','live'].includes(mode))throw Error('STAGE_MODE_REQUIRED');
  const book=ledger(path.join(stage,mode+'-ledger'),mode,mode==='live'?'v9':'v8');
  let generate,moderate,replyGenerator,streamingReplyGenerator;
  if(mode==='live'){
    const env=binding();
    const tms=createTencentTextModeratorFromEnvironment(env,{fetchImpl:liveTransport('moderation',book,globalThis.fetch)});
    moderate=Object.assign(input=>tms({...input,accountId:crypto.randomUUID()}),tms);
    ({generate,replyGenerator,streamingReplyGenerator}=liveGenerators(book,env,globalThis.fetch));
  }else{
    const finish=k=>book.reserve(k)({state:'synthetic'});
    moderate=async()=>{finish('moderation');return {decision:'PASS',providerRequestId:'fixture'};};
    generate=async({system,text})=>{
      finish('model');
      const input=JSON.parse(text);
      const data=system.includes('match-intent.v1')?{schema:'match-intent.v1',conditions:[],unresolved:[]}:
        system.includes('reply-preview.v1')?{schema:'reply-preview.v1',lines:[input.fields?.advice==='less'?'我听着呢。':'今天想从哪里讲起？']}:
        {schema:'role-patch.v1',changes:Object.entries(input.fields?.name?
          {expression_style:'慢慢说',personality:'细心',opening:'今天店里来了新花。'}:
          {name:'秋雨',gender:'female',occupation:'摄影师',age_years:30,personality:'温柔',opening:'来看看今天的照片吧。',relationship_to_user:'朋友'})
          .map(([field,value])=>({field,op:'set',value})),unresolved:[]};
      return {text:JSON.stringify(data),modelVersion:'fixture',providerRequestId:'fixture'};
    };
    replyGenerator=async()=>{finish('model');return {reply_text:'本地自检回复。',provider:'synthetic',model_version:'fixture',ai_generated:true};};
    streamingReplyGenerator={async generateStream(text,context,fragment){const r=await replyGenerator();await fragment(r.reply_text);return r;}};
  }
  const lane=(kind,limit)=>({costMicros:costs[kind],hourlyBudgetMicros:book.budgetMicros,dailyBudgetMicros:book.budgetMicros,
    hourlyLimit:limit,dailyLimit:limit,maxConcurrent:3});
  const cap=book.limits.model+book.limits.moderation;
  const roleCreation={enabled:true,demo:true,generation:true,commit:true,rehearsal:true,adjustment:true,
    maxExternalCalls:100,hourlyLimit:cap,dailyLimit:cap,generate,moderate,
    callLimits:{model:lane('model',book.limits.model),moderation:lane('moderation',book.limits.moderation)}};
  return {book,config:{roleCreation,replyGenerator,streamingReplyGenerator,textModerator:moderate}};
}
module.exports={providers,root,stage,blindProviders,liveGenerators};
