import { APRICOT_ICONS, escapeUi } from './apricot-ui.js';

const game = '<svg xmlns="http://www.w3.org/2000/svg" class="qiyu-home-glyph" viewBox="0 0 32 32" width="32" height="32" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M10 7.5c-3.5 0-5.6 2.4-6.4 6L2.2 21c-.8 4.7 2.6 6.3 5.5 3.5l4-4h8.6l4 4c2.9 2.8 6.3 1.2 5.5-3.5l-1.4-7.5c-.8-3.6-2.9-6-6.4-6-2.5 0-3.6 1-6 1s-3.5-1-6-1Z"/><path d="M7 14.8h6m-3-3v6m11.5-4.4h.7m1.4 3h.7"/></svg>';
const groupChat = '<svg xmlns="http://www.w3.org/2000/svg" class="qiyu-home-glyph" viewBox="0 0 32 32" width="32" height="32" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12.6 4.2C6.4 4.2 2.3 7.8 2.3 12.7c0 2.6 1.1 4.6 3.2 6.2l-.8 4 5.2-2.2c.9.2 1.8.3 2.7.3 6 0 10.4-3.4 10.4-8.3S18.7 4.2 12.6 4.2Z"/><path d="M25.6 12.8c2.7 1.3 4.1 3.5 4.1 6.2 0 2.3-1 4.1-2.8 5.5l.7 3.5-4.4-1.9c-3.7.7-7.1-.4-9.1-2.6"/></svg>';
const plusMark = '<path d="M4.5 12h15M12 4.5v15"/>';
const toolMarks = {
 'start-call':'<path d="M6.4 3.1h2l1.75 5.05-2.2 1.95a15.3 15.3 0 0 0 5.94 5.95l1.96-2.2 5.05 1.75v2c0 1.62-1.17 3.12-3 2.98A18.55 18.55 0 0 1 3.42 6.12c-.14-1.83 1.36-3.02 2.98-3.02Z"/>',
 'open-chat-menu':'<circle cx="5.5" cy="12" r="1.65"/><circle cx="12" cy="12" r="1.65"/><circle cx="18.5" cy="12" r="1.65"/>',
 'open-notifications':'<path d="M5 16.8c1.55-1.53 2-3.8 2-6.5a5 5 0 0 1 10 0c0 2.7.45 4.97 2 6.5H5Zm5.4 2.7a1.9 1.9 0 0 0 3.2 0"/>',
 'enter-voice-mode':'<rect x="9" y="2.7" width="6" height="12" rx="3"/><path d="M5.6 11.5v.6a6.4 6.4 0 0 0 12.8 0v-.6M12 18.6v3"/>',
 'close-chat-menu':'<path d="m6.2 6.2 11.6 11.6m0-11.6L6.2 17.8"/>',
 back:'<path d="M14.7 4.4 7.1 12l7.6 7.6"/>',
 moon:'<path d="M18.8 14.7a7.55 7.55 0 0 1-9.5-9.6A8.25 8.25 0 1 0 18.8 14.7Z"/>',
 send:'<path d="M4.2 3.2c-.65-.3-1.33.33-1.08 1l2.8 7.35a1.3 1.3 0 0 1 0 .9l-2.8 7.35c-.25.67.43 1.3 1.08 1l16.9-8.03a.86.86 0 0 0 0-1.54z"/>'
};

const topics = {
  food: { title: '来碗清汤面', heading: '美食推荐', draft: '一起看看吃点什么吧。' },
  outing: { title: '周末沿河走走', heading: '周边出游', draft: '帮我想想周边半日游。' }
};

function shortcuts(items, icon) {
  return '<div class="mm-links">' + items.map(([action, glyph, label]) =>
    `<button type="button" class="mm-shortcut" data-action="${action}">${icon(glyph, 16)}<span>${label}</span></button>`
  ).join('') + '</div>';
}

