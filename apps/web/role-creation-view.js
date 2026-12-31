// Presentation only. Every catalog, draft, suggestion and rehearsal comes from the account API.
import { CHARACTER_PORTRAITS } from './character-appearance.js';

const E=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const glyphs={
dice:'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM8 8h.1M12 12h.1M16 16h.1M8 16h.1M16 8h.1',
sun:'M2 17h20M5 21h14M5 16a7 7 0 0 1 14 0M12 2v3M3 7l2 2M21 7l-2 2',
heart:'M20.5 5.6c-2-2.2-5.6-2.2-8.5.8-2.9-3-6.5-3-8.5-.8C-.7 10.3 5.8 16.6 12 21c6.2-4.4 12.7-10.7 8.5-15.4Z',
back:'m15 5-7 7 7 7', next:'m9 5 7 7-7 7', arrow:'M4 12h16m-6-6 6 6-6 6', close:'M5 5l14 14m0-14L5 19',
spark:'M10 3c-.7 6.2-2.7 8.4-8 9 5.3.7 7.3 2.8 8 9 .7-6.2 2.7-8.3 8-9-5.3-.6-7.3-2.8-8-9ZM19 2v6m-3-3h6',
pen:'M15 5l4 4M4 15 16 3a2 2 0 0 1 3 0l2 2a2 2 0 0 1 0 3L9 20l-6 1 1-6ZM4 15l5 5',
restart:'M3 4v6h6M3.6 10A8.6 8.6 0 1 1 4 16',
swap:'M4 7h16l-4-4M20 17H4l4 4',
check:'m4 12 5 5L20 6',
photo:'M3 8a2 2 0 0 1 2-2h3l2-3h4l2 3h3a2 2 0 0 1 2 2v11H3ZM16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
voice:'M3 10v4m4-7v10m5-14v18m5-14v10m4-7v4', pause:'M8 6v12M16 6v12',
send:'M3 3l19 9-19 9 3-9-3-9Zm3 9h15', mic:'M9 5a3 3 0 1 1 6 0v6a3 3 0 0 1-6 0V5Zm-4 6a7 7 0 0 0 14 0m-7 7v4m-3 0h6',
lock:'M5 10h14v11H5Zm3 0V7a4 4 0 0 1 8 0v3m-4 4v3',
shield:'M12 2 3.5 5.5v5q0 7 8.5 11.5 8.5-4.5 8.5-11.5v-5ZM8 12l3 3 5-6',
book:'M3 4q6-2 9 1 3-3 9-1v16q-6-2-9 1-3-3-9-1Zm9 1v16',
user:'M17 7a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM3 22q0-7 9-7t9 7',
mail:'M2 5h20v14H2ZM2 6l10 8L22 6', upload:'M12 16V3m-5 5 5-5 5 5M3 15v5h18v-5',
list:'M8 6h13M8 12h13M8 18h13M3 6h.4M3 12h.4M3 18h.4',
chat:'M2 11a10 10 0 0 1 20 0M10.5 14q1-6-4-1-7 7-2 8 5 2 6-7Zm3 1q-1-6 4-1 7 7 2 8-5 2-6-7Z',
more:'M5 12h.1m6.9 0h.1m6.9 0h.1',plus:'M4 12h16M12 4v16',
undo:'M3 10h12a5 5 0 0 1 0 10H9M9 4l-6 6 6 6',
}
const icon=(key,size=20)=>'<svg width="'+size+'" height="'+size+'" aria-hidden="true" viewBox="0 0 24 24" fill="'+(key==='play'||key==='send'?'currentColor':'none')+'" stroke="currentColor" stroke-width="'+(key==='more'?3.5:1.75)+'" stroke-linejoin="round" stroke-linecap="round"><path d="'+glyphs[key]+'"/></svg>'
const btn=(id,txt,cls='',attrs='')=>`<button type="button" data-rc="${E(id)}" class="${cls}" ${attrs}>${txt}</button>`
const ic=(id,key,label,cls='')=>btn(id,icon(key,22),'ic '+cls,`aria-label="${E(label)}" title="${E(label)}"`)
const primary=(id,title,attrs='')=>btn(id,title,'primary',attrs)

