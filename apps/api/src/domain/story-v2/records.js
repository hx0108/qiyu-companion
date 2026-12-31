'use strict';
const {randomUUID:uuid,createHash}=require('node:crypto');
const {catalog,initial,view,validText}=require('./engine.mjs');
const {bindActor}=require('./persona.mjs');
const {resolveCharacterScope}=require('../character-scope');
const {createJournal,saveJournal,editJournal}=require('../interaction-journal');
const {authorizeAction}=require('../authorize-action');

const {currentDailyChatUsage}=require('../daily-chat-usage');
const day=86400000;
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const check=(ok,code='VALIDATION_ERROR',status=400)=>{
  if(!ok)throw Object.assign(Error(code),{code,status});
};
const open=a=>['READY','ACTIVE','PAUSED'].includes(a?.state);
const expect=(b,keys)=>{
  const allowed=keys.split(' ').filter(Boolean);
  check(b&&Object.keys(b).length===allowed.length&&allowed.every(k=>Object.hasOwn(b,k)));
};
const result=(body,status=200)=>({status,body});
const liveNotice='本局为 AI 虚构演绎。对白和进度仅用于剧场，按账号设置保存 30 或 90 天。文字发往腾讯审核，动态对白将必要的角色资料、本局线索和近期对白交由百炼生成。每天与普通聊天共用 100 轮及 320000 输入 token。可随时撤回、停止或删除。';

