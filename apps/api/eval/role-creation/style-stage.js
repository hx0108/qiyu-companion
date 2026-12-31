'use strict';
// Intentionally single use. Only synthetic profiles and three reserved slots.
// node apps/api/eval/role-creation/style-stage.js --live
// node apps/api/eval/role-creation/style-stage.js --recheck
// node apps/api/eval/role-creation/style-stage.js --finish-custom
const {mkdirSync,writeFileSync,readFileSync}=require('node:fs');
const {resolve,join}=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {setTimeout:wait}=require('node:timers/promises');
const {isDeepStrictEqual:equal}=require('node:util');
const {definitions}=require('./stage-cases');
const {loadBaseline}=require('./pair-review');
const origin='http://127.0.0.1:39127';
const output=resolve(__dirname,'../../../../output/qiyu-v3-stage-20261225');
const prefix='/api/email-pilot/app/api/v1';
const cases=[
  {path:'official',input:'今天第一次打羽毛球，连丢八个球，可我居然把最后一个救回来了！'},
  {path:'described',input:'早上顺手买了两杯豆浆，走到楼下才想起来，室友上周就搬走了。'},
  {path:'custom',input:'这周替同事顶了两次班，今天轮到我想换班，群里一个人都没回。'}
];
// Each isolated round preserves the stage guard's protected hands-on reserve.
const rounds={
  '--live':{directory:'style-round',firstSlot:31,cap:{model:13,moderation:34},
    keep:{model:12,moderation:45},planned:{model:12,moderation:26}},
  '--recheck':{directory:'style-recheck',firstSlot:35,cap:{model:11,moderation:25},
    keep:{model:12,moderation:23},planned:{model:11,moderation:24},skipFormal:'custom'},
  '--finish-custom':{directory:'style-finish',firstSlot:37,cap:{model:3,moderation:7},
    keep:{model:12,moderation:23},planned:{model:3,moderation:7},skipFormal:'custom'}
};
const id=v=>typeof v==='string'&&/^[a-zA-Z0-9_-]{1,96}$/.test(v);
const safeText=v=>typeof v==='string'&&v.trim()&&v.length<=4000&&
  !/[\w.+-]+@[\w.-]+\.\w+|(?:\+?86)?1\d{10}|\d{4}[-年/]\d{1,2}[-月/]\d{1,2}日?|https?:\/\/[^\s]+|[a-zA-Z0-9_-]{28,}/iu.test(v);
