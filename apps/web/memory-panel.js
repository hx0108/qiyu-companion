// 生活事件、记忆引用和按服务端能力启用的记忆管理。页面状态由 app.js 提供。
// 样式复用 app.js 既有 sheet/card/field/btn 类，不新增设计体系。

const KIND_LABELS = { INTERVIEW: "面试", READING: "阅读", CREATION: "创作", OTHER: "其他" };
const DOMAIN_LABELS = { REAL_LIFE: "现实生活", FICTIONAL_SHARED: "共同虚构" };
const STATUS_LABELS = { PLANNED: "计划中", IN_PROGRESS: "进行中", COMPLETED: "已完成", CANCELLED: "已取消" };
const REF_REASON_LABELS = {
  MISSING: "来源已不存在",
  DELETED: "来源已被删除",
  EXPIRED: "来源已到期",
  SUPERSEDED: "已有新版本",
  UNSUPPORTED: "类型不受支持"
};

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}

function memoryThreadPanel({ threads, nextCursor, detail, source, busy }) {
  if (!threads.length) return '';
  const disabled = busy ? 'disabled' : '';
  const stage = (value) => STATUS_LABELS[value] ?? '';
  const dateLabel = (entry) => entry.effective_date ?? `提及于 ${new Date(entry.expressed_at).toLocaleString()}`;
  const cards = threads.map((thread) => {
    const expanded = detail?.thread.thread_id === thread.thread_id;
    const entries = expanded ? detail.entries.map((entry) => `<li><b>${escapeHtml(entry.display_text)}</b><small>${escapeHtml(stage(entry.stage))} · ${escapeHtml(dateLabel(entry))}</small><div class="button-row"><button class="btn btn-line" data-action="memory-thread-source" data-message-id="${escapeHtml(entry.message_id)}" ${disabled}>查看原话</button><button class="btn btn-line" data-action="revise-asset" data-asset-id="${escapeHtml(entry.asset_id)}" ${disabled}>修订</button><button class="btn btn-danger" data-action="delete-asset" data-asset-id="${escapeHtml(entry.asset_id)}" ${disabled}>删除</button></div>${source?.messageId === entry.message_id ? `<blockquote class="memory-quote">${escapeHtml(source.text)}</blockquote>` : ''}</li>`).join('') : '';
    const more = expanded && detail.next_cursor ? `<button class="btn btn-line" data-action="memory-thread-more-entries" ${disabled}>更早的进展</button>` : '';
    const toggle = `<button class="btn btn-line" data-action="toggle-memory-thread" data-thread-id="${escapeHtml(thread.thread_id)}" aria-expanded="${expanded}" ${disabled}>${expanded ? '收起进展' : '查看进展'}</button>`;
    return `<article class="asset timeline-entry" data-entry-type="MEMORY_THREAD"><div><b>${escapeHtml(thread.current.display_text)}</b><small>${escapeHtml(stage(thread.current.stage))} · 自动整理</small>${expanded ? `<ul class="stack">${entries}</ul>${more}` : ''}</div><div class="button-row">${toggle}</div></article>`;
  }).join('');
  return `<section class="stack" aria-label="事件进展"><h2>事件进展</h2>${cards}${nextCursor ? `<button class="btn btn-line" data-action="memory-thread-more" ${disabled}>更多事件</button>` : ''}</section>`;
}

const TOPIC_LABELS = { communication: '沟通偏好', interests: '兴趣与偏好', goals: '目标', recent: '近期事项' };

function memoryTopicPanel({ topics, openTopic, source, busy }) {
  if (!topics.length) return '';
  const disabled = busy ? 'disabled' : '';
  const cards = topics.map((topic) => {
    const expanded = topic.topic_key === openTopic;
    const entries = expanded ? topic.entries.map((entry) => {
      const id = escapeHtml(entry.asset_id);
      const original = entry.message_id ? `<button class="btn btn-line" data-action="memory-topic-source" data-message-id="${escapeHtml(entry.message_id)}" ${disabled}>查看原话</button>` : '';
      const quote = source?.messageId === entry.message_id ? `<blockquote class="memory-quote">${escapeHtml(source.text)}</blockquote>` : '';
      return `<li><b>${escapeHtml(entry.display_text)}</b><div class="button-row">${original}<button class="btn btn-line" data-action="revise-asset" data-asset-id="${id}" ${disabled}>修订</button><button class="btn btn-danger" data-action="delete-asset" data-asset-id="${id}" ${disabled}>删除</button></div>${quote}</li>`;
    }).join('') : '';
    return `<article class="asset timeline-entry" data-entry-type="MEMORY_TOPIC"><div><button class="btn btn-line" data-action="toggle-memory-topic" data-topic-key="${escapeHtml(topic.topic_key)}" aria-expanded="${expanded}" ${disabled}>${escapeHtml(TOPIC_LABELS[topic.topic_key] ?? '回忆')} · ${topic.entries.length} 条</button>${expanded ? `<ul class="stack">${entries}</ul>` : ''}</div></article>`;
  }).join('');
  return `<section class="stack" aria-label="记忆专题"><h2>记忆专题</h2>${cards}</section>`;
}

// life_event 候选的确认 sheet：与通用候选的差异是日期确认区——含糊时间
// （raw_time_text / time_uncertain）给出修正输入；确认必须整体字段合法
// （confirm-edited 提交完整 life_event 字段集，服务端 400 会带 missing_fields）。
function lifeEventCandidateSheet({ candidate, busy = false, draft = null }) {
  const value = candidate?.normalized_value?.life_event ?? {};
  const title = draft?.title ?? value.title ?? "";
  const scheduledAt = draft?.scheduled_at ?? value.scheduled_at ?? "";
  const vague = !scheduledAt && (value.time_uncertain === true || Boolean(value.raw_time_text));
  const kindOptions = Object.entries(KIND_LABELS).map(([code, label]) => `<option value="${code}" ${value.event_kind === code ? "selected" : ""}>${label}</option>`).join("");
  const domainOptions = Object.entries(DOMAIN_LABELS).map(([code, label]) => `<option value="${code}" ${value.domain === code ? "selected" : ""}>${label}</option>`).join("");
  return `<section class="sheet" role="dialog" aria-modal="true" aria-label="生活事件确认"><div class="grabber"></div><div class="sheet-head"><div><span class="aigc">生活事件</span><h3>这件事需要你确认</h3><p>确认前只是候选，不会自动成为事实</p></div><button class="close" data-action="back-chat" aria-label="关闭">×</button></div>
<label class="field"><span>事件标题（不超过 80 字）</span><input id="life-event-title" maxlength="80" value="${escapeHtml(title)}"></label>
<div class="button-row"><label class="field field-pair"><span>类型</span><select id="life-event-kind">${kindOptions}</select></label><label class="field field-pair"><span>归属</span><select id="life-event-domain">${domainOptions}</select></label></div>
<label class="field"><span>${vague ? "时间待确认（模型只听懂了「" + escapeHtml(value.raw_time_text ?? "大概") + "」，请补充具体时间）" : "时间（可选修改）"}</span><input id="life-event-scheduled-at" type="datetime-local" value="${escapeHtml(toLocalInputValue(scheduledAt))}"></label>
${vague ? '<div class="rights"><span>不补时间也可以确认——之后在时间线里随时补。</span></div>' : ""}
<div class="sheet-actions"><button class="btn btn-line" data-action="reject-candidate" ${busy ? "disabled" : ""}>不记住</button><button class="btn btn-secondary" data-action="confirm-edited-candidate" ${busy ? "disabled" : ""}>保存修改并确认</button><button class="btn btn-primary wide" data-action="confirm-candidate" ${busy ? "disabled" : ""}>直接确认</button></div>
<p class="note">确认后可在「关系时间线 · 事件」中改期、修订或删除；删除带服务端回执。</p></section>`;
}