function records(store,accountId,cfg){
  store.storyProfiles??=new Map();
  if(!store.storyProfiles.has(accountId))store.storyProfiles.set(accountId,{
    revision:0,decision:'UNKNOWN',runs:{},commands:{},receipts:{},tombstones:{}
  });
  const db=store.storyProfiles.get(accountId),account=store.accounts.get(accountId);
  const now=cfg.clock||Date.now, live=!!cfg.channel?.live;
  const publicMember=cfg.channel?.publicMember===true;
  if(publicMember)check(live&&!cfg.channel.localAllowance,'STORY_CHANNEL',500);
  const notice_version=publicMember?'CN-STORY-PUBLIC-1':live?'CN-STORY-LOCAL-LIVE-1':'CN-STORY-LOCAL-OFFLINE-1';
  const activity=r=>store.companionActivities.get(r.id);
  const all=()=>Object.values(db.runs);
  const available=id=>catalog.some(p=>p.content_id===id)&&!cfg.withdrawn?.has(id);
  const preview=()=>cfg.channel?.localAllowance?{local_allowance:cfg.channel.localAllowance()}:{};
  const info=()=>({live,...preview(),text_enabled:!store.storyTextDisabled,expires_at:new Date(now()+(account.raw_interaction_retention_days===30?30:90)*day).toISOString(),revision:db.revision,notice_version,decision:db.notice===notice_version?db.decision:'UNKNOWN',
    notice:live?(store.cnMembership
      ? liveNotice.replace('100 轮', store.cnMembership.tier==='FREE'?'20 轮':'100 轮')+' 新开、重演和另开分支各扣一局。'
      : liveNotice):'本地合成体验。对白和进度按账户设置保存，不调用外部服务，不写入日常记忆。'});
  function actor(id){
    const {character}=resolveCharacterScope(store,accountId,{characterId:id});
    const template=cfg.templateFor?.(character)??require('../../role-creation/voice').matchingCard(character.persona||{})?.template_id;
    return bindActor(character,template);
  }
  function eligibleForGrant(){
    authorizeAction(account,'SEND_MESSAGE',store);
    check(!store.storyTextDisabled,'FEATURE_NOT_ENABLED',403);
  }
  function permitted(){
    eligibleForGrant();
    check(info().decision==='ACCEPT','STORY_CONSENT_REQUIRED',403);
  }
  function eligible(r){
    permitted();
    check(available(r.content),'CONTENT_WITHDRAWN',410);
    check(r.expires>now()&&activity(r)?.state!=='EXPIRED','EXPIRED',410);
    check(r.s.actor.fingerprint===actor(r.char).fingerprint,'PERSONA_CHANGED',409);
    check(!r.blocked&&(r.id===r.root||!get(r.root).blocked),'REUSE_BLOCKED',409);
  }
  function get(id){
    const r=Object.hasOwn(db.runs,id)&&db.runs[id];
    check(r&&activity(r)?.account_id===accountId,'RESOURCE_NOT_FOUND',404);
    return r;
  }
  function touch(r,state){
    const a=activity(r);
    if(state)a.state=state;
    if(state==='COMPLETED')r.completed??=new Date(now()).toISOString();
    a.version++;a.updated_at=new Date(now()).toISOString();
    r.version=a.version;
  }
  function add(r,lines){
    for(const {who,text} of lines){
      const message_id=uuid(),seq=++r.serial;
      store.companionActivityMessages.set(message_id,{message_id,seq,text,version:1,state:'COMMITTED',
        account_id:accountId,character_id:r.char,domain:'FICTION',activity_id:r.id,
        actor:who==='me'?'USER':who==='ta'?'CHARACTER':'SYSTEM',revocation_epoch:account.revocation_epoch,
        created_at:new Date(now()).toISOString(),retention_expires_at:new Date(r.expires).toISOString()});
      r.lines.push({who,text,message_id,seq});
    }
  }
  function redact(lines){
    for(const l of lines){
      const m=store.companionActivityMessages.get(l.message_id);
      if(m)Object.assign(m,{text:'',state:'DELETED',deleted_at:new Date(now()).toISOString(),version:m.version+1});
    }
  }
  function create({character_id:char,content_id:content,content_version,grant_revision,player_role:identity,play_mode:mode},restart,source){
    permitted();
    const pack=catalog.find(p=>p.content_id===content);
    check(pack&&available(content)&&pack.content_version===content_version,'CONTENT_UNAVAILABLE',409);
    check(pack.player_roles.includes(identity)&&['FREE','GUIDED'].includes(mode));
    check(db.revision===grant_revision,'VERSION_CONFLICT',409);
    const current=actor(char);
    check(![...store.companionActivities.values()].some(a=>a.account_id===accountId&&a.character_id===char&&open(a)&&a.activity_id!==restart?.id),'ACTIVITY_ALREADY_ACTIVE',409);
    const id=uuid(),root=source?get(source.root):null;
    const created=root?.created??now(),expires=root?.expires??created+(account.raw_interaction_retention_days===30?30:90)*day;
    const s=root?structuredClone(root.k1.state):initial(content,current,identity);
    const r={id,char,root:root?.id||id,content,identity,mode,created,expires,version:1,serial:0,s,lines:[],pairs:[],aliasRev:0,workRev:0};
    if(root){
      s.noHumor=!!(s.noHumor||source.s.noHumor);
      s.retired=[...new Set([...(s.retired||[]),...(source.s.retired||[])])];
      if(!root.s.alias||s.alias?.text!==root.s.alias.text||s.retired.includes(s.alias?.text))s.alias=null;
      r.k1={...structuredClone(root.k1),ref:uuid(),state:structuredClone(s)};
    }
    const lines=root?root.lines.slice(0,root.k1.end):view(s).opening;
    if(restart&&open(activity(restart))){restart.proposal=null;touch(restart,'CANCELLED')}
    db.runs[id]=r;
    store.companionActivities.set(id,{activity_id:id,account_id:accountId,character_id:char,type:'STORY',domain:'FICTION',
      story_protocol:'STORY_GRAPH_V2',content_version:1,persona_version:current.personaVersion,state:'ACTIVE',version:1,
      epoch:1,checkpoint_json:{},created_at:new Date(created).toISOString(),retention_expires_at:new Date(expires).toISOString()});
    add(r,lines);
    if(root){
      if(s.alias)r.aliasIndex=root.k1.aliasIndex;
      r.pairs=structuredClone(root.pairs.filter(pair=>pair.end<=root.k1.end));
      r.factSources=root.factSources?.slice(0,s.facts.length).map(id=>r.lines[root.lines.findIndex(l=>l.message_id===id)]?.message_id);
    }
    return r;
  }
  function journals(r){
    return [...store.companionJournalEntries.values()].filter(j=>j.account_id===accountId&&j.story_run===r.id&&j.state!=='DELETED');
  }
  function eraseJournal(j){
    Object.assign(j,{paragraphs:[],sources:[],state:'DELETED',version:j.version+1,updated_at:new Date(now()).toISOString()});
    for(const [k,ref] of store.companionJournalSources)if(ref.entry_id===j.entry_id)store.companionJournalSources.delete(k);
  }
  function journal(r,b,remove){
    expect(b,'expected_version '+(remove?'entry_id revision':'text source_ids'+(b.entry_id?' entry_id revision':'')));
    const old=journals(r).find(j=>j.entry_id===b.entry_id);
    if(remove||b.entry_id)check(old&&old.version===b.revision,'VERSION_CONFLICT',409);
    if(remove){eraseJournal(old);touch(r);return}
    const text=validText(b.text);
    check(Array.isArray(b.source_ids)&&b.source_ids.length>=1&&b.source_ids.length<=10&&new Set(b.source_ids).size===b.source_ids.length);
    const sourceResolver=(type,id)=>store.companionActivityMessages.get(id);
    const sources=b.source_ids.map(id=>{
      const m=sourceResolver(null,id);
      check(m?.activity_id===r.id&&m.account_id===accountId&&m.state==='COMMITTED'&&!m.deleted_at&&r.lines.some(l=>l.message_id===id),'JOURNAL_SOURCE_INVALID');
      return {source_type:'ACTIVITY_MESSAGE',source_id:id,version:m.version,revocation_epoch:m.revocation_epoch};
    });
    const paragraphs=[{kind:'USER_AUTHORED',text,source_keys:sources.map(x=>'ACTIVITY_MESSAGE:'+x.source_id)}];
    const opts={accountId,characterId:r.char,domain:'FICTION',paragraphs,sources,sourceResolver};
    if(old)check(hash(old.sources.map(x=>x.source_id))===hash(b.source_ids),'JOURNAL_SOURCE_CHANGED');
    const draft=old?editJournal(store,{...opts,entryId:old.entry_id,expectedVersion:b.revision}):createJournal(store,opts);
    saveJournal(store,{accountId,entryId:draft.entry_id,expectedVersion:draft.version,sourceResolver});
    store.companionJournalEntries.get(draft.entry_id).story_run=r.id;
    r.edit=null;touch(r);
  }
  function erase(r){
    for(const j of journals(r))eraseJournal(j);
    redact(r.lines);
    touch(r,'INVALIDATED');
    delete db.runs[r.id];
  }
  function summary(r){
    const v=view(r.s),pack=catalog.find(x=>x.content_id===r.content);
    return {run_id:r.id,character_id:r.char,content_id:r.content,title:pack.title,domain:'FICTION',
      player_role:r.identity,play_mode:r.mode,version:r.version,state:activity(r).state,
      created_at:new Date(r.created).toISOString(),completed_at:r.completed||null,
      expires_at:new Date(r.expires).toISOString(),stage:r.s.stage,total:pack.total,scene:v.scene,
      ending:v.ending||null,card:!!r.card,journal_count:journals(r).length,reuse_blocked:!!r.blocked};
  }
  function detail(r){
    const v=view(r.s),sum=summary(r),pending=db.commands[r.pending],p=r.proposal;
    const editable=sum.state==='ACTIVE'&&!pending&&!p&&!r.blocked&&r.edit;
    return {...sum,live,...preview(),usage:currentDailyChatUsage(store,accountId,new Date(now())),goal:v.goal,items:v.items,facts:v.facts,fact_sources:r.factSources||[],lines:r.lines,
      options:v.choices.map(({id,label})=>({option_ref:id,label,generation_ceiling:id==='youLive'?1:0})),
      blocked_source_id:r.id!==r.root&&db.runs[r.root]?.blocked?r.root:null,
      proposal:p?{proposal_id:p.ref,label:p.label,effect:p.text}:null,
      pending:pending?{command_id:pending.command_id,command_version:pending.command_version}:null,
      editable_turn:editable?{turn_ref:r.edit.ref,revision:r.edit.revision,text:r.edit.text}:null,
      alias_target:v.aliasTarget||null,alias:r.s.alias?.text||'',alias_revision:r.aliasRev,
      alias_source_id:r.s.alias&&Number.isInteger(r.aliasIndex)?r.lines[r.aliasIndex]?.message_id||null:null,
      alias_suggestion:sum.state==='ACTIVE'&&!p&&!pending&&!r.blocked?r.aliasDraft||null:null,
      checkpoint_ref:sum.state==='COMPLETED'&&r.k1&&!r.blocked?r.k1.ref:null,
      work:v.work?{text:'',...v.work,revision:r.workRev}:null,
      journals:journals(r).map(j=>({entry_id:j.entry_id,revision:j.version,text:j.paragraphs[0].text,source_ids:j.sources.map(s=>s.source_id)}))};
  }
  return {store,account,accountId,db,now,live,notice_version,info,activity,actor,eligibleForGrant,eligible,permitted,available,all,get,touch,add,redact,create,journal,erase,detail,summary};
}
module.exports={records,expect,check,result,hash,open,day};
