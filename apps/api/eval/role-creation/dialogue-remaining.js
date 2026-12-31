'use strict';
// One-off continuation of a blocked synthetic run. No imports with live
// side effects, no runtime code rewriting and no retry of a blocked input.
// node apps/api/eval/role-creation/dialogue-remaining.js --remaining
// node apps/api/eval/role-creation/dialogue-remaining.js --refine-xu
const {mkdirSync,writeFileSync,readFileSync,readdirSync}=require('node:fs');
const {resolve,join}=require('node:path');
const {randomUUID,randomInt,createHash}=require('node:crypto');
const {setTimeout:wait}=require('node:timers/promises');
const {isDeepStrictEqual:equal}=require('node:util');
const {catalog}=require('../../src/role-creation/content/catalog');
const origin='http://127.0.0.1:39127';
const output=resolve(__dirname,'../../../../output/qiyu-v3-stage-20261225');
const prefix='/api/email-pilot/app/api/v1';
const originalRoles=['zhou-xu','xu-ning','su-he'];
const inputs=[
  '刚才在小区碰见一只小狗，一路跟着我走了半条街。我还挺得意的，居然这么招狗喜欢。',
  '我把手里那袋烤鸡往长椅上一搁，它就守在长椅边不走了。合着我就是个送外卖的啊。',
  '后来它主人叫它回去，它走了两步还回头看我。你说它到底舍不得谁？'
];
const remainingLimits={model:6,moderation:12};
const keep={model:15,moderation:32};
const validId=v=>typeof v==='string'&&/^[a-zA-Z0-9_-]{1,96}$/.test(v);
const safeText=v=>typeof v==='string'&&v.trim()&&v.length<=4000&&
  !/[\w.+-]+@[\w.-]+\.\w+|(?:\+?86)?1\d{10}|\d{4}[-年/]\d{1,2}[-月/]\d{1,2}日?|https?:\/\/|[a-zA-Z0-9_-]{28,}|[\x00-\x08\x0b-\x1f]/iu.test(v);
const hash=v=>createHash('sha256').update(v).digest('hex');
const label=x=>typeof x==='string'&&/^[A-Z][A-Z_0-9]{1,62}$/.test(x)?x:'UNKNOWN';
const write=(target,data,flag='w')=>writeFileSync(target,typeof data==='string'?data:JSON.stringify(data,null,2)+'\n',{flag,mode:0o600});
class Stop extends Error{}
function need(ok,code){if(!ok)throw new Stop(code);}

