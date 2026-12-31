'use strict';
// Public, synthetic integration cases. They are deliberately not the independent holdout.
const {isDeepStrictEqual:equal}=require('node:util');
const definitions={
  official:{marker:'松岚纸桥',mode:'carry',request:'周叙，28 岁的建筑设计师。慢热，关心藏在细节里。',
    input:'我给自己的小展览起名叫松岚纸桥，开幕当天只来了两个人，有点失落。',
    tune:'更幽默',field:'tone',value:'funny',formal:'说到刚才那场小展览，你觉得它有哪一点值得庆祝？'},
  described:{marker:'霜羽相框',mode:'fresh',request:'30岁女摄影师',
    input:'我的小相册叫霜羽相框，整理照片时想起离开的朋友，心里有点空。',
    tune:'回复简短一点',field:'reply_length',value:'short',formal:'第一次见面，能跟我说说你最近在忙什么吗？'},
  custom:{marker:'栀青纸舟',mode:'fresh',request:'我和林湾从小认识。她在杭州开花店，养了一只猫。请补全性格、说话方式和开场，叫我小陈。',
    fields:{name:'林湾',gender:'female',age_years:32,occupation:'花店店主',worldview:'住在杭州，养了一只猫。',
      nickname:'小陈',relationship_to_user:'从小认识的朋友',taboos:['不要追问有没有好好吃饭']},
    input:'我把花束起名叫栀青纸舟，准备了很久，还是被说没新意，有点难过。',
    tune:'少讲道理',field:'advice',value:'less',formal:'你那边的花店今天有什么新鲜事？'}
};
const declarations=d=>d.needs_rights?[{kind:'creative_rights',version:'v1',accepted:true}]:[];
const compactProfile=f=>Object.fromEntries(['name','gender','age_years','occupation','worldview','personality',
  'expression_style','nickname','relationship_to_user','taboos','hard_boundaries','opening'].map(key=>[key,f[key]]).filter(([,v])=>v!=null));
const slug=id=>/^[a-zA-Z0-9_-]{1,96}$/.test(id||'')?id:null;