const tag=(id,text,yes=false,cls='')=>btn(id,E(text),'chip '+(yes?'on ':'')+cls,'aria-pressed="'+!!yes+'"')
const check=(key,title,on=false)=>`<label class="check"><input type="checkbox" data-field="${key}" ${on?'checked':''}><span>${title}</span></label>`
const field=(key,label,val='',ph='',type='text',max=65)=>`<label class="field">${label}<input type="${type}" data-field="${key}" value="${E(val)}" placeholder="${E(ph)}" maxlength="${max}" autocomplete="off" ${type==='number'?'min="18" max="120"':''}></label>`
const area=(key,label,v,ph,rows=3,max=500)=>`<label class="field">${label}<textarea rows="${rows}" data-field="${key}" placeholder="${E(ph)}" maxlength="${max}">${E(v)}</textarea></label>`
const foot=html=>`<footer>${html}</footer>`
const page=(body,buttons='',cls='')=>`<section class="page ${cls}"><div class="scroll">${body}</div>${buttons?foot(buttons):''}</section>`
const top=(title,back='back',right='')=>`<header>${ic(back,'back','返回')}<b>${E(title)}</b>${right||'<i></i>'}</header>`
const headline=(title,sub='')=>`<h1>${title}</h1>${sub?'<p class="sub">'+sub+'</p>':''}`

export { E, icon, btn, ic, primary, field, area, check };

export const directions = ['更温柔','更主动','更幽默','回复简短一点','少讲道理','多分享日常'];
export const relations = ['刚刚认识','认识很久的朋友','彼此有好感的人','恋人般的相处','自定义关系'];
export const roleLabels = {
  name:'名字', age_years:'年龄', gender:'性别', occupation:'身份', personality:'性格', worldview:'生活背景',
  expression_style:'说话方式', example_behaviors:'示例对话', hard_boundaries:'相处边界',
  relationship_to_user:'关系', nickname:'称呼', taboos:'禁忌', opening:'开场白', scenes:'场景示例',
  art_id:'形象', voice_id:'声音', reply_length:'回复长度', initiative:'开启话题', actions:'动作描写',
  advice:'建议', sharing:'日常分享', tone:'语气', description:'描述'
};
const prefs = {
  reply_length:{balanced:'自然就好',short:'简短一点',long:'多说一些'},
  initiative:{normal:'顺其自然',more:'更主动',less:'先听我说'},
  actions:{true:'偶尔描写',false:'只说话'},
  advice:{normal:'随情境',less:'少讲道理'},
  sharing:{normal:'随情境',more:'多分享日常'},
  tone:{default:'自然',gentle:'温柔',funny:'幽默'},
  gender:{male:'男',female:'女',unspecified:'未指定'}
};
const roleOrigins={official:'官方角色',adapted:'专属版本',generated:'专属生成',custom:'自定义',oc:'原创导入'};
const words=['温柔','高冷','幽默','成熟','爱分享','会倾听','慢热','主动','爱读书','阳光','独立','爱摄影','细心','有耐心','爱旅行'];
const scenes=[['难过时','今天又搞砸了，感觉自己什么都做不好。'],['开心时','好事发生了！想第一个告诉你。'],['撒娇时','你就不能哄哄我吗？'],['睡不着','都这么晚了，还是一点睡意都没有。']];
const timeLabel=value=>value?new Date(value).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}):'';
const portrait=id=>CHARACTER_PORTRAITS.find(item=>item.id===id);
const photo=(id,cls='bg',alt='')=>portrait(id)
  ? `<img src="${E(portrait(id).src)}" class="${cls}" alt="${E(alt)}" draggable="false">`
  : `<span class="${cls} portraitPlaceholder" aria-label="形象暂不可用">${icon('user',24)}</span>`;
