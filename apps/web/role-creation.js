import { CHARACTER_PORTRAITS } from './character-appearance.js';
import {
  E, icon, btn, primary, field, area, check, directions, relations, roleLabels, words, describe, profileRows, audioButton,
  rolePage, roleSheet, sceneView, reviewSummary, introBubble, suggestions
} from './role-creation-view.js';

const enc=encodeURIComponent;
const draftPath=d=>'/role-drafts/'+enc(d.draft_id);
const trialPath=r=>'/role-rehearsals/'+enc(r.rehearsal_id);
const prompts=['想认识一个表面高冷、内心温柔，成熟稳重又爱读书的男生','想遇到一位温柔的插画师姐姐。难过时先陪我坐一会儿，别急着讲道理。','想认识一个在月球基地培育玫瑰的植物学家'];
const example='一个在杭州经营花店的姐姐，平时喜欢养猫，有点毒舌，但特别护短。';
const keys=Object.keys(roleLabels).filter(k=>k!=='description');
const blank=v=>v==null||v===''||Array.isArray(v)&&!v.length;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const now=()=>Date.now();
const pcTime=t=>new Date(t).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const cancelled=Symbol('screen closed');
// Check only the existing operation. No POST is scheduled by this clock.
const pollDelays=[1000,1000,1000,1000,1000,1000,1000,1000,2000,2000,3000];
export function rolePollDelay(index,hint){
  const planned=pollDelays[index];
  return planned===undefined?null:Math.min(4000,Math.max(planned,Number(hint)||0));
}
const defaults=['今天想和你说说话','先介绍一下你吧','我今天有点累'];
const blankForm=()=>({gender:'unspecified',relationship_to_user:relations[0]});
const safeFile=/^[a-zA-Z0-9_-]{1,80}$/;
const asArray=k=>['example_behaviors','hard_boundaries','taboos'].includes(k);

export function creationAvailable(state){
  return state.roleCreation?.enabled===true&&state.roleCreation.commit===true&&state.characterManagement?.available_slots>0;
}

export function introMarkup(state){
  const intro=state.roleIntro;
  if(!intro||intro.conversation_id!==state.conversation?.conversation_id)return '';
  if(intro.error)return btn('','重新读取开场','intro-retry','data-action="role-intro-refresh"');
  return intro.items.map(m=>introBubble(m.text,m.speaker==='user','role-intro',m.source_kind==='CARRIED'?m.id:null)).join('')+
    (!state.messages.length&&intro.items.length&&!intro.items.some(m=>m.speaker==='user')
      ?suggestions(intro.replies,true):'');
}

// Intro items never enter the normal message array or the regular message tools.
export async function readRoleIntro(state,api){
  const id=state.conversation?.conversation_id;
  const request=Symbol();
  state.roleIntroRequest=request;
  state.roleIntro=null;
  if(!id||!state.rolePresentation?.has_intro)return;
  let result;
  try {
    const payload=await api('/conversations/'+enc(id)+'/intro');
    const items=[...new Map(payload.items.map(m=>[m.id,m])).values()].sort((a,b)=>a.position-b.position);
    result={conversation_id:id,items,replies:payload.replies?.length?payload.replies:defaults};
  }catch(error){
    if(error.status===401)throw error;
    result={conversation_id:id,error:true};
  }
  if(state.roleIntroRequest===request&&state.conversation?.conversation_id===id)state.roleIntro=result;
}

export function prepareRoleActions(root,state){
  if(!(state.roleCreation?.adjustment||state.rolePresentation)||!state.character?.character_id||state.route!=='chat')return;
  const label=state.roleCreation?.adjustment?'调整相处方式':'查看相处调整';
  const disabled=state.busy?' disabled':'';
  root.querySelector('.bottom-dock .apricot-filter')?.insertAdjacentHTML('afterbegin',
    '<button type="button" class="btn btn-line" data-action="adjust-role"'+disabled+'><span class="shortcut-face">'+label+'</span></button>');
  root.querySelector('#chat-menu-dialog .apricot-chat-menu-items')?.insertAdjacentHTML('afterbegin',
    '<button type="button" class="apricot-setting" data-action="adjust-role"'+disabled+'>'+label+'</button>');
}

function readForm(s){
  const values={};
  for(const k of keys){
    let v=s.form[k];
    if(asArray(k)&&typeof v==='string')v=v.split(/\r?\n/).map(t=>t.trim()).filter(Boolean);
    if(typeof v==='string')v=v.trim();
    if(blank(v))continue;
    if(k==='age_years'){
      v=Number(v);
      if(!Number.isInteger(v)||v<18||v>120)throw Error('角色年龄需为 18～120 岁之间的整数');
    }
    if(asArray(k)){
      const max=k==='taboos'?20:10,chars=k==='taboos'?40:200;
      if(v.length>max||v.some(x=>x.length>chars))throw Error(roleLabels[k]+'最多 '+max+' 条，每条不超过 '+chars+' 字');
    }
    values[k]=v;
  }
  return values;
}