function dialog(id, title, content) {
  const full = id === 'album-management' || id === 'album-today' || id.startsWith('album-entry-');
  const close = `<button type="button" class="icon-btn tool-hit app-back" data-album-close aria-label="${full ? '返回' : '关闭'}"><svg viewBox="0 0 24 24">${full ? toolMarks.back : toolMarks['close-chat-menu']}</svg></button>`;
  return `<dialog class="album-sheet ${full ? 'album-detail' : 'album-options'}" id="${escapeUi(id)}" aria-label="${escapeUi(title)}">${full
    ? `<header class="editor-header">${close}</header><h1>${escapeUi(title)}</h1><div class="settings-content">${content}</div>`
    : `<header><h2>${escapeUi(title)}</h2>${close}</header>${content}`}</dialog>`;
}

function recordKey(entry) { return entry.event_id || entry.asset_id; }

function currentRecords(state) {
  const owner = state.character?.character_id ?? state.character?.id;
  return (state.timeline || []).filter(entry => entry.character_id === owner);
}

function home(scroll, state, portrait, ui) {
  const name = escapeUi(state.character?.name ?? '当前角色');
  const avatar = scroll.querySelector('.avatar-picker-trigger').outerHTML;
  const bell = scroll.querySelector('[data-action="open-notifications"]').outerHTML;
  const greeting = scroll.querySelector('.home-bar .grow b').textContent;
  const tiles = [
    ['start-call', '语音陪伴', APRICOT_ICONS.homeVoice], ['share-moment', '分享瞬间', APRICOT_ICONS.homeMoment],
    ['open-activities', '游戏', game], ['room-list', '多人聊天', groupChat]
  ];
  const actions = tiles.map(([action, label, glyph]) => {
    const disabled = state.busy || scroll.querySelector(`[data-action="${action}"]`)?.disabled;
    return `<button type="button" data-action="${action}" ${disabled ? 'disabled' : ''}><span class="tile-icon">${glyph}</span><span>${label}</span></button>`;
  }).join('');
  const today = new Date().toDateString();
  const owner = state.character?.character_id ?? state.character?.id;
  const appointment = !state.memoryV41 && state.homeEvents.find(entry => entry.character_id === owner &&
    ['PLANNED','IN_PROGRESS'].includes(entry.status) && new Date(entry.scheduled_at).toDateString() === today);
  const cards = [];
  if (appointment) {
    const scheduled = new Date(appointment.scheduled_at);
    const when = scheduled.getHours() >= 17 && scheduled.getHours() < 19 ? '今天傍晚' :
      scheduled.toLocaleTimeString('zh-CN', {hour:'2-digit',minute:'2-digit'});
    cards.push(`<section class="moment-slot dm-card dm-date"><button class="dm-open" data-album-dialog="album-today"><span class="dm-copy"><small>今天的约定 · ${when}</small><strong>${escapeUi(appointment.title || appointment.display_text)}</strong></span></button></section>`);
  }
  // Editorial conversation starters. Opening one only prepares an editable draft.
  // The existing send action handles the message after the user's explicit tap.
  if (state.messages.length) for (const [key, topic] of Object.entries(topics)) {
    if (ui.dismissed.has(key)) continue;
    cards.push(`<section class="moment-slot dm-card dm-${key}" aria-label="${topic.heading}"><button class="dm-open" data-action="album-chat" data-topic="${key}"><span class="dm-copy"><strong>${topic.title}</strong></span></button><button class="dm-hide" data-album-dismiss="${key}" aria-label="暂时不看${topic.heading}">×</button></section>`);
  }
  const last = !state.memoryV41 && state.messages.findLast(message => String(message.actor ?? message.role).toUpperCase() === 'USER' && typeof (message.content ?? message.text) === 'string');
  if (last) cards.push(`<section class="moment-slot dm-card dm-resume"><button class="dm-open" data-action="album-chat" data-resume-id="${escapeUi(last.message_id ?? last.id ?? '')}"><span class="dm-copy"><small>上次聊到</small><strong>“${escapeUi(last.content ?? last.text)}”</strong></span></button></section>`);
  scroll.classList.add('dm-scroll','dm-fusion');
  scroll.innerHTML = `<div class="dm-page"><div class="dm-cinema fusion-cover"><section class="dm-cinema-hero">
    <img class="dm-cinematic-photo" alt="" src="${escapeUi(portrait.src)}"><header class="dm-bar"><div class="dm-identity">${avatar}<div><b>${name}</b><small>${escapeUi(greeting)}</small></div></div>${bell}</header>
    <div class="dm-intro"><h1 id="app-title">今天，想和我<br>分享些什么？</h1><button class="dm-chat" data-action="album-chat">和${name}聊聊</button></div></section>
    <div class="dm-quick">${actions}</div></div><div class="dm-letter fusion-paper"><div class="dm-feed">${cards.join('')}</div></div></div>`;
  if (appointment) scroll.insertAdjacentHTML('beforeend', dialog('album-today', '今天的约定', `<p>${escapeUi(appointment.display_text || appointment.title)}</p><p>${escapeUi(new Date(appointment.scheduled_at).toLocaleString('zh-CN'))}</p><button class="apricot-setting" data-action="open-assets">查看回忆</button>`));
}