const avatar=f=>photo(f.art_id,'ava',f.name||'头像');
export const describe=(s,k,v)=>{
  if(v==null||v===''||Array.isArray(v)&&!v.length)return '未填写';
  if(k==='art_id')return portrait(v)?.label||'不可用形象';
  if(k==='voice_id')return s.voices.find(a=>a.voice_id===v)?.label||'音色不可用';
  if(Array.isArray(v))return v.join('、');
  return prefs[k]?.[v]||String(v);
};
export function audioButton(id,label='试听',round=false){
  const exists=id!=null&&/^[a-zA-Z0-9_-]{1,80}$/.test(String(id));
  return btn('listen',icon('voice',17)+'<span>试听</span>','listen'+(round?' roundListen':''),
    'aria-label="'+E(exists?label:'暂无试听')+'" '+(exists?'data-sample="'+E(id)+'"':'disabled'));
}
export function profileRows(s,fields,names=Object.keys(roleLabels)){
  return names.filter(k=>fields[k]!=null&&fields[k]!=='').map(k=>
    '<h4>'+E(roleLabels[k]||k)+'</h4><p class="source">'+E(describe(s,k,fields[k]))+'</p>').join('');
}
function tagBar(s){
  const candidates=Array.from({length:words.length},(_,i)=>words[(4*s.tagPage+i)%words.length]).filter(w=>!s.tags.includes(w));
  const chosen=s.tags.map(w=>tag('tag:'+words.indexOf(w),w+' ×',true)).join('');
  const options=candidates.slice(0,Math.max(2,4-s.tags.length)).map(w=>tag('tag:'+words.indexOf(w),w)).join('');
  return '<div class="shortcuts">'+chosen+(s.tags.length<6?options+ic('moreTags','swap','换一组偏好'):'')+'</div>';
}
export { words };
function discover(s){
  const cards=s.items.map(({fields:p,audio_id},i)=>
    `<article class="print"><button type="button" class="openCard" data-rc="pick:${i}" aria-label="认识${E(p.name)}">${photo(p.art_id)}<span class="captionName"><strong>${E(p.name)}</strong><span>${E(p.age_years)} 岁</span></span><span class="say">${E(p.opening)}</span></button>
    ${audioButton(audio_id,'听'+p.name+'的开场白',true)}</article>`).join('');
  const resume=s.drafts.length||s.imports.length?btn('drafts','继续上次创建 '+icon('next',15),'link'):'';
  const mast=`<header class="brandline">${s.adding?ic('exit','back','退出创建'):'<span class="wordmark">栖语</span>'}
    ${resume||'<span class="step">'+(s.adding?'创建新角色':'03 / 03')+'</span>'}</header>`;
  const input=`<div class="queryBox"><div class="queryTop">${icon('spark',21)}<textarea data-field="query" placeholder="描述你心中的 TA…" rows="1" maxlength="450" aria-label="描述你心中的 TA">${E(s.query)}</textarea>${ic('dictate','mic','语音描述')}</div>
    <div class="queryActions">${btn('example',icon('swap',15)+'示例','link')}${s.flags.generation?btn('polish',icon('spark',15)+'帮我完善','link'):''}${primary('match','帮我找找 '+icon('arrow',16))}</div></div>`;
  const deck=cards?'<div class="prints">'+cards+'</div>':s.started
    ? '<p class="tiny">暂无可选的官方角色。</p>'+btn('reload','重新加载','link')
    : '<div class="loadingText">正在读取角色…</div>';
  const catalog=s.flags.catalog?'<div class="between setTitle"><h2>官方角色</h2>'+
    (s.next||s.cursor?btn('cycle',icon('swap',16)+'换一批','link'):'')+'</div>'+deck:'';
  return page(mast+'<div class="intro"><h1>想遇见怎样的人？</h1>'+ic('options','more','创建选项')+'</div>'+
    (s.flags.catalog||s.flags.generation?input+tagBar(s):'')+catalog,
    primary('custom',icon('plus',19)+'自定义专属角色'),'discover');
}