export function mountRoleCreation(app,env){
  const {api,uuid,flags,formal,adding}=env;
  const s={
    flags,adding,page:formal?'formal':'discover',started:false,
    query:'',tags:[],tagPage:0,example:0,items:[],drafts:[],imports:[],voices:[],arts:[],remaining:{},
    form:blankForm(),brief:'',source:'',approve:[],message:'',draft:null,trial:null,edits:0,
    rights:false, text:env.textReady(),creation:false,edited:new Set(),replies:defaults
  };
  const shell=document.createElement('div');
  shell.className='role-v3';
  shell.innerHTML='<div class="rcMain"></div><div class="rcPanel rcPop"></div><div role="status" data-rc-status></div>';
  const main=shell.querySelector('.rcMain'),pop=shell.querySelector('.rcPop'),status=shell.querySelector('[data-rc-status]');
  const background=formal?[...app.children]:[];
  if(formal){
    for(const el of background)el.inert=true;
    app.appendChild(shell);
  }else app.replaceChildren(shell);
  const alive=()=>shell.isConnected&&!destroyed;
  let destroyed=false, busy=false, timer,deadline,audio,recognizer,choice;
  const controller=new AbortController();
  const signal=controller.signal;
  const $=sel=>shell.querySelector(sel);
  const bound=key=>$('[data-field="'+key+'"]');
  function notify(text){
    if(!alive())return;
    clearTimeout(timer);status.textContent=text;
    timer=setTimeout(()=>{status.textContent=''},4800);
  }
  function remind(reminder){
    if(!alive()||!reminder?.text||$('.rcReminder'))return;
    const notice=document.createElement('aside');
    notice.className='rcReminder';notice.setAttribute('role','alert');
    notice.innerHTML='<p>'+E(reminder.text)+'</p><button type="button">知道了</button>';
    notice.querySelector('button').addEventListener('click',()=>notice.remove(),{once:true});
    shell.appendChild(notice);
  }
  function stopAudio(){
    if(!audio)return;
    audio.pause();audio=null;
    for(const el of shell.querySelectorAll('[data-playing]')){
      delete el.dataset.playing;el.setAttribute('aria-pressed','false');el.querySelector('svg').outerHTML=icon('voice',17);
    }
  }
  function play(el){
    const id=el.dataset.sample;
    if(!safeFile.test(id||''))return;
    const stop=el.hasAttribute('data-playing');
    stopAudio();
    if(stop)return;
    const asset=new Audio('/assets/role-voices/'+id+'.mp3');
    audio=asset;
    el.dataset.playing='';el.setAttribute('aria-pressed','true');
    el.querySelector('svg').outerHTML=icon('pause',17);
    asset.onended=()=>{if(audio===asset)stopAudio()};
    asset.onerror=()=>{if(audio===asset){stopAudio();notify('这段试听暂时不可用')}};
    // Playback readiness may lag user navigation indefinitely. Only the
    // current asset may surface an error, and playback never locks the UI.
    try{asset.play().catch(asset.onerror)}catch{asset.onerror()}
  }
  function dispose(){
    if(destroyed)return;
    destroyed=true;stopAudio();recognizer?.abort();controller.abort();
    clearTimeout(timer);clearTimeout(deadline);choice?.reject(cancelled);
    for(const el of background)el.inert=false;
    shell.remove();
  }
  function exit(){
    dispose();env.exit();
  }
  function dismiss(){
    if(!s.sheet)return;
    stopAudio();s.sheet=null;pop.replaceChildren();main.inert=false;
    s.returnFocus?.focus?.({preventScroll:true});
  }
  function show(title,body,locked=false){
    stopAudio();
    if(!s.sheet)s.returnFocus=document.activeElement;
    main.inert=true;s.sheet={title,body,locked};
    pop.innerHTML=roleSheet(s);
    $('.rcSheet').focus({preventScroll:true});
  }
  // A suspended operation can only resume via the explicitly chosen button.
  function ask(title,body,yes='确认',locked=false){
    show(title,body+primary('accept',yes),locked);
    return new Promise((resolve,reject)=>{choice={resolve,reject}});
  }
  function draw(view=s.page,keep=false){
    if(!alive())return;
    const top=$('.scroll')?.scrollTop||0;
    const entering=s.page!==view||!main.childElementCount;
    dismiss();stopAudio();s.page=view;
    main.innerHTML=rolePage(s);
    if(entering&&!document.hidden&&['discover','preview'].includes(view)){
      env.track(view==='discover'?'creation_view':'preview_opened',view==='preview'?s.draft.origin:undefined)
        .catch(error=>console.warn('创建页可选行为记录未完成',error.status??0));
    }
    if(view==='discover')sizeQuery();
    if(keep&&$('.scroll'))$('.scroll').scrollTop=top;
    if(view==='chat')$('.messages').scrollTop=$('.messages').scrollHeight;
  }
  function sizeQuery(){
    const q=bound('query');if(!q)return;
    q.style.height='auto';q.style.height=Math.min(102,q.scrollHeight)+'px';
  }

  async function call(path,options={}){
    if(!alive())throw cancelled;
    const limited=typeof AbortSignal.any==='function'&&typeof AbortSignal.timeout==='function'
      ?AbortSignal.any([signal,AbortSignal.timeout(20000)]):signal;
    const result=await api(path,{...options,signal:limited});
    if(!alive())throw cancelled;
    return result;
  }
  function queryAgain(title,description,label='查询结果'){
    return ask(title,'<p>'+description+'</p>'+btn('leave','退出并稍后查看','link freshStart'),label,true);
  }
  async function follow(result){
    if(!result?.operation_id)return result;
    const path='/role-operations/'+enc(result.operation_id);
    let polls=0;
    while(alive()){
      let op;
      try{op=await call(path)}catch(e){
        if(e.status!==0&&e.status<500)throw e;
        await queryAgain('暂时无法获取结果','本次操作已受理，请稍后再查。不会重新提交。');
        continue;
      }
      if(op.phase==='SUCCEEDED'){
        if(!/^\/role-(?:drafts|proposals|matches|rehearsals)\/[A-Za-z0-9_-]+$/.test(op.result_ref||''))throw Error('结果引用无效，请刷新后查看');
        return call(op.result_ref);
      }
      if(['BLOCKED','FAILED'].includes(op.phase))throw Error(op.error?.message||'本次操作没有完成，原设置已保留');
      const delay=rolePollDelay(polls,op.retry_after_ms);
      if(!['RESERVED','RUNNING'].includes(op.phase)||delay===null){
        await queryAgain('正在确认上一条结果','结果还不确定，请稍后查询。未核实前不会重复发送。');
        polls=0;
      }else{
        polls++;
        await wait(delay);
      }
    }
    throw cancelled;
  }
  async function write(path,body,method='POST'){
    const key=uuid(),request={method,body:structuredClone(body),idempotent:key};
    let result;
    while(alive()){
      try{result=await call(path,request);break}
      catch(e){
        if(e===cancelled||e.status!==0&&e.status<500||e.payload?.error?.code&&e.status!==502&&e.status!==504)throw e;
        if(path.endsWith('/commit')){
          try{return await call(path)}catch(check){if(check.status!==404&&check.status!==0)throw check}
        }else if(/^\/role-(proposals$|matches$|rehearsals\/[^/]+\/turns|drafts\/[^/]+\/review)/.test(path)){
          try{result=await call('/role-operations/lookup?method='+method+'&path='+enc(path),{idempotent:key});break}
          catch(check){if(check.status!==404&&check.status!==0)throw check}
        }
        await queryAgain('没有收到操作回执','使用原请求编号找回结果。不会新建第二份。','找回结果');
      }
    }
    return follow(result);
  }
  async function authorizeCreation(){
    if(s.creation)return;
    const permission=await call('/privacy/role-creation');
    if(!permission.enabled){
      const notice=s.flags?.dialogue_model==='kimi-k3'
        ? '阿里云百炼通义会接收描述和所选设定，用于辅助创作。开启文字聊天后，新角色用百炼北京渠道的 Kimi K3 接收设定、调整要求和所选示例以预览同一句回复，旧角色仍用通义。'
        : '阿里云百炼通义可能接收本次描述、所选角色设定和必要示例，用于理解与生成。';
      await ask('允许创作辅助与审核','<p class="sub">'+notice+'腾讯云审核相关文字。可以随时关闭，拒绝后仍可手填和查看官方角色。</p>','同意并继续');
      const grant=await write('/privacy/role-creation',{version:permission.version,enabled:true});
      if(!grant.enabled)throw Error('创作授权未生效');
    }
    s.creation=true;
    if(formal)await syncConsentEpoch();
  }
  async function declarations(){
    const d=s.draft,needs=d.needs_rights&&!s.rights;
    if(!s.text||needs){
      s.declare=false;
      const terms=needs?check('declare','我确认设定原创或已获授权，不复刻真人、明星或未授权 IP。'):'';
      await ask(s.text?'确认角色设定':'开启文字聊天',
        (s.text?'':'<p class="sub">'+E(env.notice)+' 试聊不读取长期记忆。</p>')+terms,'同意并继续');
      if(!s.text){s.text=await env.enableText();if(!s.text)throw Error('文字授权未生效')}
      if(needs)s.rights=true;
    }
    return d.needs_rights&&s.rights?[{kind:'creative_rights',version:'v1',accepted:true}]:[];
  }


  async function catalog(cursor=''){
    if(!s.flags.catalog)return;
    const c=await call('/role-catalog'+(cursor?'?cursor='+enc(cursor)+'&catalog_version='+enc(s.catalogVersion):''));
    s.items=c.items;s.cursor=cursor;s.next=c.next_cursor;s.catalogVersion=c.catalog_version;
    s.remaining=c.remaining||{};
    s.creation=c.consent?.creation===true;s.text=c.consent?.text??s.text;
    s.voices=c.assets?.voices||c.voices||[];
    s.arts=CHARACTER_PORTRAITS.filter(a=>(c.assets?.art_ids||c.art_ids)?.includes(a.id));
    if(!s.arts.length)s.arts=CHARACTER_PORTRAITS.filter(a=>s.items.some(m=>m.fields.art_id===a.id));
  }
  async function drafts(){
    const [d,r]=await Promise.all([call('/role-drafts'),call('/role-imports')]);
    s.drafts=d.items;s.imports=r.items;
  }
  async function reload(){
    try{await Promise.all([catalog(),drafts()])}
    finally{s.started=true;if(s.page==='discover')draw(s.page,true)}
  }
  function draftList(){
    const rows=s.drafts.map((d,i)=>'<div class="row">'+
      btn('resume:'+i,'<span>'+E(d.name||'未命名草稿')+'<br><small>到期 '+E(pcTime(d.expires_at))+'</small></span>')+
      btn('delete:'+i,'清除','link')+'</div>').join('')+
      s.imports.map((r,i)=>btn('import:'+i,'原创角色 · '+E(reviewSummary(r.state))+icon('next',15),'wide')).join('');
    show('继续上次创建','<div class="draft-list">'+(rows||'<p class="tiny">没有可恢复的草稿</p>')+'</div>'+btn('discover','重新选择','link freshStart'));
  }
  function setDraft(d){
    if(!d?.draft_id||!d?.fields||!d?.rev)throw Error('未收到完整的草稿回执');
    if(d.draft_id!==s.draft?.draft_id){
      s.trial=null;s.message='';s.sendFailed=null;clearTimeout(deadline);s.rights=false;s.card=null;
    }else if(d.rev!==s.draft?.rev&&d.needs_rights)s.rights=false;
    s.draft=d;
    const card=s.items.find(p=>p.template_id===d.template_ref?.template_id&&p.revision===d.template_ref?.revision)||s.card;
    if(card&&d.template_ref){
      s.card=card;
      d.original_voice=card.fields.voice_id===d.fields.voice_id;
      d.audio_id=card.audio_id;
      if(!d.tags?.length)d.tags=card.tags||[];
      if(d.origin==='official')d.bio=d.bio||card.bio;
    }
    s.drafts=[{...d,name:d.fields.name},...s.drafts.filter(old=>old.draft_id!==d.draft_id)].map(({draft_id,name,rev,origin,expires_at})=>({draft_id,name,rev,origin,expires_at}));
    return d;
  }
  async function create(body){
    return setDraft(await write('/role-drafts',body));
  }
  async function patch(changes=[],extra={}){
    const d=s.draft;
    const value=setDraft(await write(draftPath(d),{expected_rev:d.rev,changes,...extra},'PATCH'));
    if(s.trial)await refreshTrial();
    return value;
  }
  async function refreshDraft(){
    return setDraft(await call(draftPath(s.draft)));
  }
  async function verifyDraft(){
    if(s.draft.needs_review){
      await authorizeCreation();
      setDraft(await write(draftPath(s.draft)+'/review',{expected_rev:s.draft.rev}));
    }
    if(s.draft.status!=='READY'||s.draft.needs_review)throw Error('请补全名字、成年年龄、身份或背景、关系和开场白');
  }
  async function resume(d){
    const fresh=await call(draftPath(d));
    if(fresh.origin==='oc'&&!s.flags.oc_import){
      return show('导入草稿','<p class="sub">当前仅可查看，仍可返回草稿列表清除。</p>'+profileRows(s,fresh.fields));
    }
    s.from='discover';setDraft(fresh);
    if(fresh.template_ref&&!s.card&&s.flags.catalog){
      const c=await call('/role-catalog?limit=12&catalog_version='+enc(s.catalogVersion));
      s.card=c.items.find(p=>p.template_id===fresh.template_ref.template_id&&p.revision===fresh.template_ref.revision);
      setDraft(fresh);
    }
    if(fresh.rehearsal?.rehearsal_id){
      s.trial=fresh.rehearsal;
      await refreshTrial();
    }
    if(fresh.origin==='oc'&&fresh.status!=='READY'){
      const review=s.imports.find(r=>r.import_id===fresh.import_ref);
      if(!review)throw Error('请先查看审核进度');
      s.review=review;return pendingOC();
    }
    if(fresh.status==='READY'||fresh.origin==='official')return draw('preview');
    copyForm(fresh);s.manualId=fresh.draft_id;draw('editor');
  }
  function copyForm(d){
    s.form=structuredClone(d.fields);
    s.brief=d.description||'';s.formTags=d.tags||[];
    s.edited.clear();s.expanded=null;s.assisted=Object.values(d.provenance||{}).includes('suggested');
  }
  async function editor(editing=false){
    s.editing=editing;
    const incoming=queryText();
    if(editing){
      s.savedManual={form:s.form,brief:s.brief,assisted:s.assisted,edited:new Set(s.edited),formTags:s.formTags};
      copyForm(s.draft);s.incoming='';
    }else{
      if(!s.manualId&&!s.brief&&!s.edited.size){
        const prior=s.drafts.find(d=>d.origin==='custom');
        if(prior){
          const fresh=await call(draftPath(prior));
          if(fresh.rehearsal)return resume(prior);
          setDraft(fresh);copyForm(fresh);s.manualId=fresh.draft_id;
        }else {s.brief=incoming;s.formTags=[...s.tags]}
      }
      s.incoming=incoming;
    }
    s.expanded=null;draw('editor');
  }
  function restoreManual(){
    if(s.savedManual)Object.assign(s,s.savedManual);
    s.savedManual=null;s.editing=false;
  }
  async function saveEditor(force=false){
    const f=readForm(s);
    const edits=s.edits;
    const id=s.editing?s.draft?.draft_id:s.manualId;
    if(!id){
      if(!f.art_id&&s.arts.length)f.art_id=s.arts[0].id;
      const d=await create({origin:'custom',fields:f,description:s.brief,tags:s.formTags||[]});
      s.manualId=d.draft_id;
    }else{
      if(s.draft?.draft_id!==id)setDraft(await call(draftPath({draft_id:id})));
      const changes=[],clear_paths=[];
      for(const k of s.edited){
        if(!keys.includes(k))continue;
        if(blank(f[k]))clear_paths.push(k);
        else if(!same(f[k],s.draft.fields[k]))changes.push({field:k,value:f[k]});
      }
      const diff=s.brief!==(s.draft.description||'')?{description:s.brief}:{};
      if(force||changes.length||clear_paths.length||diff.description!==undefined)
        await patch(changes,{clear_paths,...diff,...(force&&s.draft.has_preview_changes?{save_preview:true}:{})});
    }
    if(edits!==s.edits)throw Error('已保存上一版，刚输入的内容请再次保存');
    s.edited.clear();
  }
  async function saveAndPreview(complete=false){
    const raw=s.brief.trim();
    if(!raw&&!['name','occupation','worldview','personality','expression_style','example_behaviors'].some(k=>!blank(s.form[k]))){
      bound('brief').focus();throw Error('请先写一句描述，或填写名字、身份或性格');
    }
    if(s.flags.oc_import&&raw.length>450&&/姓名|角色名|角色设定|人物背景/.test(raw)){
      show('这是已有的角色资料吗？','<p>导入 OC 会保留原文，并进入独立的权利审核。</p>'+primary('ocBrief','导入 OC')+btn('manualBrief','继续手填','link freshStart'));
      return;
    }
    return finishEditor(complete);
  }
  async function finishEditor(complete=false){
    const f=readForm(s);
    const missing=!f.name||!f.age_years||!f.relationship_to_user||!(f.occupation||f.personality||f.worldview);
    if(complete||(s.creation&&!s.assisted&&s.brief.trim()&&s.flags.generation&&s.remaining.creative!==0&&missing&&s.draft?.origin!=='oc')){
      await authorizeCreation();
      await saveEditor();
      return proposal('complete',s.brief,complete?'editor':'preview');
    }
    if(missing||!f.opening){
      show('补齐预览设定','<p class="sub">可采用下方建议或自行修改。</p>'+
        (!f.name?field('form.name','名字',randomName(),'名字','text',15):'')+
        (!f.age_years?field('form.age_years','年龄',28,'18+','number'):'')+
        (!f.occupation&&!f.personality&&!f.worldview?field('form.occupation','身份','','如，花店店主','text',32):'')+
        (!f.relationship_to_user?field('form.relationship_to_user','关系',relations[0],'','text',500):'')+
        (!f.opening?area('form.opening','开场白','很高兴认识你。今天从哪件事聊起？','',2):'')+
        primary('defaults','确认并预览'));
      return;
    }
    await saveEditor();
    await verifyDraft();
    s.from=s.editing?s.from:'editor';
    if(s.editing)restoreManual();
    draw('preview');
  }
  const randomName=()=>['景川','知夏','时安','言澈','云初','禾心','书宁'][Math.floor(Math.random()*7)];
  function queryText(){return [s.query.trim(),s.tags.join('、')].filter(Boolean).join('，')}
  function queryRequired(){
    if(queryText())return true;
    bound('query')?.focus();notify('写下你喜欢的感觉，或点一个标签');return false;
  }
  async function match(){
    if(!queryRequired())return;
    s.searched=queryText();
    if(s.flags.catalog){
      s.match=await write('/role-matches',{text:s.query,tags:s.tags,catalog_version:s.catalogVersion});
    }else s.match={matches:[]};
    draw('matches');
  }
  async function pick(i,adapt=false){
    const card=s.page==='matches'?s.match.matches[i]:s.items[i];
    const ref=card.template_ref||{template_id:card.template_id,revision:card.revision};
    const existing=env.characters.find(c=>c.template_ref?.template_id===ref.template_id&&c.template_ref?.revision===ref.revision);
    if(existing&&!adapt){
      s.existing=existing;
      await ask('你们已经认识了',btn('existing','继续和 TA 聊','secondary'),'另建一位');
    }
    if(adapt)await authorizeCreation();
    s.from=s.page;
    await create({origin:adapt?'adapted':'official',template_ref:ref,...(adapt?{description:s.query,tags:s.tags}:{})});
    s.card=card;
    setDraft(s.draft);
    if(adapt)return proposal('adapt',s.searched,'preview');
    draw('preview');
  }
  async function generate(){
    await authorizeCreation();
    s.from=s.page;
    await create({origin:'generated',description:s.query,tags:s.tags});
    return proposal('generate',s.searched,'preview');
  }
  function offerText(value,brief=false){
    s.idea=value;
    show('补充你的想法',area('idea','',value,'写下你喜欢的相处方式',4,brief?1300:450)+
      primary(brief?'takeBrief':'takeIdea','使用这段描述'));
  }
  async function submitOC(){
    if(!s.ocRights||!s.source.trim())throw Error('请填写角色设定并确认你有权使用');
    const result=await write('/characters/imports',{source_text:s.source,original_or_authorized:true,declaration_version:'oc-rights-v1'});
    if(!result.oc_import?.import_id||!result.content_rights_review?.review_id)throw Error('没有收到审核单，请稍后查看进度');
    s.review={import_id:result.oc_import.import_id,...result.content_rights_review};s.draft=null;
    s.imports=[s.review,...s.imports];s.source='';s.ocRights=false;draw('review');
  }
  async function refreshOC(){
    const result=await call('/content-rights-reviews/'+enc(s.review.review_id));
    if(!result.content_rights_review)throw Error('无法读取审核单');
    Object.assign(s.review,result.content_rights_review);draw('review');
  }
  function pendingOC(){
    s.approved=Object.keys(s.draft.provenance||{}).filter(k=>s.draft.provenance[k]==='approved_oc');
    s.approve=[];draw('review');
  }
  async function openOC(){
    if(s.review.state!=='APPROVED')throw Error('尚未通过审核');
    await create({origin:'oc',import_ref:s.review.import_id});
    pendingOC();
  }
  async function confirmOC(){
    if(!s.approved.length||s.approved.some((k,i)=>!s.approve[i]))throw Error('请逐项确认所有已审核的设定');
    await patch([],{confirmations:s.approved});
    s.from='review';
    copyForm(s.draft);s.manualId=s.draft.draft_id;
    if(s.draft.status!=='READY'){s.assisted=true;draw('editor');return finishEditor()}
    draw('preview');
  }


  async function refreshFormal(){
    s.formalState=await call('/characters/'+enc(formal.id)+'/adjustment-state');
  }
  async function syncConsentEpoch(){
    // Consent is the only change this user just confirmed. Keep the observed
    // preference and character revisions so an edit on another device conflicts.
    const {base_versions}=await call('/characters/'+enc(formal.id)+'/adjustment-state');
    s.formalState.base_versions.consent_epoch=base_versions.consent_epoch;
  }
  function refine(){
    s.instruction='';
    const last=(formal?s.formalState:s.draft).last_adjustment;
    if(!s.flags?.adjustment)return show('查看相处调整',
      last?primary('undo','撤销上次调整'):'<p>当前没有可撤销的调整。</p>'+primary('dismiss','返回聊天'));
    show(s.page==='chat'||formal?'调整相处方式':'想让 TA 有什么不同？',
      '<div class="choices">'+directions.map((v,i)=>btn('tune:'+i,v,'chip')).join('')+'</div>'+
      (s.flags.generation?area('instruction','也可以自己说','','例如，先听我说完，别急着给建议',2):'')+
      '<div class="between">'+btn('profile','当前设定','link')+
      (last?btn('undo',icon('undo',16)+'撤销上次调整','link'):'')+'</div>'+
      (s.flags.generation?primary('tuneText','预览变化'):''));
  }
  async function proposal(kind,instruction='',destination=s.page){
    const quick=kind==='tune'&&directions.includes(instruction);
    if(!quick&&!s.flags.generation)throw Error('创作服务暂不可用，你仍可以手填');
    if(!quick&&s.remaining.creative===0)throw Error('今天的创作次数已用完，可以继续手动编辑');
    if(kind==='tune'&&!instruction.trim())throw Error('写下希望 TA 改变的地方，或选一个方向');
    if(!quick){
      await authorizeCreation();
      if(kind==='tune'&&s.flags?.dialogue_model==='kimi-k3'&&!s.text){
        await ask('开启文字聊天','<p class="sub">'+E(env.notice)+'</p>','同意并继续');
        s.text=await env.enableText();
        if(!s.text)throw Error('文字授权未生效');
        if(formal)await syncConsentEpoch();
      }
    }
    if(s.page==='editor'&&kind==='tune')await saveEditor();
    if(s.trial)await refreshDraft();
    const base=formal?s.formalState:s.draft;
    const sample=formal?(env.textReady()?formal.sample:null):s.trial?.turns?.at(-1);
    const target=formal?{character_id:formal.id}:{draft_id:base.draft_id};
    const body={target,base_versions:base.base_versions,kind,instruction};
    const sampleId=sample?.turn_id||sample?.message_id;
    if(sampleId&&kind==='tune')body.sample_ref=sampleId;
    const edits=s.edits;
    const p=await write('/role-proposals',body);
    if(s.edits!==edits)throw Error('输入已变化，保留你刚填写的内容，请重新确认');
    if(!p?.proposal_id||!p?.changes?.length)throw Error('没有识别到可调整的内容，原设定已保留');
    s.proposal={...p,kind,destination,instruction};
    if(kind==='polish'){
      const suggestion=p.changes.find(c=>c.field==='description')?.value;
      if(typeof suggestion!=='string'||suggestion.length>450)throw Error('补充内容太长，请简化后重试');
      offerText(suggestion);return;
    }
    const changes=new Set(p.changes.map(item=>item.field));
    const unchanged=keys.filter(k=>!changes.has(k)&&!blank(base.fields[k])).map(k=>roleLabels[k]);
    const diff=p.changes.map(({field:k,value,op})=>'<div><h4>'+E(roleLabels[k]||k)+'</h4><p>'+
      E(describe(s,k,base.fields[k]))+'</p><strong>'+icon('arrow',15)+E(op==='clear'?'清除':describe(s,k,value))+'</strong></div>').join('');
    const userText=p.preview_source==='sample'?sample?.user_text:'又加班了，还被批评了';
    const demo=p.preview?'<div class="compareSample"><small>'+(p.preview_source==='sample'?'同一句话，调整后可能这样回应':'虚构示例，调整后可能这样回应')+'</small>'+
      '<div class="bubble self">'+E(userText)+'</div><div class="bubble">'+E(p.preview)+'</div></div>':'';
    const compare=sampleId&&kind==='tune'&&p.preview_source==='example'&&!s.creation&&s.flags.generation&&s.remaining.creative!==0
      ?btn('compare','用上一句对比','link'):'';
    const unresolved=p.unresolved?.length?'<p class="sub">待确认 · '+E(p.unresolved.join('、'))+'</p>':'';
    const summary=unchanged.length?'<p class="tiny">保持不变 · '+E(unchanged.join('、'))+'</p>':'';
    const label=kind==='complete'?'采用这些设定':kind==='adapt'||s.draft?.origin==='official'?'使用专属版本':
      kind==='generate'||kind==='reroll'?'确认并预览':'确认调整';
    show(kind==='complete'?'确认补全内容':kind==='generate'||kind==='reroll'?'确认专属角色':'确认这次调整',
      demo+compare+unresolved+'<div class="comparisons">'+diff+'</div>'+summary+
      '<div class="row finalChoice">'+btn('reviseMore','再改改','secondary')+primary('apply',label)+'</div>');
  }
  async function apply(){
    const p=s.proposal;
    const result=await write('/role-proposals/'+enc(p.proposal_id)+'/apply',{
      base_versions:p.base_versions,accepted_paths:p.changes.map(c=>c.field)
    });
    s.proposal=null;
    if(formal){
      s.formalState=result;
      return show('已调整相处方式','<p>从下一条回复开始生效，过去的对话会保留。</p>'+primary('dismiss','继续聊天')+
        (result.last_adjustment?btn('undo','撤销上次调整','link freshStart'):''));
    }
    setDraft(result);
    if(p.kind==='reroll'&&s.trial&&!result.rehearsal){s.trial=null;s.message='';clearTimeout(deadline)}
    if(s.trial)await refreshTrial();
    if(p.destination==='editor'||p.kind==='complete'){
      copyForm(result);s.assisted=true;
      if(s.page==='editor'&&!s.editing)s.from='editor';
    }
    dismiss();
    if(p.destination==='preview'){
      if(!result.fields.name||!result.fields.age_years||!result.fields.opening||!result.fields.relationship_to_user){
        copyForm(result);s.manualId=result.draft_id;s.assisted=true;
        draw('editor');return finishEditor();
      }
      await verifyDraft();
    }
    draw(p.destination,true);
    if(p.kind==='tune')notify(s.page==='chat'?'已调整，从下一条回复开始生效':'已更新你的专属版本');
  }
  async function undo(){
    const target=formal?s.formalState:s.draft;
    const last=target.last_adjustment;
    if(!last)throw Error('还没有可撤销的调整');
    const result=await write('/role-adjustments/'+enc(last.change_id)+'/undo',{expected_versions:target.base_versions,confirm:true});
    if(formal){s.formalState=result;return show('已撤销调整','<p>已恢复上一次的相处偏好，聊天记录保持不变。</p>'+primary('dismiss','继续聊天'))}
    setDraft(result);
    if(s.trial)await refreshTrial();
    if(s.page==='editor')copyForm(result);
    draw(s.page,true);notify('已撤销上次调整');
  }
  function relationship(){
    show('关系与称呼','<div class="relations">'+relations.map((v,i)=>btn('rel:'+i,E(v)+'<i>'+(s.rel===i?icon('check',14):'')+'</i>',s.rel===i?'on':'','aria-pressed="'+(s.rel===i)+'"')).join('')+'</div>'+
      (s.rel===4?field('relation','你们的关系',s.relation,'例如，认识多年的笔友','text',500):'')+
      field('nickname','TA 怎么称呼你？',s.nickname,'昵称，选填','text',18)+primary('saveRelation','完成'));
  }
  async function saveRelation(){
    const relation=s.rel===4?s.relation.trim():relations[s.rel],nickname=s.nickname.trim();
    if(!relation)throw Error('请写下你们的关系');
    const f=s.draft.fields;
    if(relation===f.relationship_to_user&&nickname===(f.nickname||''))return dismiss();
    const changes=[{field:'relationship_to_user',value:relation}];
    if(nickname)changes.push({field:'nickname',value:nickname});
    if(!s.trial){
      const familiar=relation===relations[1];
      const line=familiar?'好久不见。今天想和我分享什么？':s.card?.fields.opening||f.opening;
      const noNick=f.nickname&&line.startsWith(f.nickname+'，')?line.slice(f.nickname.length+1):line;
      changes.push({field:'opening',value:(nickname?nickname+'，':'')+noNick});
    }
    await authorizeCreation();
    await patch(changes,!nickname&&f.nickname?{clear_paths:['nickname']}:{});
    await verifyDraft();draw(s.page,true);
  }
  function assets(art){
    const current=(s.page==='editor'?s.form:s.draft.fields);
    const list=art?s.arts:s.voices;
    if(!list.length)return notify(art?'当前没有可选的形象':'暂无可用音色，仍可文字聊天');
    show(art?'选择角色形象':'选择试听音色',art?
      '<div class="grid">'+list.map((a,i)=>btn('chooseArt:'+i,'<img src="'+E(a.src)+'" alt="'+E(a.label)+'">',current.art_id===a.id?'checked':'')).join('')+'</div>':
      '<p class="sub">这里只能试听样本，不改变私聊朗读和通话声音。</p>'+
      list.map((v,i)=>'<div class="voiceRow">'+btn('chooseVoice:'+i,icon('check',16)+E(v.label),current.voice_id===v.voice_id?'on':'')+audioButton(v.audio_id)+'</div>').join(''));
  }
  async function chooseAsset(art,i){
    const k=art?'art_id':'voice_id',v=art?s.arts[i].id:s.voices[i].voice_id;
    if(s.page==='editor'){s.form[k]=v;s.edited.add(k)}
    else await patch([{field:k,value:v}]);
    draw(s.page,true);
  }


  function expire(){
    clearTimeout(deadline);
    if(!s.trial)return;
    const remaining=Date.parse(s.trial.expires_at)-now();
    if(remaining<=0){
      s.trial=null;s.message='';s.sending=null;s.sendFailed=null;
      choice?.reject(cancelled);choice=null;s.proposal=null;
      draw('preview');notify('试聊已到期，当前设定可重新试聊');
    }else if(remaining<=300000){
      notify('试聊将在 5 分钟内结束');deadline=setTimeout(expire,remaining+50);
    }else deadline=setTimeout(expire,remaining-300000);
  }
  function setTrial(r){
    if(!r?.rehearsal_id||!Array.isArray(r.turns)||!r.version||!r.expires_at)throw Error('无法确认试聊状态');
    if(r.draft_rev===s.draft.rev&&r.base_versions)s.draft.base_versions=r.base_versions;
    s.trial=r;s.replies=r.replies?.length?r.replies:s.card?.replies?.length?s.card.replies:defaults;expire();
  }
  async function refreshTrial(){setTrial(await call(trialPath(s.trial)))}
  async function trial(){
    await verifyDraft();
    if(!s.trial&&Date.parse(s.draft.expires_at)-now()<1800000){
      const keep=await ask('草稿即将到期','<p>要把草稿续存 24 小时吗？</p>'+btn('shortTrial','保留原截止时间 '+E(pcTime(s.draft.expires_at)),'link'),'续存后试聊');
      if(!keep)await patch();
    }
    const dec=await declarations();
    const d=s.draft;
    setTrial(await write(draftPath(d)+'/rehearsals',{expected_rev:d.rev,opening_ref:d.opening_ref,declarations:dec}));
    if(!s.trial)return;
    await refreshDraft();draw('chat');
    if(s.trial?.remaining===1)notify('这是最后一轮试聊');
  }
  async function send(){
    const text=s.message.trim();
    if(!text||!s.trial||!s.trial.remaining)return;
    const r=s.trial;
    s.message='';s.sending=text;draw('chat');
    try{
      const result=await write(trialPath(r)+'/turns',{expected_version:r.version,draft_rev:s.draft.rev,text});
      if(s.trial!==r)return;
      if(result?.turns)setTrial(result);else await refreshTrial();
      s.sending=null;if(!s.trial)return;
      draw('chat');
      if(s.trial?.remaining===1)notify('还剩最后一轮试聊');
    }catch(e){
      s.sending=null;
      if(s.trial===r){
        if(!s.message)s.message=text;else s.sendFailed=text;
        draw('chat');
      }
      throw e;
    }
  }
  async function start(){
    if(s.trial?.turns.length){
      show('和'+s.draft.fields.name+'正式聊天','<p class="sub">两种选择都保留关系和调整。带入的试聊记录按正式聊天的期限保存，可删除。仅供本次对话前 3 轮接话，不写入长期记忆。</p>'+
        primary('carry','带上试聊记录，继续聊')+btn('fresh','从新的开场白开始','link freshStart'));
      return;
    }
    return commit('direct');
  }
  async function commit(mode){
    if(s.receipt)return openCommitted();
    if(s.message.trim())await ask('还有未发出的文字','<p>这句话不会带入正式聊天。</p>','仍然继续');
    await verifyDraft();
    const dec=await declarations();
    const d=s.draft,r=s.trial;
    const path=draftPath(d)+'/commit';
    let result;
    try{
      result=await write(path,{expected_rev:d.rev,mode,opening_ref:d.opening_ref,
        ...(r?{rehearsal_ref:{id:r.rehearsal_id,version:r.version}}:{}),declarations:dec});
    }catch(error){
      if(error.payload?.error?.code!=='ALREADY_COMMITTED')throw error;
      result=await call(path);
    }
    if(!result?.character_id||!result.conversation_id)throw Error('没有收到正式聊天回执，请重新读取草稿');
    s.receipt=result;clearTimeout(deadline);s.trial=null;s.message='';
    if(result.mode!==mode){
      const note=result.mode==='carry'?'其他设备已选择带入试聊记录。':'其他设备已选择新的开场白，未带入试聊记录。';
      main.replaceChildren();
      return show('已在其他设备创建','<p>'+note+'</p>'+primary('openCommitted','进入正式聊天'),true);
    }
    await openCommitted();
  }
  async function openCommitted(){
    main.replaceChildren();
    show('已创建角色','<p>正在打开正式对话。</p>'+primary('openCommitted','重新打开'),true);
    await env.openChat(s.receipt.character_id,s.receipt.conversation_id);
  }

  function options(){
    show('创建选项',btn('drafts','查看草稿与审核进度','wide')+
       btn('privacy','创作辅助与审核授权','wide')+
       btn('safety','帮助与安全','wide')+
       (adding?btn('exit','返回已有角色','wide'):btn('logout','退出登录','wide')));
  }
  async function back(){
    if(s.page==='preview'){
      if(s.trial||s.draft.has_preview_changes){
        await ask('离开角色预览？','<p>离开后，'+(s.trial?'本次试聊和':'')+'未保存的调整不会保留。</p>','确认离开');
        if(s.trial){
          await write(trialPath(s.trial),{expected_version:s.trial.version,draft_rev:s.draft.rev,discard_adjustments:true},'DELETE');
          s.trial=null;clearTimeout(deadline);s.message='';await refreshDraft();
        }else setDraft(await write(draftPath(s.draft),{expected_rev:s.draft.rev,discard_preview:true},'PATCH'));
      }
      if(s.from==='editor')copyForm(s.draft);
      return draw(s.from||'discover');
    }
    if(s.page==='chat')return draw('preview');
    if(s.page==='editor'&&s.editing){restoreManual();return draw('preview')}
    if(s.page==='oc'||s.page==='review')return draw('editor');
    draw('discover');
  }
  async function dictate(brief){
    const Speech=window.SpeechRecognition||window.webkitSpeechRecognition;
    if(!Speech||!('processLocally' in Speech.prototype))throw Error('当前设备不支持本地语音转写，请使用键盘输入');
    await ask('使用语音输入','<p>将使用设备麦克风在本机转写。结果可编辑，不会自动提交。</p>','开始录音');
    const speech=new Speech();
    speech.lang='zh-CN';speech.processLocally=true;speech.interimResults=false;
    recognizer=speech;
    speech.onresult=e=>{
      if(!alive()||recognizer!==speech)return;
      const key=brief?'brief':'query';
      const combined=s[key]+e.results[0][0].transcript;
      if(combined.length>(brief?1300:450)){notify('文字超长，原文已保留');return}
      s[key]=combined;draw(s.page,true);bound(key)?.focus();
    };
    speech.onerror=()=>notify('未能转写，仍可在文字框中填写');
    speech.onend=()=>{if(recognizer===speech)recognizer=null};
    speech.start();notify('正在听，请说出你的想法');
  }
  async function action(id,el){
    const [a,key,value]=id.split(':'),i=Number(key);
    switch(a){
      case 'dismiss':
        s.proposal=null;
        if(formal)return exit();
        dismiss();return;
      case 'exit':return exit();
      case 'back':return back();
      case 'reload':return reload();
      case 'privacy':{
        const g=await call('/privacy/role-creation');
        if(!g.enabled){s.creation=false;await authorizeCreation();return notify('已开启创作辅助')}
        await ask('关闭创作辅助与审核？','<p>关闭后不再向模型发送设定。你仍可查看固定角色和手填资料。</p>','关闭授权');
        const updated=await write('/privacy/role-creation',{version:g.version,enabled:false});
        s.creation=updated.enabled===true;
        if(!s.creation){s.trial=null;s.message='';clearTimeout(deadline);draw('discover');notify('已关闭创作辅助')}return;
      }
      case 'safety':dispose();return env.safety();
      case 'logout':dispose();return env.logout();
      case 'discover':return draw('discover');
      case 'options':return options();
      case 'cycle':await catalog(s.next||'');return draw('discover',true);
      case 'drafts':await drafts();return draftList();
      case 'resume':return resume(s.drafts[i]);
      case 'delete':{
        const d=s.drafts[i];
        await ask('清除这份草稿？','<p>设定和对应试聊将一并清除，无法恢复。</p>','清除草稿');
        await write(draftPath(d),{expected_rev:d.rev},'DELETE');
        if(s.manualId===d.draft_id){s.manualId=null;s.form=blankForm();s.brief='';s.edited.clear()}
        if(s.draft?.draft_id===d.draft_id){s.draft=null;s.trial=null;clearTimeout(deadline);s.message='';draw('discover')}
        await drafts();draw('discover');return draftList();
      }
      case 'moreTags':s.tagPage++;return draw('discover',true);
      case 'tag':{
        const word=words[i];
        if(s.tags.includes(word))s.tags=s.tags.filter(v=>v!==word);
        else if(s.tags.length<6)s.tags.push(word);
        return draw('discover',true);
      }
      case 'example':{
        const value=prompts[s.example++%prompts.length];
        if(s.query.trim())return offerText(value);
        s.query=value;return draw('discover',true);
      }
      case 'polish':
        if(!queryRequired())return;
        await authorizeCreation();await create({origin:'generated',description:s.query,tags:s.tags});
        return proposal('polish');
      case 'takeIdea':s.query=s.idea;s.proposal=null;return draw('discover',true);
      case 'takeBrief':s.brief=s.idea;s.assisted=false;return draw('editor',true);
      case 'dictate':case 'dictateBrief':return dictate(a==='dictateBrief');
      case 'listen':return play(el);
      case 'match':return match();
      case 'revise':draw('discover');bound('query')?.focus();return;
      case 'pick':case 'adapt':return pick(i,a==='adapt');
      case 'generate':return generate();
      case 'reroll':
        if(s.trial||s.draft.last_adjustment)await ask('换一版？','<p>确认新版本后将放弃当前调整和试聊。</p>','继续');
        return proposal('reroll',s.searched||s.draft.description,'preview');
      case 'custom':return editor();
      case 'edit':return editor(true);
      case 'expand':s.expanded=s.expanded===i?null:i;draw('editor',true);$('.expanded')?.scrollIntoView({block:'nearest'});return;
      case 'briefExample':case 'reuse':{
        const value=a==='reuse'?s.incoming:example;
        if(s.brief.trim())return offerText(value,true);
        s.brief=value;return draw('editor',true);
      }
      case 'random':s.form.name=randomName();s.edited.add('name');return draw('editor',true);
      case 'gender':s.form.gender=s.form.gender===key?'unspecified':key;s.edited.add('gender');return draw('editor',true);
      case 'pref':s.form[key]=key==='actions'?value==='true':value;s.edited.add(key);return draw('editor',true);
      case 'art':case 'voices':return assets(a==='art');
      case 'chooseArt':case 'chooseVoice':return chooseAsset(a==='chooseArt',i);
      case 'save':await saveEditor(true);notify('已保存，24 小时内可继续');return;
      case 'renew':await patch([],{save_preview:true});draw('preview',true);notify('已保存，24 小时内可继续');return;
      case 'preview':case 'complete':return saveAndPreview(a==='complete');
      case 'manualBrief':dismiss();return finishEditor();
      case 'defaults':
        for(const input of pop.querySelectorAll('input,textarea'))bind(input);
        if(!s.form.name?.trim()||!s.form.age_years||!s.form.opening?.trim()||!s.form.relationship_to_user?.trim()||
          !(s.form.occupation||s.form.personality||s.form.worldview))throw Error('请补全设定');
        dismiss();return finishEditor();
      case 'ocBrief':s.source=s.brief;return draw('oc');
      case 'oc':return draw('oc');
      case 'submitOC':return submitOC();
      case 'refreshOC':return refreshOC();
      case 'import':
        s.review=s.imports[i];s.draft=null;draw('review');return refreshOC();
      case 'appeal':s.appeal='';show('申请复核',area('appeal','说明权利来源','','可填写原创或授权的依据',4,1000)+primary('sendAppeal','提交申诉'));return;
      case 'sendAppeal':{
        if(!s.appeal.trim())throw Error('请填写说明');
        await write('/content-rights-reviews/'+enc(s.review.review_id)+'/appeals',{statement:s.appeal.trim()});
        dismiss();await refreshOC();return notify('已提交申诉');
      }
      case 'openOC':return openOC();
      case 'confirmOC':return confirmOC();
      case 'relationship':{
        const f=s.draft.fields;s.rel=relations.indexOf(f.relationship_to_user);
        if(s.rel<0)s.rel=4;
        s.relation=s.rel===4?f.relationship_to_user||'':'';s.nickname=f.nickname||'';
        return relationship();
      }
      case 'rel':s.rel=i;return relationship();
      case 'saveRelation':return saveRelation();
      case 'profile':return show('完整设定',profileRows(s,(formal?s.formalState:s.draft).fields));
      case 'scenes':case 'scene':return show('和 TA 聊天的感觉',sceneView(s,a==='scenes'?0:i));
      case 'refine':return refine();
      case 'tune':case 'tuneText':return proposal('tune',a==='tune'?directions[i]:s.instruction);
      case 'compare':{
        const next=s.proposal;
        await authorizeCreation();
        return proposal('tune',next.instruction,next.destination);
      }
      case 'apply':return apply();
      case 'reviseMore':{
        const tune=s.proposal.kind==='tune';s.proposal=null;
        if(tune)return refine();return dismiss();
      }
      case 'undo':return undo();
      case 'start':return start();
      case 'carry':case 'fresh':return commit(a);
      case 'trial':return trial();
      case 'send':return send();
      case 'reply':
        if(s.message.trim())await ask('替换未发送的内容？','<p>'+E(s.replies[i])+'</p>','替换');
        s.message=s.replies[i];bound('message').value=s.message;bound('message').focus();return;
      case 'failed':{
        if(s.message.trim())await ask('取回上一句？','<p>当前输入会被替换，你可以先复制保留。</p>','替换');
        s.message=s.sendFailed;s.sendFailed=null;draw('chat');bound('message')?.focus();return;
      }
      case 'openCommitted':return openCommitted();
      case 'refresh':
        if(formal){await refreshFormal();return refine()}
        if(s.draft)return resume(s.draft);
        return reload();
      case 'home':return env.reload();
    }
  }


  function bind(el){
    const key=el.dataset.field;if(!key)return;
    if(key.startsWith('form.')||['query','brief','instruction'].includes(key))s.edits++;
    const value=el.type==='checkbox'?el.checked:el.value;
    if(key.startsWith('form.')){
      const field=key.slice(5);s.form[field]=value;s.edited.add(field);
    }else if(key.startsWith('approve.'))s.approve[+key.slice(8)]=value;
    else s[key]=value;
    if(key==='query')sizeQuery();
    if(key==='source'&&$('[data-count]'))$('[data-count]').textContent=s.source.length+'/8000';
    if(key==='brief')s.assisted=false;
    if(key==='message'){el.style.height='auto';el.style.height=Math.min(100,el.scrollHeight)+'px'}
  }
  function report(error){
    if(!alive()||error===cancelled){
      if(alive()&&formal&&!s.sheet)exit();
      return;
    }
    const code=error.payload?.error?.code;
    if(error.payload?.error?.details?.safety){
      clearTimeout(deadline);s.trial=null;s.message='';s.proposal=null;
      main.replaceChildren();
      show('系统提示','<p role="alert">'+E(error.message)+'</p>'+primary('home','重新进入')+btn('safety','帮助与安全','link freshStart'),true);
      return;
    }
    if(error.status===401||error.status===428||['AGE_REQUIRED','AGE_NOT_VERIFIED','AGE_GATE_BLOCKED','AGE_NOT_PASSED'].includes(code)){
      main.replaceChildren();show('请重新核验登录与使用资格','<p>完成核验后可继续。</p>'+primary('home','重新进入'),true);return;
    }
    if(error.status===410){
      const expiredTrial=code==='CONTENT_REVOKED'&&s.trial;
      clearTimeout(deadline);s.trial=null;s.message='';s.proposal=null;
      if(!formal)draw(expiredTrial?'preview':'discover');else return show('设置已失效',primary('dismiss','返回聊天'));
    }
    if(code==='FEATURE_NOT_ENABLED'){
      s.creation=false;s.text=false;s.trial=null;s.sending='';s.message='';clearTimeout(deadline);
      if(!formal)draw('discover');else return show('授权已变化',primary('dismiss','返回聊天'));
    }
    if(code==='VERSION_CONFLICT'||code==='ALREADY_COMMITTED'){
      show('设置已变化','<p>请读取其他设备保存的版本，再重新确认。</p>'+primary('refresh','读取最新版本'));return;
    }
    if(code==='CHARACTER_CAPACITY_REACHED'||code==='ACTIVE_CHARACTER_EXISTS'){
      show('角色名额已满','<p>草稿保留至到期，你可以回到已有角色。</p>'+primary('home','返回已有角色'));return;
    }
    if(formal&&!s.sheet)return show('无法调整', '<p>'+E(error.message)+'</p>'+primary('dismiss','返回聊天'));
    notify(error.status===0?'网络连接中断，请稍后重试':error.message||'操作尚未完成，请稍后重试');
  }
  async function perform(job){
    if(busy||!alive())return;
    busy=true;shell.setAttribute('aria-busy','true');
    const pending=setTimeout(()=>{if(!choice&&!s.sending)notify('正在处理…')},650);
    try{await job()}catch(error){report(error)}
    finally{
      clearTimeout(pending);
      if(status.textContent==='正在处理…')status.textContent='';
      busy=false;shell.setAttribute('aria-busy','false');
    }
  }
  function trigger(id,el){
    if(choice){
      if(id==='leave'){dispose();env.reload();return}
      if(id==='existing'){env.openChat(s.existing.character_id);return}
      if(id==='accept'&&bound('declare')&&!s.declare){bound('declare').focus();notify('请先确认角色授权');return}
      if(id==='dismiss'&&s.sheet.locked)return;
      const c=choice;choice=null;dismiss();
      if(id==='dismiss')c.reject(cancelled);else c.resolve(id==='shortTrial');
      return;
    }
    perform(()=>action(id,el));
  }
  shell.addEventListener('input',e=>bind(e.target));
  shell.addEventListener('click',e=>{
    const el=e.target.closest('[data-rc]');
    if(!el||el.disabled)return;
    e.preventDefault();e.stopPropagation();trigger(el.dataset.rc,el);
  });
  shell.addEventListener('keydown',e=>{
    if(e.isComposing||e.keyCode===229)return;
    if(e.key==='Enter'&&!e.shiftKey&&e.target.dataset.field==='message'){
      e.preventDefault();trigger('send');return;
    }
    if(!s.sheet)return;
    if(e.key==='Escape'&&!s.sheet.locked){e.preventDefault();trigger('dismiss');return}
    if(e.key==='Tab'){
      const focusable=Array.from(pop.querySelectorAll('button:not([disabled]),input,textarea,summary'));
      const first=focusable[0],last=focusable.at(-1);
      if(e.shiftKey&&(document.activeElement===first||document.activeElement===$('.rcSheet'))){e.preventDefault();last?.focus()}
      else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus()}
    }
  });
  shell.addEventListener('error',e=>{
    const img=e.target;
    if(img.tagName==='IMG'){img.hidden=true;img.parentElement.classList.add('unavailable')}
  },true);
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){stopAudio();recognizer?.abort()}
    else if(s.trial)expire();
  },{signal});
  window.addEventListener('pagehide',()=>{stopAudio();recognizer?.abort()},{signal});
  if(formal)perform(async()=>{await refreshFormal();refine()});
  else {draw();perform(reload)}
  return {dispose,active:alive,formal:Boolean(formal),remind};
}
