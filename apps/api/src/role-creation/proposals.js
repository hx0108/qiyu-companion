'use strict';
const {DAY,MIN,iso,id,same,keys,exact,missing,valid,own,live,put,output,flag,consent,template,remaining,noPending,cleanText,requireThat,content} = require('./core');
const drafts=require('./drafts');
const formal=require('./formal');
const ops=require('./operations');

function targetFor(x,target,kind) {
  keys(target,['draft_id','character_id']);
  requireThat(Object.keys(target).length===1);
  if(kind==='tune') flag(x,'adjustment');
  if(target.draft_id) {
    if(kind!=='undo') flag(x,'enabled');
    const d=drafts.getDraft(x,target.draft_id);
    return {d,key:d.id,fields:d.fields,base_versions:drafts.version(x,d)};
  }
  requireThat(kind==='tune'||kind==='undo');
  const c=formal.character(x,target.character_id);
  return {c,key:c.character_id,...formal.state(x,c)};
}
function lastSample(x,{d,c},ref) {
  if(!ref) return;
  consent(x,'text');
  let sample;
  if(d) {
    const r=drafts.openTrial(x,d);
    if(r) {
      const t=drafts.completeTurns(x,r).at(-1);
      if(t && t.id===ref) sample=t.user_text;
    }
  } else {
    const conversation=[...x.store.conversations.values()].filter(v=>v.account_id===x.aid && v.character_id===c.character_id &&
      v.status==='OPEN' && !v.deleted_at && Date.parse(v.retention_expires_at)>x.now).at(-1);
    if(conversation) {
      const latest=[...x.store.messages.values()].filter(m=>m.conversation_id===conversation.conversation_id && m.actor==='USER' &&
        !m.deleted_at && !m.revoked_at && (!m.memory_turn||m.memory_turn.completed) &&
        (!m.retention_expires_at||Date.parse(m.retention_expires_at)>x.now)).at(-1);
      if(latest?.message_id===ref) sample=latest.text;
    }
  }
  missing(sample);
  return sample;
}
function previewRoute(x,target) {
  const enabled=x.flags.dialogue_model==='kimi-k3';
  const kimi=target.c?x.state.presentations.get(target.key)?.dialogue_model==='kimi-k3':enabled;
  requireThat(!kimi||enabled,503,'DEPENDENCY_UNAVAILABLE','预览模型暂不可用，请保留已有设置。');
  if(enabled) consent(x,'text');
  return kimi?'kimi-k3':'qwen';
}
function storeProposal(x,b,result,local) {
  const t=targetFor(x,b.target,b.kind);
  exact(t.base_versions,b.base_versions);
  if(b.sample_ref) lastSample(x,t,b.sample_ref);
  const row=put(x,'proposals',id(),{...b.target,target_ref:t.key,kind:b.kind,base_versions:t.base_versions,local,
    sample_ref:b.sample_ref,changes:result.changes,preview:result.preview,preview_source:result.preview_source,
    unresolved:result.unresolved||[],epoch:x.epoch,status:'AVAILABLE',
    expires_at:iso(Math.min(x.now+10*MIN,t.d?Date.parse(t.d.expires_at):Infinity))});
  return '/role-proposals/'+row.id;
}
function checked(x,key) {
  const p=own(x,'proposals',key);
  requireThat(p.status==='AVAILABLE',409,'VERSION_CONFLICT','候选已被使用。');
  const t=targetFor(x,p.draft_id?{draft_id:p.draft_id}:{character_id:p.character_id},p.kind);
  if(!p.local) consent(x,'creation');
  exact(x.epoch,p.epoch);
  exact(t.base_versions,p.base_versions);
  if(p.sample_ref) lastSample(x,t,p.sample_ref);
  return {p,t};
}
function merged(fields,changes) {
  const next={...fields};
  for(const {field,op,value} of changes) {
    if(field==='description') continue;
    requireThat(content.FIELD_NAMES.includes(field));
    if(op==='clear') delete next[field]; else next[field]=value;
  }
  return next;
}
function view(x,key,status=200) {
  const {p,t}=checked(x,key);
  const fields=merged(t.fields,p.changes);
  return output({proposal_id:key,base_versions:p.base_versions,changes:p.changes,fields,preview:p.preview,
    preview_source:p.preview_source,unresolved:p.unresolved,expires_at:p.expires_at},status,'/role-proposals/'+key);
}
async function request(x,b,op) {
  keys(b,['target','base_versions','kind','instruction','selected_fields','sample_ref']);
  requireThat(['polish','generate','reroll','adapt','tune','complete'].includes(b.kind));
  const t=targetFor(x,b.target,b.kind);
  exact(t.base_versions,b.base_versions);
  const {d,c}=t;
  noPending(x,t.key);
  if(b.kind==='adapt') requireThat(d?.origin==='adapted' && d.template_ref);
  if(['generate','reroll'].includes(b.kind)) requireThat(d?.origin==='generated');
  if(d?.import_ref) requireThat(b.kind==='tune' && !d.needs_review,422,'OC_RIGHTS_REVIEW_REQUIRED','请核对已审资料。');
  if(b.selected_fields) requireThat(Array.isArray(b.selected_fields) && b.selected_fields.every(k=>content.FIELD_NAMES.includes(k)));
  if(b.instruction!==undefined) cleanText(b.instruction,1300,'instruction',true);
  if(!x.text && b.sample_ref) b={...b,sample_ref:undefined};
  const sample=lastSample(x,t,b.sample_ref);
  const local=b.kind==='tune' && content.quickTune(b.instruction) &&
    (!sample || !x.creation || !x.flags.generation || remaining(x).creative===0);
  const args={kind:b.kind,fields:t.fields,provenance:d?.provenance||{},instruction:b.instruction,selected_fields:b.selected_fields,
    sample,description:d?.description,tags:d?.tags,formal:Boolean(c),template:d?.template_ref?template(x,d.template_ref):null,
    description_limit:d?.origin==='custom'?1300:450,catalog:x.catalog,avoid_art_ids:live(x,'matches').flatMap(m=>m.result.matches.map(v=>v.fields.art_id))};
  if(local) {
    const result=await content.propose({...args,local:true});
    const path=storeProposal(x,b,result,true);
    return view(x,path.split('/').at(-1),201);
  }
  const route=b.kind==='tune'?previewRoute(x,t):null;
  const legacyDialogue=route==='qwen' && x.flags.dialogue_model==='kimi-k3';
  return ops.queue(x,op,{kind:b.kind,target:t.key,baseline:t.base_versions,
    verify:next=>{
      const current=targetFor(next,b.target,b.kind);
      if(route) exact(previewRoute(next,current),route);
      if(b.sample_ref) missing(lastSample(next,current,b.sample_ref)===sample);
      drafts.guardImport(next,[b.instruction,sample,current.d?.description,current.fields]);
    },
    run:deps=>content.propose({...args,...deps,
      ...(legacyDialogue?{generate:input=>deps.generate({...input,legacyDialogue:true})}:{})}),
    finish:(next,res)=>storeProposal(next,b,res,false)});
}
function apply(x,key,b) {
  keys(b,['base_versions','accepted_paths']);
  const {p,t}=checked(x,key);
  noPending(x,t.key);
  exact(t.base_versions,b.base_versions);
  const paths=b.accepted_paths;
  requireThat(Array.isArray(paths) && paths.length && new Set(paths).size===paths.length &&
    paths.every(k=>p.changes.some(c=>c.field===k)));
  const changes=p.changes.filter(c=>paths.includes(c.field));
  const {d,c}=t;
  const inverse=changes.map(({field})=>({field,op:t.fields[field]===undefined?'clear':'set',value:t.fields[field]}));
  let after;
  if(d) {
    const r=drafts.openTrial(x,d);
    if(r && p.kind==='reroll') drafts.endTrial(x,r,false);
    drafts.change(x,d,changes,p.kind==='complete'?'suggested':'confirmed',{reviewed:!p.local});
    if(['adapt','generate','reroll'].includes(p.kind) && d.status==='READY') drafts.savePreview(d);
    after=drafts.version(x,d);
  } else {
    formal.setStyle(x,c,merged(t.fields,changes),paths);
    after=formal.state(x,c).base_versions;
  }
  if(p.kind==='tune') {
    put(x,'adjustments',id(),{target_ref:t.key,character_id:c?.character_id,draft_id:d?.id,
      rehearsal_id:d?drafts.openTrial(x,d)?.id:undefined,applied_versions:after,inverse_patch:inverse,seq:d?d.rev:after.ext_rev,
      expires_at:d?d.expires_at:iso(x.now+30*DAY)});
  }
  x.state.proposals.delete(key);
  return d?drafts.result(x,d):formal.view(x,c);
}
function undo(x,key,b) {
  keys(b,['expected_versions','confirm','reason']);
  requireThat(b.confirm===true);
  const a=own(x,'adjustments',key);
  const t=targetFor(x,a.draft_id?{draft_id:a.draft_id}:{character_id:a.character_id},'undo');
  noPending(x,t.key);
  exact(t.base_versions,b.expected_versions);
  // Subsequent turns increment the rehearsal counter but do not change the draft.
  if(t.d) exact(t.d.rev,a.applied_versions.draft_rev);
  else exact(t.base_versions,a.applied_versions);
  requireThat(!a.undone_by && drafts.lastAdjustment(x,t.key)?.change_id===key,409,'VERSION_CONFLICT','请核对最新调整。');
  if(t.d) drafts.change(x,t.d,a.inverse_patch,'confirmed',{reviewed:true});
  else formal.setStyle(x,t.c,merged(t.fields,a.inverse_patch),a.inverse_patch.map(c=>c.field));
  a.undone_by=id();
  return t.d?drafts.result(x,t.d):formal.view(x,t.c);
}
module.exports={request,view,apply,undo};