function matches(s){
  const rows=s.match.matches.map(({fields:f,fits,gaps,audio_id,bio},i)=>
    `<article class="suggestion">
      <button type="button" class="goPick" data-rc="pick:${i}" aria-label="认识${E(f.name)}">
        ${photo(f.art_id,'resultPic')}
        <span class="resultStory"><span class="who"><b>${E(f.name)}</b><small>${E(f.age_years)} 岁 · ${E(f.occupation)}</small></span>
        <span class="why">${E(bio||f.personality)}</span>
        <span class="fitText">${icon('check',15)}${E(fits.join(' · '))}</span>
        ${gaps?.length?'<span class="gapText">待确认 · '+E(gaps.join('、'))+'</span>':''}</span></button>
      <div class="resultTools">${audioButton(audio_id)}${s.flags.generation?btn('adapt:'+i,icon('spark',15)+'按描述调整','link'):''}${btn('pick:'+i,'认识 TA '+icon('next',14),'link')}</div></article>`).join('');
  return page(top('遇见')+
    '<div class="searchSummary">'+icon('spark')+'<p>'+E(s.searched)+'</p>'+ic('revise','pen','修改描述')+'</div>'+
    (s.match.clarify?.length?'<p class="sub">'+E(s.match.clarify.join('，'))+'</p>':'')+
    (rows?'<h2>与你合拍的官方角色</h2><div class="resultList">'+rows+'</div>':
     '<div class="emptyMatch"><h2>还没找到合适的官方角色</h2>'+btn('revise','换个说法','link')+'</div>'),
    s.flags.generation?primary('generate',icon('spark')+'按描述生成全新角色'):'','matches');
}


