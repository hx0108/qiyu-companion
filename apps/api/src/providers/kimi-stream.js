'use strict';

const KIMI_MODEL='kimi-k3';
const invalid=()=>new Error('KIMI_STREAM_UNVERIFIED');
const usageKeys=['prompt_tokens','completion_tokens','total_tokens'];
function validUsage(usage){
  return usageKeys.every(key=>Number.isSafeInteger(usage?.[key]) && usage[key]>=0) &&
    usage.total_tokens===usage.prompt_tokens+usage.completion_tokens;
}
const validId=value=>typeof value==='string' && /^[a-zA-Z0-9_./:-]{1,128}$/.test(value);

// Keep at most the unfinished SSE line and the current network chunk. Do not
// clone/tee a conversation stream or write its deltas to the usage ledger.
function verifiedStream(response,{signal,fingerprint=id=>id,close=()=>{},abortError,expectedModel=KIMI_MODEL}){
  const stats={status:response.status};
  let settled=false;
  function finish(state){
    if(settled)return;
    settled=true;
    close({...stats,state});
  }
  if(!response.body){
    finish('unverified');
    throw invalid();
  }
  const reader=response.body.pipeThrough(new TextDecoderStream('utf-8',{fatal:true}),{signal}).getReader();
  let pending='',done=false,hasText=false;
  const encoder=new TextEncoder();
  function verify(line){
    if(!line||line.startsWith(':')||line==='event: message')return;
    if(!line.startsWith('data:')||done)throw invalid();
    const raw=line.slice(5).trim();
    if(!raw)return;
    if(raw==='[DONE]'){
      if(!hasText||!stats.ref||stats.finish!=='stop'||stats.total_tokens===undefined)throw invalid();
      done=true;
      return;
    }
    const data=JSON.parse(raw);
    if(!data||data.error||!Array.isArray(data.choices)||data.choices.length>1||
      data.model!=null&&data.model!==expectedModel)throw invalid();
    if(data.id!=null){
      if(!validId(data.id))throw invalid();
      const ref=fingerprint(data.id);
      if(stats.ref&&stats.ref!==ref)throw invalid();
      stats.ref=ref;
    }
    const choice=data.choices[0],delta=choice?.delta;
    if(delta?.reasoning_content||delta?.tool_calls||delta?.function_call)throw invalid();
    const content=delta?.content;
    if(content!=null&&typeof content!=='string')throw invalid();
    if(content){
      if(data.model!==expectedModel||!validId(data.id)||stats.finish)throw invalid();
      stats.model=expectedModel;
      if(content.trim())hasText=true;
    }
    if(choice?.finish_reason!=null){
      if(choice.finish_reason!=='stop'||stats.finish)throw invalid();
      stats.finish='stop';
    }
    if(data.usage!=null){
      if(!stats.finish||stats.total_tokens!==undefined||!validUsage(data.usage))throw invalid();
      for(const key of usageKeys)stats[key]=data.usage[key];
      const cached=data.usage.prompt_tokens_details?.cached_tokens;
      if(Number.isSafeInteger(cached)&&cached>=0)stats.cached_tokens=cached;
    }
  }
  const body=new ReadableStream({
    async pull(controller){
      try{
        for(;;){
          signal?.throwIfAborted();
          const boundary=pending.indexOf('\n');
          if(boundary<0){
            if(pending.length>128*1024)throw invalid();
            const part=await reader.read();
            if(!part.done){pending+=part.value;continue;}
            if(!done||pending.trim())throw invalid();
            finish('returned');
            controller.close();
            return;
          }
          if(boundary>128*1024)throw invalid();
          const line=pending.slice(0,boundary).replace(/\r$/,'');
          pending=pending.slice(boundary+1);
          verify(line);
          if(line.startsWith('data:')){
            controller.enqueue(encoder.encode(line+'\n\n'));
            return;
          }
        }
      }catch(error){
        finish(signal?.aborted?'cancelled':'unverified');
        controller.error(signal?.aborted&&abortError?abortError():error?.name==='AbortError'?error:invalid());
        await reader.cancel();
      }
    },
    async cancel(){
      finish('cancelled');
      await reader.cancel();
    }
  },{highWaterMark:0});
  return new Response(body,{status:response.status,headers:{'content-type':'text/event-stream'}});
}
module.exports={verifiedStream,KIMI_MODEL,validUsage,validId};