function profile(scroll, state, portrait, icon) {
  const title = scroll.querySelector('#app-title').textContent;
  const toggle = scroll.querySelector('[data-action="toggle-theme"]').outerHTML;
  const rows = new Map([...scroll.querySelectorAll('.apricot-setting')].map(row => [row.dataset.action, row.outerHTML]));
  const group = (title, actions) => `<section class="mm-settinggroup"><h2 class="mm-section">${title}</h2><div class="mm-rows">${actions.map(id => rows.get(id)).join('')}</div></section>`;
  scroll.classList.add('mm','mm-album');
  scroll.innerHTML = `<header class="mm-bar"><h1 id="app-title">${escapeUi(title)}</h1>${toggle}</header>
    <button class="mm-role" data-action="open-character-profile"><img class="mm-portrait" src="/assets/home-v1/${escapeUi(portrait.id)}.webp" alt=""><span><small>当前陪伴角色</small><strong>${escapeUi(state.character?.name ?? '当前角色')}</strong><em>角色档案　›</em></span></button>
    ${shortcuts([['open-persona-versions','clock','人格版本'],['open-plans','calendar','陪伴计划']], icon)}
    ${group('陪伴偏好',['open-proactive'])}${group('账户与支持',['open-subscription','open-data','open-safety'])}`;
}

