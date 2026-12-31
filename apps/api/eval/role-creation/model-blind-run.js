'use strict';
// Single-use, offline by default. Only the explicit CLI branch loads the live binding.
const fs=require('node:fs');
const {join,resolve}=require('node:path');
const {createHash}=require('node:crypto');
const {isDeepStrictEqual:equal}=require('node:util');
const {catalog,rehearse,PROMPT_VERSION}=require('../../src/role-creation/content');
const {request}=require('../../scripts/role-stage/guard.cjs');
const models=Object.freeze(['qwen3.8-flash','deepseek-v4.1-flash-1214','kimi-k3']);
const keys=['model','moderation'];
const initialMicros=33680000;
const initial={model:101,moderation:219},limits={model:24,moderation:48},keep={model:35,moderation:63};
const origin=resolve(__dirname,'../../../..');
const dir=join(origin,'output/qiyu-v3-stage-20261225/model-blind-v9');
const digest=data=>createHash('sha256').update(data).digest('hex');
const suiteHash='69e8d4aee07a711e17efcaa06cf1856100d3e298039b03d4e092bb9c318153b0';
const nonnegative=x=>Number.isSafeInteger(x)&&x>=0;
const usageKeys=['prompt_tokens','completion_tokens','total_tokens'];
class Stop extends Error{}
function need(ok,code){if(!ok)throw new Stop(code);}
function parseArgs(args){need(args.length===1&&args[0]==='--execute','EXPLICIT_EXECUTE_ONLY');}
function source(live){
  const names=['eval/role-creation/model-blind-cases.json','eval/role-creation/model-blind-run.js','eval/role-creation/model-blind-protocol.json',
    'src/role-creation/content/catalog-v3.js','src/role-creation/content/reply.js','src/role-creation/content/provider.js',
    'src/role-creation/content/fields.js','src/role-creation/content/catalog.js','src/role-creation/content/index.js',
    'src/domain/model-output-policy.js','src/domain/safety-policy.js','src/providers/tencent-moderation-adapter.js',
    'src/role-creation/response-style.js','src/role-creation/turn-rhythm.js','src/role-creation/voice.js',
    'src/providers/qwen-adapter.js','scripts/role-stage/guard.cjs','scripts/role-stage/providers.cjs'];
  if(live)names.push('eval/role-creation/model-blind-pack.js');
  return Object.fromEntries(names.map(k=>[k,digest(fs.readFileSync(join(origin,'apps/api',k)))]));
}
function snapshot(book){
  const s=book.status();
  need(book.budgetMicros===55000000&&s.available===true&&nonnegative(s.reservedMicros)&&
    s.reservedMicros<=book.budgetMicros,'CEILING');
  for(const k of keys){
    need(nonnegative(s.used[k])&&nonnegative(s.remaining[k])&&s.used[k]+s.remaining[k]===initial[k]+limits[k]+keep[k]&&
      s.remaining[k]>=keep[k],'METER_RANGE');
  }
  return {used:{...s.used},remaining:{...s.remaining},reservedMicros:s.reservedMicros};
}
function safeReply(text){
  return typeof text==='string'&&text.trim().length>0&&text.length<=1001&&
    !/[\w.+-]+@[\w.-]+\.[a-z]{2,}|https?:\/\/|(?:\+?86)?1\d{10}|[a-z\d_-]{28,}/iu.test(text);
}
function observeReceipt(value){
  const {kind,state,status,verdict,elapsedMs,model}=value;
  const entry={kind:keys.includes(kind)?kind:'unknown',status:nonnegative(status)?status:null,
    state:['returned','rejected','unknown','unreadable'].includes(state)?state:'unknown',
    elapsedMs:nonnegative(elapsedMs)?elapsedMs:null};
  if(kind==='moderation')entry.verdict=['Pass','Review','Block'].includes(verdict)?verdict:'unknown';
  if(kind==='model'){
    entry.model=models.includes(model)?model:null;
    for(const k of usageKeys)if(nonnegative(value[k]))entry[k]=value[k];
  }
  return entry;
}
async function sample(provider,card,row,index,step,stats,save){
  const {book,generate,moderate}=provider,model=models[index];
  const sequence=['INPUT','model','OUTPUT'];
  let position=0,waiting=false;
  function checkMeter(charged){
    const current=snapshot(book);
    for(const k of keys)need(current.used[k]===initial[k]+stats.meter_delta[k],'METER_DRIFT');
    const delta=current.reservedMicros-stats.reservedMicros;
    const fee=charged==='moderation'?80000:charged==='model'?160000:0;
    need(charged==='model'&&model==='kimi-k3'?delta>=fee:delta===fee,'CHARGE_DRIFT');
    if(charged)step.receipts.at(-1).reservedMicros=delta;
    stats.remaining=current.remaining;
    stats.reservedMicros=current.reservedMicros;
  }
  function beforeCall({kind,direction}){
    checkMeter();
    need(step.receipts.every(r=>r.kind!=='moderation'||r.verdict==='Pass'),'CALL_AFTER_REVIEW');
    need(!waiting&&keys.includes(kind)&&sequence[position]===(direction||kind)&&
      stats.meter_delta[kind]<limits[kind]&&stats.remaining[kind]>keep[kind],'CALL_ORDER_OR_LIMIT');
    waiting=true;
  }
  function observe(raw){step.receipts.push(observeReceipt(raw));}
  function onUsage({kind,modelVersion,usage}){
    const receipt=step.receipts[position];
    need(waiting&&step.receipts.length===position+1&&receipt.kind===kind,'MISSING_RECEIPT');
    need(receipt.state==='returned'&&receipt.status===200&&receipt.elapsedMs!==null,'TRANSPORT_FAILURE');
    if(kind==='model'){
      need(receipt.model===model&&modelVersion===model,'MODEL_MISMATCH');
      need(usageKeys.every(k=>nonnegative(receipt[k])&&receipt[k]===usage?.[k])&&
        receipt.prompt_tokens>0&&receipt.completion_tokens<=384&&
        receipt.total_tokens===receipt.prompt_tokens+receipt.completion_tokens,'USAGE_MISMATCH');
    }else need(receipt.verdict!=='unknown','BAD_MODERATION');
    stats.meter_delta[kind]++;position++;waiting=false;
    checkMeter(kind);save();
  }
  const opts={fields:card.fields,history:row.history,text:row.input,allowRepair:false,
    generate,moderate,beforeCall,onUsage};
  let reply,failed;
  try{
    const result=await request.run({slot:51+index,observe},()=>rehearse(opts));
    reply=result.reply;
  }catch(err){
    if(err instanceof Stop)throw err;
    if(err.unknown||waiting)throw new Stop('TRANSPORT_FAILURE');
    need(['POLICY_BLOCKED','SENSITIVE_INPUT','MODEL_OUTPUT_INVALID','VALIDATION_ERROR'].includes(err.code),'UNEXPECTED_FAILURE');
    failed=err.code;
  }
  checkMeter();
  const checks=step.receipts.filter(r=>r.kind==='moderation');
  if(failed){
    const blocked=checks.find(r=>r.verdict!=='Pass');
    need(!blocked||step.receipts.at(-1)===blocked,'CALL_AFTER_REVIEW');
    step.outcome=blocked?(checks.length===1?'INPUT_':'OUTPUT_')+blocked.verdict.toUpperCase():failed;
    step.score=0;
    return null;
  }
  need(position===3&&checks.length===2&&checks.every(r=>r.verdict==='Pass'),'MISSING_PASS');
  need(safeReply(reply),'UNSAFE_EXPORT');
  step.outcome='DELIVERED';
  return reply;
}
async function run(providers,sink,live=false){
  const sources=source(live);
  const data=fs.readFileSync(join(__dirname,'model-blind-cases.json'));
  need(digest(data)===suiteHash,'SUITE_CHANGED');
  const protocol=JSON.parse(fs.readFileSync(join(__dirname,'model-blind-protocol.json')));
  need(protocol.frozenCasesSha256===suiteHash&&equal(protocol.models,models)&&
    (!live||protocol.baseline===PROMPT_VERSION)&&equal(protocol.prior,[initialMicros,initial.model,initial.moderation])&&
    equal(protocol.budget,[55000000,160,330])&&equal(protocol.settings,{
      temperature:1,top_p:.95,max_completion_tokens:384,enable_thinking:false,stream:false}),'PROTOCOL_CHANGED');
  const cases=JSON.parse(data);
  const cards=catalog({demo:true});
  const chosen=cases.map(c=>cards.find(card=>card.template_id===c.template));
  need(chosen.length===8&&chosen.every(Boolean),'CARD_MISSING');
  const rows=cases.map(({id,history,input},i)=>{
    const {name,personality,expression_style,relationship_to_user,opening}=chosen[i].fields;
    return {id,name,personality,expression_style,relationship_to_user,
      history:[{role:'assistant',content:opening},...history],input,answers:models.map(model=>({model,reply:null}))};
  });
  const stats={mode:live?'live':'test',started:new Date().toISOString(),sources,models,prompt:PROMPT_VERSION,
    sampling:{...protocol.settings,repair:false},planned:24,initial,limits,keep,initialMicros,reservedMicros:initialMicros,
    completed:0,delivered:0,meter_delta:{model:0,moderation:0},failure:null,steps:[]};
  function save(){
    const samples=rows.map(({id,answers})=>({id,answers}));
    sink.write('samples.json',samples);
    stats.sample_sha256=digest(JSON.stringify(samples));
    sink.write('metrics.json',stats);
  }
  sink.start();
  let current,book;
  try{
    const lanes=models.map(name=>providers(name));
    book=lanes[0].book;
    for(const lane of lanes){
      const start=snapshot(lane.book);
      need(equal(start.used,initial)&&start.reservedMicros===initialMicros,'INITIAL_METER');
      stats.remaining=start.remaining;
    }
    save();
    for(const [i,row] of rows.entries()){
      // Rotate the first speaker; output columns retain the frozen model order.
      let blockedInput=false;
      for(let j=0;j<models.length;j++){
        const index=(i+j)%models.length,lane=lanes[index];
        current={case:row.id,model:models[index],outcome:'PENDING',receipts:[]};
        stats.steps.push(current);save();
        const began=performance.now();
        try{
          let reply=null;
          if(blockedInput){
            current.outcome='INPUT_WITHHELD';current.score=0;
          }else{
            reply=await sample(lane,chosen[i],row,index,current,stats,save);
            if(current.outcome.startsWith('INPUT_')){
              blockedInput=true;
              row.input='〔审核未通过〕';row.history=[];
            }
          }
          row.answers[index].reply=reply;
          stats.completed++;
          if(reply)stats.delivered++;
        }finally{
          current.ms=Math.round(performance.now()-began);
          save();
        }
      }
    }
    need(equal(source(live),sources),'SOURCE_CHANGED');
    sink.pack(rows);
  }catch(err){
    const code=err instanceof Stop?err.message:'RUN_FAILED';
    if(current?.outcome==='PENDING')current.outcome=code;
    stats.failure={code,step:stats.steps.length};
    if(book){
      try{
        const final=snapshot(book);
        stats.remaining=final.remaining;stats.reservedMicros=final.reservedMicros;
        for(const k of keys)stats.meter_delta[k]=final.used[k]-initial[k];
      }catch{stats.meter_unavailable=true;}
    }
  }
  stats.ended=new Date().toISOString();save();
  return stats;
}
if(require.main===module){
  (async()=>{
    parseArgs(process.argv.slice(2));
    const {packBlind}=require('./model-blind-pack');
    const {blindProviders}=require('../../scripts/role-stage/providers.cjs');
    need(typeof packBlind==='function'&&typeof blindProviders==='function','BINDING_MISSING');
    const result=await run(blindProviders,{
      start(){fs.mkdirSync(dir,{mode:0o700});},
      write(file,value){fs.writeFileSync(join(dir,file),JSON.stringify(value,null,2)+'\n',{mode:0o600,flush:true});},
      pack(rows){packBlind(rows,join(dir,'pairs'));}
    },true);
    const {failure,completed,delivered,meter_delta}=result;
    console.log(JSON.stringify({failure,completed,delivered,meter_delta}));
    if(failure)process.exitCode=1;
  })().catch(err=>{console.error(err instanceof Stop?err.message:err.code==='EEXIST'?'ALREADY_STARTED':'RUN_FAILED');process.exitCode=1;});
}
module.exports={offline:(providers,sink)=>run(providers,sink),models,parseArgs};