const hash=v=>createHash('sha256').update(v).digest('hex');
const label=x=>typeof x==='string'&&/^[A-Z][A-Z_0-9]{1,62}$/.test(x)?x:'UNKNOWN';
class Stop extends Error{}
function need(ok,code){if(!ok)throw new Stop(code);}
function parseArgs(args){
  need(args.length===1&&typeof args[0]==='string'&&Object.hasOwn(rounds,args[0]),'EXPLICIT_LIVE_ONLY');
  return args[0];
}
const declarations=d=>d.needs_rights?[{kind:'creative_rights',version:'v1',accepted:true}]:[];
const hasFields=(fields,profile)=>Object.entries(profile).every(([k,v])=>equal(fields?.[k],v));
// This is a new, previously untouched case. Never replay the timed-out request.
function verifyRecheck(out,mode,digest){
  try{
    const read=name=>JSON.parse(readFileSync(join(out,'..','style-recheck',name+'.json'),'utf8'));
    const prior=read('metrics'),cards=read('cards'),formal=read('formal');
    const [first,second,last]=prior.cases;
    const expected=['official','described'].flatMap(path=>['before','preview','after'].map(kind=>[path,kind]));
    need(prior.mode===mode&&prior.completed===1&&prior.baseline_sha256===digest&&
      equal(prior.failure,{path:'described',step:'formal',code:'REQUEST_TIMEOUT'})&&
      prior.cases.length===3&&first.path==='official'&&first.slot===35&&first.completed===true&&
      second.path==='described'&&second.slot===36&&second.completed===false&&
      second.steps.at(-1).name==='formal'&&second.steps.at(-1).ok===false&&
      equal(last,{path:'custom',slot:37,completed:false,steps:[],checks:[]})&&
      equal(cards.map(c=>[c.path,c.kind]),expected)&&equal(formal.map(f=>f.path),['official']),'RECHECK_EVIDENCE');
  }catch{throw new Stop('RECHECK_EVIDENCE');}
}
async function run(base,out,mode,flag){
  const {cap,keep,planned,firstSlot,skipFormal}=rounds[flag];
  const baseline=loadBaseline(),tokens=new Set(),operations=new Set(),cards=[],formal=[];
  const selected=flag==='--finish-custom'?cases.filter(c=>c.path==='custom'):cases;
  const stats={mode,started:new Date().toISOString(),completed:0,failure:null,
    limits:cap,planned,meter_delta:{model:0,moderation:0},
    baseline_sha256:hash(JSON.stringify(baseline)),runner_sha256:hash(readFileSync(__filename)),
    cases:selected.map(({path},i)=>({path,slot:firstSlot+i,completed:false,steps:[],checks:[]}))};
  if(flag==='--finish-custom')verifyRecheck(out,mode,stats.baseline_sha256);
  mkdirSync(out,{mode:0o700}); // No replay, no resume and no overwriting a previous run.
  const save=()=>{
    for(const [file,content] of Object.entries({cards,formal,metrics:stats})){
      writeFileSync(join(out,file+'.json'),JSON.stringify(content,null,2)+'\n',{mode:0o600});
    }
  };
  let current,stage='preflight';
  function check(key,ok){
    current.checks.push({key,ok:Boolean(ok)});
    need(ok,'CHECK_'+key.toUpperCase());
  }
  async function http(path,body,token){
    need(/^\/[a-zA-Z0-9_/?=&-]+$/.test(path),'INVALID_PATH');
    const headers={Origin:base,'X-Qiyu-Stage':'web'};
    if(token)headers.Authorization='Bearer '+token;
    if(body!==undefined){headers['Content-Type']='application/json';headers['Idempotency-Key']=randomUUID();}
    const res=await fetch(base+path,{method:body===undefined?'GET':'POST',headers,body:JSON.stringify(body),
      redirect:'error',cache:'no-store',signal:AbortSignal.timeout(30000)});
    const data=await res.json();
    need(res.ok,'HTTP_'+res.status+'_'+label(data?.error?.code));
    return data;
  }
  async function status(){
    const s=await http('/__stage/status');
    need(s.mode===mode,'MODE_MISMATCH');
    const next={model:s.remaining?.model,moderation:s.remaining?.moderation};
    for(const n of Object.values(next))need(Number.isSafeInteger(n)&&n>=0,'MISSING_METER');
    stats.initial??=next;
    const used={};
    for(const k of Object.keys(cap)){
      used[k]=stats.initial[k]-next[k];
      need(used[k]>=stats.meter_delta[k],'METER_RESET');
    }
    stats.meter_delta=used;
    need(used.model<=cap.model&&used.moderation<=cap.moderation,'LIMIT_EXCEEDED');
    return {...next,available:s.available===true};
  }
  save();
  try{
    const initial=await status();
    need(initial.available&&initial.model>=keep.model+stats.planned.model&&
      initial.moderation>=keep.moderation+stats.planned.moderation,'BUDGET_SHORTFALL');
    for(const item of stats.cases){
      current=item;stage='session';
      const {path,slot}=item;
      const {input,tune,profile}=baseline[path],rule=definitions[path];
      const question=cases.find(c=>c.path===path).input;
      const session=await http('/__stage/session',{slot});
      const token=session.access_token;
      check('distinct_session',typeof token==='string'&&token.length>8&&!tokens.has(token)&&session.expires_at>Date.now());
      tokens.add(token);
      const foreign=Object.entries(definitions).filter(([name])=>name!==path).map(([,v])=>v.marker);
      async function api(endpoint,body){
        const data=await http(prefix+endpoint,body,token);
        const serialized=JSON.stringify(data);
        need(!foreign.some(x=>serialized.includes(x)),'FOREIGN_SAMPLE');
        need(![...tokens].some(x=>serialized.includes(x)),'TOKEN_IN_RESPONSE');
        return data;
      }
      async function paid(name,endpoint,body){
        stage=name;
        const m=name==='review'?0:1,t=m?2:1;
        const before=await status();
        need(before.available&&before.model>=keep.model+m&&before.moderation>=keep.moderation+t&&
          stats.meter_delta.model+m<=cap.model&&stats.meter_delta.moderation+t<=cap.moderation,'BUDGET_SHORTFALL');
        const step={name,ok:false};
        item.steps.push(step);save();
        const began=performance.now();
        try{
          let result=await api(endpoint,body);
          if(name!=='formal'){
            const operation=result.operation_id;
            need(id(operation)&&!operations.has(operation),'INVALID_OPERATION');
            operations.add(operation);
            for(;;){
              const op=await api('/role-operations/'+operation);
              need(op.operation_id===operation,'OPERATION_MISMATCH');
              if(op.phase==='SUCCEEDED'){
                need(/^\/role-(?:drafts|rehearsals|proposals)\/[\w-]+$/.test(op.result_ref),'BAD_RESULT_REF');
                result=await api(op.result_ref);
                break;
              }
              need(['RUNNING','RESERVED'].includes(op.phase),'OP_'+label(op.phase)+'_'+label(op.error?.code));
              need(performance.now()-began<30000,'OP_TIMEOUT');
              await wait(mode==='live'?400:15);
            }
          }
          step.ms=Math.round(performance.now()-began);
          const after=await status();
          step.budget_delta={model:before.model-after.model,moderation:before.moderation-after.moderation};
          need(step.budget_delta.model>=m&&step.budget_delta.moderation>=t,'METER_NOT_CONFIRMED');
          step.ok=true;
          return result;
        }finally{step.ms??=Math.round(performance.now()-began);save();}
      }
      const home=await api('/home-bootstrap'),notice=home.notices?.[0];
      check('unused_account',home.age?.status==='AGE_UNVERIFIED'&&!home.character&&!home.role_creation&&id(notice?.notice_id));
      await api('/required-notices/'+notice.notice_id+'/displayed',{notice_version:notice.notice_version});
      await api('/age/declarations',{date_of_birth:'1990-01-01',confirmed_18_plus:true});
      const ready=await api('/home-bootstrap'),catalog=await api('/role-catalog?limit=7');
      check('eligible',ready.age?.status==='AGE_PASS'&&ready.role_creation?.rehearsal&&ready.role_creation?.generation&&
        ready.character_management?.active_count===0&&ready.character_management.available_slots>0);
      check('fresh_quota',catalog.remaining?.creative===10&&catalog.remaining.rehearsal===12&&!catalog.consent?.creation&&
        (await api('/role-drafts')).items.length===0);
      const creation=await api('/privacy/role-creation',{enabled:true,version:'role-creation-v1'});
      const access=await api('/privacy/companion-features',{feature:'text',enabled:true,version:'bailian-tencent-v1'});
      check('text_only',creation.enabled&&access.text&&!access.voice);
      const official=path==='official';
      const template=catalog.items.find(c=>c.template_id==='zhou-xu');
      if(official)check('template',hasFields(template?.fields,profile));
      const payload=official?{origin:'official',template_ref:{template_id:template.template_id,revision:template.revision}}:
        {origin:'custom',fields:profile};
      let d=await api('/role-drafts',payload);
      check('draft',id(d.draft_id)&&d.origin===payload.origin&&d.needs_review===!official);
      const draft='/role-drafts/'+d.draft_id;
      if(!official)d=await paid('review',draft+'/review',{expected_rev:d.rev});
      check('frozen_profile',d.status==='READY'&&!d.needs_review&&hasFields(d.fields,profile)&&
        (official||equal(d.fields,profile)));
      const original=d.fields;
      let trial=await api(draft+'/rehearsals',{expected_rev:d.rev,opening_ref:d.opening_ref,declarations:declarations(d)});
      check('opening',id(trial.rehearsal_id)&&!trial.turns.length&&trial.opening===profile.opening);
      const room='/role-rehearsals/'+trial.rehearsal_id;
      async function say(kind){
        const previous=trial;
        trial=await paid(kind,room+'/turns',{draft_rev:trial.draft_rev,expected_version:trial.version,text:input});
        const reply=trial.turns.at(-1);
        check(kind,trial.rehearsal_id===previous.rehearsal_id&&trial.turns.length===previous.turns.length+1&&
          equal(trial.turns.slice(0,-1),previous.turns)&&id(reply.turn_id)&&!previous.turns.some(t=>t.turn_id===reply.turn_id)&&
          reply.user_text===input&&safeText(reply.assistant_text));
        cards.push({path,kind,candidate:reply.assistant_text});save();
      }
      await say('before');
      const p=await paid('preview','/role-proposals',{kind:'tune',target:{draft_id:d.draft_id},
        base_versions:trial.base_versions,sample_ref:trial.turns[0].turn_id,instruction:tune});
      check('same_sample',p.preview_source==='sample'&&safeText(p.preview)&&id(p.proposal_id)&&!p.unresolved.length&&
        p.changes.length===1&&p.changes[0].field===rule.field&&p.changes[0].value===rule.value);
      check('preview_not_applied',equal((await api(draft)).fields,original)&&equal((await api(room)).turns,trial.turns));
      cards.push({path,kind:'preview',candidate:p.preview});save();
      stage='apply';
      d=await api('/role-proposals/'+p.proposal_id+'/apply',{base_versions:p.base_versions,accepted_paths:[rule.field]});
      check('applied',id(d.last_adjustment?.change_id)&&equal(d.fields,{...original,[rule.field]:rule.value})&&
        equal((await api(draft)).fields,d.fields));
      const previous=trial;
      trial=await api(room);
      check('trial_retained',equal(trial.turns,previous.turns)&&trial.draft_rev===d.rev);
      await say('after');
      stage='commit';
      const quota=(await api('/role-catalog')).remaining;
      check('trial_isolated',quota.rehearsal===10&&quota.creative===9&&(await api('/home-bootstrap')).character_management.active_count===0);
      const receipt=await api(draft+'/commit',{mode:rule.mode,expected_rev:d.rev,opening_ref:d.opening_ref,
        rehearsal_ref:{id:trial.rehearsal_id,version:trial.version},declarations:declarations(d)});
      const {character_id:character,conversation_id:conversation}=receipt;
      check('commit_once',receipt.status==='COMMITTED'&&id(character)&&id(conversation)&&id(receipt.commit_id)&&
        receipt.mode===rule.mode&&receipt.carried_turns===(official?2:0)&&(await api(draft+'/commit')).commit_id===receipt.commit_id);
      const linked=await api('/home-bootstrap?character_id='+character);
      const state=await api('/characters/'+character+'/adjustment-state');
      check('formal_style',linked.character_management.active_count===1&&linked.character?.character_id===character&&
        linked.conversation?.conversation_id===conversation&&linked.role_presentation?.style_options?.[rule.field]===rule.value&&
        state.fields[rule.field]===rule.value&&state.fields.name===profile.name);
      const baseChat='/conversations/'+conversation;
      const intro=await api(baseChat+'/intro');
      const expected=[profile.opening,...(official?trial.turns.flatMap(t=>[t.user_text,t.assistant_text]):[])];
      check('formal_prefix',equal(intro.items.map(i=>i.text),expected)&&intro.items.every((i,n)=>i.position===n&&
        i.source_kind===(n?'CARRIED':'OPENING'))&&(await api(baseChat+'/messages')).messages.length===0);
      if(path===skipFormal){
        item.formal_status='not_repeated';
        formal.push({path,input:question,candidate:null,status:item.formal_status,reason:'COMMIT_ONLY'});
      }else{
        const response=await paid('formal',baseChat+'/messages',{stream:false,content:{text:question}});
        const reply=response.assistant_message;
        check('formal_provider',reply?.ai_generated===true&&safeText(reply.text)&&id(reply.message_id)&&
          (mode==='live'?response.provider==='qwen'&&reply.model_version==='qwen3.8-flash':response.provider==='synthetic'));
        const history=(await api(baseChat+'/messages')).messages;
        check('formal_saved',history.length===2&&history.some(x=>x.actor==='USER'&&x.text===question)&&
          history.some(x=>x.actor==='ASSISTANT'&&x.message_id===reply.message_id&&x.text===reply.text));
        if(!official)check('fresh_isolated',!JSON.stringify(history).includes(rule.marker));
        formal.push({path,input:question,candidate:reply.text});
      }
      check('quota_unaffected',equal((await api('/role-catalog')).remaining,quota));
      item.completed=true;stats.completed++;save();
    }
  }catch(e){
    stats.failure={path:current?.path??null,step:stage,code:e instanceof Stop?e.message:e.name==='TimeoutError'?'REQUEST_TIMEOUT':'REQUEST_FAILED'};
    try{await status();}catch{stats.final_meter_unavailable=true;}
  }
  stats.ended=new Date().toISOString();
  save();return stats;
}
async function runOffline(url,out,flag='--live'){
  const target=new URL(url);
  need(target.origin===url&&target.protocol==='http:'&&target.hostname==='127.0.0.1'&&target.port&&
    !['39126','39127'].includes(target.port),'OFFLINE_TARGET');
  return run(url,out,'test',parseArgs([flag]));
}
if(require.main===module){
  Promise.resolve().then(()=>{
    const flag=parseArgs(process.argv.slice(2));
    return run(origin,join(output,rounds[flag].directory),'live',flag);
  })
    .then(({completed,failure,meter_delta})=>{
      console.log(JSON.stringify({completed,failure,meter_delta}));if(failure)process.exitCode=1;
    }).catch(e=>{console.error(e instanceof Stop?e.message:label(e.code));process.exitCode=1;});
}
module.exports={parseArgs,runOffline};