function memories(scroll, state, icon, ui) {
  const controls = scroll.querySelector(':scope > details');
  const filters = [...scroll.querySelectorAll('[data-timeline-filter]')];
  const more = filters.slice(3).map(item => item.outerHTML).join('');
  const selected = state.timelineFilter || 'all';
  const filterRow = filters.slice(0,3).map(item => `<button data-timeline-filter="${item.dataset.timelineFilter}" class="${item.dataset.timelineFilter === selected ? 'selected' : ''}" aria-pressed="${item.dataset.timelineFilter === selected}" ${item.disabled ? 'disabled' : ''}><span>${item.textContent}</span></button>`).join('');
  const review = scroll.querySelector('.memory-review')?.outerHTML || '';
  const stack = scroll.querySelector('.stack');
  const sourceRows = new Map();
  for (const row of stack.querySelectorAll(':scope > article.timeline-entry')) {
    const control = row.querySelector('[data-event-id],[data-asset-id]');
    if (control) sourceRows.set(control.dataset.eventId || control.dataset.assetId, row);
  }
  const entries = currentRecords(state);
  const labels = { memory:'记忆', commitment:'约定', event:'事件', boundary:'边界' };
  const details = [];
  const records = [];
  for (const entry of entries) {
    const key = recordKey(entry);
    const node = sourceRows.get(key);
    if (!key || !node) continue;
    const kind = labels[entry.filter_group] || '记忆';
    const id = 'album-entry-' + key;
    details.push(dialog(id, kind, node.outerHTML));
    records.push(`<button type="button" class="mm-record" data-album-dialog="${escapeUi(id)}"><span class="mm-kind">${kind}</span><b>${escapeUi(entry.display_text || entry.title)}</b></button>`);
    node.remove();
  }
  const owner = state.character?.character_id ?? state.character?.id;
  const featured = entries.find(e => e.filter_group === 'commitment' && sourceRows.has(recordKey(e))) ||
    state.assets.find(e => e.character_id === owner && ['commitment','anniversary'].includes(e.type) && e.asset_id && e.display_text);
  if (featured && !sourceRows.has(recordKey(featured))) {
    const id = escapeUi(recordKey(featured));
    const disabled = state.busy ? 'disabled' : '';
    details.push(dialog('album-entry-' + recordKey(featured), '约定', `<p>${escapeUi(featured.display_text)}</p><div class="button-row"><button class="btn btn-line" data-action="revise-asset" data-asset-id="${id}" ${disabled}>修订</button><button class="btn btn-danger" data-action="delete-asset" data-asset-id="${id}" ${disabled}>删除</button></div>`));
  }
  const management = controls?.querySelector('.flow-actions')?.outerHTML || '';
  const add = scroll.querySelector('[data-action=remember-in-chat]');
  const otherContent = [...stack.children].filter(el => el.matches('section.stack[aria-label]'));
  const tools = otherContent.map(el => el.outerHTML).join('');
  const status = [...stack.children].filter(el => !el.matches('.empty-state') && !otherContent.includes(el)).map(el => el.outerHTML).join('');
  scroll.classList.add('mm','mm-album');
  scroll.innerHTML = `<header class="mm-bar"><h1 id="app-title">我们的回忆</h1><button class="mm-manage" data-album-dialog="album-management"><span>管理</span></button></header>
    ${featured ? `<button class="mm-land" data-album-dialog="album-entry-${escapeUi(recordKey(featured))}"><small>与${escapeUi(state.character?.name)}的约定</small><strong>${escapeUi(featured.display_text)}</strong></button>` : ''}
    ${shortcuts([['journal-list','archive','手记'],['open-plans','calendar','陪伴计划']], icon)}
    ${status}${review}<section class="mm-timeline"><h2 class="mm-section">回忆时间线</h2><label class="field"><input type="search" data-album-search aria-label="搜索回忆" placeholder="搜索回忆" value="${escapeUi(ui.query)}"></label>
    <div class="mm-filters" aria-label="回忆分类">${filterRow}<button data-album-dialog="album-types" class="${['event','boundary'].includes(selected) ? 'selected' : ''}"><span>${['event','boundary'].includes(selected) ? labels[selected] : '筛选'}</span></button></div>
    <div class="mm-records">${records.join('')}</div><div class="empty-state" data-album-empty hidden></div></section>
    ${dialog('album-types','筛选回忆',more)}
    ${dialog('album-management','回忆管理',(add ? '<button class="apricot-setting" data-action="remember-in-chat">添加回忆</button>' : '') + management + tools)}
    ${details.join('')}`;
  filterRecords(scroll, ui.query);
}

function filterRecords(root, query) {
  const rows = [...root.querySelectorAll('.mm-record')];
  for (const row of rows) row.hidden = !row.textContent.includes(query.trim());
  const empty = root.querySelector('[data-album-empty]');
  empty.hidden = rows.some(row => !row.hidden);
  empty.textContent = query.trim() ? '没有相符的回忆。' : '当前筛选下还没有回忆。';
}

function albumDetail(scroll, route) {
  const back = scroll.querySelector('[data-action=room-back], [data-action=journal-back], [data-action=journal-list]');
  const title = scroll.querySelector('h1');
  if (!back || !title) return;
  const screen = scroll.parentElement;
  const header = document.createElement('header');
  header.className = 'editor-header';
  back.setAttribute('aria-label', back.getAttribute('aria-label') || back.textContent);
  back.className = 'icon-btn app-back';
  back.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + toolMarks.back + '</svg>';
  header.append(back);
  title.id = 'app-title';
  if (route === 'room' && title.textContent === '我们的房间') title.textContent = '文字房间';
  title.remove();
  scroll.className = 'settings-content';
  screen.classList.remove('apricot-screen');
  screen.classList.add('apricot-settings');
  screen.querySelector(':scope > nav')?.remove();
  screen.prepend(header,title);
}