async function journey(key,{request,paid,check,review,live}){
  const c=definitions[key];
  const get=path=>request(path);
  const before=await get('/home-bootstrap');
  check('unused_account',before.age?.status==='AGE_UNVERIFIED'&&!before.character&&!before.role_creation);
  const notice=before.notices?.[0];
  check('initial_notice',slug(notice?.notice_id)&&notice.notice_version);
  await request('/required-notices/'+notice.notice_id+'/displayed',{notice_version:notice.notice_version});
  await request('/age/declarations',{date_of_birth:'1990-01-01',confirmed_18_plus:true});
  const home=await get('/home-bootstrap');
  check('eligible',home.age?.status==='AGE_PASS'&&home.role_creation?.enabled&&home.role_creation?.rehearsal&&
    home.role_creation?.generation&&home.character_management?.active_count===0&&home.character_management.available_slots>0);
  const catalog=await get('/role-catalog?limit=7');
  check('fresh_quota',catalog.remaining?.creative===10&&catalog.remaining?.rehearsal===12&&!catalog.consent?.creation);
  check('empty_drafts',(await get('/role-drafts')).items.length===0);
  let payload;
  if(key==='official'){
    const card=catalog.items.find(x=>x.template_id==='zhou-xu');
    check('template',card?.fields?.name==='周叙'&&card.fields.age_years===28&&card.fields.occupation==='建筑设计师');
    payload={origin:'official',template_ref:{template_id:card.template_id,revision:card.revision}};
  } else if(key==='described'){
    const match=text=>request('/role-matches',{text,tags:[],catalog_version:catalog.catalog_version});
    const exclude=await match('温柔的女生，不要摄影师');
    check('excluded_jobs',exclude.matches?.length>0&&exclude.matches.every(m=>m.fields.gender==='female'&&
      !m.fields.occupation.includes('摄影师')&&m.fits.length&&m.evidence.length));
    const none=await match(c.request);
    check('no_false_match',none.matches?.length===0&&none.constraints?.some(p=>p.field==='age_years'&&p.mode==='require'));
    check('matches_free',(await get('/role-catalog')).remaining.creative===10);
    payload={origin:'generated',description:c.request};
  } else payload={origin:'custom',description:c.request,fields:c.fields};

  const creation=await request('/privacy/role-creation',{enabled:true,version:'role-creation-v1'});
  const text=await request('/privacy/companion-features',{feature:'text',enabled:true,version:'bailian-tencent-v1'});
  check('authorized',creation.enabled&&text.text&&!text.voice);
  let d=await request('/role-drafts',payload);
  check('draft',slug(d.draft_id));
  const path='/role-drafts/'+d.draft_id;
  const propose=(kind,extra={})=>paid(kind,'model','/role-proposals',{
    kind,target:{draft_id:d.draft_id},base_versions:d.base_versions,...extra
  });
  const apply=async p=>{
    check('proposal_'+p.kind,slug(p.proposal_id)&&p.changes.length&&!p.unresolved.length);
    return request('/role-proposals/'+p.proposal_id+'/apply',{base_versions:p.base_versions,accepted_paths:p.changes.map(a=>a.field)});
  };
  if(key!=='official'){
    const kind=key==='custom'?'complete':'generate';
    const p=await propose(kind);
    d=await apply({...p,kind});
    if(key==='custom') check('manual_fields_retained',Object.keys(c.fields).every(k=>equal(d.fields[k],c.fields[k])));
    else check('hard_constraints',d.fields.age_years===30&&d.fields.gender==='female'&&d.fields.occupation?.includes('摄影师'));
  } else check('approved_opening',d.fields.opening==='给你留了靠窗的位置。别多想，刚好能看日落。');
  if(d.needs_review) d=await paid('review','review',path+'/review',{expected_rev:d.rev});
  check('reviewed',d.status==='READY'&&!d.needs_review&&d.fields.name&&d.fields.opening);
  review.profile=compactProfile(d.fields);
  const original=d.fields;
  let trial=await request(path+'/rehearsals',{expected_rev:d.rev,opening_ref:d.opening_ref,declarations:declarations(d)});
  check('opening',slug(trial.rehearsal_id)&&trial.turns.length===0&&trial.opening===d.fields.opening);
  const room='/role-rehearsals/'+trial.rehearsal_id;
  async function say(step){
    const history=trial.turns;
    trial=await paid(step,'turn',room+'/turns',{draft_rev:trial.draft_rev,expected_version:trial.version,text:c.input});
    const last=trial.turns.at(-1);
    check(step,trial.turns.length===history.length+1&&equal(history,trial.turns.slice(0,-1))&&
      last?.assistant_text?.trim()&&last.user_text===c.input);
    review[step]=last.assistant_text;
  }
  await say('before');
  const first=trial.turns[0];
  const change=await propose('tune',{instruction:c.tune,sample_ref:first.turn_id,base_versions:trial.base_versions});
  check('same_sample',change.preview_source==='sample'&&change.preview?.trim()&&change.changes.length===1&&
    change.changes[0].field===c.field&&change.changes[0].value===c.value);
  review.preview=change.preview;
  check('proposal_no_effect',equal((await get(path)).fields,original)&&equal((await get(room)).turns,trial.turns));
  d=await apply({...change,kind:'tune'});
  check('only_selected_style',equal(d.fields,{...original,[c.field]:c.value})&&slug(d.last_adjustment?.change_id));
  trial=await get(room);
  await say('after');
  d=await request('/role-adjustments/'+d.last_adjustment.change_id+'/undo',{expected_versions:trial.base_versions,confirm:true});
  const afterUndo=await get(room);
  check('undo_keeps_history',equal(d.fields,original)&&equal(afterUndo.turns,trial.turns));
  trial=afterUndo;
  await say('restored');
  check('trial_not_formal',(await get('/home-bootstrap')).character_management?.active_count===0);
  const quota=(await get('/role-catalog')).remaining;
  check('trial_quota',quota.rehearsal===9&&quota.creative===(key==='official'?9:8));
  const committed=await request(path+'/commit',{mode:c.mode,expected_rev:d.rev,opening_ref:d.opening_ref,
    rehearsal_ref:{id:trial.rehearsal_id,version:trial.version},declarations:declarations(d)});
  check('committed',committed.status==='COMMITTED'&&slug(committed.conversation_id)&&slug(committed.character_id)&&
    committed.mode===c.mode&&committed.carried_turns===(c.mode==='carry'?3:0));
  const base='/conversations/'+committed.conversation_id;
  const receipt=await get(path+'/commit');
  const initial=await get('/home-bootstrap?character_id='+committed.character_id);
  check('linked_role',receipt.commit_id===committed.commit_id&&initial.character_management?.active_count===1&&
    initial.character?.character_id===committed.character_id&&initial.conversation?.conversation_id===committed.conversation_id);
  const intro=await get(base+'/intro');
  const expected=[original.opening,...(c.mode==='carry'?trial.turns.flatMap(t=>[t.user_text,t.assistant_text]):[])];
  check('prefix',equal(intro.items.map(i=>i.text),expected)&&intro.items.every((v,i)=>v.position===i&&
    v.speaker===(i%2?'user':'assistant')&&v.source_kind===(i?'CARRIED':'OPENING')));
  check('no_formal_history',(await get(base+'/messages')).messages.length===0);
  const chat=await paid('formal','formal',base+'/messages',{content:{text:c.formal},stream:false});
  const m=chat.assistant_message;
  check('real_reply',m?.ai_generated===true&&m.text?.trim()&&(!live||chat.provider==='qwen'));
  review.final=m.text;
  const history=(await get(base+'/messages')).messages;
  check('formal_saved',history.length===2&&history.some(x=>x.message_id===m.message_id&&x.text===m.text)&&
    history.some(x=>x.actor==='USER'&&x.text===c.formal));
  if(c.mode==='fresh')check('fresh_isolated',!JSON.stringify([history,intro]).includes(c.marker));
  check('no_trial_debit_after_commit',equal((await get('/role-catalog')).remaining,quota));
}
module.exports={definitions,journey};
