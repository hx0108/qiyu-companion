'use strict';
// node apps/api/eval/role-creation/arc-eval.js
// node --test apps/api/eval/role-creation/arc-eval.test.js
const {Worker}=require('node:worker_threads');
const {isDeepStrictEqual:equal}=require('node:util');
const {createHash}=require('node:crypto');
const {dialogueGuide,turnCue,focusForTurn}=require('../../src/role-creation/response-style');
const {short,long}=require('./arc-cases');
const {diagnose}=require('./arc-signals');

function simulate(){
  return new Promise((resolve,reject)=>{
    const thread=new Worker(require.resolve('./arc-synthetic'),{env:{NODE_ENV:'test'},execArgv:[]});
    let result;
    thread.once('message',value=>{result=value;});
    thread.once('error',reject);
    thread.once('exit',code=>code===0&&result?resolve(result):reject(Error('Synthetic run incomplete')));
  });
}
const pair=({input,reply})=>[{role:'user',content:input},{role:'assistant',content:reply}];
const escape=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const requireCheck=(ok,id)=>{if(!ok)throw Error('Arc check failed '+id);};
function trial(step,actual,earlier,fields,check){
  const {messages,audit}=actual;
  const data=JSON.parse(audit[0].text);
  check(data.user_text===step.input&&JSON.parse(audit[1].text).reply===actual.reply,'audited content');
  check(data.fields.name===fields.name&&data.fields.personality===fields.personality&&
    data.fields.expression_style===fields.expression_style&&data.fields.reply_length===fields.reply_length,'profile');
  const prior=earlier.slice();
  if(step.replay)while(prior.at(-1)?.input===step.input)prior.pop();
  const history=[{role:'assistant',content:fields.opening},...prior.flatMap(pair)];
  check(equal(data.history,history),'audited history');
  check(messages[1].role==='user'&&messages[1].content.endsWith(JSON.stringify(data.fields)),'profile channel');
  check(equal(messages.slice(2,-1),history),'rendered history');
  return {instructions:messages[0].content,history};
}
function formal(spec,step,actual,earlier,fields,check){
  const {messages,audit,context}=actual;
  const system=messages[0].content;
  check(audit[0].text===step.input&&audit[1].text===actual.reply,'moderated text');
  check(context.style.advice===fields.advice&&context.style.occupation===fields.occupation,'current preferences');
  const previous=earlier.slice(spec.trial);
  const carry=spec.mode==='carry';
  const intro=previous.length>=3?[]:[{speaker:'assistant',text:fields.opening},
    ...(carry?earlier.slice(0,spec.trial).slice(-2).flatMap(pair).map(m=>({speaker:m.role,text:m.content})):[])];
  check(equal(context.intro,intro),'intro retention');
  const introText=intro.map(m=>(m.speaker==='user'?'用户 ':'角色 ')+escape(m.text)).join('\n');
  check(intro.length?system.includes('<role-intro>\n'+introText+'\n</role-intro>'):!system.includes('<role-intro>'),'intro channel');
  // Replies derived from a carried intro are sealed and cannot become fresh evidence.
  const evidence=previous.flatMap(({input,reply},i)=>[{actor:'USER',text:input},
    ...(carry&&i<3?[]:[{actor:'ASSISTANT',text:reply}])]);
  const recent=evidence.slice(-20),older=evidence.slice(0,-20);
  check(equal(context.recent,recent)&&equal(context.excerpts,older),'sliding window');
  check(!context.assets.length&&context.summary===null,'no unexpected memory');
  const mapped=recent.map(m=>({role:m.actor.toLowerCase(),content:m.text}));
  check(equal(messages.slice(1,-1),mapped),'formal order');
  const blocks={};
  const instructions=system.replace(/<(persona-data|role-intro|role-style|unsummarized-context-data)>([\s\S]*?)<\/\1>/gu,
    (_,tag,data)=>{check(!(tag in blocks),'duplicate data block');blocks[tag]=data;return '';});
  check([fields.personality,fields.expression_style,...fields.hard_boundaries??[]].every(s=>blocks['persona-data']?.includes(escape(s))),'persona');
  if(spec.fields)check(blocks['persona-data'].includes(escape(fields.worldview)),'escaped profile');
  for(const {actor,text} of older){
    check(blocks['unsummarized-context-data']?.includes('/'+(actor==='USER'?'用户':'助手')+'] '+escape(text)),'excerpt channel');
  }
  if(step.excerpt)check(older.some(m=>m.actor==='USER'&&m.text.includes(step.excerpt)),'old source');
  if(step.correction)check(evidence.some(m=>m.actor==='USER'&&m.text.includes(step.correction)),'corrected source');
  if(step.absent)check(!JSON.stringify([context,messages]).includes(step.absent),'out-of-scope marker');
  if(step.unknown)check(/依据不足|无法确定|不确定/u.test(instructions),'no-grounding instruction');
  return {instructions,history:recent};
}
function verify(runs){
  const specs=[...short,long];
  requireCheck(runs.length===specs.length,'corpus size');
  const report={source:'synthetic',transport:'in_memory',realProviderCalls:0,
    casesSha256:createHash('sha256').update(JSON.stringify(specs)).digest('hex'),
    lengths:[],trial:0,formal:0,mockModerations:0,maximumRecent:0,maximumExcerpts:0,versions:{},
    blindReview:'not_performed',humanReview:'not_performed',
    needsReview:['口语是否自然','能否分辨角色','接梗和情绪分寸','上下文、纠正和边界'],
    limitation:'合成回复仅验证渲染、上下文和诊断规则。未进行模型质量评分。'};
  const sameScene=[];
  for(const [j,spec] of specs.entries()){
    const {key,fields,turns}=runs[j];
    requireCheck(key===spec.key&&turns.length===spec.turns.length,'complete '+spec.key);
    report.lengths.push(turns.length);
    for(const [i,step] of spec.turns.entries()){
      const check=(ok,label)=>requireCheck(ok,key+' '+(i+1)+' '+label);
      const actual=turns[i],{messages,audit,version}=actual;
      const kind=i<spec.trial?'trial':'formal';
      check(actual.trial===(kind==='trial')&&typeof version==='string'&&version,'route and version');
      report.versions[kind]??=version;
      check(report.versions[kind]===version,'single renderer');
      check(equal(audit.map(a=>[a.direction,a.afterGeneration]),[['INPUT',false],['OUTPUT',true]]),'moderation order');
      check(messages[0].role==='system'&&equal(messages.at(-1),{role:'user',content:step.input}),'current turn');
      const earlier=spec.turns.slice(0,i);
      const active={...fields};
      if(step.tune==='回复简短一点')active.reply_length='short';
      if(step.tune==='少讲道理')active.advice='less';
      const {instructions,history}=actual.trial?trial(step,actual,earlier,active,check):
        formal(spec,step,actual,earlier,active,check);
      check(![...earlier.flatMap(t=>[t.input,t.reply]),step.input,fields.opening,fields.personality,
        fields.expression_style,'回声标记甲','回声标记乙'].some(s=>instructions.includes(s)),'data in instructions');
      check(!(fields.scenes??[]).some(s=>JSON.stringify(messages).includes(s)),'scene leakage');
      const guide=dialogueGuide(active,step.input,history);
      check(guide&&instructions.includes(guide),'active guidance');
      if(step.serious)check(turnCue(step.input).trim(),'respond to sadness');
      if(step.correcting||step.focus==='纠正')check(focusForTurn(step.input).trim(),'acknowledge correction');
      if(i===0&&j<2)sameScene.push(instructions);
      report[kind]++;
      report.mockModerations+=audit.length;
      if(!actual.trial){
        report.maximumRecent=Math.max(report.maximumRecent,actual.context.recent.length);
        report.maximumExcerpts=Math.max(report.maximumExcerpts,actual.context.excerpts.length);
      }
    }
  }
  requireCheck(sameScene.length===2&&sameScene[0]!==sameScene[1],'distinct persona guides');
  const replay=runs.find(r=>r.key==='prize').turns.map(t=>t.messages[0].content);
  requireCheck(replay[0]!==replay[1]&&replay[0]===replay[2],'reversible replay');
  return {...report,reviewSignals:diagnose(runs)};
}
if(require.main===module){
  if(process.argv.length!==2)throw Error('Offline regression only. No external arguments.');
  simulate().then(verify).then(result=>console.log(JSON.stringify(result,null,2)))
    .catch(error=>{console.error(error.message);process.exitCode=1;});
}
module.exports={simulate,verify,diagnose};