function chat(root) {
  const dock = root.querySelector('.bottom-dock');
  if (!dock) return;
  dock.insertAdjacentHTML('afterbegin', `<div class="apricot-filter"><button type="button" class="btn btn-line" data-album-dialog="album-play"><span class="shortcut-face">游戏与房间</span></button><button class="btn btn-line" data-action="journal-list"><span class="shortcut-face">手记</span></button></div>`);
  root.appendChild(document.createRange().createContextualFragment(dialog('album-play','游戏与房间','<button class="apricot-setting" data-action="open-activities">游戏</button><button class="apricot-setting" data-action="room-list">多人聊天</button>')));
  const composer = dock.querySelector('.composer');
  const picker = composer?.querySelector('.context-image-picker');
  if (picker) { composer.prepend(picker); picker.tabIndex = 0; picker.setAttribute('role','button'); }
  // Keep per-message references and feedback accessible even for earlier replies.
  for (const el of root.querySelectorAll('.message.ai .message-tools')) {
    const msg = el.closest('.message');
    if (!el.childElementCount) continue;
    const id = 'album-message-' + msg.dataset.messageId;
    root.appendChild(document.createRange().createContextualFragment(dialog(id, '这条回复', el.innerHTML)));
    el.remove();
    const bubble = msg.querySelector('.message-copy');
    const trigger = document.createElement('button');
    trigger.className = 'album-reply';
    trigger.type = 'button';
    trigger.dataset.albumDialog = id;
    trigger.setAttribute('aria-label', bubble.textContent + '，查看回复操作');
    bubble.replaceWith(trigger);
    trigger.appendChild(bubble);
  }
}

function prepareRoom(screen, state, icon) {
  screen.dataset.roomId = state.roomView.room.room_id;
  screen.classList.toggle('night', state.theme === 'night');
  screen.querySelector('.room-header p').textContent = '你和 ' + state.roomView.room.participant_ids.length + ' 位角色';
  const marks = {
    'room-list': toolMarks.back,
    'room-voice-start': toolMarks['start-call'],
    'room-voice-unavailable': toolMarks['start-call'],
    'room-members': toolMarks['open-chat-menu']
  };
  for (const button of screen.querySelectorAll('.room-header button')) {
    button.classList.add('tool-hit');
    if (button.dataset.action === 'room-journal') {
      button.setAttribute('aria-label', '房间手记');
      button.innerHTML = icon('archive', 22);
    } else {
      button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24">' + marks[button.dataset.action] + '</svg>';
    }
  }
  const body = screen.querySelector('.room-body');
  const form = body.querySelector('.room-composer');
  const controls = document.createElement('div');
  controls.className = 'album-room-controls';
  for (const el of [...body.children]) {
    if (el !== form && !el.matches('.room-log')) controls.append(el);
  }
  body.insertBefore(controls,form);
  const send = form.querySelector('.room-send');
  send.classList.add('send','tool-hit');
  send.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24">' + toolMarks.send + '</svg>';
}

function tools(root, night) {
  for (const btn of root.querySelectorAll('.dm-bar>.icon-btn,.header-actions>.icon-btn,.mm-bar .icon-btn,.apricot-bar .icon-btn,.app-back,.apricot-menu-close,#message-form .composer .icon-btn')) {
    const svg = btn.querySelector('svg');
    if (!svg || btn.hasAttribute('data-album-close')) continue;
    let mark = toolMarks[btn.dataset.action];
    if (btn.matches('.app-back')) mark = toolMarks.back;
    if (btn.matches('.context-image-picker')) mark = plusMark;
    if (btn.matches('.send')) mark = toolMarks.send;
    if (btn.dataset.action === 'toggle-theme' && !night) mark = toolMarks.moon;
    if (mark) svg.innerHTML = mark;
    btn.classList.add('tool-hit');
  }
}