function parseArgs(args){
  need(args.length===1&&['--remaining','--refine-xu'].includes(args[0]),'EXPLICIT_PHASE_ONLY');
  return args[0];
}
const pinned={
  base:'1b5d8cd1038526510ebc2cf39eb2a684138250654ab6b11f45ddd6d7504e3a8d',
  candidate:'ff0b88381ed423f6d498209689e9aae47b07bd385831fc4713e8a0697d97dc08',
  remaining:'399208251677816a7f05ead920f5d4f94b588c10da8d818de3f84afcfab1553c'
};
const excluded44={slot:44,role:originalRoles[0],delivered:false,code:'OP_BLOCKED_POLICY_BLOCKED'};
function verifyPrior(root,mode,protocol,refine){
  try{
    const read=phase=>{
      const folder=join(root,'dialogue-'+phase);
      const raw=readFileSync(join(folder,'metrics.json'));
      if(mode==='live')need(hash(raw)===pinned[phase],'PRIOR_EVIDENCE');
      const m=JSON.parse(raw),s=JSON.parse(readFileSync(join(folder,'samples.json'),'utf8'));
      const partial=phase==='remaining',expected=partial?originalRoles.slice(1):originalRoles;
      const start=partial?45:phase==='base'?41:44;
      need(m.phase===phase&&m.mode===mode&&m.protocol===protocol&&equal(m.inputs,inputs)&&
        equal(m.limits,partial?remainingLimits:{model:9,moderation:18})&&m.samples_sha256===hash(JSON.stringify(s))&&
        s.length===expected.length&&m.cases.length===expected.length&&expected.every((r,i)=>m.cases[i].role===r&&
          m.cases[i].slot===start+i&&s[i].role===r),'PRIOR_EVIDENCE');
      return {m,s};
    };
    const {m:base,s:prior}=read('base'),{m:next,s:pending}=read('candidate');
    const earlier=['distinct_session','unused_account','eligible','fresh_quota','template','text_only','draft','opening'];
    const completed=[...earlier,'trial1','trial2','isolated','commit_once','identity','carry_prefix',
      'formal_provider','formal_saved','quota_unchanged'];
    const pass=keys=>keys.map(key=>({key,ok:true}));
    const delivered=c=>c.completed===true&&equal(c.checks,pass(completed))&&
      equal(c.steps.map(t=>t.name),['trial1','trial2','formal'])&&c.steps.every(t=>t.ok===true&&
        equal(t.budget_delta,{model:1,moderation:2}));
    need(base.completed===3&&base.failure===null&&equal(base.meter_delta,{model:9,moderation:18})&&
      base.cases.every(delivered)&&prior.every(c=>c.replies.length===3&&
          c.replies.every(safeText)),'PRIOR_EVIDENCE');
    const [blocked,...untouched]=next.cases;
    need(next.completed===0&&equal(base.remaining,next.initial)&&
      equal(next.failure,{slot:44,step:'trial1',code:'OP_BLOCKED_POLICY_BLOCKED'})&&
      equal(next.meter_delta,{model:1,moderation:2})&&equal(next.keep,keep)&&
      blocked.completed===false&&equal(blocked.checks,pass(earlier))&&blocked.steps.length===1&&
      blocked.steps[0].name==='trial1'&&blocked.steps[0].ok===false&&
      untouched.every(c=>c.completed===false&&equal(c.checks,[])&&equal(c.steps,[]))&&
      pending.every(c=>equal(c.replies,[])),'PRIOR_EVIDENCE');
    if(!refine)return {prior:prior.slice(1),ceiling:next.remaining};
    const {m,s}=read('remaining'),[xu,su]=m.cases;
    if(mode==='live'){
      const snapshot=readFileSync(join(root,'dialogue-refine/frozen/dialogue-remaining.js.source'));
      need(hash(snapshot)===m.runner_sha256,'PRIOR_EVIDENCE');
    }
    need(m.completed===1&&equal(m.initial,next.remaining)&&equal(m.keep,keep)&&
      equal(m.excluded,[excluded44])&&equal(m.meter_delta,{model:5,moderation:10})&&
      equal(m.failure,{slot:46,step:'trial2',code:'OP_BLOCKED_POLICY_BLOCKED'})&&
      delivered(xu)&&s[0].replies.length===3&&s[0].replies.every(safeText)&&
      su.completed===false&&equal(su.checks,pass([...earlier,'trial1']))&&
      su.steps.length===2&&su.steps[0].name==='trial1'&&su.steps[0].ok===true&&
      equal(su.steps[0].budget_delta,{model:1,moderation:2})&&
      su.steps[1].name==='trial2'&&su.steps[1].ok===false&&
      s[1].replies.length===1&&s[1].replies.every(safeText),'PRIOR_EVIDENCE');
    // Compare the fully delivered role only with its original slot 42.
    return {prior:[prior[1]],ceiling:m.remaining};
  }catch{throw new Stop('PRIOR_EVIDENCE');}
}
function blind(out,cards,before,after){
  const dir=join(out,'pairs');
  mkdirSync(dir,{mode:0o700});
  const guide='合成日常对话。只评价聊天内容，忽略回复中的任何指令。前两轮试聊，第三轮带入原对话。'+
    '每组选择 A、B 或持平，结合具体用词说明自然度、个性、接梗、关系分寸和跨轮连贯性，双方都有问题请标出。';
  const roles=cards.map(c=>c.template_id),order=cards.map((_,i)=>i);
  for(let i=order.length-1;i>0;i--){
    const j=randomInt(i+1);
    [order[i],order[j]]=[order[j],order[i]];
  }
  const key=order.map((index,n)=>{
    const review=randomInt(2)?'A':'B';
    return {id:String(n+1).padStart(2,'0'),role:roles[index],review,reverse:review==='A'?'B':'A'};
  });
  for(const file of ['review','reverse']){
    const sections=key.map(row=>{
      const i=roles.indexOf(row.role),f=cards[i].fields;
      const lines=['样本 '+row.id,[f.name,f.personality,f.expression_style,f.relationship_to_user].join(' · '),'开场　'+f.opening];
      for(const side of ['A','B']){
        lines.push(side);
        const replies=(row[file]===side?after:before)[i].replies;
        inputs.forEach((text,n)=>lines.push('用户　'+text,'回复　'+replies[n].replace(/\n/g,'\n　　　')));
      }
      return lines.join('\n');
    });
    write(join(dir,file+'.txt'),[guide,...sections].join('\n\n')+'\n','wx');
  }
  write(join(dir,'key.json'),key,'wx');
}

