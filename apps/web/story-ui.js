// Server-owned fiction. Unsent drafts only live for the current page, character and run.
const base = '/story-runs';
const encode = encodeURIComponent;
const meta = {
  ticket: ['都市奇幻', '10–15', 4, '同来避雨的读者', '奇遇、未寄出的心事'],
  island: ['合作悬疑', '12–18', 3, '同行调查者', '海岛夜景、轻悬疑'],
  photo: ['平行人生', '8–12', 2, '初次见面的陌生人', '初识、共同创作']
};
const states = {PAUSED:'已暂停', ACTIVE:'演绎中', COMPLETED:'已完结', CANCELLED:'已结束', EXPIRED:'已到期', INVALIDATED:'已停用'};
const failures = {
  VERSION_CONFLICT:'进度已经更新，请核对最新一幕。',
  DAY_CHANGED:'日期已变更，本轮未生成。请核对今天的可用次数。', PROCESS_INTERRUPTED:'服务已重启，本轮未提交，也没有扣除次数。',
  WORK_REVISION_CONFLICT:'作品已更新，草稿仍可修改。', TURN_NOT_EDITABLE:'这句已不能修改，请重新查看进度。',
  ACTION_NOT_AVAILABLE:'这项行动暂时不可用。', PROPOSAL_STALE:'这次选择已过期，请重新选择。',
  ALIAS_STALE:'称呼发生变化，请重新核对。', GRANT_REQUIRED:'请先核对剧场授权。', STORY_EXPIRED:'这份存档已到期。',
  ACTIVITY_ALREADY_ACTIVE:'这位搭档还有未结束的活动。请先继续或结束原活动。',
  USAGE_LIMIT:'今天的生成额度已用完，可以继续点选免生成行动。', BUDGET:'本次体验额度已用完，可以继续点选免生成行动。',
  PENDING:'上次调用的结果尚未核清，本次没有发送。',
  GENERATION_CONSENT_REQUIRED:'这次回应需要生成，请确认后再发送。',
  REVIEW_UNAVAILABLE:'暂时无法审核文字。这次没有提交，请稍后再试。', BLOCKED:'这段内容无法通过审核，请调整后再试。',
  INVALID_INPUT:'这项输入不可用，请调整后重试。', CANCELLED:'已停止，本轮没有提交。', TIMEOUT:'回应超时，请先核对进度。',
  INVALID_CANDIDATE_FACT:'台词与本幕事实不符，该轮未提交。', PROVIDER_UNAVAILABLE:'搭档暂时无法回应，可以先点选行动。',
  UNKNOWN:'结果尚在核对，请勿重复发送。', NOT_FOUND:'未查到此次请求，已保留草稿。',
  FEATURE_NOT_ENABLED:'文字互动权限未开启。仍可浏览剧目和管理已有存档。',
  PERSONA_CHANGED:'搭档资料有变化。请结束这局并按最新资料重新开演。',
  NOT_REVISABLE:'这句会改变剧情，请在本幕单独提出。', PROPOSAL_EXPIRED:'选择已过期，请重新核对。',
  CONTENT_WITHDRAWN:'当前剧目已撤回。', EXPIRED:'本局存档已到期。', IMPACT_CHANGED:'删除范围已变，请重新预览。',
  INVALID_ALIAS:'请用 1 至 24 个中英文字符、数字或间隔号。'
};
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date = value => value && Number.isFinite(new Date(value).valueOf()) ? new Date(value).toLocaleDateString('zh-CN') : '待确认';
const mode = m => m === 'FREE' ? '自由演绎' : '引导演绎';
const running = r => r && ['ACTIVE','PAUSED'].includes(r.state);
const valid = (text, max=500) => text.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'').length > 0 && [...text.trim()].length <= max;
const art = id => `<span class="st-art st-${Object.hasOwn(meta,id) ? id : 'ticket'}" aria-hidden="true"></span>`;
const svgPaths = {
  right:'M9 6l6 6-6 6', down:'M6 9l6 6 6-6', close:'M6 6l12 12M6 18L18 6', check:'M5 12l5 5L20 7',
  info:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5M12 8h.01',
  shield:'M12 2c3 2 5 3 8 3v7a9 9 0 0 1-8 10 9 9 0 0 1-8-10V5c3 0 5-1 8-3ZM9 12l2 2 4-4',
  shelf:'M3 4h4v16H3zM10 4v16h4V4zM17 4l5 15-3 1-5-15z',
  play:'M6 3l14 9-14 9z', pause:'M8 5v14M16 5v14', stop:'M6 6h12v12H6z',
  moon:'M20 13A9 9 0 1 1 11 4a7 7 0 0 0 9 9Z',
  sun:'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1',
  spark:'M12 2l2 8 8 2-8 2-2 8-2-8-8-2 8-2zM19 3v4m-2-2h4', bag:'M4 8h16l1 13H3zM8 10V6a4 4 0 0 1 8 0v4',
  restart:'M3 4v7h7M3 11a9 9 0 1 1 3 8', trash:'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  book:'M6 3h12v18l-6-4-6 4z', pen:'M4 16L17 3l4 4L8 20l-5 1zM14 6l4 4', fork:'M6 20V4m-3 3 3-3 3 3m-3 8 5-6h8m-3-3 3 3-3 3M3 20h7',
  dots:'M12 5h.01M12 12h.01M12 19h.01', download:'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  back:'M15 6l-6 6 6 6', plus:'M4 12h16M12 4v16', send:'M3 3l18 9-18 9 4-9z',
  more:'M5 12h.01M12 12h.01M19 12h.01', map:'M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2zM9 3v16m6-14v16',
  chat:'M21 11a9 8 0 1 1-15 6L3 20l1-6a9 8 0 1 1 17-3Z'
};
const icon = (id,size=20) => `<svg aria-hidden="true" viewBox="0 0 24 24" width="${size}" height="${size}" fill="${['play','stop'].includes(id)?'currentColor':'none'}" stroke="currentColor" stroke-width="${['dots','more'].includes(id)?4:1.7}" stroke-linecap="round" stroke-linejoin="round"><path d="${svgPaths[id]}"/></svg>`;
const control = (id,html,label='',cls='',value='',attrs='') =>
  `<button type="button" class="${cls}" data-story="${id}" data-value="${esc(value)}" ${label?`aria-label="${esc(label)}"`:''} ${attrs}>${html}</button>`;
const btn = (id,label,value='',cls='',attrs='') => control(id,esc(label),'',cls,value,attrs);
const primary = (id,label,value) => btn(id,label,value,'st-primary');
const row = (...items) => `<div class="st-row">${items.join('')}</div>`;
const picked = (id,label,value,current) => btn(id,label,value,'st-pick',`aria-pressed="${current === value}"`);
const avatar = src => `<img alt="" src="${esc(src)}" class="st-face">`;
const hint = text => `<p class="st-hint">${esc(text)}</p>`;
const scroll = html => `<div class="st-scroll">${html}</div>`;
const shortTitle = b => b.title.split('·')[0].trim();
const shortDate = value => value ? new Date(value).toLocaleDateString('zh-CN',{month:'long',day:'numeric'}) : '';
const optRow = (action,mark,label,caption='',cls='',value='') => control(action,
  icon(mark,21)+`<span>${esc(label)}${caption?`<small>${esc(caption)}</small>`:''}</span>`+icon('right',17),'','st-link-row '+cls,value);