function editor(s){
  const f=s.form;
  const portraitDraft=f.art_id?f:{...f,art_id:s.arts[0]?.id};
  const edit=(k,ph,n=500)=>area('form.'+k,roleLabels[k],Array.isArray(f[k])?f[k].join('\n'):f[k],ph,2,n);
  const voice=s.voices.find(v=>v.voice_id===f.voice_id);
  const prefChoices=['reply_length','initiative','actions','advice','sharing','tone'].map(k=>
    '<h4>'+roleLabels[k]+'</h4><div class="chips">'+Object.entries(prefs[k]).map(([v,label])=>
      tag('pref:'+k+':'+v,label,String(f[k])===v)).join('')+'</div>').join('');
  const sections=[
    ['详细人格设定','user',edit('personality','有点慢热，很细心')+edit('worldview','TA 的生活与经历')+
      edit('expression_style','说话简短，偶尔调侃')+edit('example_behaviors','每行一条示例，最多 10 条',2010)+edit('opening','自定义开场白，选填')],
    ['关系与相处偏好','heart',field('form.relationship_to_user','你们的关系',f.relationship_to_user,'刚刚认识','text',500)+
      field('form.nickname','TA 怎么称呼你？',f.nickname,'昵称，选填','text',18)+edit('hard_boundaries','每行一条，最多 10 条',2010)+
      edit('taboos','每行一条，最多 20 条',820)],
    ['声音与表达方式','voice',btn('voices',icon('voice',17)+E(voice?.label||'选择试听音色')+icon('next',15),'wide')+prefChoices]
  ];
  const folds=sections.map(([label,key,body],i)=>`<section class="fold ${s.expanded===i?'expanded':''}">
    ${btn('expand:'+i,icon(key,18)+label+icon('next',17),'wide','aria-expanded="'+(s.expanded===i)+'"')}
    ${s.expanded===i?'<div class="foldBody">'+body+'</div>':''}</section>`).join('');
  const oc=!s.editing&&s.flags.oc_import?btn('oc',icon('upload',16)+'导入 OC','link ocEntry'):'';
  const offer=s.incoming&&s.incoming!==s.brief?btn('reuse','带入刚才的描述','link'):btn('briefExample','试试示例','link');
  const imported=s.draft?.origin==='oc'&&s.manualId===s.draft.draft_id;
  const assist=s.flags.generation&&!imported?btn('complete',icon('spark',18)+'AI 帮我完善','link'):'';
  const refine=imported?'<p class="sub">已审核的原文需重新导入才能修改。</p>':s.assisted?'<div class="assistNote">'+icon('check',15)+'已接受补全'+(s.flags.adjustment?btn('refine','一句话调整 '+icon('next',15),'link'):'')+'</div>':'';
  return page(top(s.editing?'调整角色':'自定义角色','back',oc)+`
    <div class="briefHead between"><h3>你心里的 TA 是什么样？</h3>${offer}</div>
    <div class="briefBox"><textarea data-field="brief" aria-label="角色描述" rows="3" maxlength="1300" placeholder="比如，在杭州开花店的姐姐，养了一只猫，偶尔毒舌，但特别护短。">${E(s.brief)}</textarea>
    <div class="between">${assist}${ic('dictateBrief','mic','语音填写')}</div></div>${refine}
    <div class="editIdentity">${btn('art',avatar(portraitDraft)+icon('photo',18),'avatarBtn','aria-label="选择角色形象"')}
    <label class="pickName">名字<div><input data-field="form.name" placeholder="给 TA 起个名字" maxlength="15" value="${E(f.name)}">${ic('random','dice','随机名字')}</div></label></div>
    <div class="whoFields"><div><h4>性别</h4>${tag('gender:male','男',f.gender==='male')}${tag('gender:female','女',f.gender==='female')}</div>
    ${field('form.age_years','年龄',f.age_years,'18+','number')}${field('form.occupation','身份',f.occupation,'如，花店店主','text',32)}</div>
    <div class="folds">${folds}</div>
    <div class="between"><span class="rcSaving">草稿保存 24 小时，仅自己可见</span>${btn('save','保存草稿','link')}</div>`,
    primary('preview','预览我的角色'),'custom editor');
}

function importPage(s){
  return page(top('导入已有角色')+headline('把 TA 的故事放在这里','支持粘贴原创设定，或已获得授权的角色资料。')+
    area('source','角色设定',s.source,'姓名、背景、性格、说话方式……',10,8000)+
    '<div class="between tiny"><span>通过权利审核后才可使用</span><span data-count>'+s.source.length+'/8000</span></div>'+
    check('ocRights','我确认内容为原创或已获授权',s.ocRights),
    primary('submitOC','提交权利审核'),'oc');
}
const reviewStates={REVIEW_REQUIRED:'审核中',PENDING:'审核中',REJECTED:'审核未通过',APPROVED:'审核通过',EXPIRED:'资料已过期',REVOKED:'授权已撤销',APPEALED:'申诉审核中'};
function reviewPage(s){
  const r=s.review;
  const fields=s.draft?.fields;
  const confirmed=s.flags.oc_import&&r.state==='APPROVED'&&s.draft?.import_ref===r.import_id;
  const checks=confirmed?s.approved.map((k,i)=>check('approve.'+i,E(roleLabels[k]||k)+' · '+E(describe(s,k,fields[k])),s.approve[i])).join(''):'';
  return page(top('角色设定审核')+headline(reviewStates[r.state]||'等待审核结果')+
    (confirmed?'<p class="sub">请逐项确认通过审核的设定。</p>'+checks:
      '<p class="sub">'+E(r.message||'可以先返回，之后从创建页查看进度。')+'</p>'+btn('refreshOC','刷新进度','link')+
      (r.state==='REJECTED'?btn('appeal','申请复核','link'):'')+
      (s.flags.oc_import&&r.state==='APPROVED'?btn('openOC','查看设定','primary'):'')),
    confirmed?primary('confirmOC','确认设定并预览'):primary('discover','返回选人'),'review');
}