// 从 DOM 收集完整 life_event 字段集（confirm-edited 的 body.life_event）。
// 空 datetime → null（清空=需要回头补时间，由服务端标记）。
function collectLifeEventCandidateFields(root = document) {
  const title = root.querySelector("#life-event-title")?.value?.trim() ?? "";
  const eventKind = root.querySelector("#life-event-kind")?.value ?? "OTHER";
  const domain = root.querySelector("#life-event-domain")?.value ?? "REAL_LIFE";
  const localValue = root.querySelector("#life-event-scheduled-at")?.value ?? "";
  const scheduledAt = localValue ? new Date(localValue).toISOString() : null;
  return { title, event_kind: eventKind, domain, scheduled_at: scheduledAt, timezone: "Asia/Shanghai" };
}

// 本轮记忆引用面板（bottom-sheet 内容）：逐项列注入来源；available:false 的
// 项只给不可用标记与原因，不回正文（服务端合同如此，前端如实呈现）。
function memoryReferenceSheet(payload) {
  const references = Array.isArray(payload?.references) ? payload.references : [];
  const rows = references.map((ref) => {
    const badge = ref.kind === "LIFE_EVENT" ? "事件" : ref.origin === "AUTOMATIC" ? "自动记忆" : "记忆";
    const label = ref.kind === "LIFE_EVENT" ? (ref.available ? ref.title : `事件 · ${shortId(ref.id)}`) : (ref.available ? ref.display_text : `记忆 · ${shortId(ref.id)}`);
    const meta = ref.available
      ? (ref.kind === "LIFE_EVENT" ? `${STATUS_LABELS[ref.status] ?? ref.status ?? ""}${ref.scheduled_at ? " · " + escapeHtml(formatWhen(ref)) : ""}` : `v${escapeHtml(ref.version ?? "?")}`)
      : `${REF_REASON_LABELS[ref.reason] ?? "不可用"}${ref.current_version ? " · 当前 v" + escapeHtml(ref.current_version) : ""}`;
    return `<div class="memory-ref-row ${ref.available ? "available" : "unavailable"}"><span class="ref-kind">${badge}</span><span class="ref-copy"><b>${escapeHtml(label)}</b><small>${meta}</small></span><span class="ref-state">${ref.available ? "可用" : "已失效"}</span></div>`;
  }).join("");
  return `<section class="sheet" role="dialog" aria-modal="true" aria-label="本轮记忆引用"><div class="grabber"></div><div class="sheet-head"><div><span class="aigc">来源透明</span><h3>这一轮参考了这些记录</h3><p>生成回复时实际注入的记忆与事件</p></div><button class="close" data-action="close-memory-refs" aria-label="关闭">×</button></div><div class="memory-ref-list">${rows || '<p class="muted">本轮没有注入任何记忆。</p>'}</div><p class="note">来源修订或删除后，这里会如实显示“已失效”，不会假装记忆仍然存在。</p></section>`;
}

// 时间线事件卡（filter=event）：修订/删除走事件路由（带版本与回执）。
// 六项能力 A2：followup 概要（{enabled, followup_kind, due_at, job_state}）存在
// 时渲染「提醒我」开关——确认事件 ≠ 允许提醒，开启/关闭都要单独一次点击
//（PUT/DELETE followup 带 expected_version，409 时前端提示刷新重试）。
// 六项能力 A3：事件未绑定计划时可「一起准备」（POST 草案；接受才开始）；
// 有卡片身份行时「查看卡片」（GET /artifacts 现场渲染的 bottom-sheet）。
function lifeEventTimelineCard(event, { busy = false } = {}) {
  const when = event.scheduled_at ? formatWhen(event) : "时间待补充";
  const followup = event.followup ?? null;
  const followupMeta = followup?.enabled
    ? ` · 提醒已开${followup.due_at ? " " + escapeHtml(new Date(followup.due_at).toLocaleString()) : ""}`
    : "";
  const planMeta = event.plan ? ` · 计划${event.plan.state === "ACTIVE" ? "进行中" : event.plan.state === "PAUSED" ? "已暂停" : "草案中"}` : "";
  const followupToggle = followup
    ? `<button class="btn ${followup.enabled ? "btn-danger" : "btn-line"}" data-action="toggle-event-followup" data-event-id="${escapeHtml(event.event_id)}" data-followup-on="${followup.enabled ? "true" : "false"}" data-expected-version="${escapeHtml(event.version ?? "")}" data-event-status="${escapeHtml(event.status ?? "")}" ${busy ? "disabled" : ""}>${followup.enabled ? "关闭提醒" : "提醒我"}</button>`
    : "";
  const planButton = !event.plan && event.status !== "CANCELLED"
    ? `<button class="btn btn-line" data-action="create-plan-for-event" data-event-id="${escapeHtml(event.event_id)}" ${busy ? "disabled" : ""}>一起准备</button>`
    : "";
  const cardButton = event.artifact_id
    ? `<button class="btn btn-line" data-action="open-event-card" data-artifact-id="${escapeHtml(event.artifact_id)}" ${busy ? "disabled" : ""}>查看卡片</button>`
    : "";
  return `<article class="asset timeline-entry" data-entry-type="LIFE_EVENT"><div><b>${escapeHtml(event.display_text ?? event.title)}</b><small>${DOMAIN_LABELS[event.domain] ?? event.domain} · ${STATUS_LABELS[event.status] ?? event.status} · ${escapeHtml(when)} · 版本 ${escapeHtml(event.version ?? "?")}${followupMeta}${planMeta}</small></div><div class="button-row"><button class="btn btn-line" data-action="revise-event" data-event-id="${escapeHtml(event.event_id)}" ${busy ? "disabled" : ""}>修订</button>${cardButton}${planButton}${followupToggle}<button class="btn btn-danger" data-action="delete-event" data-event-id="${escapeHtml(event.event_id)}" ${busy ? "disabled" : ""}>删除</button></div></article>`;
}

// 事件修订表单（409 冲突时保留草稿重试）。
function lifeEventReviseForm(event, draft = {}) {
  const title = draft.title ?? event.title ?? "";
  const scheduledAt = draft.scheduled_at ?? event.scheduled_at ?? "";
  const statusOptions = Object.entries(STATUS_LABELS).map(([code, label]) => `<option value="${code}" ${(draft.status ?? event.status) === code ? "selected" : ""}>${label}</option>`).join("");
  return `<section class="sheet" role="dialog" aria-modal="true" aria-label="修订生活事件"><div class="grabber"></div><div class="sheet-head"><div><span class="aigc">修订</span><h3>调整这件事</h3><p>旧版本会保留历史，只改日期不会自动改完成状态</p></div><button class="close" data-action="close-event-revision" aria-label="关闭">×</button></div>
<label class="field"><span>标题</span><input id="event-revise-title" maxlength="80" value="${escapeHtml(title)}"></label>
<label class="field"><span>时间</span><input id="event-revise-scheduled-at" type="datetime-local" value="${escapeHtml(toLocalInputValue(scheduledAt))}"></label>
<label class="field"><span>状态</span><select id="event-revise-status">${statusOptions}</select></label>
<div class="sheet-actions"><button class="btn btn-line" data-action="close-event-revision">取消</button><button class="btn btn-primary wide" data-action="submit-event-revision" data-event-id="${escapeHtml(event.event_id)}" data-expected-version="${escapeHtml(event.version)}">保存修改</button></div></section>`;
}

