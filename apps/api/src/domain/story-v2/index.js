'use strict';
const {randomUUID:uuid}=require('node:crypto');
const {catalog,alias,validText}=require('./engine.mjs');
const {records,check,expect,hash,result,open,day}=require('./records');
const {parse,execute,commit,proposal,runner,interrupt,publicCommand}=require('./turns');
const base='/api/v1/story-runs';
const uuidPattern=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const missing=()=>check(false,'RESOURCE_NOT_FOUND',404);
function impact(d,r){
  const rows=d.all().filter(x=>x.id===r.id||x.root===r.id);
  return {impact_version:hash(rows.map(x=>[x.id,x.version,x.pending])),runs:rows.length,
    branches:rows.length-1,cards:rows.filter(x=>x.card).length,journals:rows.reduce((n,x)=>n+d.summary(x).journal_count,0),
    messages:rows.reduce((n,x)=>n+x.lines.length,0)};
}
function current(d,r){
  return !r.blocked&&d.available(r.content)&&d.info().decision==='ACCEPT'&&d.activity(r).state==='ACTIVE';
}
function actions(d,r,b,worker){
  const a=b.action;
  const fields=extra=>expect(b,'client_action_id expected_version action '+(extra||''));
  if(a==='BLOCK_REUSE'||a==='PAUSE'||a==='END'){
    fields(a==='END'?'confirm':'');
    if(a!=='BLOCK_REUSE')check(open(d.activity(r)),'STORY_ENDED',409);
    if(a==='END')check(b.confirm===true);
    if(a==='BLOCK_REUSE'){r.blocked=true;r.aliasDraft=null}
    worker.cancel(d,r);r.proposal=null;r.edit=null;
    d.touch(r,a==='END'?'CANCELLED':open(d.activity(r))?'PAUSED':undefined);
    return;
  }
  check(!r.pending,'COMMAND_PENDING',409);
  if(a==='ALLOW_REUSE'){
    fields('confirm');check(b.confirm===true&&r.blocked);
    d.eligible({...r,blocked:false});r.blocked=false;d.touch(r);return;
  }
  d.eligible(r);
  if(a==='RESTART'){
    fields('confirm grant_revision');check(b.confirm===true);
    return result(d.detail(d.create({character_id:r.char,content_id:r.content,content_version:1,player_role:r.identity,
      play_mode:r.mode,grant_revision:b.grant_revision},r)),201);
  }
  if(a==='SAVE_CARD'){
    fields();check(d.activity(r).state==='COMPLETED','STORY_NOT_COMPLETED',409);
    if(!r.card){r.card=true;d.touch(r)}return;
  }
  if(a==='RESUME'){
    fields();check(d.activity(r).state==='PAUSED','NOT_PAUSED',409);d.touch(r,'ACTIVE');return;
  }
  if(a==='REVOKE_ALIAS'){
    fields('expected_alias_revision confirm');check(b.confirm===true&&r.aliasRev===b.expected_alias_revision&&r.s.alias);
    setAlias(d,r,null);return;
  }
  check(current(d,r),'STORY_NOT_ACTIVE',409);
  if(a==='DECLINE'||a==='CONFIRM'){
    fields('proposal_id');const p=r.proposal;
    check(p&&p.ref===b.proposal_id&&p.until>d.now(),'PROPOSAL_EXPIRED',409);
    if(a==='DECLINE'){r.proposal=null;d.touch(r);return}
    if(p.alias){r.proposal=null;setAlias(d,r,p.alias,p.source);return}
    const act={kind:'choice',id:p.id,confirmed:true};
    return execute(r,act).then(out=>{r.proposal=null;commit(d,r,act,out)});
  }
  check(!r.proposal,'CONFIRMATION_REQUIRED',409);
  if(a==='PREVIEW_NAMED_SOURCE'){
    fields('source_message_id');
    const draft=r.aliasDraft;
    check(draft&&draft.source_message_id===b.source_message_id,'ALIAS_STALE',409);
    const index=r.lines.findIndex(l=>l.who==='me'&&l.message_id===draft.source_message_id);
    check(index>=0&&r.lines[index].text.includes(draft.text),'ALIAS_STALE',409);
    const value=alias(r.s,draft.id,draft.text);
    proposal(d,r,{alias:value,source:index,label:'确认别称',text:'在本线使用「'+value.text+'」。原别称也会从继承它的路线停用。'});return;
  }
  if(a==='PREVIEW_ALIAS'){
    fields('target_id text expected_alias_revision');
    check(r.aliasRev===b.expected_alias_revision,'VERSION_CONFLICT',409);
    const next=alias(r.s,b.target_id,validText(b.text));
    if(d.live)return worker.dispatch(d,r,{kind:'previewAlias',alias:next,text:next.text,ceiling:0});
    proposal(d,r,{alias:next,label:'确认别称',text:'在本线使用「'+next.text+'」。原别称也会从继承它的路线停用。'});return;
  }
  if(a==='SET_MODE'){
    fields('play_mode');check(['FREE','GUIDED'].includes(b.play_mode));r.mode=b.play_mode;d.touch(r);return;
  }
  check(false,'INVALID_ACTION');
}
function setAlias(d,r,value,source){
  const old=r.s.alias?.text;
  for(const row of d.all().filter(x=>x.id===r.id||(old&&x.root===r.id&&x.s.alias?.text===old))){
    if(old){
      row.s.retired=[...new Set([...(row.s.retired||[]),old])];
      if(row.k1?.state.alias?.text===old)row.k1.state.alias=null;
      row.pairs=[];row.proposal=null;
    }
    row.s.alias=row===r?value:null;row.edit=null;row.aliasDraft=null;row.aliasIndex=null;
    if(row.s.alias){
      if(source==null){source=row.lines.length;d.add(row,[{who:'me',text:value.text}])}
      row.aliasIndex=source;
      row.s.retired=(row.s.retired||[]).filter(x=>x!==value.text);
    }
    row.aliasRev++;d.touch(row);
  }
}
async function change(d,r,op,b,worker){
  if(op==='deletion'){
    expect(b,'impact_version confirm');check(b.confirm===true&&impact(d,r).impact_version===b.impact_version,'IMPACT_CHANGED',409);
    for(const row of d.all().filter(x=>x.id===r.id||x.root===r.id)){
      worker.cancel(d,row);d.erase(row);
    }
    return result({job_id:uuid(),status:'COMPLETED'},202);
  }
  check(b.expected_version===r.version,'VERSION_CONFLICT',409);
  if(op==='actions'){
    const output=await actions(d,r,b,worker);
    return output||result(d.detail(r));
  }
  const a=op==='turns'?parse(r,b):null;
  if(a?.text&&open(d.activity(r))){
    const stopped=interrupt(d,r,a);
    if(stopped){
      if(stopped.body.state==='PAUSED'){worker.cancel(d,r);stopped.body.pending=null}
      return stopped;
    }
  }
  d.eligible(r);
  check(!r.pending&&!r.proposal,'COMMAND_PENDING',409);
  if(op==='forks'){
    expect(b,'client_action_id expected_version checkpoint_ref grant_revision');
    check(d.activity(r).state==='COMPLETED'&&r.k1?.ref===b.checkpoint_ref&&r.k1,'FORK_UNAVAILABLE',409);
    d.eligible(d.get(r.root));
    return result(d.detail(d.create({character_id:r.char,content_id:r.content,content_version:1,player_role:r.identity,
      play_mode:r.mode,grant_revision:b.grant_revision},null,r)),201);
  }
  if(['journal','journal/remove'].includes(op)){
    d.journal(r,b,op==='journal/remove');return result(d.detail(r));
  }
  if(op!=='turns')missing();
  check(current(d,r),'STORY_NOT_ACTIVE',409);
  if(a.text||a.id==='youLive')return worker.dispatch(d,r,a);
  commit(d,r,a,await execute(r,a));return result(d.detail(r));
}
function read(d,r,op,query){
  if(op==='deletion-impact')return result(impact(d,r));
  check(d.available(r.content)||op==='export','CONTENT_WITHDRAWN',410);
  if(op===''||op==='export')return result(d.detail(r));
  if(op==='messages'){
    const after=Number(query.get('after_seq')||0),limit=Number(query.get('limit')||30);
    check(Number.isSafeInteger(after)&&after>=0&&Number.isInteger(limit)&&limit>0&&limit<=50);
    if(after)check(Number(query.get('version'))===r.version,'VERSION_CONFLICT',409);
    const lines=r.lines.filter(l=>l.seq>after).slice(0,limit);
    return result({messages:lines,version:r.version,next:lines.at(-1)?.seq||null});
  }
  if(op==='ending'){
    check(d.activity(r).state==='COMPLETED','STORY_NOT_COMPLETED',409);
    const titles=d.all().filter(row=>row.char===r.char&&row.content===r.content&&row.s.ending).map(row=>row.s.ending.title);
    return result({ending:r.s.ending,count:new Set(titles).size});
  }
  missing();
}
function createRuntime(store,cfg){
  check(!cfg.channel||cfg.channel.market==='cn','MARKET_MISMATCH',500);
  const locks=new Map(),tasks=new Set(),timers=new Map();
  const checkOwner=owner=>check(cfg.channel?.publicMember===true
    ? /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(owner)
    : ['acct_dev_alice','acct_dev_bob','00000000-0000-7000-8000-0000000000a1','00000000-0000-7000-8000-0000000000b2'].includes(owner),'RESOURCE_NOT_FOUND',404);
  let closing=false;
  const now=cfg.clock||Date.now;
  // Timers only wake the local owner transaction. They cannot dispatch an
  // external request. A failed transaction never advances the saved deadline.
  function arm(owner,deadline){
    if(!cfg.maintenance||closing)return;
    clearTimeout(timers.get(owner));timers.delete(owner);
    if(!Number.isFinite(deadline))return;
    const timer=setTimeout(()=>{
      timers.delete(owner);
      const task=sweep(owner).catch(error=>{
        console.error('Story cleanup failed',error.code||error.name);
        arm(owner,now()+60000);
      }).finally(()=>tasks.delete(task));
      tasks.add(task);
    },Math.max(1,Math.min(day,deadline-now())));
    timer.unref();timers.set(owner,timer);
  }
  const transaction=async(owner,fn,boot=false)=>{
    let deadline=Infinity;
    const run=async scoped=>{
      const d=records(scoped,owner,cfg);
      if(cfg.checkText){
        try{await cfg.checkText(scoped,owner)}
        catch(e){if(e.code!=='FEATURE_NOT_ENABLED')throw e;scoped.storyTextDisabled=true}
      }
      for(const c of Object.values(d.db.commands)){
        if(c.status!=='PENDING')continue;
        if(boot||!d.db.runs[c.run_id]||d.db.runs[c.run_id].pending!==c.command_id)
          worker.close(d,c,'CANCELLED','PROCESS_INTERRUPTED');
      }
      for(const r of d.all()){
        const a=d.activity(r);
        if(!a){worker.cancel(d,r);delete d.db.runs[r.id];continue}
        r.version=a.version;
        if(scoped.characters.get(r.char)?.deleted_at||scoped.characters.get(r.char)?.status!=='ACTIVE'){
          worker.cancel(d,r);if(open(a))d.touch(r,'CANCELLED');
        }
        r.expires=Math.min(r.expires,r.created+(d.account.raw_interaction_retention_days===30?30:90)*day);
        const invalid=['INVALIDATED','EXPIRED'].includes(a.state)||r.expires<=d.now();
        const cmd=d.db.commands[r.pending];
        if(cmd&&(invalid||!open(a)||cmd.created+30000<=d.now()||cmd.base_version!==r.version))worker.cancel(d,r);
        if(invalid){d.erase(r);continue}
        if(r.proposal?.until<=d.now())r.proposal=null;
      }
      const output=await fn(d);
      for(const r of d.all()){
        const c=d.db.commands[r.pending];
        deadline=Math.min(deadline,r.expires,r.proposal?.until??Infinity,c?c.created+30000:Infinity);
      }
      return output;
    };
    if(store.withAccountTransaction){
      const output=await store.withAccountTransaction(owner,run,{lockDailyUsage:true,activityScope:{storyV2:true}});
      arm(owner,deadline);return output;
    }
    const lock=(locks.get(owner)||Promise.resolve()).then(()=>run(store));
    const done=lock.then(()=>{},()=>{});
    locks.set(owner,done);
    try{const output=await lock;arm(owner,deadline);return output}finally{if(locks.get(owner)===done)locks.delete(owner)}
  };
  async function sweep(owner,boot=false){
    checkOwner(owner);
    return transaction(owner,d=>({remaining:d.all().length}),boot);
  }
  const worker=runner(cfg,transaction);
  async function route(d,{url,body:b,req}){
    const path=url.pathname.slice(base.length),query=url.searchParams,post=req.method==='POST';
    const [,id,part,...rest]=path.split('/'),op=[part,...rest].filter(Boolean).join('/');
    const key=req.headers['idempotency-key'];
    if(!['GET','POST'].includes(req.method)||path.endsWith('/')||path.includes('//'))missing();
    const allowedQuery=post?[]:path==='/catalog'||!path?['character_id']:op==='messages'?['limit','after_seq','version']:[];
    for(const name of query.keys())check(allowedQuery.includes(name)&&query.getAll(name).length===1);
    if(post&&op!=='lookup')check(!query.size&&typeof key==='string'&&/^[A-Za-z0-9_.:-]{1,128}$/.test(key)&&
      (b.client_action_id===undefined||['lookup','stop'].includes(op)||b.client_action_id===key),'IDEMPOTENCY_KEY_INVALID');
    if(!post&&(path==='/catalog'||!path)){
      const char=query.get('character_id');check(char);d.actor(char);
      if(path)return result({...d.info(),catalog:catalog.filter(p=>d.available(p.content_id))});
      return result({runs:d.all().filter(r=>r.char===char&&d.available(r.content)).reverse().map(d.summary)});
    }
    if(path==='/grants'&&!post)return result(d.info());
    if(!post&&id==='deletion-jobs'&&uuidPattern.test(op)){
      const job=Object.values(d.db.receipts).find(x=>x.job?.job_id===op)?.job;
      return job?result(job):missing();
    }
    const deletionReplay=post&&op==='deletion'&&d.db.receipts[hash(key)]?.job;
    const r=id&&uuidPattern.test(id)&&!deletionReplay?d.get(id):null;
    if(r&&part==='commands'&&uuidPattern.test(rest[0])){
      const c=d.db.commands[rest[0]];
      if(!c||c.run_id!==r.id)missing();
      if(post&&rest.length===2&&rest[1]==='cancel'){
        expect(b,'observed_command_version');
        if(c.status==='PENDING'){
          check(b.observed_command_version===c.command_version,'VERSION_CONFLICT',409);
          worker.cancel(d,r);
        }
      }else if(post||rest.length!==1)missing();
      return result(publicCommand(c));
    }
    if(!post)return r?read(d,r,op,query):missing();
    const db=d.db;
    if(deletionReplay&&uuidPattern.test(id)){
      const prior=d.db.receipts[hash(key)];
      check(prior.fingerprint===hash([path,Object.entries(b).sort(([x],[y])=>x.localeCompare(y))]),'IDEMPOTENCY_CONFLICT',409);
      return result(prior.job,202);
    }
    if(r&&['lookup','stop'].includes(op)){
      expect(b,'client_action_id');check(typeof b.client_action_id==='string'&&b.client_action_id.length<=128);
      const receipt=db.receipts[hash(b.client_action_id)],c=db.commands[receipt?.command_id];
      if(!receipt&&db.tombstones[hash(b.client_action_id)])return result({status:'CANCELLED'});
      if(receipt&&receipt.run_id!==id)missing();
      if(op==='stop'){
        if(!receipt)db.tombstones[hash(b.client_action_id)]=true;
        if(c?.status==='PENDING')worker.cancel(d,r);
      }
      return result(c?publicCommand(c):{status:receipt?'SUCCEEDED':op==='stop'?'CANCELLED':'NOT_FOUND'});
    }
    const k=hash(key),fingerprint=hash([path,Object.entries(b).sort(([x],[y])=>x.localeCompare(y))]),prior=db.receipts[k];
    check(!db.tombstones[k],'ACTION_STOPPED',409);
    if(prior){
      check(prior.fingerprint===fingerprint,'IDEMPOTENCY_CONFLICT',409);
      if(prior.run_id&&!prior.job)check(d.available(d.get(prior.run_id).content),'CONTENT_WITHDRAWN',410);
      if(prior.job)return result(prior.job,202);
      if(prior.command_id)return result(publicCommand(db.commands[prior.command_id]),202);
      return result(prior.run_id?d.detail(d.get(prior.run_id)):d.info(),prior.status);
    }
    let out;
    if(path==='/grants'){
      expect(b,'notice_version expected_revision decision');
      check(b.notice_version===d.notice_version&&b.expected_revision===db.revision,'VERSION_CONFLICT',409);
      check(['ACCEPT','REVOKE'].includes(b.decision));
      if(b.decision==='ACCEPT')d.eligibleForGrant();
      db.notice=b.notice_version;db.decision=b.decision;db.revision++;
      if(b.decision==='REVOKE')for(const row of d.all()){
        worker.cancel(d,row);row.edit=null;row.proposal=null;row.aliasDraft=null;row.blocked=true;
        d.touch(row,open(d.activity(row))?'PAUSED':undefined);
      }
      out=result(d.info());
    }else if(!path){
      expect(b,'character_id content_id content_version player_role play_mode grant_revision');
      out=result(d.detail(d.create(b)),201);
    }else if(r)out=await change(d,r,op,b,worker);
    else missing();
    // Opening, restarting or branching creates a new playable run. Replay
    // returns above. The charge and save are in the same account transaction.
    if(out.status===201&&d.store.cnMembership)await require('../cn-membership-usage').consumeQuota(d.store,'STORY');
    db.receipts[k]={fingerprint,status:out.status,run_id:out.body.run_id||r?.id,command_id:out.body.command_id,
      job:out.body.job_id?out.body:undefined};
    return out;
  }
  return {async handle(owner,ctx){
    check(owner&&(!cfg.channel?.publicMember||ctx.emailAuthenticated===true),'AUTH_REQUIRED',401);
    checkOwner(owner);
    try{
      const output=await transaction(owner,d=>route(d,ctx));
      if(output.start){
        const task=output.start().catch(error=>console.error('Story command persistence failed',error.code||error.name)).finally(()=>tasks.delete(task));
        tasks.add(task);
      }
      return output;
    }catch(e){
      if(!e.status&&/^[A-Z][A-Z0-9_]+$/.test(e.code||'')&&e.message===e.code)e.status=409;
      throw e;
    }
  },sweep:owner=>sweep(owner),recover:owner=>sweep(owner,true),
    async shutdown(){closing=true;for(const timer of timers.values())clearTimeout(timer);timers.clear();await Promise.all([...tasks])},
    drain:()=>Promise.all([...tasks])};
}
module.exports={createRuntime};