function preview(s){
  const d=s.draft,f=d.fields,v=s.voices.find(a=>a.voice_id===f.voice_id);
  // One voice can be shared by several cards. A card's opening is never
  // interchangeable with another character's voice sample.
  const audio=d.template_ref&&d.original_voice!==false?d.audio_id:v?.audio_id;
  const origin=d.origin==='official'&&d.last_adjustment?'专属版本':roleOrigins[d.origin];
  const actions=(s.flags.rehearsal?primary('trial',icon('chat',18)+(s.trial?'继续试聊':'先试聊')):'')+
    btn('start','开始聊天 '+icon('arrow',16),s.flags.rehearsal?'secondary':'primary');
  const editing=d.origin!=='oc'&&d.origin!=='official'&&!s.trial;
  const controls=editing?ic('edit','pen','编辑档案'):ic('options','more','创建选项');
  return page(top(d.origin==='official'?'认识 '+f.name:'专属角色预览','back',controls)+`
    <div class="landscape">${photo(f.art_id,'bg',f.name)}${btn('art',icon('photo',16)+'换形象','glass')}${audioButton(audio,d.original_voice&&s.card?.fields.opening===f.opening?'试听开场白':'试听音色样本')}</div>
    <div class="between nameRow"><h2>${E(f.name)}</h2><span>${E(f.age_years)} 岁 · ${E(f.occupation)}</span><small class="origin">${E(origin)}</small></div>
    <div class="traits">${(d.tags||[]).map(E).join('<i></i>')}</div>
    <p class="bio">${E(d.bio||f.personality||f.worldview)}</p>
    <div class="firstWords"><div class="between"><b>${s.trial?'试聊开场白':'TA 的开场白'}</b>${btn('scenes','更多场景'+icon('next',14),'link')}</div>
    <p>${E(s.trial?.opening||f.opening)}</p></div>
    <div class="profilePrefs">
    ${btn('relationship',icon('heart',17)+'关系与称呼<span>'+E([f.relationship_to_user||relations[0],f.nickname].filter(Boolean).join(' · '))+'</span>'+icon('next',15),'wide')}
    ${btn('voices',icon('voice',17)+'试听音色<span>'+E(v?.label||'文字模式')+'</span>'+icon('next',15),'wide')}
    </div>
    <div class="between extras">${btn('profile','完整设定','link')}
    ${d.last_adjustment?btn('undo',icon('undo',16)+'撤销调整','link'):''}
    ${d.origin==='generated'&&s.flags.generation?btn('reroll',icon('restart',16)+'换一版','link'):''}
    ${s.flags.adjustment?btn('refine',icon('spark',17)+'调整 TA','link'):''}</div>`,
    `<div class="between"><span class="rcSaving">草稿保存至 ${E(new Date(d.expires_at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}))}${s.flags.rehearsal&&!s.trial?' · 试聊最多 30 分钟':''}</span>${btn('renew','保存草稿','link')}</div>`+
    '<div class="row">'+actions+'</div>','preview');
}