// datetime-local 需要 YYYY-MM-DDTHH:mm 本地格式。
function toLocalInputValue(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function fromLocalInputValue(local) {
  if (!local) return null;
  const date = new Date(local);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function formatWhen(ref) {
  const date = new Date(ref.scheduled_at);
  if (Number.isNaN(date.getTime())) return String(ref.scheduled_at ?? "");
  return ref.time_precision === "MINUTE" ? date.toLocaleString() : date.toLocaleDateString();
}

function shortId(id) { return String(id ?? "").slice(-4); }


// V4.1 keeps the actual email bundle and the standalone client on one set of
// controls. Authority, transitions and expiry remain server decisions.
const categories41 = {
  Q1:['称呼与所在城市','称呼和城市级近况，最多 90 天，不记录详细住址'],
  Q2:['兴趣与偏好','例如饮品和适用条件，最多 90 天'],
  Q3:['近期事项','面试进度与安排，未定期的准备信息最多 30 天'],
  Q4:['相处方式','适用场景和回应方式，最多 90 天'],
  Q5:['共同经历','一起做过的事和进度，随必要来源到期'],
  Q6:['阶段目标','你明确说过的目标和进展，最多 30 天'],
  Q7:['接续约定','下次回来时最多轻问一次，未指定日期最多 7 天，不发提醒'],
  Q8:['回应反馈','明确有用或不合适的方法，最多 14 天、限一次匹配']
};
const stateNames41 = {
  CURRENT:'可使用', ACTIVE:'可使用', AVAILABLE:'可使用', PAUSED:'已暂停', SUPPRESSED:'已停用',
  HIDDEN:'已停用', HISTORICAL:'仅历史', HISTORY:'仅历史', RESTRICTED:'受限', EXPIRED:'已到期',
  OPEN:'进行中', DONE:'已完成', CANCELLED:'已取消', WAITING:'待接续', CLOSED:'已结束',
  PRESENTED:'已问过', UNKNOWN:'呈现待核实', IN_FLIGHT:'正在发送', NO_PROMPT:'不主动问',
  PENDING:'等待处理', RESOLVED_NEW:'仅历史', BLOCKED:'已限制', VALID:'来源有效',
  UNAVAILABLE:'来源不可用', REVOKED:'已撤销', DELETED:'已删除'
};
const token41 = value => Number.isSafeInteger(value) && value >= 0;
const time41 = value => Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleDateString('zh-CN') : '';
const label41 = value => stateNames41[value] || '待核实';
const attribute41 = (name,value) => ' data-' + name + '="' + escapeHtml(value) + '"';
function button41(action,text,id,op,extra='') {
  return '<button type="button" class="btn btn-line" data-action="m41-' + action + '"' +
    (id ? attribute41('id',id) : '') + (op ? attribute41('op',op) : '') + extra + '>' + escapeHtml(text) + '</button>';
}
function available41(row) {
  return !row.deleted_at && (!row.valid_until || Date.parse(row.valid_until)>Date.now()) &&
    (!row.state || row.state === 'ACTIVE') &&
    !['EXPIRED','DELETED','REVOKED'].includes(row.usage_state);
}

function searchable41(row) {
  return ['CURRENT','ACTIVE','AVAILABLE'].includes(row.usage_state) &&
    ['AVAILABLE','VALID'].includes(row.source_status) && row.fact_conflict!=='OPEN';
}

function unavailable41(item) {
  return !item || item.deleted_at || item.revoked_at || item.source_invalidated || item.text===null ||
    ['DELETED','REVOKED','UNAVAILABLE','EXPIRED'].includes(item.source_status);
}

function createMemoryV41({ state, app, api, characterId, conversationId, bearerToken, uuid, render,
  refreshMemoryAndAssets, setBusy, setToast, serverMessage, confirmMemoryDeletion, ensureConversation,
  stopPrivateAudioPlayback, canOfferMemory=()=>false }) {
  let owner=null;
  const active = () => state.memoryV41?.scope_version === 'v4.1' && (!owner || owner());
  const supports = feature => {
    const caps = state.memoryV41?.capabilities;
    return Array.isArray(caps) ? caps.includes(feature) : caps?.[feature] === true;
  };
  const snapshot = (includeConversation=true) => {
    const role=characterId(), conversation=conversationId(), token=bearerToken();
    const view=state.memoryView41, generation=state.character?.version;
    return () => view===state.memoryView41 && generation===state.character?.version &&
      token===bearerToken() && role===characterId() &&
      (!includeConversation || conversation===conversationId());
  };
  const mode = () => state.memoryMode41?.conversation === conversationId() ? state.memoryMode41 : null;
  const mayRecall=()=> active() && !state.memoryV41.read_paused && mode()?.mode!=='TEMPORARY';
  const preferencePath = () => '/privacy/automatic-memory' + (conversationId() ? '?conversation_id='+encodeURIComponent(conversationId()) : '');

  // Invalidating the management cache never erases a person's own chat history.
  function invalidate({audio=true, pending=true, attachments=false}={}) {
    state.memoryEvidence41=Symbol();
    state.memoryRefsPanel=state.memoryRefScope41=state.memoryRecap41=state.memoryControls41=null;
    state.memoryArchive41=state.memoryThreads=null;
    if (pending) state.memoryListRead=null;
    state.assets=[]; state.timeline=[]; state.homeEvents=[];
    if (audio) {
      stopPrivateAudioPlayback?.();
      for (const item of state.audioUrls?.values()||[]) if (item.url) URL.revokeObjectURL(item.url);
      state.audioUrls?.clear();
      state.messageAudioPrewarm=null;
    }
    if (attachments) {
      for (const url of state.imageUrls?.values()||[]) URL.revokeObjectURL(url);
      state.imageUrls?.clear();
      state.deletedImageIds?.clear();
    }
  }

  function install(pref, interval = pref?.memory_mode) {
    if (pref?.scope_version !== 'v4.1') return false;
    if (active() && (pref.version < state.memoryV41.version ||
      (pref.version===state.memoryV41.version && pref.control_revision < state.memoryV41.control_revision))) return false;
    const previous=active()?state.memoryV41:null;
    if (state.memoryV41 && (!previous || previous.version!==pref.version ||
        previous.control_revision!==pref.control_revision || previous.read_paused!==pref.read_paused)) {
      invalidate({pending:false,attachments:!previous});
    }
    owner=snapshot(false);
    state.memoryV41 = !pref.scope_token && previous && previous.version===pref.version && previous.scope_token ?
      {...pref,scope_token:previous.scope_token} : pref;
    state.automaticMemoryEnabled = pref.enabled === true;
    state.automaticMemoryVersion = pref.version;
    if (interval && token41(interval.version) && interval.version >= (mode()?.version ?? 0) &&
        ['TEMPORARY','RESUME'].includes(interval.mode)) {
      state.memoryMode41 = { mode:interval.mode,version:interval.version,conversation:conversationId() };
    }
    state.candidates = [];
    state.lastRejectedCandidate = null;
    state.selectedCandidate = null;
    state.memoryThreads = null;
    state.homeEvents = [];
    return true;
  }

  // A first choice and an explicit restart in settings are distinct actions.
  // Bind the button to the disclosed scope, never to a token in the DOM.
  function offerFor(p,inChat) {
    if (!active() || !canOfferMemory() || !bearerToken() || !characterId() ||
        p.enabled!==false || p.read_paused!==false || mode()?.mode==='TEMPORARY' ||
        !token41(p.version) || !token41(p.control_revision)) return null;
    const available=p.available_categories, selected=p.allowed_categories;
    if (!Array.isArray(available) || !available.length || !Array.isArray(selected) ||
        available.some(k=>typeof k!=='string'||!Object.hasOwn(categories41,k)) ||
        selected.some(k=>!available.includes(k)) || new Set(available).size!==available.length ||
        new Set(selected).size!==selected.length) return null;
    const first=p.source==='DEFAULT' && p.version===0 && !selected.length;
    if (!first && (inChat || p.source!=='USER' || p.version===0)) return null;
    if (inChat && state.messages?.some(m=>String(m.actor??m.role).toUpperCase()==='USER') &&
        state.memoryNotice?.kind!=='choose') return null;
    const keys=selected.length?selected:available;
    const stamp=[inChat?'chat':'data',p.source,p.version,p.control_revision,available.join('-'),selected.join('-')].join('.');
    return {keys,stamp,restart:selected.length>0};
  }

  function automaticChoice(inChat) {
    const offer=offerFor(state.memoryV41,inChat);
    if (!offer) return '';
    const {keys,stamp,restart}=offer;
    const names=keys.map(k=>categories41[k][0]).join('、');
    const details=keys.map(k=>'<li>'+categories41[k].join(' · ')+'</li>').join('');
    return '<section class="settings-panel m41" aria-label="自动记忆设置" data-m41-offer>'+
      '<p>开启后，从下一条消息起按角色自动记住'+names+'。可在「数据与隐私」暂停或删除。</p>'+
      '<details><summary>查看范围和保存期限</summary><ul>'+details+'</ul><p>原聊天或必要来源先到期时，相关内容也会停用。</p></details>'+
      '<div class="button-row">'+button41('auto',restart?'按原范围恢复新增':'开启自动记忆',null,stamp)+
      (inChat?button41('chat-only','仅聊天',null,stamp):'')+'</div></section>';
  }

  function privacy() {
    if (!active()) return '';
    const p=state.memoryV41;
    const stopped=p.enabled!==true, paused=p.read_paused===true;
    const selected=Array.isArray(p.allowed_categories) ? p.allowed_categories : [];
    const options=(Array.isArray(p.available_categories) ? p.available_categories : [])
      .filter(key=>Object.hasOwn(categories41,key)).map(key=>{
        const [title,description]=categories41[key];
        return '<label class="check-row"><input data-m41-category type="checkbox" value="'+key+'"'+
          (selected.includes(key)?' checked':'')+'><span><b>'+title+'</b><small>'+description+'</small></span></label>';
      }).join('');
    const scope = p.scope_token && options && token41(p.version) ?
      '<details><summary>自定义记忆范围</summary><p>仅从下一条新消息开始，在对应角色的对话中使用。原聊天或必要来源先到期时，相关内容也会停用。可随时停止新增、暂停使用或删除。</p>'+
      options+button41('grant',stopped?'开启所选记忆':'保存所选范围')+'</details>' :
      '<p>记忆范围暂不可用，请重新加载。</p>';
    const status = paused?'已暂停':stopped?(p.source==='DEFAULT'?'未开启':'停止新增'):selected.length?'自动记忆已开启':'仅使用原授权范围';
    const description = paused?'暂不新增或使用长期记忆。恢复后不补记暂停期间的内容。':
      stopped?(p.source==='DEFAULT'?'开启后由系统自动整理，无需逐条确认。':'已保存的有效记忆仍可使用。'):'仅记住授权范围内的新消息。随时可以修改或删除。';
    return '<section class="settings-panel m41"><div class="settings-section-head"><h2>自动记忆</h2><small>'+status+
      '</small></div><p>'+description+'</p>'+automaticChoice(false)+scope+
      '<div class="button-row">'+(stopped?'':button41('stop','停止新增'))+
      button41('pause',paused?'恢复使用':'暂停记忆')+'</div>'+
      '<p>临时聊天只使用该段对话，原聊天仍按保留设置保存。</p>'+button41('mode',mode()?.mode==='TEMPORARY'?'结束临时聊天':'本次临时聊天')+
      (supports('controls') && characterId()?button41('controls','查看使用限制'):'')+
      (supports('clear')?'<details><summary>清除记忆</summary>'+ (characterId()?button41('clear','清除此角色的记忆',characterId(),'CHARACTER'):'')+
        button41('clear','清除全部角色的记忆',null,'ACCOUNT')+'</details>':'')+
      archives()+controls()+'</section>';
  }
  function chat() {
    if (!active()) return '';
    if (mode()?.mode==='TEMPORARY') return '<div class="memory-banner m41">临时聊天 · 不使用长期记忆 '+button41('mode','结束临时聊天')+'</div>';
    if (state.memoryV41.read_paused) return '<div class="memory-banner m41">记忆已暂停 '+button41('pause','恢复使用')+'</div>';
    return automaticChoice(true);
  }
  function menu() {
    return active()?'<button type="button" class="apricot-setting" data-action="m41-mode">'+
      (mode()?.mode==='TEMPORARY'?'结束临时聊天':'本次临时聊天')+'</button>'+
      '<button type="button" class="apricot-setting" data-action="open-data">记忆与隐私</button>':'';
  }
  function archives() {
    const list = state.characterManagement?.archived_characters || [];
    if (!list.length) return '';
    const selected = list.find(c=>c.character_id===state.memoryArchive41?.id);
    return '<details'+(selected?' open':'')+'><summary>归档角色的记忆</summary>'+
      list.map(c=>button41('archive',c.name,c.character_id)).join('')+
      (selected?'<h3>'+escapeHtml(selected.name)+'</h3>'+(state.memoryArchive41.rows.filter(a=>a.character_id===selected.character_id && available41(a)).map(a=>
        '<article class="asset"><b>'+escapeHtml(unavailable41(a)?'来源已失效':a.display_text)+'</b>'+ (a.can_delete===true?button41('archive-delete','删除',a.asset_id):'')+'</article>').join('')||
        '<p>没有可查看的记录。</p>'):'')+'</details>';
  }
  function controls() {
    if (!state.memoryControls41 || state.memoryControls41.id!==characterId()) return '';
    const names={NO_PROMPT:'不主动问',SUPPRESS:'不再提及',AMBIGUOUS:'暂缓使用',PAUSE:'暂停记忆',ROLE_PAUSE:'角色已暂停'};
    return '<section><h3>当前角色的限制</h3><p>解除限制不会重新触发已结束的接续约定。</p>'+(state.memoryControls41.rows.map(c=>
      '<article class="asset"><b>'+escapeHtml(names[c.kind] || '限制使用')+'</b><small>'+escapeHtml(time41(c.created_at))+'</small>'+
      (c.can_release===true && c.control_id && token41(c.version) ? button41('release','解除此限制',c.control_id):'')+
      '</article>').join('')||'<p>未查询到限制。</p>')+'</section>';
  }

  function record(row) {
    const id=row.asset_id;
    if (unavailable41(row)) return '<details class="m41-record" data-m41-record data-m41-restricted>'+
      '<summary>来源已失效</summary>'+(row.can_delete===true?button41('delete','删除',id):'')+'</details>';
    const actions=Array.isArray(row.allowed_actions) ? row.allowed_actions : [];
    const usage=row.fact_conflict==='OPEN'?'待核实':row.usage_state ? label41(row.usage_state) :
      row.fact_conflict==='RESOLVED_NEW'?'仅历史':'';
    const origin=row.origin==='AUTOMATIC'?'自动记住':row.origin==='USER_CONFIRMED'?'由你保存':'历史记录';
    const domain=row.semantic_domain || row.value?.semantic_domain;
    const meta=[categories41[row.category]?.[0],domain==='FICTIONAL_SHARED'?'共同虚构':'',origin,usage,row.task_state && label41(row.task_state),
      row.opportunity_state && label41(row.opportunity_state)].filter(Boolean);
    const labels={SUPPRESS:'不再提及',RESTORE:'恢复使用',NO_PROMPT:'不再主动问',ALLOW_PROMPT:'允许主动问'};
    const dates=[row.created_at?'记录于 '+time41(row.created_at):'',row.valid_until?'有效至 '+time41(row.valid_until):'',
      row.source_status ? '来源'+({AVAILABLE:'可用',VALID:'有效',UNAVAILABLE:'不可用',REVOKED:'已撤销',EXPIRED:'已到期'}[row.source_status]||'待核实'):''].filter(Boolean);
    const scheduledAt=row.scheduled_at || row.value?.scheduled_at;
    const scheduled=actions.includes('RESCHEDULE') ? '<label class="field">新的接续时间<input type="datetime-local" data-m41-date></label>'+button41('task','改时间',id,'RESCHEDULE') : '';
    const event=row.type==='life_event' && state.timeline?.find(e=>e.entry_type==='LIFE_EVENT' &&
      e.character_id===characterId() && e.asset_id===id && e.event_id);
    const evidence=({Q5:'双方在对话中一起完成的事',Q7:'你在聊天中明确提出的约定',Q8:'对具体回应方式的反馈'})[row.category] ||
      (row.origin==='AUTOMATIC'?'你在聊天中明确表达的内容':'');
    const scene=row.applicable_scene || (row.value?.scene==='TASK_PLANNING'?'梳理和安排任务':'');
    return '<details class="m41-record" data-m41-record'+(searchable41(row)?'':' data-m41-restricted')+'><summary><b>'+escapeHtml(row.display_text)+'</b><small>'+
      escapeHtml(meta.join(' · '))+'</small></summary><p>'+escapeHtml(dates.join(' · '))+'</p>'+
      (evidence?'<p>依据　'+evidence+'</p>':'')+
      (scene?'<p>适用场景　'+escapeHtml(scene)+'</p>':'')+
      (scheduledAt?'<p>接续时间　'+escapeHtml(new Date(scheduledAt).toLocaleString('zh-CN'))+'</p>':'')+
      (event?lifeEventTimelineCard(event,{busy:state.busy}):'')+
      '<div class="button-row">'+(!event && row.can_edit===true ? button41('edit','修订',id):'')+
      Object.entries(labels).filter(([op])=>actions.includes(op)).map(([op,label])=>button41('usage',label,id,op)).join('')+
      (actions.includes('COMPLETE')?button41('task','标记已完成',id,'COMPLETE'):'')+
      (actions.includes('CANCEL')?button41('task','取消接续',id,'CANCEL'):'')+
      (!event && row.can_delete===true ? button41('delete','删除',id):'')+'</div>'+scheduled+'</details>';
  }
  const currentRows=()=>active()?state.assets.filter(a=>a.character_id===characterId() && a.asset_id && available41(a)):[];
  function records() {
    if (!active()) return '<p role="status">记忆范围已变化，请刷新。</p>';
    if (state.memoryLoad41) return '<p role="status" class="empty-state">'+escapeHtml(state.memoryLoad41)+'</p>';
    const groups=[[],[],[]],rows=currentRows();
    for (const a of rows) {
      const group=a.category==='Q5'||a.value?.semantic_domain==='FICTIONAL_SHARED'?2:
        ['Q3','Q6','Q7'].includes(a.category)||['commitment','anniversary','life_event'].includes(a.type)?1:0;
      groups[group].push(a);
    }
    const titles=['关于你','最近的事','我们的故事'];
    for (const group of groups) group.sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at));
    const sections=groups.map((items,i)=>!items.length?'':'<section><h2>'+titles[i]+'</h2>'+items.map(record).join('')+'</section>').join('');
    const recap=mayRecall() && state.memoryRecap41;
    const story = recap ? rows.filter(a=>a.category==='Q5' && searchable41(a) && !unavailable41(a) &&
      a.value?.semantic_domain!=='FICTIONAL_SHARED' && a.semantic_domain!=='FICTIONAL_SHARED' &&
      Date.parse(a.created_at)<=recap && Date.parse(a.created_at)>recap-7*86400000).sort((a,b)=>Date.parse(a.created_at)-Date.parse(b.created_at)) : [];
    const tools='<small>由 AI 整理，可能记错。仅展示当前角色的记录。</small><div class="button-row">'+
      (mayRecall()?button41('recap',recap?'收起回顾':'近七天回顾'):'')+
      '<button class="btn btn-line" data-action="open-data">数据与隐私</button></div>';
    return '<div class="m41">'+tools+(recap?'<section class="settings-panel"><h2>七天内记录的共同经历</h2><small>'+
      escapeHtml(time41(new Date(recap-7*86400000).toISOString())+' – '+time41(new Date(recap).toISOString()))+'</small>'+
      (story.map(a=>'<p>'+escapeHtml(time41(a.created_at)+'　'+a.display_text)+'</p>').join('')||'<p>暂无可回顾的内容。</p>')+'</section>':'')+
      (sections?'<label class="field">搜索当前角色的记录<input type="search" data-m41-search placeholder="搜索已加载的回忆"></label>'+sections+
        '<p data-m41-empty hidden>没有相符的回忆。</p>':'<p class="empty-state">还没有可查看的回忆。</p>')+'</div>';
  }
  const selectedReplyCurrent=payload=>payload && state.messages.some(m=>
    (m.message_id??m.id)===payload.message_id && !unavailable41(m) && !m.memory_revoked_at &&
    (m.version==null || m.version===payload.reply_version));
  function references(payload) {
    if (!mayRecall() || (state.memoryRefScope41 && !state.memoryRefScope41()) ||
        (payload?.control_revision!=null && payload.control_revision!==state.memoryV41.control_revision)) payload=null;
    if (payload && payload===state.memoryRefsPanel && !selectedReplyCurrent(payload)) payload=null;
    const refs = Array.isArray(payload?.references) ? payload.references : [];
    const local=payload?.local_source;
    const item=(r,isLocal)=>{
      if (unavailable41(r) || (!isLocal && r.available!==true) || r.available===false) return '<p>该来源已失效。</p>';
      const asset=currentRows().find(a=>a.asset_id===r.id && a.version===r.version);
      if ((isLocal || r.kind==='ASSET') && (unavailable41(asset) ||
        ['SUPPRESSED','PAUSED','HIDDEN','UNAVAILABLE','BLOCKED'].includes(asset.usage_state))) return '<p>该来源已失效。</p>';
      const bound=asset && (isLocal || r.kind==='ASSET') && payload.message_id && token41(payload.reply_version) &&
        token41(payload.control_revision) && payload.control_revision===asset.control_revision;
      const actions=bound && Array.isArray(asset.allowed_actions) ? asset.allowed_actions : [];
      const data=attribute41('message',payload.message_id);
      return '<article><small>'+(isLocal?'本地接续依据':'本轮模型参考')+' · '+escapeHtml(time41(r.created_at||asset?.created_at))+'</small><p>'+
        escapeHtml(r.display_text||r.title)+'</p><div class="button-row">'+
        (bound && asset.can_edit===true?button41('edit','修订',r.id,null,data):'')+
        (actions.includes('SUPPRESS')?button41('usage','记错了',r.id,'SUPPRESS',data+' data-correction="true"')+button41('usage','不再提及',r.id,'SUPPRESS',data):'')+
        (actions.includes('NO_PROMPT')?button41('usage','不再主动问',r.id,'NO_PROMPT',data):'')+'</div></article>';
    };
    return '<section class="sheet m41" role="dialog" aria-modal="true" aria-label="本轮参考"><div class="sheet-head"><h3>本轮参考</h3><button class="close" data-action="close-memory-refs" aria-label="关闭">×</button></div>'+
      ((local?item(local,true):'')+refs.map(r=>item(r,false)).join('')||'<p>本轮没有可展示的来源。</p>')+'</section>';
  }

  function focusMessage(message) {
    const row=Array.from(app.querySelectorAll('article.message.ai')).find(el=>el.dataset.messageId===message);
    (row?.querySelector('.album-reply, [data-action=open-memory-refs]') ||
      app.querySelector('[data-action=open-chat-menu]'))?.focus({preventScroll:true});
  }
  function closeReferences() {
    const message=state.memoryRefsPanel?.message_id;
    state.memoryRefsPanel=state.memoryRefScope41=state.memoryRefRead41=null;
    render();
    focusMessage(message);
  }
  app.addEventListener?.('keydown',event=>{
    if (!active() || state.busy || !state.memoryRefsPanel) return;
    if (event.key==='Escape') { event.preventDefault(); closeReferences(); return; }
    if (event.key!=='Tab') return;
    const buttons=app.querySelectorAll('.sheet.m41 button:not(:disabled)');
    const first=buttons[0], last=buttons[buttons.length-1];
    if (event.shiftKey && document.activeElement===first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement===last) { event.preventDefault(); first?.focus(); }
  });

  async function refresh() {
    const current=snapshot();
    const p=await api(preferencePath());
    if (!current()) return false;
    if (!install(p)) throw Error('记忆设置已变化，请重新加载。');
    return true;
  }
  const doc=app.ownerDocument;
  let concealed=false;
  doc?.addEventListener('visibilitychange',async()=>{
    if (!active()) return;
    if (doc.visibilityState==='hidden') {
      concealed=true;
      const update=state.route==='assets' || state.route==='data' || state.memoryRefsPanel;
      invalidate({audio:false});
      if (state.route==='assets') state.memoryLoad41='正在核对回忆…';
      if (update) render();
      return;
    }
    if (!concealed || doc.visibilityState!=='visible') return;
    concealed=false;
    const current=snapshot(), route=state.route;
    if (route==='assets' && state.busy) {
      state.memoryLoad41='请刷新以核对回忆。';
      render();
      return;
    }
    if (!['chat','assets','data'].includes(route) || state.busy) return;
    try {
      if (route==='data') await refresh();
      else await refreshMemoryAndAssets();
    } catch {
      if (!current() || route!==state.route) return;
      const unavailable='暂时无法核对记忆状态，请刷新。';
      if (route==='assets') state.memoryLoad41=unavailable;
      else setToast(unavailable);
    }
    if (current() && route===state.route) render();
  });
  const update=(path,body,method='POST')=>api(path,{method,body,idempotent:uuid()});
  const scopedItems=async (resource,key,id) => {
    const result=await api('/'+resource+'?character_id='+encodeURIComponent(id));
    if (!Array.isArray(result?.[key])) throw Error('暂时无法查看记录。');
    if (key==='controls') {
      if (!token41(result.control_revision)) throw Error('暂时无法核对限制版本。');
      return result.controls.filter(c=>!c.character_id || c.character_id===id)
        .map(c=>({...c,character_id:id,control_revision:result.control_revision}));
    }
    return result[key].filter(item=>item.character_id===id);
  };
  // A clear returns a list of jobs, never a batch-level completion receipt.
  // Read only the visible page. Do not persist account, source or proof data.
  const pageSize=6;
  const batchCurrent=batch=>active() && batch && batch===state.memoryBatch41 && batch.current();
  const jobTypes={RELATIONSHIP_ASSET:'记忆',LIFE_EVENT:'事件'};
  function checkedJob(expected,payload) {
    const job=payload?.deletion_job, receipt=payload?.deletion_receipt;
    const unknown={key:'unknown',summary:'进度待核实'};
    if (job?.deletion_job_id!==expected.id || job.scope!==expected.scope || !Object.hasOwn(jobTypes,job.scope) ||
        (expected.account && expected.account!==job.account_id) || (expected.asset && expected.asset!==job.asset_id) ||
        (expected.event && expected.event!==job.event_id) || receipt?.progress_verified!==true ||
        !Number.isFinite(Date.parse(receipt.online_disabled_at)) || job.state!==receipt.state ||
        !Array.isArray(receipt.targets) || !receipt.targets.length) return unknown;
    const targets=receipt.targets;
    const done=targets.filter(t=>t.state==='COMPLETED'), failed=targets.filter(t=>t.state==='FAILED');
    if (done.length!==receipt.completed_targets || failed.length!==receipt.failed_targets ||
        targets.length-done.length-failed.length!==receipt.pending_targets ||
        (job.state==='COMPLETED')!==(done.length===targets.length) || (job.state==='FAILED')!==!!failed.length) return unknown;
    const pairs=new Set(targets.map(t=>t.target_type+'/'+t.target_ref));
    if (!pairs.has('RELATIONSHIP_ASSET/'+job.asset_id) ||
        (job.scope==='LIFE_EVENT'&&!pairs.has('LIFE_EVENT/'+job.event_id)) ||
        targets.some(t=>t.target_type==='RELATIONSHIP_ASSET' && !pairs.has('RELATIONSHIP_ASSET_EMBEDDINGS/'+t.target_ref))) return unknown;
    for (const target of done) {
      let proof;
      try { proof=JSON.parse(target.provider_receipt); } catch { return unknown; }
      if (!Number.isFinite(Date.parse(proof?.completed_at)) || proof.soft_deleted ||
          proof.vector_state==='PENDING_WORKER_CLEANUP' ||
          (target.target_type==='RELATIONSHIP_ASSET_EMBEDDINGS' &&
            (!proof.checked || !['VERIFIED_ABSENT','REMOVED','NOT_INDEXED'].includes(proof.vector_state)))) return unknown;
    }
    const deadline=time41(receipt.backup_deadline);
    const count=' · 已核实 '+done.length+'/'+targets.length+' · '+(deadline?'备份保留至 '+deadline:'备份期限待核实');
    if (failed.length) return {key:'failed',summary:'已停用，清理失败 '+failed.length+' 项'+count};
    if (receipt.physical_cleanup_state==='NEEDS_REVIEW') return {key:'unknown',summary:'已停用，清理范围待核实'+count};
    if (job.state==='COMPLETED') return {key:'done',summary:(receipt.physical_cleanup_state==='ROWS_CLEANED_INLINE'?'本地清理完成':'已核实清理完成')+count};
    if (['ONLINE_DISABLED','IN_PROGRESS'].includes(job.state)) return {key:'pending',summary:'已停用，正在清理'+count};
    return unknown;
  }

  async function readBatch(op='REFRESH') {
    const batch=state.memoryBatch41;
    if (!batchCurrent(batch)) return;
    const {jobs}=batch;
    const direction=op==='NEXT'?1:op==='PREVIOUS'?-1:0;
    batch.page=Math.max(0,Math.min(Math.ceil(jobs.length/pageSize)-1,batch.page+direction));
    const page=jobs.slice(batch.page*pageSize,(batch.page+1)*pageSize);
    const request=batch.read=Symbol();
    const current=()=>batchCurrent(batch)&&batch.read===request;
    async function load(job) {
      let progress;
      try {
        const data=await api('/deletion-jobs/'+encodeURIComponent(job.id));
        progress=checkedJob(job,data);
      } catch { progress={key:'unknown',summary:'读取失败，进度待核实'}; }
      if(current())job.progress=progress;
    }
    for(let i=0;i<page.length&&current();i+=2) await Promise.all(page.slice(i,i+2).map(load));
  }

  function batchMarkup() {
    const batch=state.memoryBatch41;
    if(!batchCurrent(batch))return '';
    const {jobs,page,scope}=batch;
    const count=key=>jobs.filter(job=>job.progress?.key===key).length;
    const totals=['已完成 '+count('done'),'清理中 '+count('pending'),'失败 '+count('failed'),
      '待核实 '+count('unknown'),'未查询 '+count(undefined)].join(' · ');
    const start=page*pageSize;
    const detail=jobs.slice(start,start+pageSize).map((job,i)=>
      '<li>第 '+(start+i+1)+' 项 · '+(jobTypes[job.scope]||'关联记录')+' · '+
      escapeHtml(job.progress?.summary||'未查询')+'</li>').join('');
    return '<section class="card deletion m41" aria-live="polite"><b>'+
      (scope==='ACCOUNT'?'全部角色':'当前角色')+'清除进度 · '+jobs.length+' 项</b><p>'+totals+'</p>'+
      '<ul>'+detail+'</ul><div class="button-row">'+
      (page?button41('batch','上一页',null,'PREVIOUS'):'')+
      button41('batch',jobs.length>pageSize?'刷新本页':'刷新进度',null,'REFRESH')+
      (start+pageSize<jobs.length?button41('batch','下一页',null,'NEXT'):'')+
      '<button class="btn btn-line" data-action="open-safety">帮助与反馈</button></div></section>';
  }

  async function clear(scope,id,current) {
    if (!supports('clear') || !['CHARACTER','ACCOUNT'].includes(scope) || (scope==='CHARACTER' && (!id || id!==characterId()))) return;
    const body=scope==='CHARACTER'?{scope,character_id:id}:{scope};
    const preview=await update('/memory-clear/preview',body);
    if (!current()) return;
    const {assets,life_events,candidates}=preview?.affected || {};
    if (preview?.scope!==scope || (scope==='CHARACTER'?preview.character_id!==id:preview.character_id!=null) ||
        ![assets,life_events,candidates].every(token41) || preview.history_visible!==true ||
        !preview.preview_token || !/^[a-f0-9]{64}$/.test(preview.impact_version)) throw Error('无法核实清除范围，未提交。');
    if (!assets && !life_events && !candidates) { setToast('没有可清除的记录。'); return; }
    const title=scope==='CHARACTER'?'当前角色「'+(state.character.name||'当前角色')+'」':'全部角色';
    const impact=assets+' 条记忆、'+life_events+' 个事件和 '+candidates+' 条待处理记录';
    if (!window.confirm('确认清除'+title+'的 '+impact+'？\n清除后此范围的记忆会暂停，原聊天仍按保留期可见。此操作不可撤销。') || !current()) return;
    const receipt=await update('/memory-clear/commit',{...body,preview_token:preview.preview_token,impact_version:preview.impact_version,confirm:true});
    if (!current()) return;
    if (receipt?.scope!==scope || (scope==='CHARACTER'?receipt.character_id!==id:receipt.character_id!=null) ||
        !Array.isArray(receipt.deletion_jobs) || receipt.deletion_jobs.some(job=>!job.deletion_job_id) ||
        ((assets || life_events) && !receipt.deletion_jobs.length)) throw Error('清除结果待核实，请查看删除进度。');
    const jobs=receipt.deletion_jobs.map(j=>({id:j.deletion_job_id,scope:j.scope,asset:j.asset_id,
      event:j.event_id,account:j.account_id}));
    if (jobs.some(j=>typeof j.id!=='string') || new Set(jobs.map(j=>j.id)).size!==jobs.length)
      throw Error('清理任务不完整，请核对删除进度。');
    state.deletionJob=state.deletionReceipt=state.deletionContext41=state.deletionRead41=null;
    state.memoryBatch41=jobs.length?{jobs,scope,page:0,current:snapshot(false)}:null;
    state.deletionUnverified=false;
    invalidate();
    const [settings]=await Promise.all([refresh(),readBatch()]);
    if (current() && settings) setToast('清除已提交。'+(jobs.length?'共 '+jobs.length+' 项清理任务，可逐项查看进度。':''));
  }
  async function act(button) {
    if (!active() || state.busy) return;
    const operation=state.memoryAction41=Symbol();
    const { action,id,op,message }=button.dataset;
    const p=state.memoryV41;
    const selected=action==='m41-grant'?Array.from(app.querySelectorAll('[data-m41-category]:checked'),el=>el.value):[];
    const date=op==='RESCHEDULE'?button.closest('details')?.querySelector('[data-m41-date]')?.value:null;
    const panel=state.memoryRefsPanel;
    let current=snapshot();
    const route=state.route;
    state.chatMenuOpen=false;
    setBusy(true);
    try {
      const quick=action==='m41-auto'||action==='m41-chat-only';
      if (quick || ['m41-grant','m41-pause','m41-stop'].includes(action)) {
        if (!token41(p.version)) throw Error('需要先读取最新设置。');
        const body={enabled:p.enabled,expected_version:p.version};
        if (quick) {
          const inChat=route==='chat';
          if ((!inChat && (route!=='data' || action==='m41-chat-only')) ||
              !op || offerFor(p,inChat)?.stamp!==op) throw Error('记忆设置已变化，请核对后再操作。');
          // Bootstrap and relationship responses may intentionally omit the ticket.
          // Recheck the returned scope and current view before using the fresh ticket.
          const fresh=await api(preferencePath());
          if (!current() || route!==state.route) return;
          const bound=offerFor(state.memoryV41,inChat)?.stamp===op;
          const next=install(fresh) && offerFor(state.memoryV41,inChat);
          if (!bound || next?.stamp!==op) throw Error('记忆设置已变化，请核对后再操作。');
          if (action==='m41-auto') {
            if (typeof fresh.scope_token!=='string' || !fresh.scope_token ||
                (p.scope_token && p.scope_token!==fresh.scope_token)) throw Error('授权已变化，请核对范围后再开启。');
            Object.assign(body,{enabled:true,scope_version:fresh.scope_version,scope_token:fresh.scope_token,categories:next.keys.slice()});
          }
        } else if (action==='m41-grant') {
          if (!selected.length || !p.scope_token || selected.some(key=>!Object.hasOwn(categories41,key) ||
              !p.available_categories?.includes(key))) throw Error('请选取要记住的范围。');
          Object.assign(body,{enabled:true,scope_version:p.scope_version,scope_token:p.scope_token,categories:selected});
        } else if (action==='m41-pause') body.read_paused=!p.read_paused;
        else body.enabled=false;
        await update('/privacy/automatic-memory',body);
        if (!current()) return;
        state.memoryNotice=null;
        invalidate();
        if (!await refresh() || !current()) return;
        const actual=state.memoryV41;
        if (actual.version<=p.version || actual.enabled!==body.enabled ||
            (quick && (actual.version!==p.version+1 || actual.source!=='USER' || actual.read_paused!==false)) ||
            (body.read_paused!==undefined && actual.read_paused!==body.read_paused) ||
            (body.categories && (body.categories.length!==actual.allowed_categories?.length ||
              body.categories.some(c=>!actual.allowed_categories.includes(c))))) throw Error('设置已变化，请核对当前状态。');
        setToast(quick ? (actual.enabled?'已开启自动记忆，从下一条新消息开始。':'仅聊天，不开启自动记忆。') :
          actual.read_paused?'记忆已暂停。':actual.enabled?'已更新记忆范围。':'已停止新增，已有记录仍可使用。');
        return;
      }
      if (action==='m41-mode') {
        if (!conversationId()) {
          const token=bearerToken(), role=characterId();
          if (!role) throw Error('请先选择聊天角色。');
          await ensureConversation();
          if (token!==bearerToken() || role!==characterId()) return;
          current=snapshot();
        }
        if (!mode() && !await refresh()) return;
        if (!current()) return;
        const old=mode();
        if (!old) throw Error('本次会话状态待核实，请刷新。');
        const next=old.mode==='TEMPORARY'?'RESUME':'TEMPORARY';
        const actual=await update('/conversations/'+encodeURIComponent(conversationId())+'/memory-mode',
          {mode:next,expected_version:old.version});
        if (!current()) return;
        if (actual.mode!==next || !token41(actual.version) || actual.version<=old.version) throw Error('临时聊天状态待核实。');
        state.memoryMode41={conversation:conversationId(),mode:next,version:actual.version};
        state.memoryNotice=null;
        invalidate();
        setToast(next==='TEMPORARY'?'本段不使用长期记忆，聊天记录按原设置保留。':'临时聊天已结束，本段内容不会补记。');
        return;
      }
      if (action==='m41-clear') return await clear(op,id,current);
      if (action==='m41-batch') return await readBatch(op);
      if (action==='m41-controls' || action==='m41-release') {
        if (!supports('controls') || !characterId()) return;
        if (action==='m41-release') {
          const c=state.memoryControls41?.rows.find(r=>r.control_id===id && r.can_release===true && r.character_id===characterId());
          if (!c || !token41(c.version) || !token41(c.control_revision)) return;
          const released=await update('/memory-controls/'+encodeURIComponent(id)+'/release',
            {expected_version:c.version,expected_control_revision:c.control_revision});
          if (released?.result!=='RELEASED') throw Error('操作结果待核实，请刷新。');
          if (!current() || !await refresh()) return;
        }
        state.memoryControls41=null;
        const rows=await scopedItems('memory-controls','controls',characterId());
        if (current() && route===state.route) state.memoryControls41={id:characterId(),rows};
        return;
      }
      if (action==='m41-archive' || action==='m41-archive-delete') {
        const archive=state.memoryArchive41;
        const role=action==='m41-archive'?id:archive?.id;
        if (!role || !state.characterManagement?.archived_characters?.some(c=>c.character_id===role)) return;
        if (action==='m41-archive-delete') {
          if (!archive.rows.some(a=>a.asset_id===id && a.can_delete===true)) return;
          if (!await confirmMemoryDeletion('relationship-assets',id) || !current()) return;
        }
        state.memoryArchive41=null;
        const rows=await scopedItems('relationship-assets','assets',role);
        if (current() && route===state.route) state.memoryArchive41={id:role,rows:rows.filter(available41)};
        return;
      }
      if (action==='m41-recap') {
        if (!mayRecall()) return;
        const wasOpen=state.memoryRecap41;
        state.memoryRecap41=null;
        if (!wasOpen) {
          await refreshMemoryAndAssets();
          if (current() && route===state.route && !state.memoryV41.read_paused) state.memoryRecap41=Date.now();
        }
        return;
      }
      const row=currentRows().find(a=>a.asset_id===id);
      if (!row || !token41(row.version)) throw Error('该记忆已变化，请刷新。');
      const path='/relationship-assets/'+encodeURIComponent(row.asset_id);
      let reference;
      if (message) {
        if (!mayRecall() || unavailable41(row) || (state.memoryRefScope41 &&
            (route!=='chat' || !state.memoryRefScope41() || !selectedReplyCurrent(panel)))) throw Error('参考来源已变化，请重新查看。');
        const bound=[...(panel?.references||[]),panel?.local_source].some(r=>r?.id===id && r?.version===row.version &&
          ((r.kind==='ASSET' && r.available===true) || r===panel.local_source));
        if (!bound || message!==panel.message_id || !token41(panel.reply_version) ||
            panel.control_revision!==row.control_revision) throw Error('参考来源已变化，请重新查看。');
        reference={message_id:message,reply_version:panel.reply_version};
      }
      if (action==='m41-delete') {
        if (row.can_delete!==true || !await confirmMemoryDeletion('relationship-assets',id) || !current()) return;
      } else if (action==='m41-edit') {
        if (!row.can_edit) return;
        const text=window.prompt('修订这条记忆',row.display_text)?.trim();
        if (!text || text===row.display_text || !current()) return;
        const edited=await update(path,{expected_version:row.version,display_text:text,...reference},'PATCH');
        if (!edited?.revision) throw Error('修订状态待核实，请刷新。');
      } else {
        if (!Array.isArray(row.allowed_actions) || !row.allowed_actions.includes(op) ||
            !token41(row.control_revision ?? p.control_revision)) throw Error('操作已失效，请刷新。');
        const body={action:op,expected_version:row.version,expected_control_revision:row.control_revision??p.control_revision};
        if (action==='m41-task') {
          if (!token41(row.continuation_revision)) return;
          body.expected_continuation_revision=row.continuation_revision;
          if (op==='RESCHEDULE') {
            if (!date || !Number.isFinite(Date.parse(date))) throw Error('请先选择新的接续时间。');
            body.scheduled_at=new Date(date).toISOString();
          }
          const result=await update(path+'/continuation-actions',body);
          if (result?.result!=='APPLIED') throw Error('约定状态待核实，请刷新。');
        } else if (action==='m41-usage') {
          if (button.dataset.correction && !window.confirm('先停用这条记忆？你也可以在回忆里修改或删除。')) return;
          const result=await update(path+'/usage',{...body,...reference});
          if (result?.result!=='APPLIED') throw Error('使用状态待核实，请刷新。');
        } else return;
      }
      if (!current()) return;
      // A removed source may also back other cards. Re-read the whole visible
      // view before offering any derived content again.
      invalidate();
      if (state.route==='assets') state.memoryLoad41='正在核对回忆…';
      await refreshMemoryAndAssets();
    } catch (error) {
      if (!current()) return;
      if (state.memoryLoad41) state.memoryLoad41='操作结果待核实，请刷新。';
      if (error.status===409) {
        state.memoryRefsPanel=state.memoryArchive41=state.memoryControls41=null;
        try {
          await refresh();
          if (current() && state.route==='assets') await refreshMemoryAndAssets();
        } catch { if (current()) setToast('操作状态待核实，请刷新后查看。'); return; }
        if (current()) setToast('记录或设置已变化，请核对后再操作。');
      } else setToast(error.status===0 || error.status>=500 ? '操作结果待核实，请刷新后查看。' : serverMessage(error));
    } finally {
      if (operation===state.memoryAction41) {
        state.memoryAction41=null;
        setBusy(false);
        if (current() && route===state.route) {
          const target=Array.from(app.querySelectorAll?.('[data-action]')||[]).find(el=>el.dataset.action===action && el.dataset.id===id && el.dataset.op===op);
          if (message && !state.memoryRefsPanel) focusMessage(message);
          else {
            const collapsed=target?.closest?.('details:not([open])');
            const visible=collapsed?.querySelector('summary') || target || app.querySelector?.(
              '.m41-record summary, [data-action=refresh-assets], [data-action=open-chat-menu], .m41 summary');
            visible?.focus();
          }
        }
      }
    }
  }
  // Only a matching final assistant bubble in this visit can attest rendering.
  // No recovery from history, partial chunks or hidden background tabs.
  function presented(reply,proof) {
    if (!mayRecall() || unavailable41(reply) || reply.memory_revoked_at ||
        (reply.conversation_id && reply.conversation_id!==conversationId()) ||
        proof?.segment!=='LOCAL_RENDER' || !proof.token ||
        !token41(proof.version) || !reply.message_id || (reply.version && reply.version!==proof.version)) return;
    const current=snapshot();
    const {version,control_revision}=state.memoryV41;
    const evidence=state.memoryEvidence41;
    const interval=mode()?.version;
    const id=reply.message_id;
    const expected=reply.text??reply.content;
    if (!expected || typeof expected!=='string') return;
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      if (!current() || !mayRecall() || unavailable41(reply) || reply.memory_revoked_at || evidence!==state.memoryEvidence41 ||
          state.memoryV41.version!==version || state.memoryV41.control_revision!==control_revision ||
          mode()?.version!==interval || state.route!=='chat' || document.visibilityState!=='visible' ||
          state.chatMenuOpen || state.memoryRefsPanel || state.characterPickerOpen) return;
      const bubble=Array.from(app.querySelectorAll('article.message.ai')).find(el=>el.dataset.messageId===id);
      const node=bubble?.querySelector('.message-copy');
      if (!node?.isConnected || node.textContent.trim()!==expected.trim()) return;
      const rect=node.getBoundingClientRect();
      if (rect.width<=0 || rect.height<=0 || rect.top<0 || rect.bottom>innerHeight ||
          rect.left<0 || rect.right>innerWidth || getComputedStyle(node).visibility!=='visible') return;
      if (!bubble.contains(document.elementFromPoint((rect.left+rect.right)/2,(rect.top+rect.bottom)/2))) return;
      update('/messages/'+encodeURIComponent(id)+'/memory-presentation',proof)
        .catch(()=>{if (current() && state.route==='chat') setToast('呈现状态待核实，不会自动重复询问。');});
    }));
  }
  app.addEventListener?.('input',event=>{
    if (!event.target.hasAttribute('data-m41-search')) return;
    const query=event.target.value.trim();
    const rows=[...app.querySelectorAll('[data-m41-record]')];
    for (const item of rows) item.hidden=!!query && (item.hasAttribute('data-m41-restricted') ||
      !item.querySelector('summary').textContent.includes(query));
    app.querySelector('[data-m41-empty]').hidden=rows.some(item=>!item.hidden);
  });
  return { active, install, privacy, records, act, chat, menu, references, closeReferences, presented,
    refresh, preferencePath, batchMarkup, snapshot, invalidate, unavailable:unavailable41 };
}

export { createMemoryV41, lifeEventCandidateSheet, collectLifeEventCandidateFields, memoryReferenceSheet, memoryThreadPanel, memoryTopicPanel, lifeEventTimelineCard, lifeEventReviseForm, fromLocalInputValue, KIND_LABELS, DOMAIN_LABELS, STATUS_LABELS };
