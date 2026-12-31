'use strict';
const {randomUUID:uuid}=require('node:crypto');
const {step,view,control,validText}=require('./engine.mjs');
const {namedObject}=require('./input.mjs');
const {expect,check,result}=require('./records');
const usage=require('../daily-chat-usage');
const {assessSafety}=require('../safety-policy');
const turnKinds={
  SAY:['say','text'],ACT:['act','text'],CHOOSE:['choice','option_ref'],ADVANCE:['advance',''],
  WRITE_LETTER:['draft','text expected_work_revision'],WRITE_CAPTION:['draft','text expected_work_revision'],
  SHARE_NOTE:['note','text'],EDIT_LAST:['edit','turn_ref expected_revision text'],REGENERATE:['retry','turn_ref expected_revision']
};
function parse(r,b){
  check(Object.hasOwn(turnKinds,b.kind));
  const [kind,fields]=turnKinds[b.kind];
  expect(b,'client_action_id expected_version generation_ceiling kind '+fields);
  check([0,1].includes(b.generation_ceiling));
  const a={kind,id:b.option_ref,ceiling:b.generation_ceiling};
  if(fields.includes('text'))a.text=validText(b.text);
  if(kind==='draft'||kind==='note'){
    check(view(r.s).work?.kind===b.kind,'WORK_UNAVAILABLE',409);
    if(kind==='draft')check(b.expected_work_revision===r.workRev,'WORK_CHANGED',409);
  }
  if(kind==='choice')check(view(r.s).choices.some(o=>o.id===a.id),'INVALID_CHOICE',409);
  if(kind==='edit'||kind==='retry'){
    check(r.edit&&r.edit.ref===b.turn_ref&&r.edit.revision===b.expected_revision,'NOT_REVISABLE',409);
    a.regenerate=true;a.edit=kind==='edit';a.kind=r.edit.kind;
    if(!a.edit)a.text=r.edit.text;
  }
  return a;
}
function proposal(d,r,p){
  r.proposal={...p,ref:uuid(),until:d.now()+600000};
  r.edit=null;d.touch(r);
}
function execute(r,a,generate){
  const prior=a.regenerate?r.edit:null;
  const pairs=prior?r.pairs.slice(0,-1):r.pairs;
  const history=pairs.slice(-6).flatMap(({start,end})=>r.lines.slice(start,end).map(({who,text})=>({who,text})));
  if(a.ceiling===0)a.improvise=false;
  if(a.kind==='previewAlias')return {confirmation:{alias:a.alias,label:'确认别称',text:'在本线使用「'+a.alias.text+'」。原别称也会从继承它的路线停用。'}};
  return step(prior?.before||r.s,a,{generate,history,mode:r.mode.toLowerCase(),
    regenerate:!!prior,variant:prior?.revision||0,edit:a.edit,previousReply:prior?.previous||''});
}
function commit(d,r,a,out){
  check(!out.control,'CONTROL_REQUIRED',409);
  if(out.confirmation){proposal(d,r,out.confirmation);return}
  const old=r.edit;
  if(a.regenerate){
    check(out.revisable&&old,'NOT_REVISABLE',409);
    d.redact(r.lines.splice(old.start));r.pairs.pop();
    out.state=r.s;
  }
  const start=r.lines.length;
  r.edit=out.revisable?{start,ref:uuid(),revision:a.regenerate?old.revision+1:1,
    text:a.text,kind:a.kind,previous:out.lines.find(l=>l.who==='ta')?.text,
    before:a.regenerate?old.before:structuredClone(r.s)}:null;
  if(r.s.alias?.text!==out.state.alias?.text)r.aliasRev++;
  if(out.state.written!==r.s.written||out.state.caption!==r.s.caption||out.state.shared!==r.s.shared)r.workRev++;
  r.factSources??=[];
  const facts=r.s.facts.length;
  r.s=out.state;
  d.add(r,out.lines);
  const named=a.kind==='say'&&!a.regenerate&&r.lines[start]?.who==='me'&&r.lines[start].text===a.text&&namedObject(r.s,a.text);
  r.aliasDraft=named?{...named,source_message_id:r.lines[start].message_id}:null;
  for(const fact of r.s.facts.slice(facts))r.factSources.push(r.lines[start]?.message_id);
  if(out.revisable)r.pairs.push({start,end:r.lines.length});
  if(out.k1&&!r.k1)r.k1={ref:uuid(),state:structuredClone(r.s),end:r.lines.length,aliasIndex:r.aliasIndex};
  d.touch(r,r.s.ending?'COMPLETED':'ACTIVE');
}
function interrupt(d,r,a){
  if(!a.text)return;
  const safety=assessSafety(a.text),reason=control(a.text)||(safety?'safety':'');
  if(!reason)return;
  if(safety?.ageReview||reason==='minor')d.account.age_status='AGE_REVIEW';
  if(safety?.safetyMode)d.account.safety_mode=safety.safetyMode;
  if(reason==='privacy'){r.blocked=true;r.aliasDraft=null}
  if(!['restart','history'].includes(reason)){
    r.edit=null;r.proposal=null;d.touch(r,'PAUSED');
  }
  const text=safety?.text||({privacy:'本局已停用原文，可在存档中查看删除范围。',minor:'请先完成年龄复核。',help:'剧情已暂停，请打开安全与帮助。',restart:'请在菜单中确认从头重演。',history:'请打开存档查看。'})[reason]||'演绎已暂停。';
  return result({...d.detail(r),control:reason,notice:text});
}
const publicCommand=c=>({command_id:c.command_id,command_version:c.command_version,base_version:c.base_version,
  status:c.status,dispatch_plan:c.dispatch_plan,error_code:c.error_code||null,result_ref:c.run_id,
  generated:c.generated||0,charged_rounds:c.charged||0,billing:c.billing||'NONE'});
