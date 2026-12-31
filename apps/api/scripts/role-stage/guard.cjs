'use strict';
const fs=require('node:fs'),path=require('node:path');
const {AsyncLocalStorage}=require('node:async_hooks');
const {createHash}=require('node:crypto');
const {verifiedStream,KIMI_MODEL}=require('./stream.cjs');
const request=new AsyncLocalStorage();
const hosts={model:'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',moderation:'https://tms.tencentcloudapi.com'};
const costs={model:160000,moderation:80000};
const caps=Object.freeze({model:80,moderation:200});
const liveCaps=Object.freeze({model:90,moderation:195});
const dialogueCaps=Object.freeze({model:120,moderation:260});
const blindCaps=Object.freeze({model:160,moderation:330});
const models=Object.freeze(['qwen3.8-flash','deepseek-v4.1-flash-1214','kimi-k3']);
const deny=()=>Object.assign(new Error('Stage request blocked'),{code:'STAGE_LIMIT',status:429});
const fingerprint=s=>createHash('sha256').update(s).digest('hex').slice(0,20);
function sameOrigin(req,origin){
  const h=req.headers;
  if(h.host!==new URL(origin).host || h.origin && h.origin!==origin) return false;
  if(h['sec-fetch-site'] && !['none','same-origin'].includes(h['sec-fetch-site']))return false;
  return ['GET','HEAD'].includes(req.method)||h.origin===origin;
}
// Immutable, exclusive reservation per attempt. A partial write or an unknown
// upstream response still consumes a slot. All services share this directory.
function ledger(dir,mode='test',phase='v7'){
  if(!['test','live'].includes(mode)||!['v7','v8','v9'].includes(phase))throw deny();
  const blind=mode==='live'&&phase==='v9';
  const dialogue=mode==='live'&&phase==='v8';
  const limits=mode==='test'?caps:blind?blindCaps:dialogue?dialogueCaps:liveCaps;
  const budgetMicros=blind?55000000:dialogue?40000000:30000000;
  fs.mkdirSync(dir,{recursive:true});
  function status(){
    const list=fs.readdirSync(dir);
    const used=Object.fromEntries(Object.keys(limits).map(k=>[k,list.filter(n=>n.startsWith(k+'-')&&n.endsWith('.hold')).length]));
    const remaining={model:limits.model-used.model,moderation:limits.moderation-used.moderation};
    let reservedMicros=used.model*costs.model+used.moderation*costs.moderation;
    if(blind)for(let i=102;i<=used.model;i++){
      const {costMicros}=JSON.parse(fs.readFileSync(path.join(dir,'model-'+i+'.hold')));
      if(!Number.isSafeInteger(costMicros)||costMicros<costs.model)throw deny();
      reservedMicros+=costMicros-costs.model;
    }
    return {used,remaining,reservedMicros,available:remaining.model>0&&remaining.moderation>1&&reservedMicros<=budgetMicros-costs.model-2*costs.moderation};
  }
  function reserve(kind,stats={}){
    if(!Object.hasOwn(limits,kind))throw deny();
    const {used,reservedMicros}=status();
    if(reservedMicros+costs[kind]>budgetMicros || used[kind]>=limits[kind])throw deny();
    // Fixed synthetic cohorts must leave enough capacity for hands-on use,
    // including when the adapter repairs its output.
    const slot=request.getStore()?.slot;
    let ceiling=limits[kind];
    const price=stats.costMicros??costs[kind];
    if(!Number.isSafeInteger(price)||price<costs[kind]||price>budgetMicros-reservedMicros)throw deny();
    if(blind){
      if(!Number.isInteger(slot)||!(slot>=1&&slot<=8||slot>=51&&slot<=59))throw deny();
      if(slot>=51){
        ceiling=slot<=53?(kind==='model'?125:267):(kind==='model'?145:295);
        if(budgetMicros-reservedMicros-price<7500000)throw deny();
      }
    }
    if(slot>=31&&slot<=33)ceiling=Math.min(ceiling,caps[kind]-(kind==='model'?12:45));
    if(slot>=35&&slot<=37)ceiling=Math.min(ceiling,liveCaps[kind]-(kind==='model'?12:23));
    // Non-overlapping portions of the existing ledger. The first 83/183
    // holds predate the comparison. An interrupted arm is never replayed.
    if(dialogue&&slot>=41&&slot<=46){
      const index=slot<44?0:1;
      const size=kind==='model'?9:18;
      const start=(kind==='model'?83:183)+index*size;
      if(used[kind]<start)throw deny();
      ceiling=start+size;
    }
    // Follow-ups share the same unspent tail. They cannot reset the budget.
    if(dialogue&&(slot===47||slot===48)){
      const offset=slot-47;
      if(used[kind]<(kind==='model'?98+offset:213+offset*2))throw deny();
      ceiling=kind==='model'?101:219;
    }
    for(let n=used[kind]+1;n<=ceiling;n++){
      const file=path.join(dir,kind+'-'+n);
      const at=Date.now();
      try {
        fs.writeFileSync(file+'.hold',JSON.stringify({at,slot:request.getStore()?.slot,kind,n,...stats,costMicros:price}),{flag:'wx',flush:true});
        return result=>fs.writeFileSync(file+'.result',JSON.stringify({elapsedMs:Date.now()-at,...result}),{flag:'wx',flush:true});
      } catch(e){if(e.code!=='EEXIST'||blind)throw e;}
    }
    throw deny();
  }
  return {status,reserve,limits,budgetMicros,blind};
}
const labels=['松岚纸桥','霜羽相框','栀青纸舟'];
const safeCode=value=>typeof value==='string' && /^[a-zA-Z0-9._-]{1,64}$/.test(value)?value:undefined;
function transport(kind,book,fetchImpl=globalThis.fetch,candidate){
  if(candidate!==undefined&&(!book.blind||kind!=='model'||!models.includes(candidate)))throw deny();
  return async (url,init)=>{
    if(url!==hosts[kind]||init.method!=='POST'||init.signal?.aborted)throw deny();
    const body=JSON.parse(init.body);
    const opts={...init,redirect:'error'};
    let input,costMicros=costs[kind];
    const run=request.getStore();
    if(kind==='model'){
      if(body.model!=='qwen3.8-flash'||body.enable_thinking!==false||!Array.isArray(body.messages)||
        body.messages.some(m=>typeof m.content!=='string')||Buffer.byteLength(init.body)>96*1024)throw deny();
      input=body.messages.map(m=>m.content).join('\n');
      opts.body=JSON.stringify({...body,max_tokens:2048});
      if(candidate){
        if(run?.slot<=53&&run.slot>=51&&candidate!==models[run.slot-51])throw deny();
        const {max_tokens,preserve_thinking,...requestBody}=body;
        opts.body=JSON.stringify({...requestBody,model:candidate,temperature:1,top_p:0.95,
          max_completion_tokens:384,stream:body.stream===true});
        const maxInput=Buffer.byteLength(opts.body)+1536;
        const [p,q]=candidate===models[2]?[20,100]:candidate===models[1]?[2,8]:[1,3];
        costMicros=Math.max(costMicros,p*maxInput+q*384);
      }
    }else{
      input=Buffer.from(body.Content,'base64').toString('utf8');
      if(body.Type!=='TEXT'||Array.from(input).length>10000)throw deny();
    }
    const privateField=/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|(?:验证码|密码|令牌|密钥)[是为:：\s]*[A-Z0-9_-]{4,}|(?:出生日期|生日)[是:：\s]*\d{4}[-/年]\d{1,2}/i.test(input);
    if(privateField)throw deny();
    const start=Date.now();
    const receipt=book.reserve(kind,{costMicros,bytes:Buffer.byteLength(input),stream:body.stream===true,
      ...(run?.slot>=13?{markers:labels.flatMap((v,i)=>input.includes(v)?[i]:[])}:{})});
    const close=stats=>{
      receipt(stats);
      run?.observe?.({kind,costMicros,elapsedMs:Date.now()-start,...stats});
    };
    let res;
    try{res=await fetchImpl(url,opts);}
    catch(e){close({state:'unknown',code:safeCode(e.cause?.code||e.name)});throw e;}
    if(candidate===KIMI_MODEL&&body.stream===true&&res.ok){
      return verifiedStream(res,{signal:init.signal,fingerprint,close});
    }
    const stats={status:res.status,state:res.ok?'returned':'rejected'};
    if(!body.stream||!res.ok){
      try{
        const data=await res.clone().json();
        const receipt=kind==='model'?data.id:data.Response?.RequestId;
        if(typeof receipt==='string')stats.ref=fingerprint(receipt);
        if(kind==='model') {
          stats.model=safeCode(data.model);
          stats.finish=safeCode(data.choices?.[0]?.finish_reason);
          const cached=data.usage?.prompt_tokens_details?.cached_tokens;
          if(Number.isSafeInteger(cached))stats.cached_tokens=cached;
          if(run?.slot>=13){
            // Diagnose type mismatches on synthetic probes only, never log generated values.
            try{
              const result=JSON.parse(data.choices[0].message.content);
              if(Array.isArray(result?.changes)){
                const {FIELD_NAMES,validateFields}=require('../../src/role-creation/content/fields');
                stats.invalid=result.changes.flatMap(item=>{
                  if(item?.op!=='set'||!FIELD_NAMES.includes(item.field))return [];
                  try{validateFields({[item.field]:item.value},{partial:true});return [];}
                  catch{return [item.field+'-'+typeof item.value];}
                });
              }
            }catch{stats.shapeUnknown=true;}
          }
          for(const k of ['prompt_tokens','completion_tokens','total_tokens']) {
            if(Number.isSafeInteger(data.usage?.[k]))stats[k]=data.usage[k];
          }
        }else{
          stats.verdict=safeCode(data.Response?.Suggestion);
          // Only the dedicated synthetic diagnostics cohort. Never persist
          // moderation details, text or account data from hands-on sessions.
          if(run?.slot===48&&stats.verdict==='Review'){
            stats.label=safeCode(data.Response?.Label);
            if(Number.isFinite(data.Response?.Score))stats.score=data.Response.Score;
          }
        }
        const error=data.Response?.Error||data.error;
        if(error){stats.state='rejected';stats.code=safeCode(error.Code||error.code);}
      }catch{stats.state='unreadable';}
    }
    if(candidate&&res.ok&&!body.stream&&(stats.model!==candidate||!stats.ref||
      !['prompt_tokens','completion_tokens','total_tokens'].every(k=>Number.isSafeInteger(stats[k])&&stats[k]>=0))){
      close({...stats,state:'unverified'});
      throw deny();
    }
    close(stats);
    return res;
  };
}
// The live UI must never spend from the blind or baseline cohorts.
function liveTransport(kind,book,fetchImpl,candidate){
  if(!book.blind||typeof fetchImpl!=='function'||candidate!==undefined&&candidate!==KIMI_MODEL)throw deny();
  const send=transport(kind,book,fetchImpl,candidate);
  return async (url,init)=>{
    const slot=request.getStore()?.slot;
    if(!Number.isInteger(slot)||!(slot>=1&&slot<=8||slot>=56&&slot<=59))throw deny();
    return send(url,init);
  };
}
module.exports={ledger,transport,liveTransport,request,costs,caps,hosts,sameOrigin};
