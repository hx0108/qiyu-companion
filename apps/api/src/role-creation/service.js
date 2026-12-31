'use strict';
const {DAY,MIN,VERSION,iso,id,keys,exact,missing,valid,own,live,put,output,flag,access,consent,capacity,template,remaining,cleanText,textList,requireThat,stableHash,content} = require('./core');
const drafts=require('./drafts');
const formal=require('./formal');
const proposals=require('./proposals');
const ops=require('./operations');
const {record,clientEvent}=require('./events');

function catalog(x,query) {
  flag(x,'catalog');
  if(query.get('catalog_version')) exact(x.catalogVersion,query.get('catalog_version'));
  const index=Number(query.get('cursor')||0),limit=Number(query.get('limit')||4);
  requireThat(Number.isInteger(index) && index>=0 && Number.isInteger(limit) && limit>0 && limit<=12);
  const items=x.catalog.slice(index,index+limit);
  return output({items,catalog_version:x.catalogVersion,assets:x.assets,
    next_cursor:index+limit<x.catalog.length?String(index+limit):null,remaining:remaining(x),consent:{creation:x.creation,text:x.text}});
}
function matchResult(x,res) {
  const matches=res.matches.map(match=>({...template(x,match.template_ref),...match}));
  const record=put(x,'matches',id(),{result:{...res,matches},catalog_version:x.catalogVersion,expires_at:iso(x.now+10*MIN)});
  return '/role-matches/'+record.id;
}
function matches(x,b,op) {
  keys(b,['text','tags','catalog_version']);
  exact(x.catalogVersion,b.catalog_version);
  const text=cleanText(b.text??'',450,'text',true),tags=textList(b.tags??[]);
  requireThat(text||tags.length);
  drafts.guardImport(x,[text,tags]);
  const args={text,tags,catalog:x.catalog};
  const result=content.match(args);
  if(text && !result.clarify.length && result.needs_model && x.creation && x.flags.generation &&
    x.config.generate && remaining(x).creative>0) {
    return ops.queue(x,op,{kind:'match',verify:next=>drafts.guardImport(next,[text,tags]),
      run:deps=>content.parseIntent({...args,...deps}),finish:matchResult});
  }
  const path=matchResult(x,result);
  return output(x.state.matches.get(path.split('/').at(-1)).result,200,path);
}
function review(x,d,b,op) {
  keys(b,['expected_rev']);exact(d.rev,b.expected_rev);drafts.assertComplete(x,d);
  if(!d.needs_review) return drafts.result(x,d);
  return ops.queue(x,op,{kind:'review',quota:null,baseline:drafts.version(x,d),target:d.id,
    run:deps=>content.review({...deps,fields:d.fields}),
    finish:(next,res)=>{
      requireThat(res?.decision==='PASS',422,'POLICY_BLOCKED','需要审核后再试。');
      const draft=drafts.getDraft(next,d.id);
      draft.needs_review=false;draft.status='READY';draft.rev++;
      if(!draft.preview_base) drafts.savePreview(draft);
      return drafts.ref(draft);
    }});
}
function sendTurn(x,r,b,op) {
  keys(b,['expected_version','draft_rev','text']);
  const d=drafts.getDraft(x,r.draft_id);
  const text=cleanText(b.text,2000,'text');
  const stop=drafts.safetyStop(x,text);
  if(stop) return stop;
  access(x,'SEND_MESSAGE');capacity(x);
  exact(d.rev,b.draft_rev);exact(r.version,b.expected_version);
  requireThat(!drafts.needsRights(d),422,'DECLARATION_REQUIRED','请先确认已更新的角色资料。');
  drafts.assertComplete(x,d);
  if(drafts.changesNeedReview(d)) consent(x,'creation');
  requireThat(d.status==='READY' && !d.needs_review,422,'REVIEW_REQUIRED','请先核对角色资料。');
  requireThat(r.turn_count<6,429,'CREATION_BUDGET_REACHED','本次试聊已达上限，仍可正式聊天。');
  const history=[{role:'assistant',content:r.opening}];
  const turns=drafts.completeTurns(x,r);
  for(const t of turns) history.push({role:'user',content:t.user_text},{role:'assistant',content:t.assistant_text});
  const last=turns.at(-1);
  const replayAfterTune=last?.user_text===text && last.draft_rev<d.rev &&
    live(x,'adjustments').some(a=>a.draft_id===d.id && a.rehearsal_id===r.id &&
      a.inverse_patch.some(change=>content.STYLE_FIELDS.includes(change.field)) &&
      (a.applied_versions.draft_rev>last.draft_rev ||
        (a.undone_by && a.applied_versions.draft_rev===last.draft_rev)));
  return ops.queue(x,op,{kind:'turn',quota:'rehearsal',purpose:'text',target:d.id,baseline:drafts.version(x,d),rehearsalId:r.id,
    verify:next=>drafts.guardImport(next,[text,history]),
    run:deps=>content.rehearse({...deps,fields:d.fields,history,text,replayAfterTune}),
    finish:(next,res,receipt)=>{
      const room=drafts.trial(next,r.id);
      const turnId=id();
      put(next,'turns',turnId,{rehearsal_id:room.id,seq:room.turn_count+1,user_text:text,assistant_text:res.reply,
        operation_id:receipt.op_id,draft_rev:d.rev,created_at:iso(next.now),expires_at:room.expires_at});
      room.turn_count++;room.version++;
      return drafts.trialRef(room);
    }});
}
function imports(x) {
  const items=[...x.store.contentRightsReviews.values()].filter(r=>r.account_id===x.aid&&r.subject_type==='OC_TEXT')
    .flatMap(r=>{
      const item=x.store.ocImports.get(r.subject_ref);
      return item?.account_id===x.aid && Date.parse(item.retention_expires_at)>x.now?
        [{import_id:item.import_id,review_id:r.review_id,state:r.state,expires_at:item.retention_expires_at}]:[];
    });
  return output({items});
}
function read(x,path,query,key) {
  const [,type,resource,action]=path.split('/');
  if(path==='/privacy/role-creation') return output({enabled:x.creation,version:VERSION});
  if(type==='conversations') return formal.intro(x,resource);
  if(type==='role-drafts' && action==='commit') return output(formal.commitReceipt(x,resource));
  if(type==='role-operations') {
    const op=resource==='lookup'?own(x,'operations',ops.keyFor(x,query.get('method'),query.get('path'),key)):
      live(x,'operations').find(v=>v.op_id===resource);
    missing(op);
    return output(ops.present(x,op));
  }
  access(x);
  if(type==='role-catalog') return catalog(x,query);
  if(type==='role-imports') return imports(x);
  if(type==='role-drafts') {
    if(resource) return drafts.result(x,drafts.getDraft(x,resource,{readOnly:true}));
    const items=live(x,'drafts').sort((a,b)=>b.updated_at.localeCompare(a.updated_at)).map(d=>({
      draft_id:d.id,name:d.fields.name??'',origin:d.origin,rev:d.rev,expires_at:d.expires_at,updated_at:d.updated_at}));
    return output({items});
  }
  if(type==='role-proposals') return proposals.view(x,resource);
  if(type==='role-matches') {
    const r=own(x,'matches',resource);exact(x.catalogVersion,r.catalog_version);return output(r.result);
  }
  if(type==='role-rehearsals') return drafts.trialResult(x,drafts.trial(x,resource));
  if(type==='characters') return formal.view(x,formal.character(x,resource));
  missing(false);
}
function remove(x,path,b) {
  const [,type,key,,item]=path.split('/');
  if(type==='conversations') return formal.forgetIntro(x,key,item);
  if(type==='role-drafts') {
    keys(b,['expected_rev']);const d=own(x,'drafts',key);
    exact(d.rev,b.expected_rev);drafts.clearDraft(x,d);
  } else if(type==='role-rehearsals') {
    keys(b,['expected_version','draft_rev','discard_adjustments']);
    requireThat(b.discard_adjustments===undefined || typeof b.discard_adjustments==='boolean');
    const r=drafts.trial(x,key);
    exact(r.version,b.expected_version);
    if(b.discard_adjustments || b.draft_rev!==undefined){
      const d=own(x,'drafts',r.draft_id);
      exact(d.rev,b.draft_rev);
      if(b.discard_adjustments && d.import_ref) flag(x,'oc_import');
    }
    drafts.endTrial(x,r,b.discard_adjustments===true);
  } else {
    own(x,'proposals',key);x.state.proposals.delete(key);
  }
  return output({discarded:true},202);
}
function privacy(x,b) {
  keys(b,['version','enabled']);requireThat(b.version===VERSION && typeof b.enabled==='boolean');
  if(b.enabled) { flag(x,'enabled');access(x); }
  if(b.enabled!==x.creation) {
    put(x,'consent','creation',{enabled:b.enabled,version:VERSION,epoch:id(),updated_at:iso(x.now)});
    if(!b.enabled) {
      x.state.proposals.clear();x.state.matches.clear();
      for(const d of live(x,'drafts')) if(drafts.changesNeedReview(d)) {
        const r=drafts.openTrial(x,d);if(r) drafts.endTrial(x,r,false);
        d.needs_review=true;d.status='EDITING';d.rev++;
      }
    }
  }
  return output({version:VERSION,enabled:b.enabled});
}
async function write(x,method,path,b,op) {
  const [,type,key,action]=path.split('/');
  if(method==='DELETE') return remove(x,path,b);
  if(path==='/privacy/role-creation') return privacy(x,b);
  // A closed rollout must not strand a previously confirmed preference.
  if(type==='role-adjustments') { access(x);return proposals.undo(x,key,b); }
  if(!x.flags.enabled && !x.flags.adjustment) flag(x,'enabled');
  access(x);
  if(type==='role-proposals') {
    if(!x.flags.enabled && (!x.flags.adjustment || !(b.target?.character_id || (key && x.state.proposals.get(key)?.character_id)))) flag(x,'enabled');
    return action?proposals.apply(x,key,b):proposals.request(x,b,op);
  }
  flag(x,'enabled');
  if(type==='role-creation-events') return clientEvent(x,b);
  if(type==='role-rehearsals') return sendTurn(x,drafts.trial(x,key),b,op);
  if(type==='role-drafts' && action==='commit') { flag(x,'commit');return formal.commit(x,key,b); }
  if(type==='role-matches') return matches(x,b,op);
  if(type==='role-drafts') {
    if(!key) return drafts.create(x,b);
    const d=drafts.getDraft(x,key);
    if(action==='review') return review(x,d,b,op);
    if(action==='rehearsals') { flag(x,'rehearsal');return drafts.start(x,d,b); }
    if(method==='PATCH') return drafts.edit(x,d,b);
  }
  missing(false);
}
async function handle(x,{method,path,query,key,body}) {
  if(method==='GET') return read(x,path,query,key);
  const {existing,op}=ops.entry(x,method,path,key,body);
  if(existing) {
    const meta=ops.present(x,existing);
    if(existing.purpose) return output(meta,202);
    if(existing.receipt) return output(existing.receipt);
    if(existing.result_ref) return read(x,existing.result_ref,query,key);
    missing(false);
  }
  const response=await write(x,method,path,body,op);
  if(!response.job && response.status<300 && method==='POST') {
    const log=(name,token,meta)=>record(x.store,x.aid,name,token,meta,x.now);
    if(path==='/role-matches') await log('match_completed',op.op_id,{count:response.body.matches.length});
    if(path==='/role-proposals') await log('candidate_ready',op.op_id);
    if(path.endsWith('/apply') && response.body.last_adjustment) await log('adjustment_applied',response.body.last_adjustment.change_id);
    if(path.endsWith('/undo')) await log('adjustment_undone',path.split('/')[2]);
    if(path.endsWith('/commit')) {
      const {character_id,commit_id,mode}=response.body;
      await log('creation_committed',commit_id,{origin:x.state.presentations.get(character_id)?.origin,mode});
    }
  }
  return ops.save(x,op,response);
}
module.exports={handle};