function runner(cfg,transaction){
  const controllers=new Map();
  function close(d,c,status,error){
    if(!c||c.status!=='PENDING')return;
    const r=d.db.runs[c.run_id],id=c.command_id;
    if(r?.pending===id)delete r.pending;
    c.status=status;c.command_version++;c.error_code=error;
    const bill=cfg.channel?.meter?.row(id);
    if(c.reservation){
      if(status==='SUCCEEDED'){
        usage.commitDailyChatUsage(d.store,c.reservation,{billedInputTokens:bill?.input??(d.live?3200:0)});c.charged=1;
      }else usage.releaseDailyChatUsage(d.store,c.reservation);
      delete c.reservation;
    }
    if(d.live){
      // A successful model receipt cannot discharge a missing moderation receipt.
      const stages=[...(c.review_in?[id+':in']:[]),...(c.generated?[id]:[]),...(c.review_out?[id+':out']:[])];
      const receipts=stages.map(key=>cfg.channel?.meter?.row(key));
      if(stages.length)c.billing=receipts.some(row=>row?.actual==null)?'UNKNOWN':'RECEIPT';
    }
    if(status!=='SUCCEEDED')controllers.get(id)?.abort();
  }
  function cancel(d,r){close(d,d.db.commands[r.pending],'CANCELLED','CANCELLED')}
  async function processCommand(owner,id,a){
    const ac=new AbortController();controllers.set(id,ac);
    const signal=AbortSignal.any([ac.signal,AbortSignal.timeout(20000)]);
    const withCurrent=fn=>transaction(owner,d=>{
      const c=d.db.commands[id];
      check(c?.status==='PENDING'&&!signal.aborted,'CANCELLED',409);
      const r=d.get(c.run_id);
      d.eligible(r);
      check(r.pending===id&&c.base_version===r.version&&d.activity(r).state==='ACTIVE'&&d.db.revision===c.grant,'VERSION_CONFLICT',409);
      check(c.epoch===d.account.revocation_epoch&&r.expires===c.expires,'VERSION_CONFLICT',409);
      check(d.now()>=c.created&&d.now()-c.created<20000,'TIMEOUT',409);
      if(!c.generated)check(usage.usageDate(c.created)===usage.usageDate(d.now()),'DAY_CHANGED',409);
      return fn(d,r,c);
    });
    try{
      const r=await withCurrent((d,row,c)=>{
        const allowance=cfg.channel?.localAllowance?.();
        if(allowance&&allowance.state!=='AVAILABLE')throw Error(allowance.state);
        if(cfg.channel&&a.text)c.review_in=true;
        return structuredClone(row);
      });
      if(cfg.channel&&a.text)await cfg.channel.review(id,'in',a.text,signal);
      let generated=false;
      const out=await execute(r,a,async request=>{
        check(a.ceiling===1&&!generated,'GENERATION_CONSENT_REQUIRED',409);
        generated=true;
        await withCurrent((d,row,c)=>{
          c.reservation=usage.reserveDailyChatUsage(d.store,{accountId:owner,now:new Date(d.now())});
          c.generated=1;c.dispatch_plan='GENERATE_ONCE';
        });
        if(signal.aborted)throw Error('CANCELLED');
        return cfg.channel?cfg.channel.generate(id,request,signal):request.example;
      });
      if(cfg.channel&&generated){
        const text=out.lines.filter(l=>['ta','gesture'].includes(l.who)).map(l=>l.text).join('\n');
        await withCurrent((d,row,c)=>{c.review_out=true});
        await cfg.channel.review(id,'out',text,signal);
      }
      await withCurrent((d,row,c)=>{
        if(!generated)c.dispatch_plan='REVIEW_ONLY';
        commit(d,row,a,out);close(d,c,'SUCCEEDED');
      });
    }catch(e){
      const reason=['DAILY_CHAT_LIMIT_REACHED','TOKEN_LIMIT_REACHED'].includes(e.code)?'USAGE_LIMIT':e.code||e.message;
      await transaction(owner,d=>close(d,d.db.commands[id],'FAILED',/^[A-Z][A-Z0-9_]{1,60}$/.test(reason)?reason:'MODEL_FAILED'));
    }finally{controllers.delete(id)}
  }
  function dispatch(d,r,a){
    const command_id=uuid();
    const c=d.db.commands[command_id]={command_id,run_id:r.id,command_version:1,base_version:r.version,grant:d.db.revision,
      status:'PENDING',created:d.now(),epoch:d.account.revocation_epoch,expires:r.expires,
      dispatch_plan:a.ceiling?'GENERATE_ONCE':'REVIEW_ONLY'};
    r.pending=command_id;
    return {...result(publicCommand(c),202),start:()=>cfg.channel?.runAs
      ? cfg.channel.runAs(d.accountId,command_id,()=>processCommand(d.accountId,command_id,a))
      : processCommand(d.accountId,command_id,a)};
  }
  return {dispatch,cancel,close};
}
module.exports={parse,execute,commit,proposal,runner,interrupt,publicCommand};
