'use strict';
const {QwenAdapter}=require('./qwen-adapter');
// Explicit development opt-in; generated output still passes domain grounding,
// usage accounting and the configured real moderator before it is committed.
function createQwenInteractionProviders(env=process.env,{moderateText,fetchImpl}={}) {
 if(env.NODE_ENV!=='development'||env.QIYU_INTERACTION_QWEN_ENABLED!=='true'||env.QIYU_LLM_PROVIDER!=='qwen')return null;
 if(typeof moderateText!=='function')throw Error('INTERACTION_MODERATOR_REQUIRED');
 const adapter=new QwenAdapter({apiKey:env.QWEN_API_KEY||env.DASHSCOPE_API_KEY,baseUrl:env.QWEN_BASE_URL||env.DASHSCOPE_BASE_URL,fetchImpl:fetchImpl||globalThis.fetch});
 return interactionProvidersForAdapter(adapter, moderateText);
}
function interactionProvidersForAdapter(adapter, moderateText) {
 async function review(text,{accountId}={}){if(typeof accountId!=='string'||!accountId)throw Error('INTERACTION_MODERATION_ACCOUNT_REQUIRED');const result=await moderateText({text,accountId,direction:'OUTPUT'});return {allowed:result?.decision==='PASS'};}
 return {
  chain:{async generator(input,{signal}={}){const result=await adapter.generateOnce({text:'续写一行中文故事，不超过500字，只输出正文。输入：'+JSON.stringify(input),context:{},signal});return {text:result.text,usage:result.usage};},moderator:review},
  journal:{async generator(input){const result=await adapter.generateOnce({text:'根据来源生成手记，返回 JSON 对象 {"paragraphs":[{"kind":"FACT或REFLECTION","text":"文本","source_keys":["来源类型:来源ID"]}]}。FACT 必须逐字摘自来源；REFLECTION 必须以感受：开头。输入：'+JSON.stringify(input),context:{response_schema:true,interaction_journal:true}});const parsed=JSON.parse(result.text);return {paragraphs:parsed.paragraphs,usage:result.usage};},async moderator(value,metadata){return review(value.paragraphs.map(p=>p.text).join('\n'),metadata);}}
 };
}
module.exports={createQwenInteractionProviders, interactionProvidersForAdapter};
