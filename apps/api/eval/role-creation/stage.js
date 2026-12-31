'use strict';
// Only loopback stage sessions, never production credentials or real user accounts.
// Example: node apps/api/eval/role-creation/stage.js --base http://127.0.0.1:3100 --mode test
//   --out output/role-eval-01 --start 89 --paths official,described,custom --model 25 --moderation 60
const {randomUUID,createHash}=require('node:crypto');
const {mkdirSync,writeFileSync,readFileSync}=require('node:fs');
const {resolve,join,dirname}=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {definitions,journey}=require('./stage-cases');
const {render}=require('./stage-score');
const route='/api/email-pilot/app/api/v1';
const digest=s=>createHash('sha256').update(s).digest('hex');
class StageError extends Error{}
function requireThat(ok,code){if(!ok)throw new StageError(code);}
const label=code=>typeof code==='string'&&/^[A-Z0-9_]{2,64}$/.test(code)?code:'INVALID_RESPONSE';
const count=v=>Number.isSafeInteger(v)&&v>=0;
function validate({baseUrl,outputDir,mode,paths,startSlot,limits,repeat}){
  const base=new URL(baseUrl);
  requireThat(base.protocol==='http:'&&base.hostname==='127.0.0.1'&&base.port&&!base.search&&!base.hash&&
    !base.username&&!base.password&&['/',route,route+'/'].includes(base.pathname),'LOCAL_STAGE_ONLY');
  requireThat(['live','test'].includes(mode)&&typeof outputDir==='string'&&outputDir.trim(),'MODE_OR_OUTPUT_REQUIRED');
  requireThat(Array.isArray(paths)&&paths.length&&new Set(paths).size===paths.length&&
    paths.every(k=>Object.hasOwn(definitions,k)),'UNKNOWN_CASE');
  const [first,last]=mode==='test'?[89,98]:[13,76];
  requireThat([1,2,3].includes(repeat)&&count(startSlot)&&startSlot>=first&&
    startSlot+paths.length*repeat-1<=last,'INVALID_SLOT');
  requireThat(count(limits?.model)&&count(limits?.moderation),'EXPLICIT_LIMITS_REQUIRED');
  return base.origin;
}
function rollup(cases){
  const groups={};
  for(const run of cases)for(const step of run.steps){
    const bucket=groups[step.kind]??={ms:[],failed:0};
    if(step.ok)bucket.ms.push(step.ms);else bucket.failed++;
  }
  for(const group of Object.values(groups)){
    const data=group.ms.sort((a,b)=>a-b);
    group.n=data.length;
    for(const p of [50,95,99])group['p'+p]=data[Math.ceil(data.length*p/100)-1]??null;
  }
  return groups;
}
async function runStage(options){
  const {baseUrl,outputDir,mode,startSlot,limits,paths=Object.keys(definitions),repeat=1}=options;
  const origin=validate({baseUrl,outputDir,mode,paths,startSlot,limits,repeat});
  const out=resolve(outputDir);
  mkdirSync(dirname(out),{recursive:true});
  mkdirSync(out,{mode:0o700}); // Exclusive, even after a crash. Never resume a POST automatically.
  const cards=[];
  const cases=Array.from({length:repeat},(_,i)=>paths.map((path,j)=>({path,slot:startSlot+i*paths.length+j,
    repeat:i+1,id:randomUUID(),completed:false,checks:[],steps:[]}))).flat();
  const expected=cases.reduce((n,{path})=>n+(path==='official'?5:6),0);
  const metrics={version:'v3-http-pilot.1',mode,started:new Date().toISOString(),limits,
    dataset_sha256:digest(readFileSync(join(__dirname,'stage-cases.js'))),runner_sha256:digest(readFileSync(__filename)),
    local_source_hashes:Object.fromEntries(['role-creation/content/catalog-v3.js','role-creation/content/reply.js',
      'role-creation/content/proposal.js','role-creation/content/provider.js','providers/qwen-adapter.js'].map(
      name=>[name,digest(readFileSync(resolve(__dirname,'../../src',name)))])),
    planned_model:expected,planned_moderation:expected*2+cases.filter(c=>c.path==='custom').length,
    completed:0,failure:null,cases,blind_holdout:false,human_scores:null,release_decision:null,
    pending_evidence:['provider_inputs','database_isolation','server_costs','independent_reviews','holdout']};
  const save=()=>{
    metrics.latency_http_ms=rollup(metrics.cases);
    writeFileSync(join(out,'metrics.json'),JSON.stringify(metrics,null,2)+'\n',{mode:0o600});
    writeFileSync(join(out,'review.html'),render(cards),{mode:0o600});
  };
  let stage='preflight',active;
  async function http(path,body,token){
    const headers={'X-Qiyu-Stage':'web',Origin:origin};
    if(body!==undefined){headers['Content-Type']='application/json';headers['Idempotency-Key']=randomUUID();}
    if(token)headers.authorization='Bearer '+token;
    const res=await fetch(origin+path,{headers,method:body===undefined?'GET':'POST',body:JSON.stringify(body),
      signal:AbortSignal.timeout(30000),redirect:'error',cache:'no-store'});
    const data=await res.json();
    requireThat(res.ok,'HTTP_'+res.status+'_'+label(data?.error?.code));
    return data;
  }
  async function status(){
    const s=await http('/__stage/status');
    requireThat(s.mode===mode,'STAGE_MODE_MISMATCH');
    requireThat(count(s.remaining?.model)&&count(s.remaining?.moderation),'MISSING_METER');
    if(!metrics.initial)metrics.initial={model:s.remaining.model,moderation:s.remaining.moderation};
    const used={};
    for(const k of ['model','moderation']){
      used[k]=metrics.initial[k]-s.remaining[k];
      requireThat(used[k]>=(metrics.meter_delta?.[k]||0),'METER_RESET');
      requireThat(used[k]<=limits[k],'LIMIT_EXCEEDED');
    }
    metrics.meter_delta=used;
    return {model:Math.min(s.remaining.model,limits.model-used.model),
      moderation:Math.min(s.remaining.moderation,limits.moderation-used.moderation),available:s.available===true};
  }
  save();
  try{
    const countLeft=await status();
    // Leave room for both schema repair and the one legacy persona repair on
    // the final send. Re-check against remaining counters before every action.
    requireThat(countLeft.available&&countLeft.model>=expected+3&&countLeft.moderation>=metrics.planned_moderation,'BUDGET_SHORTFALL');
    for(const item of cases){
      active=item; stage='session';
      const session=await http('/__stage/session',{slot:item.slot});
      requireThat(typeof session.access_token==='string'&&session.access_token.length>0&&session.expires_at>Date.now(),'INVALID_STAGE_SESSION');
      const c=definitions[item.path];
      const review={id:item.id,request:c.request,input:c.input,tune:c.tune,formal:c.formal};
      const foreign=Object.entries(definitions).filter(([key])=>key!==item.path).map(([,d])=>d.marker);
      function check(key,ok){
        item.checks.push({key,ok:Boolean(ok)});
        requireThat(ok,'CHECK_'+key.toUpperCase());
      }
      async function request(path,body){
        requireThat(/^\/[A-Za-z0-9_/?=&-]+$/.test(path),'INVALID_RESULT_PATH');
        const began=performance.now();
        const data=await http(route+path,body,session.access_token);
        const name=path.startsWith('/role-catalog')?'catalog':path==='/role-matches'?'match':
          path.endsWith('/commit')&&body?'commit':path.endsWith('/undo')?'undo':null;
        if(name)(item.requests??=[]).push({name,ms:Math.round(performance.now()-began)});
        const serialized=JSON.stringify(data);
        requireThat(!foreign.some(m=>serialized.includes(m)),'FOREIGN_MARKER');
        requireThat(!serialized.includes(session.access_token),'TOKEN_IN_RESPONSE');
        if(data.catalog_version) {
          requireThat(/^[a-f0-9]{16}$/.test(data.catalog_version),'INVALID_CATALOG');
          requireThat(!metrics.catalog_version||data.catalog_version===metrics.catalog_version,'CATALOG_CHANGED');
          metrics.catalog_version=data.catalog_version;
        }
        const version=data.assistant_message?.model_version;
        if(version&&/^[a-zA-Z0-9_.-]{1,64}$/.test(version))item.formal_model=version;
        return data;
      }
      async function paid(name,kind,path,body){
        stage=name;
        const before=await status();
        const model=kind==='review'?0:kind==='formal'?4:2;
        const moderation=kind==='review'?1:2;
        requireThat(before.available&&before.model>=model&&before.moderation>=moderation,'BUDGET_SHORTFALL');
        const step={name,kind,ok:false};item.steps.push(step);
        save();
        const start=performance.now();
        try{
          let data=await request(path,body);
          if(kind!=='formal'){
            requireThat(/^[a-zA-Z0-9_-]{1,96}$/.test(data.operation_id||''),'MISSING_OPERATION');
            const operation=data.operation_id;
            for(;;){
              const op=await request('/role-operations/'+operation);
              if(op.phase==='SUCCEEDED'){
                requireThat(/^\/role-(?:rehearsals|proposals|drafts)\/[\w-]+$/.test(op.result_ref||''),'INVALID_RESULT_PATH');
                data=await request(op.result_ref);break;
              }
              requireThat(['RUNNING','RESERVED'].includes(op.phase),'OP_'+label(op.phase)+'_'+label(op.error?.code));
              requireThat(performance.now()-start<30000,'OP_TIMEOUT');
              await delay(300);
            }
          }
          step.ok=true;
          return data;
        } finally {
          step.ms=Math.round(performance.now()-start);
          const after=await status();
          step.budget_delta={model:before.model-after.model,moderation:before.moderation-after.moderation};
          if(step.ok&&mode==='live'){
            requireThat(step.budget_delta.model>=(kind==='review'?0:1)&&step.budget_delta.moderation>=moderation,'METER_NOT_CONFIRMED');
          }
        }
      }
      await journey(item.path,{request,paid,check,review,live:mode==='live'});
      item.completed=true;metrics.completed++;cards.push(review);save();
    }
  }catch(e){
    metrics.failure={step:stage,path:active?.path||null,code:e instanceof StageError?e.message:label(e.name==='TimeoutError'?'REQUEST_TIMEOUT':'REQUEST_FAILED')};
    if(!active){
      metrics.ended=new Date().toISOString();
      save();
      throw new StageError(metrics.failure.code);
    }
    try{await status();}catch{metrics.final_meter_unavailable=true;}
  }
  metrics.ended=new Date().toISOString();
  save();return metrics;
}
function cli(args){
  const params={};
  for(let i=0;i<args.length;i+=2){
    const key=args[i];
    requireThat(['--base','--out','--mode','--start','--model','--moderation','--paths','--repeat'].includes(key)&&
      args[i+1]&&!Object.hasOwn(params,key),'INVALID_ARGUMENTS');
    params[key]=args[i+1];
  }
  return {baseUrl:params['--base'],mode:params['--mode'],startSlot:Number(params['--start']),
    outputDir:params['--out'],paths:params['--paths']?.split(','),repeat:Number(params['--repeat']||1),
    limits:{model:Number(params['--model']),moderation:Number(params['--moderation'])}};
}
if(require.main===module){
  Promise.resolve().then(()=>runStage(cli(process.argv.slice(2)))).then(r=>{
    console.log(JSON.stringify({completed:r.completed,requested:r.cases.length,mode:r.mode,failure:r.failure,
      meter_delta:r.meter_delta,human_scores:null,release_decision:null}));
    if(r.failure)process.exitCode=1;
  }).catch(e=>{console.error(e instanceof StageError?e.message:label(e.code||'STAGE_NOT_STARTED'));process.exitCode=1;});
}
module.exports={runStage};
