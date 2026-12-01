'use strict';
const {QwenAdapter}=require('./qwen-adapter');
const {roomReplyText}=require('../domain/room-dialogue');

// Explicit development-only opt-in. Callers must supply the actual output
// moderator; absence is never treated as an approval.
function createQwenRoomProvider(environment=process.env,{moderateText,fetchImpl,diagnosticErrorCode=false}={}){
 if(environment.NODE_ENV!=='development'||environment.QIYU_ROOM_QWEN_ENABLED!=='true'||environment.QIYU_LLM_PROVIDER!=='qwen')return null;
 if(typeof moderateText!=='function')throw Error('ROOM_OUTPUT_MODERATOR_REQUIRED');
 const adapter=new QwenAdapter({apiKey:environment.QWEN_API_KEY||environment.DASHSCOPE_API_KEY,baseUrl:environment.QWEN_BASE_URL||environment.DASHSCOPE_BASE_URL,fetchImpl:fetchImpl||globalThis.fetch,diagnosticErrorCode});
 return roomProviderForAdapter(adapter, moderateText);
}
function roomProviderForAdapter(adapter, moderateText) {
 function inputText(input){
  if(input?.domain!=='ROOM_REAL'||!input.speaker||!Array.isArray(input.messages))throw Error('ROOM_PROVIDER_INPUT_INVALID');
  const roster=input.participants??[];
  const names=new Map(roster.map(({id,name})=>[id,name]));
  return JSON.stringify({
   speaker:{name:input.speaker.name,persona:input.speaker.persona},
   participants:roster.map(member=>member.name),
   messages:input.messages.map(message=>({
    actor:message.actor,
    ...(message.actor==='CHARACTER'?{name:names.get(message.speaker_character_id)||'房间成员'}:{}),
    ...(message.context_only?{context_only:true,kind:message.kind||'SHARED_REFERENCE'}:{}),
    text:message.text
   }))
  });
 }
 return {
  async inputModerator(input,{accountId}={}){
   if(typeof accountId!=='string'||!accountId)throw Error('ROOM_MODERATION_ACCOUNT_REQUIRED');
   inputText(input);
   const reviews=[];
   for(const message of input.messages){if(message.actor!=='USER'||typeof message.text!=='string'||!message.text.trim())continue;const result=await moderateText({text:message.text,accountId,direction:'INPUT'});if(!['PASS','REVIEW'].includes(result?.decision))return {allowed:false,reviews};if(result.decision==='REVIEW')reviews.push({decision:'REVIEW',provider_request_id:typeof result.providerRequestId==='string'?result.providerRequestId:null,policy_version:typeof result.policyVersion==='string'?result.policyVersion:null});}
   return {allowed:true,reviews};
  },
  async generator(input){
   const result=await adapter.generateOnce({text:inputText(input),context:{room_context:true},signal:input.signal});
   return {text:roomReplyText(result.text,input.speaker.name),usage:result.usage};
  },
  async streamingGenerator(input,push,{signal}={}){
   let raw='',visible='';
   async function emit(){
    const clean=roomReplyText(raw,input.speaker.name);
    if(!clean.startsWith(visible))throw Error('ROOM_STREAM_FINAL_MISMATCH');
    if(clean.length>visible.length)await push(clean.slice(visible.length));
    visible=clean;
   }
   const result=await adapter.generateStream({text:inputText(input),context:{room_context:true},signal,onFragment:async fragment=>{
    raw+=fragment;
    if(raw.length>4000)throw Error('ROOM_OUTPUT_INVALID');
    // Hold unfinished sentences so a split identity prefix can never appear in a preview.
    if(/[。！？!?]\s*$/u.test(raw))await emit();
   }});
   if(result.text!==raw)throw Error('ROOM_STREAM_FINAL_MISMATCH');
   await emit();
   return {text:visible,usage:result.usage};
  },
  async moderator(text,{accountId}={}){if(typeof accountId!=='string'||!accountId)throw Error('ROOM_MODERATION_ACCOUNT_REQUIRED');const result=await moderateText({text,accountId});return {allowed:result?.decision==='PASS'};}
 };
}
module.exports={createQwenRoomProvider, roomProviderForAdapter};