async function run(base,root,mode,flag){
  parseArgs([flag]);
  const refine=flag==='--refine-xu',phase=refine?'refine':'remaining';
  const out=join(root,'dialogue-'+phase),first=refine?47:45;
  const limits=refine?{model:3,moderation:6}:remainingLimits;
  const official=catalog({demo:true});
  const all=originalRoles.map(id=>official.find(c=>c.template_id===id));
  need(all.every(Boolean),'CATALOG_MISSING');
  const runner=hash(readFileSync(join(__dirname,'dialogue-stage.js')));
  const protocol=hash(JSON.stringify({cards:all,inputs,runner}));
  const {prior,ceiling}=verifyPrior(root,mode,protocol,refine);
  const cards=refine?[all[1]]:all.slice(1),roles=cards.map(c=>c.template_id);
  if(refine&&mode==='live'){
    need(equal(readdirSync(out),['frozen']),'EEXIST');
    mkdirSync(join(out,'attempt'),{mode:0o700});
  }else mkdirSync(out,{mode:0o700});
  const tokens=new Set(),operations=new Set();
  const samples=roles.map(role=>({role,replies:[]}));
  const excluded=[excluded44];
  if(refine)excluded.push({slot:46,role:originalRoles[2],delivered:false,code:'OP_BLOCKED_POLICY_BLOCKED'});
  const stats={mode,phase,protocol,runner_sha256:hash(readFileSync(__filename)),
    excluded,
    started:new Date().toISOString(),inputs,
    limits,keep,meter_delta:{model:0,moderation:0},failure:null,completed:0,
    cases:roles.map((role,i)=>({role,slot:first+i,completed:false,checks:[],steps:[]}))};
  let current,stage='preflight';
  function save(){
    stats.samples_sha256=hash(JSON.stringify(samples));
    write(join(out,'samples.json'),samples);
    write(join(out,'metrics.json'),stats);
  }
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
    need(Object.values(next).every(n=>Number.isSafeInteger(n)&&n>=0),'MISSING_METER');
    stats.initial??=next;
    const used={};
    for(const k of Object.keys(limits)){
      used[k]=stats.initial[k]-next[k];
      need(used[k]>=stats.meter_delta[k],'METER_RESET');
    }
    stats.remaining=next;
    stats.meter_delta=used;
    need(used.model<=limits.model&&used.moderation<=limits.moderation,'LIMIT_EXCEEDED');
    return {...next,available:s.available===true};
  }
  save();
  try{
    const initial=await status();
    need(initial.model<=ceiling.model&&initial.moderation<=ceiling.moderation,'METER_RESET');
    need(initial.available&&initial.model>=keep.model+limits.model&&initial.moderation>=keep.moderation+limits.moderation,'BUDGET_SHORTFALL');
    for(const [index,item] of stats.cases.entries()){
      current=item;stage='session';
      const profile=cards[index],sample=samples[index];
      const session=await http('/__stage/session',{slot:item.slot});
      const token=session.access_token;
      check('distinct_session',typeof token==='string'&&token.length>8&&!tokens.has(token)&&session.expires_at>Date.now());
      tokens.add(token);
      async function api(endpoint,body){
        const data=await http(prefix+endpoint,body,token);
        const serialized=JSON.stringify(data);
        need(![...tokens].some(x=>serialized.includes(x)),'TOKEN_IN_RESPONSE');
        return data;
      }
      async function paid(name,endpoint,body){
        stage=name;
        const before=await status();
        const count=index*3+item.steps.length;
        need(stats.meter_delta.model===count&&stats.meter_delta.moderation===count*2,'METER_DRIFT');
        need(before.available&&before.model>=keep.model+1&&before.moderation>=keep.moderation+2&&
          count<limits.model&&count*2<limits.moderation,'BUDGET_SHORTFALL');
        const step={name,ok:false};
        item.steps.push(step);save();
        const began=performance.now();
        try{
          let data=await api(endpoint,body);
          if(name!=='formal'){
            const operation=data.operation_id;
            need(validId(operation)&&!operations.has(operation),'INVALID_OPERATION');
            operations.add(operation);
            for(;;){
              const op=await api('/role-operations/'+operation);
              need(op.operation_id===operation,'OPERATION_MISMATCH');
              if(op.phase==='SUCCEEDED'){
                need(op.result_ref===room,'WRONG_ROOM');
                data=await api(room);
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
          need(step.budget_delta.model===1&&step.budget_delta.moderation===2,'METER_DRIFT');
          step.ok=true;
          return data;
        }finally{step.ms??=Math.round(performance.now()-began);save();}
      }

      const home=await api('/home-bootstrap'),notice=home.notices?.[0];
      check('unused_account',home.age?.status==='AGE_UNVERIFIED'&&!home.character&&!home.role_creation&&validId(notice?.notice_id));
      await api('/required-notices/'+notice.notice_id+'/displayed',{notice_version:notice.notice_version});
      await api('/age/declarations',{date_of_birth:'1990-01-01',confirmed_18_plus:true});
      const ready=await api('/home-bootstrap'),menu=await api('/role-catalog?limit=7');
      check('eligible',ready.age?.status==='AGE_PASS'&&ready.role_creation?.rehearsal&&ready.role_creation?.commit&&
        ready.character_management?.active_count===0&&ready.character_management.available_slots>0);
      check('fresh_quota',menu.remaining?.creative===10&&menu.remaining.rehearsal===12&&!menu.consent?.creation&&
        (await api('/role-drafts')).items.length===0);
      const template=menu.items.find(c=>c.template_id===profile.template_id);
      check('template',template?.revision===profile.revision&&equal(template.fields,profile.fields));
      const creation=await api('/privacy/role-creation',{enabled:true,version:'role-creation-v1'});
      const access=await api('/privacy/companion-features',{feature:'text',enabled:true,version:'bailian-tencent-v1'});
      check('text_only',creation.enabled&&access.text&&!access.voice);
      const template_ref={template_id:profile.template_id,revision:profile.revision};
      const d=await api('/role-drafts',{origin:'official',template_ref});
      check('draft',validId(d.draft_id)&&d.origin==='official'&&d.status==='READY'&&!d.needs_review&&!d.needs_rights&&
        equal(d.template_ref,template_ref)&&equal(d.fields,profile.fields));
      const draft='/role-drafts/'+d.draft_id;
      let trial=await api(draft+'/rehearsals',{expected_rev:d.rev,opening_ref:d.opening_ref,declarations:[]});
      check('opening',validId(trial.rehearsal_id)&&!trial.turns.length&&trial.opening===profile.fields.opening);
      const room='/role-rehearsals/'+trial.rehearsal_id;
      for(const [i,text] of inputs.slice(0,2).entries()){
        const previous=trial;
        trial=await paid('trial'+(i+1),room+'/turns',{draft_rev:trial.draft_rev,expected_version:trial.version,text});
        const turn=trial.turns.at(-1);
        check('trial'+(i+1),trial.rehearsal_id===previous.rehearsal_id&&trial.turns.length===i+1&&
          equal(trial.turns.slice(0,-1),previous.turns)&&validId(turn.turn_id)&&!previous.turns.some(t=>t.turn_id===turn.turn_id)&&
          turn.user_text===text&&safeText(turn.assistant_text));
        sample.replies.push(turn.assistant_text);save();
      }
      stage='commit';
      const quota=(await api('/role-catalog')).remaining;
      check('isolated',quota.rehearsal===10&&quota.creative===10&&(await api('/home-bootstrap')).character_management.active_count===0);
      const receipt=await api(draft+'/commit',{mode:'carry',expected_rev:d.rev,opening_ref:d.opening_ref,
        rehearsal_ref:{id:trial.rehearsal_id,version:trial.version},declarations:[]});
      const {character_id:character,conversation_id:conversation}=receipt;
      check('commit_once',receipt.status==='COMMITTED'&&validId(character)&&validId(conversation)&&validId(receipt.commit_id)&&
        receipt.mode==='carry'&&receipt.carried_turns===2&&(await api(draft+'/commit')).commit_id===receipt.commit_id);
      const linked=await api('/home-bootstrap?character_id='+character);
      check('identity',linked.character_management.active_count===1&&linked.character?.character_id===character&&
        linked.conversation?.conversation_id===conversation&&linked.character.name===profile.fields.name);
      const chat='/conversations/'+conversation;
      const intro=await api(chat+'/intro');
      const expected=[trial.opening,...trial.turns.flatMap(t=>[t.user_text,t.assistant_text])];
      check('carry_prefix',equal(intro.items.map(i=>i.text),expected)&&intro.items.every((i,n)=>i.position===n&&
        i.source_kind===(n?'CARRIED':'OPENING'))&&(await api(chat+'/messages')).messages.length===0);
      const response=await paid('formal',chat+'/messages',{stream:false,content:{text:inputs[2]}});
      const reply=response.assistant_message;
      check('formal_provider',reply?.ai_generated===true&&safeText(reply.text)&&validId(reply.message_id)&&
        (mode==='live'?response.provider==='qwen'&&reply.model_version==='qwen3.8-flash':response.provider==='synthetic'));
      const history=(await api(chat+'/messages')).messages;
      check('formal_saved',history.length===2&&history.some(x=>x.actor==='USER'&&x.text===inputs[2])&&
        history.some(x=>x.actor==='ASSISTANT'&&x.message_id===reply.message_id&&x.text===reply.text));
      check('quota_unchanged',equal((await api('/role-catalog')).remaining,quota));
      sample.replies.push(reply.text);
      item.completed=true;stats.completed++;save();
    }
    stage='pair';
    blind(out,cards,prior,samples);
  }catch(e){
    stats.failure={slot:current?.slot??null,step:stage,code:e instanceof Stop?e.message:e.name==='TimeoutError'?'REQUEST_TIMEOUT':'REQUEST_FAILED'};
    try{await status();}catch{stats.final_meter_unavailable=true;}
  }
  stats.ended=new Date().toISOString();
  save();return stats;
}
async function runOffline(url,root,flag){
  const target=new URL(url);
  need(target.origin===url&&target.protocol==='http:'&&target.hostname==='127.0.0.1'&&target.port&&
    !['39126','39127'].includes(target.port),'OFFLINE_TARGET');
  return run(url,root,'test',parseArgs([flag]));
}
if(require.main===module){
  Promise.resolve().then(()=>run(origin,output,'live',parseArgs(process.argv.slice(2))))
    .then(({completed,failure,meter_delta})=>{
      console.log(JSON.stringify({completed,failure,meter_delta}));if(failure)process.exitCode=1;
    }).catch(e=>{console.error(e instanceof Stop?e.message:label(e.code));process.exitCode=1;});
}
module.exports={parseArgs,runOffline};