export function mountMorningAlbum(app) {
  let scope, query = '', dismissed = new Set(), openId = '', previousRoute;
  const measureComposer = () => {
    const dock = app.querySelector('.bottom-dock');
    const composer = dock?.querySelector('.composer-wrap');
    if (!composer) return;
    dock.style.setProperty('--album-composer-top', (dock.getBoundingClientRect().bottom - composer.getBoundingClientRect().top) + 'px');
    dock.closest('.screen').style.setProperty('--qy-composer-extra', Math.max(0, composer.offsetHeight - 56) + 'px');
  };
  const observer = new ResizeObserver(measureComposer);
  function alignSheet(sheet) {
    const frame = app.getBoundingClientRect();
    sheet.style.setProperty('--frame-left', frame.left + 'px');
    sheet.style.setProperty('--frame-bottom', (innerHeight - frame.bottom) + 'px');
    sheet.style.setProperty('--frame-height', frame.height + 'px');
    sheet.style.setProperty('--frame-width', frame.width + 'px');
  }
  new ResizeObserver(() => {
    const sheet = app.querySelector('dialog[open]');
    if (sheet) alignSheet(sheet);
  }).observe(app);
  app.addEventListener('click', event => {
    const el = event.target.closest('button,dialog');
    if (!el) return;
    if (el.dataset.albumDialog) {
      const sheet = document.getElementById(el.dataset.albumDialog);
      if (sheet && !sheet.open) { openId = sheet.id; alignSheet(sheet); sheet.showModal(); }
    } else if (el.dataset.albumDismiss) {
      dismissed.add(el.dataset.albumDismiss);
      const slot = el.closest('.moment-slot');
      const next = slot.nextElementSibling || slot.previousElementSibling;
      slot.remove();
      (next?.querySelector('button') || app.querySelector('.dm-chat'))?.focus();
    } else if (el.hasAttribute('data-album-close') || el.matches('dialog') && event.target === el || el.closest('dialog') && (el.dataset.timelineFilter || el.dataset.action)) {
      if (!el.dataset.action || !['toggle-memory-topic','toggle-memory-thread','memory-thread-more','memory-thread-more-entries','memory-thread-source','memory-topic-source','refresh-assets'].includes(el.dataset.action)) {
        el.closest('dialog')?.close(); openId = '';
      }
    }
  });
  app.addEventListener('cancel', () => { openId = ''; }, true);
  app.addEventListener('input', event => {
    if (event.target.hasAttribute('data-album-search')) {
      query = event.target.value;
      filterRecords(app, query);
    }
  });
  app.addEventListener('keydown', event => {
    if (event.target.matches('.context-image-picker') && ['Enter',' '].includes(event.key)) {
      event.preventDefault(); event.target.querySelector('input')?.click();
    }
  });
  return {
    topicDraft(key) { return Object.hasOwn(topics, key) ? topics[key].draft : ''; },
    prepare(root, state, portrait, icon) {
      if (scope !== state.character || previousRoute !== state.route) {
        if (scope !== state.character) dismissed = new Set();
        scope = state.character; previousRoute = state.route; openId = ''; query = '';
      }
      if (state.trialAccess?.public_profile !== 'email-text') {
        const scroll = root.querySelector('.apricot-scroll');
        if (scroll?.matches('.home-scroll')) home(scroll, state, portrait, {dismissed});
        if (scroll?.matches('.profile-scroll')) profile(scroll, state, portrait, icon);
        if (!state.memoryV41 && state.route === 'assets' && scroll?.querySelector('[data-action=refresh-assets]')) memories(scroll, state, icon, {query});
        if (scroll && ['room','journal'].includes(state.route)) albumDetail(scroll, state.route);
        const room = root.querySelector('.room-chat');
        if (room) prepareRoom(room, state, icon);
        if (root.querySelector('.apricot-chat')) chat(root);
        const menu = root.querySelector('.apricot-chat-menu-items');
        if (menu) {
          for (const [action, title] of [['open-activities','一起互动'],['open-character-profile','当前陪伴']]) {
            const first = menu.querySelector('[data-action="'+action+'"]');
            first?.insertAdjacentHTML('beforebegin','<div class="apricot-section"><h2>'+title+'</h2></div>');
          }
        }
      }
      tools(root, state.theme === 'night');
    },
    restore() {
      observer.disconnect();
      const composer = app.querySelector('.bottom-dock .composer-wrap');
      if (composer) { observer.observe(composer); measureComposer(); }
      const sheet = openId && document.getElementById(openId);
      if (sheet && !sheet.open) { alignSheet(sheet); sheet.showModal(); }
    }
  };
}