const opts = {archive:'故事存档',cards:'纪念卡',entries:'剧情手记'};
const pollSeconds = [1,3,5,7,9,10,13,16,20];
const title = id => Object.hasOwn(opts,id) ? opts[id] : '';
const codeOf = e => e?.payload?.error?.code || e?.payload?.code || e?.error_code;
const fallback = code => failures[code] || '这次回应未能提交。请检查进度，或改选免生成行动。';

export function createStory({api:request,uuid,name,characterId,portrait,roles,active,leave,switchTo,host=window.qiyuStoryHost||{}}) {
  const lifetime = new AbortController();
  const api = (url,options) => request(url,{...options,signal:lifetime.signal});
  const root = document.createElement('section');
  root.className = 'story-root';
  root.setAttribute('aria-live','off');
  root.setAttribute('aria-label','栖语剧场');
  const view = document.createElement('div');
  view.className = 'st-view';
  const announcer = document.createElement('span');
  announcer.className = 'st-reader';
  announcer.setAttribute('role','status');
  root.append(view,announcer);
  const query = '?character_id=' + encode(characterId);
  let screen = 'catalog', popup = '', catalog, runs = [], book, run, ending, actor, style, group, expanded;
  let line = '', kind = 'SAY', editor = '', selected = new Set(), entry, issue = '', confirm, impact;
  let pending, timer, op = 0, busy = false, alive = true, lastScreen = '', returnFocus;
  const current = () => alive && active();
  const path = (suffix='') => base + '/' + encode(run.run_id) + suffix;
  const get = (suffix='') => api(path(suffix));
  const post = (url,body,key=uuid()) => api(url,{method:'POST',idempotent:key,body});
  const localLabel = a => a?.state==='PENDING' ? '体验额度待核' :
    a ? '体验最多剩 '+Number(a.remaining)+' 次' : '';
  const notice = () => (catalog?.live ? 'AI 虚构演绎 · 真实模型' : 'AI 虚构演绎 · 离线体验') +
    (catalog?.local_allowance ? ' · '+localLabel(catalog.local_allowance) : '');
  const glyph = id => host.icon?.(id) || icon(id);
  const shortcut = (cls='') => host.hideEnabled?.() ? control('hide',glyph('hide'),'一键隐藏','st-hit '+cls) : '';
  const night = () => host.night?.() ?? document.documentElement.dataset.qyTheme==='night';
  const dock = (active='story') => host.nav?.(active) || '';
  const header = (previous,label,actions='') => `<header class="st-header">${control(previous,glyph('back'),'返回','app-back')}
    <h1>${esc(label)}</h1><div>${actions}${shortcut()}</div></header>`;
  const player = () => control('roles',avatar(portrait)+`<strong>${esc(name)}</strong>`+icon('down',15),'选择出演角色，当前'+name,'st-player');
  const safe = () => btn('help','帮助与举报');
  const menuButton = () => control('menu',icon('dots'),'故事菜单','st-hit');
  const strip = (r,label) => `<div class="st-strip">${art(r.content_id)}<b>${esc(label)}</b></div>`;
  const summary = r => control('read',`<span class="st-tile">${art(r.content_id)}</span>
    <span><strong>继续${esc(shortTitle(r))}</strong><small>第 ${esc(r.stage)} 幕 · ${esc(r.scene)}</small></span>`+icon('play',17),'','st-summary',r.run_id);

  function archive(){
    const list=runs.filter(r=>screen==='entries'?r.journal_count>0:screen==='cards'?r.card:true);
    const entries=list.map(r=>`<article class="st-card st-record">
      <div class="st-picture">${art(r.content_id)}<span>${esc(name)} · ${shortDate(r.completed_at||r.created_at)}</span></div>
      <div><small>${esc(shortTitle(r))}　·　${esc(states[r.state])}</small>
      <h3>${esc(r.ending?.title||r.scene)}</h3>
      ${r.ending?hint(r.ending.text):''}
      <small>第 ${esc(r.stage)} 幕${r.journal_count?'　·　手记 '+Number(r.journal_count):''}　·　${date(r.expires_at)} 到期</small>
      <div class="st-inline">${btn('read',screen==='entries'?'查看手记':r.ending?'查看结局':running(r)?'继续演绎':'回看记录',r.run_id,'st-link')}
      ${control('record',icon('dots'),'故事与记录','st-hit',r.run_id)}</div></div></article>`).join('');
    return scroll(`<div class="st-inline st-memory"><h1>平行世界</h1><div>${control('roles',`<span>${esc(name)}</span>`+icon('down',15),'切换搭档','st-link')}${shortcut()}</div></div>
      <div class="st-tabs">${Object.entries(opts).map(([id,label])=>picked('tab',label,id,screen)).join('')}</div>`+
      (entries || `<div class="st-empty">${icon('shelf',36)}<h2>暂时没有${title(screen)}</h2>${btn('catalog','去选剧','','st-link')}</div>`))+dock('memory');
  }

  function directory() {
    const theme = !shortcut() && host.toggleTheme ? control('theme',icon(night()?'sun':'moon'),'切换日夜模式','st-hit') : '';
    const bar = header('exit','栖语剧场',theme+(catalog?control('info',icon('info',24),'体验说明','st-hit'):''));
    if (!catalog) return bar+scroll(issue ? btn('refresh','重新读取') : hint('正在读取剧目…'));
    if (title(screen)) return archive();
    const first=catalog.catalog.find(b=>b.content_id==='ticket') || catalog.catalog[0];
    const others=catalog.catalog.filter(b=>b!==first);
    const intro=`<div class="st-inline st-actors">${player()}${control('permissions',icon('shield',16)+'用途与授权','','st-link')}</div>`;
    const cards=others.map(b=>{
      const [genre,time,count]=meta[b.content_id]||[];
      return control('preview',`<span class="st-thumb">${art(b.content_id)}<span>${esc(genre)}</span></span>
        <strong>${esc(b.title)}</strong><small>${esc(time)} 分钟　·　${esc(count)} 个结局</small>`,'','st-little',b.content_id);
    }).join('');
    let featured='';
    if(first){
      const [genre,time]=meta[first.content_id]||[];
      featured=control('preview',`${art(first.content_id)}<span class="st-spot"><span>${esc(genre)}　·　${esc(time)} 分钟</span>
        <strong>${esc(shortTitle(first))}</strong>${esc(first.description)}</span><span class="st-play">${icon('play',19)}</span>`,first.title,'st-cover',first.content_id);
    }
    return bar+scroll(intro+runs.filter(running).map(summary).join('')+(featured||hint('当前暂无可演绎的剧目。'))+
      `<div class="st-inline st-more"><h2>${cards?'更多故事':'故事存档'}</h2>${control('archive',icon('shelf',16)+'我的故事'+icon('right',14),'','st-link')}</div>
      <div class="st-pair">${cards}</div><div class="st-stamp">${icon('spark',13)}${esc(notice())}</div>`)+dock();
  }

  function preview() {
    const [genre,time,count,partner,mood] = meta[book.content_id] || [];
    const open = runs.find(running);
    const identity = book.player_roles.length>1 ? `<div class="st-toggle">${book.player_roles.map(id => picked('identity',id,id,actor)).join('')}</div>` : esc(actor);
    return header('catalog','故事预览') + scroll(`
      <div class="st-cover st-poster">${art(book.content_id)}
        <div class="st-spot"><span>${esc(genre)}　·　${esc(time)} 分钟　·　${esc(count)} 个结局</span>
        <strong>${esc(book.title.replace('·',' · '))}</strong></div></div>
      <p class="st-intro">${esc(book.description)}</p><small class="st-fine">${icon('info',16)}${esc(mood)}</small>
      <div class="st-card st-casting">
        <div class="st-inline"><b>共同出演</b>${player()}</div><small>${esc(name)}扮演${esc(partner)}</small>
        <div class="st-inline"><b>你的身份</b>${identity}</div>
        <div class="st-inline"><b>演绎方式</b>${control('styles',mode(style)+icon('down',15),'选择演绎方式，当前'+mode(style),'st-link')}</div>
      </div><small class="st-fine">${icon('shield',17)}AI 虚构演绎，独立存档，不写入日常记忆。</small>
      ${hint(notice()+(catalog.expires_at ? ' · 新局保存至 '+date(catalog.expires_at):''))}
      ${open ? hint('这位搭档还有一局未结束，请先处理已有进度。')+summary(open) : ''}
    `) + `<footer>${open ? primary('read','查看进行中的故事',open.run_id)
      : catalog.text_enabled!==true ? hint(failures.FEATURE_NOT_ENABLED) : primary('start','和'+name+'开始')}</footer>`;
  }

  function history() {
    const voice=control('voice',icon('play',16),'播放这句对白','st-voice','','aria-pressed="false"');
    return run.lines.map((item,i) => {
      const who = ['ta','me','gesture','sys'].includes(item.who) ? item.who : 'sys';
      if (who==='gesture' && run.lines[i+1]?.who==='ta') return '';
      const gesture=who==='ta' && run.lines[i-1]?.who==='gesture' ?
        `<em data-index="${i-1}" tabindex="-1">（${esc(run.lines[i-1].text.replace(/^[（(]|[）)]$/g,''))}）</em>`:'';
      return `<div class="st-msg st-${who}" data-index="${i}" tabindex="-1">${who==='ta'?voice:''}${gesture}<p>${esc(item.text)}</p></div>`;
    }).join('');
  }

  function compose() {
    if (run.state==='COMPLETED') return `<footer>${primary('ending','查看结局')}</footer>`;
    if (run.state==='CANCELLED') return `<footer>${primary('catalog','回到剧场')}</footer>`;
    if (!pending) {
      if (!catalog.text_enabled) return `<footer>${hint(failures.FEATURE_NOT_ENABLED)}</footer>`;
      if (catalog.decision !== 'ACCEPT') return `<footer>${primary('permissions','核对授权')}</footer>`;
      if (run.blocked_source_id) return `<footer>${btn('read','前往原线核对原文使用许可',run.blocked_source_id)}</footer>`;
      if (run.reuse_blocked) return `<footer>${primary('reuse','允许继续使用本局原文')}</footer>`;
      if (run.state==='PAUSED') return `<footer>${primary('resume','继续演绎')}</footer>`;
      if (run.state!=='ACTIVE') return '';
      if (run.proposal) return `<footer class="st-decision"><h2>${esc(run.proposal.label)}</h2><p>${esc(run.proposal.effect)}</p>
        ${row(btn('decline','取消'),primary('confirm','确认'))}</footer>`;
    }
    const options = run.options.slice(group*3,group*3+3);
    const actions = expanded && !pending && options.length ? `<div class="st-options">
      ${options.map(o=>control('choose',esc(o.label)+(o.generation_ceiling?' · 生成 1 次':'')+icon('right',17),'','',o.option_ref)).join('')}</div>` : '';
    const pill=(id,text)=>control(id,'<span>'+esc(text)+'</span>');
    const tools=pending ? (pending.unknown?pill('check','重新核对'):'')+pill('stop','停止回应') :
      (options.length?pill(expanded?'collapse':'expand',expanded?'收起行动':'展开行动'):'')+
      (expanded && run.options.length>3?pill('group','换一组'):'')+pill('clues','线索')+pill('advance','让 TA 推进')+
      (run.work?pill('work',run.work.label):'');
    const selected=kind==='SAY';
    return `<footer class="st-dock">${actions}<div class="st-pills">${tools}</div>
      <div class="st-compose">${control('menu',glyph('plus'),'更多剧情操作')}
      ${btn('kind',selected?'说话':'动作','','','aria-label="切换说话或动作" aria-pressed="'+!selected+'"')}
      <textarea rows="1" data-story-text="line" aria-label="剧情输入" placeholder="${selected?'和'+esc(name)+'说点什么…':'描述你的动作…'}" ${busy||pending?'readonly':''}>${pending?.clearLine?'':esc(line)}</textarea>
      ${pending?control('stop',icon('stop'),'停止生成','st-send'):control('send',glyph('send'),'发送','st-send')}</div>${dock()}</footer>`;
  }

  function stage() {
    const activeRun=run.state==='ACTIVE';
    const writable=activeRun && !run.proposal && !pending && catalog.text_enabled && catalog.decision==='ACCEPT' && !run.reuse_blocked && !run.blocked_source_id;
    const actorButton=control('clues',avatar(portrait)+`<span>${esc(name)}<small>${esc(shortTitle(run))} · 虚构剧情</small></span>`,'查看剧情进度','st-name');
    const pause=activeRun && !pending ? control('pause',icon('pause'),'暂停','st-glass') : control(running(run)?'leave':'catalog',glyph('back'),'返回','st-glass');
    const menu=control('menu',glyph('more'),'故事菜单','st-glass');
    const tools=writable || pending ? pause+(shortcut('st-glass')||menu) : pause+menu+shortcut('st-glass');
    const stamp=control(writable?'mode':'clues',`<small>第 ${esc(run.stage)}${run.local_allowance?' / '+esc(run.total):''} 幕${run.local_allowance?' · '+esc(localLabel(run.local_allowance)):''}</small><i></i>${esc(run.scene)}`,
      writable?'切换演绎方式，当前'+mode(run.play_mode):'查看线索','st-scene');
    const edits=writable&&run.editable_turn?row(btn('retry','换个回应'),btn('edit','改上一句')):'';
    const goal=writable && run.play_mode==='GUIDED' && run.goal?`<div class="st-msg st-sys">${esc(run.goal)}</div>`:'';
    const status=pending?(pending.text?`<div class="st-msg st-me">${esc(pending.text)}</div>`:'')+
      `<div class="st-msg st-sys">${pending.unknown?'正在核对结果':'正在回应…'}</div>`:
      !activeRun?`<div class="st-msg st-sys">${esc(states[run.state])}</div>`:'';
    return `<div class="st-wall"><img alt="" src="${esc(portrait)}"></div>
      <header class="st-film-head">${actorButton}${tools}</header>
      <div class="st-scroll st-log" tabindex="0" aria-label="故事记录">${stamp}${history()}${edits}${goal}${status}</div>`+compose();
  }

  function finale() {
    const card = ending?.ending || run.ending;
    const quote = run.lines.findLast(l=>l.who==='ta');
    const count=meta[run.content_id]?.[2];
    return header('catalog','故事落幕',menuButton()) + scroll(`
      <article class="st-card st-ending"><div class="st-picture">${art(run.content_id)}
        <span>${esc(shortTitle(run))} · ${ending?.count && count?'已体验 '+Number(ending.count)+' / '+count+' 个结局':'结局'}</span></div>
      <div><h2>${esc(card?.title)}</h2><p>${esc(card?.text)}</p>
      ${quote ? `<blockquote>${esc(quote.text)}</blockquote>` : ''}
      <div class="st-by">${avatar(portrait)}和${esc(name)}一起<span>${shortDate(run.completed_at)}</span></div></div></article>
      <div class="st-pair">${run.card ? hint('纪念卡已保存') : control('save',icon('book',17)+'保存纪念卡')}
      ${control('journals',icon('pen',17)+'写剧情手记')}</div>
      ${run.blocked_source_id ? btn('read','前往原线核对原文使用许可',run.blocked_source_id) :
        run.reuse_blocked ? catalog.decision==='ACCEPT' ? btn('reuse','恢复本局原文使用') : btn('permissions','核对授权') :
        run.checkpoint_ref ? control('fork',icon('fork',17)+'从分歧处另开一条线','','st-primary') : ''}
      <div class="st-inline st-links">${btn('review','完整回顾')}${btn('catalog','换个故事')}${btn('chat','回到私聊')}</div>
      <div class="st-stamp">AI 虚构剧情 · ${date(run.expires_at)} 到期</div>`);
  }

  function editorForm() {
    const cfg = popup==='edit' ? ['改上一句','重新回应'] :
      popup==='alias' ? ['给'+run.alias_target.label+'取个称呼','预览约定'] :
      popup==='journal' ? ['写剧情手记','保存手记'] :
      run.work.kind==='SHARE_NOTE' ? ['私密纸条','让 TA 看'] :
      run.work.kind==='WRITE_CAPTION' ? ['照片说明','确定说明'] : [run.work.label,'写好寄语'];
    const sources = popup==='journal' ? '<fieldset><legend>选择本局 1 至 10 段原文</legend>' +
      run.lines.filter(l=>l.message_id && (!entry || selected.has(l.message_id))).map(item=>`<label><input type="checkbox" data-source="${esc(item.message_id)}" ${selected.has(item.message_id)?'checked':''} ${entry?'disabled':''}><span>${esc(item.text)}</span></label>`).join('') + '</fieldset>' : '';
    return `<h2>${esc(cfg[0])}</h2>${sources}
      ${popup==='work' && run.work.kind==='SHARE_NOTE' ? hint('纸条仅暂存在此页，点「让 TA 看」后才会提交。') : ''}
      ${popup==='alias' ? hint('确认后在本局记录这条称呼，最多 24 个字。') : ''}
      <textarea rows="4" aria-label="${esc(cfg[0])}" data-story-text="editor" placeholder="${popup==='journal'?'另写你的感想…':'写在这里…'}">${esc(editor)}</textarea>
      ${primary('submit',cfg[1])}${popup==='work' ? btn('improvise',(run.work.kind==='SHARE_NOTE'?'递出纸条':'写好')+'并请 TA 即兴回应 · 生成 1 次') : ''}`;
  }

  function panel() {
    if (!popup) return '';
    if (popup==='roles') return '<h2>选择出演角色</h2>'+hint('选择一位搭档，各自的进度分开保存。')+
      roles.map(c=>control('switch',(c.portrait?avatar(c.portrait):'')+`<span>${esc(c.name)}</span>`+
        icon(c.id===characterId?'check':'right',18),'','st-link-row',c.id,`aria-pressed="${c.id===characterId}"`)).join('');
    if (popup==='info') return '<h2>体验说明</h2>'+hint(notice())+
      '<p>点幕次或故事菜单中的「演绎方式」切换引导和自由。你可以说话、描述动作，也可以只选行动。即兴回复与普通聊天共用额度。</p>'+
      optRow('permissions','shield','用途与授权')+optRow('help','info','安全与帮助');
    if (popup==='styles') {
      const value=screen==='preview'?style:run.play_mode;
      return '<h2>演绎方式</h2>'+['GUIDED','FREE'].map(m=>control('style',icon(m==='FREE'?'chat':'map')+
        `<span><b>${mode(m)}</b><small>${m==='FREE'?'收起行动建议。搭档跟着你的节奏回应，想听建议时再点「让 TA 推进」。':'展开行动建议。卡住时，搭档会给你一点提示。'}</small></span>`+
        icon(value===m?'check':'right',18),'','st-link-row st-mode',m,`aria-pressed="${m===value}"`)).join('')+
        hint('可以随时切换，已发生的事不会改变。');
    }
    if (popup==='resume') return '<h2>继续上次的故事</h2>'+strip(run,shortTitle(run))+
      `<h3>第 ${esc(run.stage)} 幕 · ${esc(run.scene)}</h3><p>${esc(run.facts.at(-1)||run.lines[0]?.text)}</p>`+
      hint(run.goal)+hint(name+'与你共同出演 · 你的身份是'+run.player_role+' · '+date(run.expires_at)+' 到期')+
      primary('resume','继续演绎')+optRow('review','book','回看记录')+optRow('end','stop','结束本局','','st-danger');
    if (popup==='grant' || popup==='permissions') {
      const allowed = catalog.decision==='ACCEPT';
      return '<h2>'+(popup==='grant'?'开始前，先约定一下':'剧情与隐私')+'</h2><p>这里是 AI 虚构剧情。你说的话、动作和选择只在这条故事里有效，不会带入私聊或日常记忆。</p>'+
        `<div class="st-notice">${icon('shield',22)}<span>${esc(catalog.notice)}</span></div>`+
        hint((catalog.expires_at ? '新局预计保存至 '+date(catalog.expires_at)+'。':'')+'可以在剧场撤回授权，或从存档管理记录。')+
        (allowed ? optRow('revoke','shield','撤回剧场授权','','st-danger') :
          row(btn('close','先看看'),primary('grant',popup==='grant'?'同意并开演':'同意剧场授权')));
    }
    if (popup==='confirm') return `<h2>${esc(confirm.label)}</h2><p>${esc(confirm.effect)}</p>${row(btn('close','取消'),primary('proceed',confirm.ok))}`;
    if (popup==='stale') return '<h2>这次编辑未提交</h2>'+hint('进度已发生变化，请核对后重新编辑。')+`<textarea rows="4" aria-label="未提交的草稿" readonly>${esc(editor)}</textarea>`;
    if (popup==='discard') return '<h2>丢弃未递出的纸条？</h2>'+hint('离开编辑页后，未递出的内容不会保存。')+row(btn('back-note','继续写'),primary('discard','确认丢弃'));
    if (['edit','work','journal','alias'].includes(popup)) return editorForm();
    if (popup==='journals') {
      return '<h2>剧情手记</h2>' + (run.journals||[]).map(j => `<article class="st-paper"><p>${esc(j.text)}</p>
        ${row(...j.source_ids.map((id,i) => btn('locate','原文 '+(i+1),id)))}
        ${row(btn('journal','编辑',j.entry_id),btn('remove-entry','删除',j.entry_id))}</article>`).join('') + primary('journal','新写一篇');
    }
    if (popup==='leave') return '<h2>离开剧场</h2>' + (pending ? hint('离开不会停止当前回应。')+btn('stop','停止回应') :
      run.state==='ACTIVE' ? primary('pause-exit','存档并返回剧场')+btn('pause-chat','暂停并返回私聊') : '') +
      btn('catalog','直接返回剧场') + btn('chat','直接返回私聊');
    if (popup==='menu') {
      const canPlay=run.state==='ACTIVE' && !pending;
      return '<h2>故事菜单</h2>'+
        (canPlay&&!run.proposal ? optRow('mode','spark','演绎方式',mode(run.play_mode)) : '')+
        optRow('clues','bag','故事进度')+(canPlay?optRow('pause-chat','pause','暂停并返回私聊'):'')+
        (host.toggleTheme?optRow('theme',night()?'sun':'moon',night()?'日间模式':'夜间模式'):'')+
        optRow('permissions','shield','剧情与隐私')+optRow('help','info','安全与帮助')+
        (running(run) && !pending ? optRow('restart','restart','从头重演')+optRow('end','stop','结束本局') : '')+
        optRow('journals','pen','剧情手记')+(!pending && !run.blocked_source_id && (running(run)||run.reuse_blocked) ?
          optRow(run.reuse_blocked?'reuse':'block','book',run.reuse_blocked?'恢复原文使用':'不再使用本局原文') : '')+
        optRow('export','download','导出本局')+optRow('delete','trash','删除这条线','','st-danger')+
        hint(run.player_role+' · '+mode(run.play_mode)+' · '+date(run.expires_at)+' 到期')+
        (run.local_allowance ? hint(localLabel(run.local_allowance)) : '')+
        (run.usage ? hint('今日与私聊共用，剩余 '+Number(run.usage.remaining_chat_rounds)+' 轮 · '+Number(run.usage.remaining_billed_input_tokens).toLocaleString('zh-CN')+' 输入 token') : '');
    }
    if (popup==='clues') {
      const facts = run.facts.map((f,i)=>{
        const l = run.lines.find(l=>run.fact_sources?.[i]===l.message_id || l.text.includes(f) || (l.text.length>3 && f.includes(l.text)));
        return `<p>${esc(f)}</p>`+(l?.message_id ? btn('locate','去看这一段',l.message_id) : hint('原文位置暂时无法核对'));
      }).join('');
      return '<h2>故事进度</h2>'+strip(run,'第 '+run.stage+' 幕 · '+run.scene)+hint('你是'+run.player_role+' · 同行者'+name)+
        '<h3>随身物品</h3>'+ (run.items.map(t=>`<span class="st-item">${esc(t)}</span>`).join('')||hint('暂时没有物品'))+
        '<h3>本局约定</h3>'+hint(run.alias || '还没有保留物件别称。')+
        (run.alias_source_id ? btn('locate','查看约定原句',run.alias_source_id) : '')+
        (run.alias_suggestion ? hint(run.lines.find(l=>l.message_id===run.alias_suggestion.source_message_id)?.text||'')+
          btn('named','预览'+run.alias_target.label+'别称「'+run.alias_suggestion.text+'」') : '')+
        (!run.proposal && !pending && !run.reuse_blocked ? row(
          run.alias_target && run.state==='ACTIVE' ? btn('alias',run.alias?'更换称呼':'取个称呼') : '',
          run.alias ? btn('forget','停用别称') : '') : '')+
        '<h3>已知线索</h3>'+(facts || hint('线索会随故事展开。'))+btn('close','知道了');
    }
    return '';
  }

  // Only use an explicitly local voice. Story text never goes to the chat audio service.
  let reading;
  function stopVoice() {
    if (!reading) return;
    const {button}=reading;
    reading=null;
    button.setAttribute('aria-pressed','false');
    button.setAttribute('aria-label','播放这句对白');
    button.innerHTML=icon('play',16);
    window.speechSynthesis.cancel();
  }
  function speak(button) {
    const previous=reading?.button;
    stopVoice();
    if (button===previous) return;
    const text=button.closest('.st-ta').querySelector('p').textContent.trim();
    const lang=/[\u4e00-\u9fff]/.test(text)?'zh':'en';
    const synth=window.speechSynthesis;
    const voice=synth?.getVoices().find(v=>v.localService===true && v.lang.toLowerCase().split(/[-_]/)[0]===lang);
    const unavailable=()=>{issue='此设备没有可用的离线语音，未发送任何文字。';paint();};
    if (!text || !voice || !window.SpeechSynthesisUtterance) return unavailable();
    const utterance=new SpeechSynthesisUtterance(text);
    utterance.voice=voice;
    utterance.lang=voice.lang;
    utterance.onend=()=>{if (reading?.utterance===utterance) stopVoice();};
    utterance.onerror=()=>{if (reading?.utterance===utterance) {stopVoice(); unavailable();}};
    reading={button,utterance};
    button.setAttribute('aria-pressed','true');
    button.setAttribute('aria-label','停止播放');
    button.innerHTML=icon('pause',16);
    try { synth.speak(utterance); } catch { stopVoice(); unavailable(); }
  }
  window.addEventListener('pagehide',stopVoice,{signal:lifetime.signal});
  document.addEventListener('visibilitychange',stopVoice,{signal:lifetime.signal});

  function paint() {
    stopVoice();
    if (!current()) return;
    const sameScreen = lastScreen===screen;
    lastScreen = screen;
    const prior = sameScreen ? view.querySelector('.st-scroll')?.scrollTop : null;
    const old = document.activeElement?.closest?.('[data-story]');
    const focus = old && view.contains(old) ? [old.dataset.story,old.dataset.value] : null;
    const overlay = view.querySelector('.st-sheet');
    if (popup && !overlay) returnFocus = focus;
    const error = issue ? `<div class="story-error" role="alert">${esc(issue)}${issue===failures.ACTIVITY_ALREADY_ACTIVE?btn('activity','回到已有活动'):''}${run?.control?safe():''}</div>` : '';
    const page = screen==='preview' ? preview() : screen==='stage' ? stage() : screen==='ending' ? finale() : directory();
    root.dataset.live = String(!!catalog?.live);
    root.dataset.busy = String(busy || !!pending);
    root.classList.toggle('night',night());
    root.dataset.screen=screen;
    const sheet=popup?panel():'';
    const boundary=sheet.indexOf('</h2>')+5;
    view.innerHTML = `<div class="st-page" ${popup?'inert':''}>${page}${popup?'':error}</div>` + (popup ? `
      <div class="st-layer"><section class="st-sheet" role="dialog" aria-modal="true" aria-label="剧场选项">
        <header>${sheet.slice(0,boundary)}${shortcut()}${control('close',icon('close'),'关闭','st-hit')}</header>
        <div class="st-body">${sheet.slice(boundary)}</div>${error}</section></div>` : '');
    for (const b of view.querySelectorAll('[data-story]')) {
      if ((busy || pending) && !['hide','info','exit','leave','help','close','clues','menu','stop','chat','catalog','check','permissions','revoke','delete','export','proceed','locate'].includes(b.dataset.story)) b.disabled = true;
      if (busy && !pending && ['proceed','delete','export','revoke'].includes(b.dataset.story)) b.disabled = true;
    }
    const scroller = view.querySelector('.st-scroll');
    if (scroller && prior!=null) scroller.scrollTop = prior;
    if (screen==='stage' && !sameScreen && scroller) scroller.scrollTop = scroller.scrollHeight;
    const modal = view.querySelector('.st-sheet');
    const wanted = !modal && overlay ? returnFocus : focus;
    const oldButton = Array.from((modal||view).querySelectorAll('[data-story]')).find(b=>wanted && b.dataset.story===wanted[0] && b.dataset.value===wanted[1]);
    const target = oldButton || modal?.querySelector('[data-story-text]') || modal?.querySelector('[data-story="close"]');
    target?.focus({preventScroll:true});
  }

  function tell(message) { announcer.textContent = message; }
  function show(id, text='') { popup=id; editor=text; issue=''; paint(); }
  function ask(label,effect,ok,accept) { confirm={label,effect,ok,accept}; show('confirm'); }
  function reset() {
    clearTimeout(timer);
    op++;
    busy=false; pending=null; run=ending=entry=confirm=impact=null;
    line=editor=popup=issue=''; selected.clear(); kind='SAY'; group=0;
  }
  function dispose() {
    stopVoice();
    alive=false;
    lifetime.abort();
    reset();
    runs=[]; catalog=null;
    window.removeEventListener('beforeunload',warnAboutNote);
    document.removeEventListener('visibilitychange',resumePolling);
    root.replaceChildren();
  }
  function errorMessage(error) {
    if (error.status===0) return '网络无法连接，请核对进度后再决定下一步。';
    if (error.status===429) return failures.USAGE_LIMIT;
    if (error.status===401) return '登录已失效，请重新登录。';
    if (error.status===403) return failures[codeOf(error)] || failures.GRANT_REQUIRED;
    if (error.status===404) return '暂时无法查看这份记录。';
    return failures[codeOf(error)] || '操作未完成，请核对进度。';
  }
  // Every write is issued once. Late responses lose ownership on navigation,
  // cancellation, re-entry, account change or a new explicit command.
  async function task(work, {recover=false}={}) {
    const seq=++op;
    const fresh=()=>seq===op && current();
    busy=true; issue=''; paint();
    try {
      await work(fresh);
    } catch (error) {
      if (!fresh()) return;
      issue=errorMessage(error);
      if ([401,403,404].includes(error.status) || ['STORY_EXPIRED','CONTENT_WITHDRAWN','EXPIRED'].includes(codeOf(error))) {
        const msg=issue;
        reset(); catalog=null; runs=[]; screen='catalog'; issue=msg; paint(); return;
      }
      if (recover && error.status===0 && pending?.key) {
        pending.unknown=true;
        issue=failures.UNKNOWN;
        schedule();
      } else {
        if (pending?.popup) { popup=pending.popup; editor=pending.editor; }
        pending=null;
        if (run && [409,410].includes(error.status)) {
          try {
            const latest=await get();
            if (fresh()) {
              if (latest.version!==run.version || popup==='confirm') {
                popup=['edit','work','alias','journal'].includes(popup) && editor ? 'stale' : '';
              }
              applyRun(latest,false);
            }
          } catch (readError) {
            if (fresh()) issue=errorMessage(readError);
          }
        }
      }
    } finally {
      if (fresh()) { busy=false; paint(); }
    }
  }

  async function open(archive=false,privacy=false) {
    reset(); runs=[]; screen=archive?'archive':'catalog';
    await task(async fresh=>{
      const [data,list]=await Promise.all([api(base+'/catalog'+query),api(base+query)]);
      if (!fresh()) return;
      catalog=data;
      runs=list.runs;
      if (privacy) popup='permissions';
    });
  }
  function applyRun(next,clear=false) {
    if (!next?.run_id || next.character_id!==characterId) throw new Error('Unexpected story scope');
    const changed = run?.run_id!==next.run_id || run.stage!==next.stage || run.play_mode!==next.play_mode || run.state!==next.state;
    const latest = next.lines.at(-1)?.message_id!==run?.lines?.at(-1)?.message_id;
    if (changed) { group=0; expanded=next.play_mode==='GUIDED'; }
    if (group*3>=next.options.length) group=0;
    if (run?.run_id!==next.run_id) { line=''; kind='SAY'; ending=null; }
    if (clear) { popup=''; editor=''; }
    run=next;
    if (next.local_allowance) catalog.local_allowance=next.local_allowance;
    if (run.control && run.notice) issue=run.notice;
    screen='stage';
    if (changed || latest) {
      lastScreen='';
      const text=next.lines.at(-1)?.text;
      if (text) tell(text);
    }
    if (next.pending) {
      pending={...next.pending};
      schedule();
    }
  }
  async function read(id,operations=false) {
    const from=screen;
    reset();
    if (screen==='stage' || screen==='ending') screen='catalog';
    await task(async fresh=>{
      const data=await api(base+'/'+encode(id));
      if (!fresh()) return;
      applyRun(data,true);
      if (operations) { popup='menu'; return; }
      if (from==='entries') popup='journals';
      else if (data.state==='PAUSED' && !pending && catalog.text_enabled && catalog.decision==='ACCEPT' && !data.reuse_blocked && !data.blocked_source_id) popup='resume';
      if (data.state==='COMPLETED' && from!=='entries') {
        const result=await get('/ending');
        if (fresh()) { ending=result; screen='ending'; }
      }
    });
  }
  function begin(grant=false) {
    return task(async fresh=>{
      if (grant) {
        const updated=await post(base+'/grants',{notice_version:catalog.notice_version,expected_revision:catalog.revision,decision:'ACCEPT'});
        if (!fresh()) return;
        Object.assign(catalog,updated);
        popup='';
      }
      const data=await post(base,{character_id:characterId,content_id:book.content_id,content_version:book.content_version,
        player_role:actor,play_mode:style,grant_revision:catalog.revision});
      if (fresh()) applyRun(data,true);
    });
  }
  function grant(decision) {
    clearTimeout(timer);
    return task(async fresh=>{
      const updated=await post(base+'/grants',{notice_version:catalog.notice_version,expected_revision:catalog.revision,decision});
      if (!fresh()) return;
      Object.assign(catalog,updated);
      await open();
    });
  }

  // The HTTP command remains owned by the server. Hiding this tab stops client
  // reads, and the foreground timer is bounded to the agreed 20-second window.
  function schedule() {
    clearTimeout(timer);
    if (!pending) return;
    pending.acceptedAt ??= performance.now();
    if (document.hidden) return;
    const elapsed=performance.now()-pending.acceptedAt;
    const next=pollSeconds.find(second=>second>(pending.lastCheck||0) && second*1000>elapsed);
    if (!next) { pending.unknown=true; issue=failures.UNKNOWN; return; }
    timer=window.setTimeout(()=>{
      if (current() && pending && !document.hidden) {
        pending.lastCheck=next;
        void poll();
      }
    },next*1000-elapsed);
  }
  function resumePolling() {
    clearTimeout(timer);
    if (!document.hidden && current() && pending?.acceptedAt!=null && !pending.reading) void poll();
  }
  document.addEventListener('visibilitychange',resumePolling);
  async function poll(stop=false) {
    clearTimeout(timer);
    if (!pending || !run) return;
    const p=pending;
    p.reading=true;
    const seq=++op;
    const fresh=()=>current() && seq===op && pending===p;
    try {
      const cmd = p.command_id ? '/commands/'+encode(p.command_id) : null;
      const response = cmd ? stop ? await post(path(cmd+'/cancel'),{observed_command_version:p.command_version}) : await get(cmd)
        : stop ? await post(path('/stop'),{client_action_id:p.key})
          : await post(path('/lookup'),{client_action_id:p.key});
      if (!fresh()) return;
      Object.assign(p,response);
      if (['RUNNING','PENDING'].includes(p.status)) {
        p.unknown=false; issue=''; schedule(); return;
      }
      if (!['SUCCEEDED','CANCELLED','FAILED','REJECTED','NOT_FOUND','STOPPED'].includes(p.status)) {
        p.unknown=true; issue=failures.UNKNOWN; return;
      }
      const latest=await get();
      if (!fresh()) return;
      pending=null;
      const success=p.status==='SUCCEEDED';
      if (success && p.clearLine) line='';
      issue=success?'':fallback(p.error_code || p.status);
      applyRun(latest,success);
      if (!success && p.popup && !latest.pending) {
        popup=latest.version===p.base_version ? p.popup : 'stale'; editor=p.editor;
      }
      if (p.billing==='UNKNOWN' || p.billing==='RECONCILE') issue+=' 本次费用仍在核对。';
    } catch (error) {
      if (!fresh()) return;
      p.unknown=true; issue=errorMessage(error);
    } finally {
      p.reading=false;
      if (current() && seq===op) { busy=false; paint(); }
    }
  }
  function change(resource,body) {
    const key=uuid();
    const isTurn=resource==='turns' || body.action==='PREVIEW_ALIAS';
    const clearLine=isTurn && ['SAY','ACT'].includes(body.kind);
    const wasScreen=screen;
    if (isTurn) { pending={key,clearLine,text:clearLine?line:'',popup,editor,base_version:run.version}; popup=''; }
    return task(async fresh=>{
      const result=await post(path('/'+resource),{expected_version:run.version,client_action_id:key,...body},key);
      if (!fresh()) return;
      if (result.command_id) {
        pending={...pending,key,...result,clearLine,text:clearLine?line:''};
        schedule();
      } else {
        pending=null;
        if (clearLine) line='';
        applyRun(result,true);
        if (body.action==='SAVE_CARD' && wasScreen==='ending') screen='ending';
      }
    },{recover:isTurn});
  }
  const action=(name,extra={})=>change('actions',{action:name,...extra});
  const turn=(kind,extra={},generation_ceiling=1)=>change('turns',{kind,generation_ceiling,...extra});

  function saveEntry(remove=false) {
    if (!remove && (!valid(editor) || !selected.size || selected.size>10)) {
      issue='请选择 1 至 10 段原文，并填写 1 至 500 字的感想。'; paint(); return;
    }
    const data={expected_version:run.version};
    if (entry) Object.assign(data,{entry_id:entry.entry_id,revision:entry.revision});
    if (!remove) Object.assign(data,{text:editor.trim(),source_ids:[...selected]});
    return task(async fresh=>{
      const result=await post(path(remove?'/journal/remove':'/journal'),data);
      if (fresh()) { applyRun(result,true); popup='journals'; }
    });
  }
  function submit(improvise=false) {
    if (popup==='journal') return saveEntry();
    const max=popup==='alias'?24:500;
    if (!valid(editor,max)) { issue='请输入 1 至 '+max+' 个有效字符。'; paint(); return; }
    if (popup==='alias') return action('PREVIEW_ALIAS',{target_id:run.alias_target.id,text:editor.trim(),expected_alias_revision:run.alias_revision});
    if (popup==='edit') return turn('EDIT_LAST',{turn_ref:run.editable_turn.turn_ref,expected_revision:run.editable_turn.revision,text:editor.trim()});
    if (popup==='work') {
      const work=run.work;
      return turn(work.kind,{text:editor.trim(),...(work.kind==='SHARE_NOTE'?{}:{expected_work_revision:work.revision})},improvise?1:0);
    }
  }
  function warnAboutNote(e) {
    if ((popup==='discard' || popup==='work' && run?.work?.kind==='SHARE_NOTE') && editor) { e.preventDefault(); e.returnValue=''; }
  }
  window.addEventListener('beforeunload',warnAboutNote);


  async function routeTo(destination) {
    if (pending) return show('leave');
    if (screen==='stage' && run?.state==='ACTIVE') {
      await action('PAUSE');
      if (!current()) return;
      if (issue || run?.state!=='PAUSED') {
        // Retain the server error and let the user leave without claiming PAUSE succeeded.
        if (run?.state==='ACTIVE' && issue) { popup='leave'; paint(); }
        return;
      }
    }
    if (destination==='story' || destination==='memory') return open(destination==='memory');
    return leave(destination);
  }

  function navigate(id,value) {
    if (!current()) return;
    if (id==='hide') { host.hide?.(); return; }
    if (id==='theme') { host.toggleTheme?.(); return show(''); }
    if (id==='nav') return routeTo(value);
    if (id==='info') return show('info');
    if (id==='styles' || id==='mode') return show('styles');
    if (id==='record') return read(value,true);
    if (id==='leave' && !pending && !running(run)) return open();
    if (id==='exit') return leave();
    if (id==='chat' || id==='activity' || id==='help') return leave(id);
    if (id==='catalog' || id==='refresh') return open();
    if (id==='archive') return open(true);
    if (id==='tab') { screen=value; paint(); return; }
    if (id==='roles' || id==='permissions' || id==='clues' || id==='menu' || id==='leave' || id==='journals') return show(id);
    if (id==='switch') return value===characterId ? show('') : switchTo(value,!!title(screen));
    if (id==='preview') {
      book=catalog.catalog.find(b=>b.content_id===value);
      actor=book.player_roles[0]; style='FREE'; screen='preview'; show(''); return;
    }
    if (id==='identity') { actor=value; paint(); return; }
    if (id==='style') {
      if (screen==='preview') { style=value; return show(''); }
      return value===run.play_mode ? show('') : action('SET_MODE',{play_mode:value});
    }
    if (id==='start') return catalog.decision==='ACCEPT' ? begin() : show('grant');
    if (id==='grant') return popup==='grant' ? begin(true) : grant('ACCEPT');
    if (id==='revoke') return ask('撤回剧场授权？','停止生成，未提交的内容不再显示。撤回不会删除已有存档。','确认撤回',()=>grant('REVOKE'));
    if (id==='close') {
      if (popup==='discard') return show('work',editor);
      if (popup==='work' && run.work.kind==='SHARE_NOTE' && editor) return show('discard',editor);
      return show('');
    }
    if (id==='back-note') return show('work',editor);
    if (id==='discard') return show('');
    if (id==='read') return read(value);
    if (id==='proceed') return confirm.accept();
    if (id==='resume') return action('RESUME');
    if (id==='pause' || id==='pause-chat') return routeTo('chat');
    if (id==='pause-exit') return routeTo('story');
    if (id==='kind') { kind=kind==='SAY'?'ACT':'SAY'; paint(); return; }
    if (id==='expand' || id==='collapse') { expanded=id==='expand'; paint(); return; }
    if (id==='group') { group=(group+1)%Math.ceil(run.options.length/3); paint(); return; }
    if (id==='choose') return turn('CHOOSE',{option_ref:value},run.options.find(o=>o.option_ref===value).generation_ceiling);
    if (id==='send') {
      if (!valid(line)) { issue='请输入 1 至 500 个有效字符。'; paint(); return; }
      return turn(kind,{text:line.trim()});
    }
    if (id==='advance') return turn('ADVANCE',{},0);
    if (id==='confirm' || id==='decline') return action(id==='confirm'?'CONFIRM':'DECLINE',{proposal_id:run.proposal.proposal_id});
    if (id==='stop' || id==='check') { popup=''; paint(); return poll(id==='stop'); }
    if (id==='retry') return turn('REGENERATE',{turn_ref:run.editable_turn.turn_ref,expected_revision:run.editable_turn.revision});
    if (id==='edit') return show('edit',run.editable_turn.text);
    if (id==='work') return show('work',run.work.text || '');
    if (id==='alias') return show('alias',run.alias || '');
    if (id==='named') return action('PREVIEW_NAMED_SOURCE',{source_message_id:run.alias_suggestion.source_message_id});
    if (id==='forget') return ask('停用这个称呼？','以后不再沿用。原文将保留在本局记录中。','确认停用',()=>action('REVOKE_ALIAS',{expected_alias_revision:run.alias_revision,confirm:true}));
    if (id==='submit' || id==='improvise') return submit(id==='improvise');
    if (id==='end') return ask('结束本局？','原记录只可回看，不会获得结局卡或另开路线。','结束本局',()=>action('END',{confirm:true}));
    if (id==='restart') return ask('从头重演？','保留原记录，从第一幕开新局。旧剧情、物品和草稿不会带过去。','重新开演',()=>action('RESTART',{confirm:true,grant_revision:catalog.revision}));
    if (id==='fork') return ask('从第二幕另开？','保留原结局，沿用分歧前的进度和约定。新路线同样在 '+date(run.expires_at)+' 到期。','另开一条线',()=>change('forks',{checkpoint_ref:run.checkpoint_ref,grant_revision:catalog.revision}));
    if (id==='ending') return task(async fresh=>{
      const data=await get('/ending');
      if (fresh()) { ending=data; screen='ending'; }
    });
    if (id==='review') { screen='stage'; return show(''); }
    if (id==='save') return action('SAVE_CARD');
    if (id==='block') return ask('停止使用本局原文？','恢复前不会带入后续演绎。已有记录另行管理。','停止使用',()=>action('BLOCK_REUSE'));
    if (id==='reuse') return ask('允许使用本局原文？','仅为本局续演参考已有剧情。','允许使用',()=>action('ALLOW_REUSE',{confirm:true}));
    if (id==='journal' || id==='remove-entry') {
      entry=run.journals?.find(j=>j.entry_id===value);
      selected=new Set(entry?.source_ids || []);
      if (id==='remove-entry') return ask('删除这篇手记？','剧情与纪念卡将保留。','确认删除',()=>saveEntry(true));
      return show('journal',entry?.text || '');
    }
    if (id==='locate') {
      const index=run.lines.findIndex(l=>l.message_id===value);
      if (index<0) { issue='暂时无法核对来源。'; paint(); return; }
      screen='stage'; show('');
      const el=view.querySelector('[data-index="'+index+'"]');
      el?.focus(); el?.scrollIntoView({block:'center'}); return;
    }
    if (id==='delete') return task(async fresh=>{
      const data=await get('/deletion-impact');
      if (!fresh()) return;
      impact=data;
      ask('删除本局？','将删除本局'+(data.branches?'和依赖它的 '+data.branches+' 条支线':'')+'，共 '+data.messages+' 条记录、'+data.cards+' 张纪念卡、'+data.journals+' 篇手记。删除后无法继续或回看。','确认删除',()=>task(async ok=>{
        const receipt=await post(path('/deletion'),{impact_version:impact.impact_version,confirm:true});
        if (!ok()) return;
        await open(true);
        if (current()) { issue=receipt.status==='COMPLETED'?'本局已删除。':'删除请求已受理，清理结果待核对。'; paint(); }
      }));
    });
    if (id==='export') return task(async fresh=>{
      const report=await get('/export');
      if (!fresh()) return;
      const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));
      const a=document.createElement('a');
      a.href=url; a.download='栖语剧情记录.json'; a.click();
      setTimeout(()=>URL.revokeObjectURL(url),3000);
    });
  }

  root.addEventListener('input',event=>{
    const field=event.target;
    if (field.dataset.storyText==='editor') editor=field.value;
    if (field.dataset.storyText==='line') line=field.value;
    if (field.dataset.source) {
      if (field.checked) selected.add(field.dataset.source); else selected.delete(field.dataset.source);
    }
  });
  root.addEventListener('click',event=>{
    if (event.target.classList.contains('st-layer')) { navigate('close'); return; }
    const b=event.target.closest('[data-story]');
    if (!b || b.disabled || b.closest('[inert]')) return;
    if (b.dataset.story==='voice') return speak(b);
    stopVoice();
    void navigate(b.dataset.story,b.dataset.value);
  });
  root.addEventListener('keydown',event=>{
    if (event.isComposing || event.keyCode===229) return;
    if (event.key==='Escape'||event.key==='Enter') stopVoice();
    if (event.key==='Escape' && popup) { event.preventDefault(); navigate('close'); return; }
    if (event.key==='Enter' && event.target.dataset.storyText==='line' && !event.shiftKey && !busy && !pending) {
      event.preventDefault(); navigate('send'); return;
    }
    if (event.key==='Tab' && popup) {
      const controls=Array.from(root.querySelectorAll('.st-sheet :is(button,textarea,input):not(:disabled)'));
      if (event.shiftKey && controls[0]===document.activeElement) { event.preventDefault(); controls.at(-1)?.focus(); }
      else if (!event.shiftKey && controls.at(-1)===document.activeElement) { event.preventDefault(); controls[0]?.focus(); }
    }
  });
  return {root,open,dispose,stopVoice};
}
