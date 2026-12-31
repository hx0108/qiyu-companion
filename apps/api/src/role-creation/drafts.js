'use strict';
const {DAY,MIN,iso,id,same,keys,exact,missing,valid,own,live,put,output,capacity,consent,template,remaining,noPending,textList,cleanText,requireThat,stableHash,content,flag} = require('./core');
const {assessSafety} = require('../domain/safety-policy');

const ref=d=>'/role-drafts/'+d.id;
const trialRef=r=>'/role-rehearsals/'+r.id;
const openTrial=(x,d)=>live(x,'rehearsals').find(r=>r.draft_id===d.id && r.state==='OPEN');
const completeTurns=(x,r)=>live(x,'turns').filter(t=>t.rehearsal_id===r.id).sort((a,b)=>a.seq-b.seq);
const styleNames=new Set(content.STYLE_FIELDS);
const acceptedOrigins=['official','adapted','generated','custom','oc'];
const staticFields=new Set([...styleNames,'art_id','voice_id','gender','age_years']);
const approvedPaths=d=>Object.keys(d.provenance).filter(k=>d.provenance[k]==='approved_oc');
const version=(x,d)=>({draft_rev:d.rev,rehearsal_version:openTrial(x,d)?.version??null});
const binding=d=>stableHash([d.id,d.rev,d.fields.opening]);
const changesNeedReview=d=>Object.keys(d.provenance).some(k=>!staticFields.has(k) && ['manual','confirmed','suggested'].includes(d.provenance[k]));
const needsRights=d=>!['official','oc'].includes(d.origin) && d.declared_rev!==d.rev;
// A pending document cannot be re-submitted verbatim as a new brief. Compare
// only within the owner scope. Never emit the raw document in an error or job.
function guardImport(x,values) {
  if(!x.store.ocImports.size) return;
  const normalize=s=>s.normalize('NFKC').replace(/[\s\u200B-\u200D\uFEFF]+/gu,'').toLowerCase();
  const strings=[];
  function collect(v) {
    if(typeof v==='string') strings.push(normalize(v));
    else if(v && typeof v==='object') Object.values(v).forEach(collect);
  }
  collect(values);
  for(const item of x.store.ocImports.values()) {
    if(item.account_id!==x.aid || !item.source_text || Date.parse(item.retention_expires_at)<=x.now) continue;
    const source=normalize(item.source_text);
    if(source && strings.some(s=>s===source || (source.length>=12 && s.includes(source)))) {
      requireThat(false,422,'OC_RIGHTS_REVIEW_REQUIRED','此资料已导入，请从审核进度中查看。');
    }
  }
}
function ocInfo(x,key) {
  const item=x.store.ocImports.get(key);
  missing(item?.account_id===x.aid);
  const review=[...x.store.contentRightsReviews.values()].find(r=>r.subject_ref===key && r.account_id===x.aid);
  requireThat(Date.parse(item.retention_expires_at)>x.now && review?.state==='APPROVED',422,'OC_RIGHTS_REVIEW_REQUIRED','该份资料需先通过审核。');
  return item;
}
function ocFields(x,key) {
  const {proposed_persona:{age_setting,...p}}=ocInfo(x,key);
  const fields=Object.fromEntries(Object.entries(p).filter(([,v])=>Array.isArray(v)?v.length:v && v!=='unspecified'));
  if(age_setting) {
    const n=/^(\d{2,3})\s*岁?$/.exec(age_setting);
    requireThat(n && +n[1]>=18 && +n[1]<=120,422,'OC_RIGHTS_REVIEW_REQUIRED','请核对角色的成年年龄后重新提交。');
    fields.age_years=+n[1];
  }
  return fields;
}
function getDraft(x,key,{readOnly=false}={}) {
  const d=own(x,'drafts',key);
  requireThat(['EDITING','READY'].includes(d.status),410,'DRAFT_EXPIRED','该设定已结束。');
  if(d.import_ref){
    if(!readOnly) flag(x,'oc_import');
    exact(ocFields(x,d.import_ref),d.approved_snapshot);
  }
  if(readOnly && !x.flags.enabled) {
    // Project an owner's own saved text without mutating the stored draft or
    // treating a previous template approval as a current asset entitlement.
    const fields={...d.fields};
    const missingTemplate=d.template_ref && !x.catalog.some(card=>card.template_id===d.template_ref.template_id &&
      card.revision===d.template_ref.revision);
    if(missingTemplate || !x.assets.art_ids.includes(fields.art_id)) delete fields.art_id;
    if(missingTemplate || !x.assets.voices.some(v=>v.voice_id===fields.voice_id)) delete fields.voice_id;
    if(missingTemplate) delete fields.scenes;
    return {...d,fields};
  }
  if(d.template_ref) template(x,d.template_ref);
  return d;
}
function assertComplete(x,d) {
  if(!d.import_ref) guardImport(x,[d.fields,d.description,d.tags]);
  content.validateFields(d.fields,x.assets);
  if(d.import_ref) {
    const source=ocFields(x,d.import_ref);
    requireThat(Object.keys(source).every(k=>same(d.fields[k],source[k]) && d.confirmations.includes(k)),
      422,'OC_RIGHTS_REVIEW_REQUIRED','请逐项核实已审内容。需要修改原文时请重新导入。');
  }
}
function updateStatus(x,d) {
  const f=d.fields;
  const incomplete=!f.name || !f.age_years || !f.relationship_to_user || !f.opening || !(f.occupation||f.personality||f.worldview);
  const unconfirmed=d.import_ref && approvedPaths(d).some(k=>!d.confirmations.includes(k));
  d.status=incomplete || unconfirmed || d.needs_review?'EDITING':'READY';
  if(d.status==='READY') {
    assertComplete(x,d);
    if(!d.preview_base) savePreview(d);
  }
}
function savePreview(d) {
  d.preview_base=snapshot(d);d.preview_rev=d.rev;
}
function discardPreview(x,d) {
  requireThat(d.preview_base,409,'VERSION_CONFLICT','没有可恢复的预览版本。');
  Object.assign(d,structuredClone(d.preview_base));d.rev++;d.declared_rev=null;
  for(const a of live(x,'adjustments')) if(a.target_ref===d.id && a.seq>d.preview_rev) x.state.adjustments.delete(a.id);
  for(const p of live(x,'proposals')) if(p.target_ref===d.id) x.state.proposals.delete(p.id);
  updateStatus(x,d);savePreview(d);
}
function lastAdjustment(x,target,versions) {
  const a=live(x,'adjustments').filter(v=>v.target_ref===target).sort((a,b)=>b.seq-a.seq)[0];
  if(!a || a.undone_by || (a.draft_id && x.state.drafts.get(target)?.rev!==a.applied_versions.draft_rev) ||
     (versions && !same(versions,a.applied_versions))) return null;
  return a?{change_id:a.id,expires_at:a.expires_at}:null;
}
function viewDraft(x,d) {
  const r=openTrial(x,d);
  return {draft_id:d.id,rev:d.rev,origin:d.origin,status:d.status,fields:d.fields,description:d.description,tags:d.tags,
    template_ref:d.template_ref,import_ref:d.import_ref,provenance:d.provenance,expires_at:d.expires_at,opening_ref:binding(d),
    base_versions:version(x,d),last_adjustment:lastAdjustment(x,d.id),needs_rights:needsRights(d),
    needs_review:d.needs_review,confirmations:d.confirmations,
    has_preview_changes:Boolean(d.preview_base && (!same(d.fields,d.preview_base.fields) ||
      d.description!==d.preview_base.description || !same(d.tags,d.preview_base.tags))),
    rehearsal:r?{rehearsal_id:r.id,version:r.version,expires_at:r.expires_at,turn_count:r.turn_count}:null};
}
function result(x,d,status=200) { return output(viewDraft(x,d),status,ref(d)); }
function create(x,b) {
  keys(b,['origin','template_ref','import_ref','description','fields','tags']);
  capacity(x);
  requireThat(acceptedOrigins.includes(b.origin));
  if(b.origin==='oc') flag(x,'oc_import');
  const fromTemplate=['official','adapted'].includes(b.origin);
  requireThat((b.template_ref!=null)===fromTemplate && (b.import_ref!=null)===(b.origin==='oc'));
  const card=fromTemplate?template(x,b.template_ref):null;
  const source=card?.fields || (b.import_ref ? ocFields(x,b.import_ref) : b.fields??{});
  if(card || b.import_ref) requireThat(!b.fields || !Object.keys(b.fields).length);
  requireThat(!b.fields || !Object.hasOwn(b.fields,'scenes'));
  const fields=content.validateFields(source,{partial:true,...x.assets});
  const origin=card?'template':b.import_ref?'approved_oc':'manual';
  const tags=textList(b.tags??[]);
  const description=cleanText(b.description??'',1300,'description',true);
  guardImport(x,[description,tags,b.fields]);
  const d=put(x,'drafts',id(),{rev:1,status:'EDITING',origin:b.origin,fields,tags,description,
    provenance:Object.fromEntries(Object.keys(fields).map(k=>[k,origin])),confirmations:[],
    template_ref:b.template_ref,import_ref:b.import_ref,approved_snapshot:b.import_ref?fields:undefined,
    updated_at:iso(x.now),expires_at:iso(x.now+DAY)});
  d.needs_review=changesNeedReview(d);
  updateStatus(x,d);
  return result(x,d,201);
}
function snapshot(d) {
  return structuredClone({fields:d.fields,provenance:d.provenance,needs_review:d.needs_review,
    confirmations:d.confirmations,declared_rev:d.declared_rev,description:d.description,origin:d.origin,tags:d.tags});
}
function change(x,d,changes,source,options={}) {
  const fields={...d.fields},provenance={...d.provenance};
  const r=openTrial(x,d);
  let edited=false,rights=false;
  const unique=new Set();
  for(const item of changes) {
    const k=item.field;
    requireThat(!unique.has(k));unique.add(k);
    if(k==='description' && source!=='manual') {
      d.description=cleanText(item.value,1300,k,true); continue;
    }
    requireThat((source==='manual'?content.CUSTOM_FIELDS:content.FIELD_NAMES).includes(k));
    const v=item.op==='clear'?undefined:item.value;
    if(same(fields[k],v) && !(v===undefined && source==='manual')) continue;
    if(d.import_ref && Object.hasOwn(d.approved_snapshot,k)) {
      requireThat(false,422,'OC_RIGHTS_REVIEW_REQUIRED','原资料已变更，请重新导入并审核。');
    }
    if(d.template_ref && ['name','age_years','gender','occupation'].includes(k))
      requireThat(false,422,'IDENTITY_LOCKED','修改身份请生成新角色。');
    if(r && ['name','age_years','gender','occupation'].includes(k))
      requireThat(false,409,'REHEARSAL_ACTIVE','请先结束当前试聊。');
    if(v===undefined) delete fields[k]; else fields[k]=v;
    provenance[k]=v===undefined?'user_clear':source;
    if(!staticFields.has(k)) edited=true;
    if(!staticFields.has(k) && !['nickname','relationship_to_user','opening'].includes(k)) rights=true;
  }
  d.fields=content.validateFields(fields,{partial:true,...x.assets});
  d.provenance=provenance;
  if(edited) {
    d.needs_review=!options.reviewed || d.needs_review;
    if(rights && d.origin==='official') d.origin='adapted';
    d.declared_rev=null;
  } else if(d.declared_rev===d.rev) d.declared_rev=d.rev+1;
  d.rev++;d.updated_at=iso(x.now);
  updateStatus(x,d);
}
function edit(x,d,b) {
  keys(b,['expected_rev','changes','clear_paths','tags','description','confirmations','discard_preview','save_preview']);
  exact(d.rev,b.expected_rev);
  noPending(x,d.id);
  if(b.discard_preview!==undefined) {
    requireThat(b.discard_preview===true && Object.keys(b).length===2 && !openTrial(x,d));
    discardPreview(x,d);
    return result(x,d);
  }
  if(b.save_preview!==undefined) requireThat(b.save_preview===true);
  const changes=b.changes??[],clear=b.clear_paths??[];
  requireThat(Array.isArray(changes) && Array.isArray(clear) && changes.length+clear.length<=content.FIELD_NAMES.length);
  for(const item of changes) {
    keys(item,['field','value']);requireThat(Object.hasOwn(item,'value'));
  }
  if(b.tags!==undefined) d.tags=textList(b.tags);
  if(b.description!==undefined) d.description=cleanText(b.description,1300,'description',true);
  if(b.confirmations!==undefined) {
    requireThat(d.origin==='oc' && Array.isArray(b.confirmations) && b.confirmations.every(k=>approvedPaths(d).includes(k)));
    d.confirmations=[...new Set(b.confirmations)];
  }
  change(x,d,[...changes,...clear.map(field=>({field,op:'clear'}))],'manual');
  guardImport(x,[d.description,d.tags,changes.map(v=>v.value)]);
  if(b.save_preview) savePreview(d);
  d.expires_at=iso(x.now+DAY);
  return result(x,d);
}
function ready(x,d,b) {
  exact(d.rev,b.expected_rev);
  exact(binding(d),b.opening_ref);
  assertComplete(x,d);
  requireThat(!d.needs_review && d.status==='READY',422,'REVIEW_REQUIRED','请先确认并审核当前角色。');
  consent(x,'text');capacity(x);noPending(x,d.id);
  if(changesNeedReview(d)) consent(x,'creation');
  if(needsRights(d)) {
    const dec=b.declarations;
    requireThat(Array.isArray(dec) && dec.length===1 && same(dec[0],{kind:'creative_rights',version:'v1',accepted:true}),
      422,'DECLARATION_REQUIRED','请确认本人创作或已获授权。');
    d.declared_rev=d.rev;
  }
}
function start(x,d,b) {
  keys(b,['expected_rev','opening_ref','declarations']);ready(x,d,b);
  let r=openTrial(x,d);
  if(!r) {
    r=put(x,'rehearsals',id(),{draft_id:d.id,state:'OPEN',version:1,opening:d.fields.opening,
      turn_count:0,started_at:iso(x.now),expires_at:iso(Math.min(x.now+30*MIN,Date.parse(d.expires_at))),base:snapshot(d)});
    return trialResult(x,r,201);
  }
  return trialResult(x,r);
}
function trial(x,key) {
  const r=own(x,'rehearsals',key);
  requireThat(r.state==='OPEN',410,'CONTENT_REVOKED','试聊已结束。');
  return r;
}
function trialResult(x,r,status=200) {
  consent(x,'text');
  const d=getDraft(x,r.draft_id,{readOnly:true});
  if(changesNeedReview(d)) consent(x,'creation');
  const turns=completeTurns(x,r).map(t=>({turn_id:t.id,seq:t.seq,user_text:t.user_text,assistant_text:t.assistant_text}));
  return output({rehearsal_id:r.id,version:r.version,opening:r.opening,draft_rev:d.rev,turns,expires_at:r.expires_at,
    remaining:Math.min(6-r.turn_count,remaining(x).rehearsal),base_versions:version(x,d)},status,trialRef(r));
}
function endTrial(x,r,discard) {
  if(discard) {
    const d=own(x,'drafts',r.draft_id);
    if(!d.preview_base) d.preview_base=r.base;
    discardPreview(x,d);
  }
  for(const t of completeTurns(x,r)) x.state.turns.delete(t.id);
  x.state.rehearsals.delete(r.id);
}
function clearDraft(x,d) {
  for(const r of x.state.rehearsals.values()) if(r.draft_id===d.id) endTrial(x,r,false);
  for(const name of ['proposals','adjustments']) for(const a of x.state[name].values()) {
    if(a.target_ref===d.id) x.state[name].delete(a.id);
  }
  x.state.drafts.delete(d.id);
}
function safetyStop(x,text) {
  const s=assessSafety(text);
  if(!s) return null;
  if(s.pause) x.account.user_pause_state='USER_PAUSED';
  if(s.safetyMode) x.account.safety_mode=s.safetyMode;
  if(s.ageReview) { x.account.age_status='AGE_REVIEW';x.account.age_reason_codes=['SELF_REPORTED_MINOR']; }
  return output({error:{code:s.code,message:s.text,retryable:false,details:{safety:true}}},422);
}
module.exports={ref,trialRef,openTrial,completeTurns,version,binding,lastAdjustment,getDraft,viewDraft,create,change,edit,assertComplete,savePreview,
  ready,start,trial,trialResult,endTrial,clearDraft,changesNeedReview,snapshot,safetyStop,result,guardImport,needsRights};