export function introBubble(text,user=false,cls='',carriedId){
  const copy=carriedId?'<button type="button" class="message-copy rcManage" data-action="role-intro-delete" data-item="'+E(carriedId)+'" title="管理这条带入记录">'+E(text)+'</button>':'<span class="message-copy">'+E(text)+'</span>';
  return '<article class="message '+(user?'me':'ai')+' '+cls+'"><div class="bubble'+(user?' self':'')+'">'+copy+'</div></article>';
}
export function suggestions(replyList,formal=false){
  return '<div class="live-first-replies" role="group" aria-label="选一句，编辑后发送">'+replyList.map((v,i)=>
    '<button type="button" '+(formal?'data-action="role-reply" data-reply="'+i+'"':'data-rc="reply:'+i+'"')+'>'+E(v)+'</button>').join('')+'</div>';
}
function chat(s){
  const r=s.trial,f=s.draft.fields;
  const turns=r.turns.map(t=>introBubble(t.user_text,true)+introBubble(t.assistant_text)).join('');
  const tools=s.flags.adjustment?btn('refine',icon('spark',16)+'调整 TA','tweak')+
    ['更主动','回复短些','少讲道理'].map((v,i)=>btn('tune:'+ [1,3,4][i],v,'tweak')).join(''):'';
  const undo=s.draft.last_adjustment?'<div class="trialChange">'+btn('undo',icon('undo',14)+' 撤销上次调整')+'</div>':'';
  const pending=s.sending?introBubble(s.sending,true)+'<div class="date-rule" role="status">正在回复…</div>':'';
  const failed=s.sendFailed?'<div class="trialChange">'+btn('failed','取回未发送的上一句')+'</div>':'';
  const available=r.remaining>0;
  const hint=available?'剩 '+r.remaining+' 轮 · '+timeLabel(r.expires_at)+' 前可继续':'试聊已达上限，仍可开始正式聊天';
  const composer=available?`<div class="composer-wrap"><div class="composer">
     <textarea aria-label="试聊消息" data-field="message" rows="1" maxlength="2000" placeholder="和${E(f.name)}说点什么…" autocomplete="off">${E(s.message)}</textarea>
     ${btn('send',icon('send',24),'icon-btn send','aria-label="发送"')}</div></div>`:'';
  return `<section class="screen qiyu-prototype app-screen apricot-chat paper tryChat">
    ${photo(f.art_id,'companion-backdrop')}
    <div class="tryHead">${ic('back','back','回到角色预览')}${btn('profile',avatar(f)+'<span class="tryName"><b>'+E(f.name)+'</b><small>试聊中</small></span>','tryProfile')}${btn('start','就选 TA '+icon('arrow',15),'keepBtn')}</div>
    <div class="chat-scroll messages"><div class="date-rule">试聊不会写入长期记忆</div><div class="trialLimit">${E(hint)}</div>
       <section aria-label="对话消息" aria-live="polite">${introBubble(r.opening)}${turns}${pending}</section>
       ${!turns&&!pending&&available?suggestions(s.replies):''}</div>
    <div class="bottom-dock">${failed}${undo}${tools?'<div class="liveTools">'+tools+'</div>':''}${composer}</div></section>`;
}
export function rolePage(s){
  if(s.page==='chat')return chat(s);
  if(s.page==='formal')return '';
  return '<div class="rcPanel">'+({discover,matches,editor,oc:importPage,review:reviewPage,preview})[s.page](s)+'</div>';
}
export function roleSheet(s){
  const {title,body,locked}=s.sheet;
  return `<div class="scrim"><section class="rcSheet" role="dialog" aria-modal="true" aria-labelledby="rc-title" tabindex="-1">
    <i class="handle"></i><div class="between rcSheetTop"><h2 id="rc-title">${E(title)}</h2>${locked?'':ic('dismiss','close','关闭')}</div>${body}
  </section></div>`;
}
export function sceneView(s,i){
  const generic=['听起来今天很不容易。想说的话，我在听。','真好！最开心的是哪一刻？','好呀，想让我怎么哄你？','我陪你聊几句，困了就去睡吧。'];
  const lines=s.draft.fields.scenes||generic;
  return '<div class="sample"><div class="sceneChips">'+scenes.map(([title],n)=>tag('scene:'+n,title,n===i)).join('')+
    '</div><div class="bubble self">'+E(scenes[i][1])+'</div><div class="bubble">'+E(lines[i]||'暂时没有这个场景的示例。')+'</div></div>'+
    '<p class="tiny">'+(lines===generic?'通用示例，实际回复以试聊为准':'情境示例')+'</p>'+(s.flags.rehearsal?primary('trial',s.trial?'继续试聊':'先试聊'):'');
}
export function reviewSummary(state){return reviewStates[state]||'审核进度'}
