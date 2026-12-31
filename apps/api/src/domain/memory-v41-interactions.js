'use strict';

const { randomUUID } = require('node:crypto');
const scope = require('./memory-v41-scope');
const { retentionExpired, withinAssetWindow, callExpiryTime } = require('./memory-validity');
const { automaticAllowed } = require('./memory-turn');
const {VERSION,validateProposal,localProposal}=require('./memory-v41-proposal');
const {calendarWindow,mayPrompt}=require('./memory-v41-window');

const DAY = 86400000;
const clean = text => String(text ?? '').normalize('NFKC').trim().replace(/[。!]+$/u,'');
const visit = /^(?:下次(?:我)?(?:回来|来|上线|聊天)?|明天(?:我)?(?:回来|来|上线)?)[, ]*(?:我们)?(?:再|接着|继续|接着继续)(?:一起)?(?:改|修改|写)(?:简历(?:的)?)?(第一段|第二段|项目经历)$/u;
const resume = /(?:继续|接着|从上次|上次改到|昨天改到)/u;
const arrival = /^(?:你好[呀啊]?|嗨|我来[了啦]|我回来[了啦]|回来啦|早安|晚上好|在吗|hi|hello)[?~]*$/iu;
const unsafe = /假如|如果|要是|可能|朋友|同事|转述|[“”"?]|提醒|定时|通知|扮演|假设|故事|别记|不要记|别再|不想|不用/u;

function createTask(store, account, conversation, user, p, proposal, commit) {
  if(!scope.categoryEnabled('Q7'))return;
  const now = Date.now();
  const {start,end,target,action,trigger}=proposal;
  if(end<=now)return;
  const key = 'continuation:'+action+':'+target;
  const old=[...p.continuations.values()].find(t=>t.character_id===conversation.character_id &&
    store.assets.get(t.id)?.value?.fact_key===key && store.assets.get(t.id).state==='ACTIVE');
  if (old && (old.opportunity!=='WAITING' || old.task!=='OPEN' || old.end<=now ||
      old.character_version!==store.characters.get(conversation.character_id)?.version)) {
    const prior=store.assets.get(old.id);
    if (scope.suppressed(store,prior,'PROMPT')) return;
    old.task='SUPERSEDED';
    old.revision++;
    scope.closeOpportunity(old);
    prior.state='SUPERSEDED';
    prior.version++;
    p.revision++;
  }
  const label=trigger==='NEXT_VISIT'?'下次':'约定时间';
  const asset = commit({category:'Q7', key, type:'CHAT_CONTINUATION', value:action,
    label:label+(action === 'RESUME_TASK' ? '继续修改简历'+target : '问我面试的进展'),
    ...(trigger==='NEXT_VISIT'?{}:{scheduled_at:new Date(start).toISOString()}),
    semantic_domain:'CHAT_INTERACTION', target, trigger, days:7, evidenceEnd:end },proposal.dependencies);
  if (!asset || p.continuations.has(asset.asset_id)) return;
  if (old?.task==='SUPERSEDED') store.assets.get(old.id).superseded_by=asset.asset_id;
  p.continuations.set(asset.asset_id, {
    id: asset.asset_id, character_id: conversation.character_id, source_conversation: conversation.conversation_id,
    ...(proposal.offset==null?{}:{utc_offset:proposal.offset}),
    character_version:store.characters.get(conversation.character_id).version,
    task:'OPEN', opportunity:'WAITING', revision:1, start, end:Math.min(end,Date.parse(asset.valid_until))
  });
}

// A date change is an instruction about an existing commitment. Keep both
// sources so revoking either one invalidates the replacement. Never accept a
// node id or a date supplied by a model as proof of a user's new instruction.
function reschedule(store,account,conversation,user,p,commit,change) {
  const row=store.assets.get(change.id),state=p.continuations.get(change.id);
  const when=changeTime.exec(clean(user.text))?.[1];
  const period=when && calendarWindow(account,when,Date.parse(user.created_at));
  const link=p.evidence.get(change.id);
  if(!period || !row || row.version!==change.version || !state || state.revision!==change.revision ||
      state.task!=='OPEN' || state.opportunity!=='CLOSED' || state.character_id!==conversation.character_id ||
      row.account_id!==account.account_id || link?.category!=='Q7' || link.sources.length>=12 ||
      !scope.eligibleTyped(store,row) || scope.suppressed(store,row,'PROMPT') ||
      !scope.permittedSource(store,account.account_id,conversation.character_id,
        {id:user.message_id,actor:'USER',version:String(user.version??user.source_version??1)},'Q7'))return;
  const dependencies=[user,...link.sources.map(ref=>store.messages.get(ref.id))];
  const end=Math.min(period.end,state.end,Date.parse(user.retention_expires_at),Date.parse(conversation.retention_expires_at));
  if(!(end>Math.max(period.start,callExpiryTime(state,Date.now(),row))))return;
  createTask(store,account,conversation,user,p,{...period,end,dependencies,target:row.value.target,
    action:row.value.fact_value},commit);
}

function collect(store, account, conversation, user, assistant, commit,items=[localProposal(user.text)].filter(Boolean)) {
  const p = scope.state(store,account.account_id);
  const s = clean(user.text);
  if (unsafe.test(s) || s.length > 1280) return;
  const change=user.memory_turn?.v41?.change;
  if(change)return reschedule(store,account,conversation,user,p,commit,change);
  if (/^我们把周五晚上(?:叫|叫作|叫做)放空时间$/u.test(s)) {
    commit({category:'Q5',type:'CHAT_MOMENT',key:'moment:ritual:friday',value:'NAMED',
      semantic_domain:'CHAT_INTERACTION',participant_scope:'CHAT',activity:'NAMED_RITUAL',
      checkpoint:'FRIDAY_EVENING',label:'我们把周五晚上叫放空时间'});
  }
  const revising = s.length<=160 && /^(?:请|麻烦你)?(?:帮我|一起|咱们|我们)(?:一起)?(?:改一下|修改一下|改|修改|写)(?:我的)?简历(?:的)?(第一段|第二段|项目经历)(?:吧|一下|[,:].*)?$/u.exec(s);
  // The checkpoint and the actual replacement must occur together. A
  // promise, a refusal or editing a different paragraph is not evidence.
  const revised = revising && assistant.ai_generated===true && clean(assistant.text).split(/[。!?\n]/u).some(line=>{
    const change=/^(?:好(?:的)?[, ]*)?(?:简历(?:的)?)?(第一段|第二段|项目经历)[, :]*(?:可以改为|可以写成|(?:可以)?改成|改写为|修改后|可以这样写)[: ,“「"]*([\p{L}\p{N}]{2,})/u.exec(line.trim());
    return change?.[1]===revising[1] && !/^(?:什么|怎样|哪种|如何|这样|以后|待定|待补)/u.test(change[2]);
  });
  if (revised) {
    const target = revising[1];
    commit({ category:'Q5', type:'CHAT_MOMENT', key:'moment:resume:'+target, value:'DISCUSSED',
      semantic_domain:'CHAT_INTERACTION', participant_scope:'CHAT', activity:'REVISE_RESUME', checkpoint:target,
      label:'我们一起修改过简历'+target },[user,assistant]);
  }
  if(!items.length)return;
  const version=m=>String(m.version ?? m.source_version ?? 1);
  const aliases=new Map([['u1',{id:user.message_id,version:version(user)}]]);
  if(items.some(item=>item.kind==='INTERACTION_FEEDBACK')){
    let prior;
    for(const m of store.messages.values()){
      if(m.message_id===user.message_id)break;
      if(m.conversation_id===conversation.conversation_id)prior=m;
    }
    const input=store.messages.get(prior?.memory_turn?.source_id);
    if(prior?.actor==='ASSISTANT' && input?.actor==='USER')
      aliases.set('a1',{id:prior.message_id,version:version(prior),inputVersion:version(input)});
  }
  const {accepted}=validateProposal({schema_version:VERSION,items},{store,accountId:account.account_id,
    conversationId:conversation.conversation_id,currentId:user.message_id,aliases,byteLimit:8192});
  for(const proposal of accepted){
    if(proposal.category==='Q7'){
      createTask(store,account,conversation,user,p,proposal,commit);
    }else if(proposal.category==='Q8' && !scope.suspended('FEEDBACK')){
      const sources=proposal.sources.map(ref=>store.messages.get(ref.id));
      const good=proposal.polarity==='HELPFUL';
      commit({category:'Q8',type:'INTERACTION_FEEDBACK',key:'feedback:task:'+sources[2].message_id,
        value:proposal.polarity,semantic_domain:'CHAT_INTERACTION',scene:proposal.scene,
        method:proposal.method,days:14,evidenceEnd:proposal.end,
        label:good?'梳理任务时可以分步说明':'梳理任务时避免分步清单'},sources);
    }
  }
}

function openTasks(store, accountId, characterId, p, now, includeFuture = false) {
  const result = [];
  for (const state of p.continuations.values()) {
    if (state.character_id !== characterId || state.task !== 'OPEN') continue;
    const row = store.assets.get(state.id);
    const clock = Math.max(state.observed_at || 0,callExpiryTime(state,now,row));
    // The monotonic lower bound may expire a task, but must never start it
    // before the wall clock reaches its promised window.
    if (!row || clock >= state.end || (!includeFuture && (now < state.start ||
        !mayPrompt(store.account(accountId),row,state)))) continue;
    const role = store.characters.get(characterId);
    if (role?.status !== 'ACTIVE' || role.version !== state.character_version || role.account_id !== accountId ||
        row?.account_id !== accountId || row.character_id !== characterId || !scope.readableAsset(store,row)) continue;
    result.push({row,state});
  }
  return result;
}

function targets(tasks, text) {
  const specific = tasks.filter(({row}) => text.includes(row.value.target));
  if (specific.length) return specific;
  if (/第一段|第二段|项目经历|面试/u.test(text)) return [];
  if (/简历/u.test(text)) return tasks.filter(({row})=>row.value.fact_value==='RESUME_TASK');
  return /上次|昨天|之前|^继续(?:吧|昨天的)?$|^接着(?:做|改)?吧?$/u.test(clean(text)) ? tasks : [];
}

// A short answer may refer to the preceding prompt or explicit agreement. Do not infer
// the referent just because there is only one open task in the account.
function precedingTasks(store, conversation, current, snap, p, tasks) {
  const prior=[...store.messages.values()].findLast(m=>m.conversation_id===conversation.conversation_id &&
    m.message_id!==current?.message_id);
  if (prior?.actor!=='ASSISTANT' || !prior.memory_turn?.completed || !scope.sameInterval(prior,snap) ||
      prior.memory_revoked_at || prior.revoked_at || prior.deleted_at || retentionExpired(prior)) return [];
  const source=store.messages.get(prior.memory_turn.source_id);
  return tasks.filter(({row})=>{
    if (source?.actor==='USER' && source.conversation_id===prior.conversation_id &&
        source.message_id===row.automatic_source_message_id && scope.sameInterval(source,snap) &&
        localProposal(source.text)?.object_text===row.value.target) return true;
    const attempt=p.attempts.get(row.asset_id);
    return attempt?.message_id===prior.message_id && attempt.conversation_id===conversation.conversation_id &&
      attempt.version===row.version && attempt.message_version===Number(prior.version ?? prior.source_version ?? 1);
  });
}

const changeTime=/^(?:把)?(?:简历的?)?(?:第一段|第二段|项目经历|面试)?(?:改到|推到|挪到)(明天|明晚|周[一二三四五六日天])(?:再说|再问|吧)?$/u;
function control(store, accountId, conversation, text, p, current, snap) {
  const s=clean(text);
  if (/[?？“”"]|假设|如果|朋友|故事|要是|可能|同事|说过|并没/u.test(s)) return;
  const next=localProposal(s);
  const rebook=next?.kind==='CONTINUATION';
  const stop=/^(?:以后|今后|往后)?(?:你)?(?:请)?(?:别|不要|不用)(?:再)?(?:主动)?问(?:我)?(?:简历的?)?(?:第一段|第二段|项目经历|面试(?:的?(?:进展|结果))?)?了?$/u.test(s);
  const change=changeTime.test(s);
  const defer=/^今天(?:先)?(?:不聊这个|不说这个|不想改|不改|先放一放|别问我?面试(?:结果)?|不改简历(?:第一段|第二段|项目经历)?)了?$/u.test(s);
  const done=/^(?:我)?(?:简历的?)?(?:第一段|第二段|项目经历|面试)?(?:已经)?(?:做完|改完|完成)了$/u.test(s);
  const cancel=/^(?:请)?(?:帮我)?取消(?:上次的?)?(?:简历的?)?(?:第一段|第二段|项目经历|面试)?(?:的?约定)?(?:吧|了)?$/u.test(s);
  if (!rebook && !stop && !change && !defer && !done && !cancel &&
      (!resume.test(s) || visit.test(s) || unsafe.test(s) || /取消|不继续|不要|别|没/u.test(s))) return;
  const tasks = openTasks(store,accountId,conversation.character_id,p,Date.now(),true);
  const implicit=(stop || change || done || cancel) && !/简历|第一段|第二段|项目经历|面试/u.test(s);
  const list = implicit ? precedingTasks(store,conversation,current,snap,p,tasks) :
    defer && !/简历|面试/u.test(s) ? tasks.filter(({row,state})=>state.opportunity==='WAITING' &&
      (!s.includes('改') || row.value.fact_value==='RESUME_TASK')) :
    rebook ? tasks.filter(({row})=>row.value.target===next.object_text) : targets(tasks,s);
  if (list.length !== 1) return;
  const {state,row} = list[0];
  if (defer) {
    if (state.opportunity!=='WAITING') return;
    const day=calendarWindow(store.account(accountId),'明天',Date.now());
    if (day && day.start<state.end && mayPrompt(store.account(accountId),row,state)) {
      if (day.start<=state.start) return;
      state.start=day.start;
      state.utc_offset=day.offset;
      state.revision++;
      p.revision++;
      return;
    }
  }
  if (rebook) {
    const period=calendarWindow(store.account(accountId),next.time_text,Date.now());
    if(period && period.trigger===row.value.trigger && (period.trigger==='NEXT_VISIT'||period.start===state.start))return;
  }
  if (done) state.task='DONE';
  else if (cancel) state.task='CANCELLED';
  // On a change of window, stop the old opportunity even if the new time
  // cannot be verified or the turn never finishes. Only publish may rebook.
  if (state.opportunity !== 'CLOSED' || state.task !== 'OPEN') {
    state.opportunity='CLOSED';
    state.revision++;
    p.revision++;
  }
  if(change)return {id:row.asset_id,version:row.version,revision:state.revision};
}

function typedRecall(store, accountId, characterId, plan, rows) {
  const p = scope.state(store,accountId);
  const qualified = rows.filter(a => a.account_id === accountId && a.character_id === characterId &&
    a.automatic_policy_version === 'v4.1' && scope.readableAsset(store,a));
  const typed = [];
  if (plan.story || plan.other || plan.park) return typed;
  if (resume.test(plan.query)) {
    const tasks = targets(openTasks(store,accountId,characterId,p,Date.now(),true),plan.query);
    if (tasks.length === 1 && qualified.includes(tasks[0].row)) typed.push(tasks[0].row);
    if (tasks.length>1) {
      typed.ambiguous=true;
      return typed;
    }
  }
  if (/周五晚上|放空时间/u.test(plan.query) && /我们|叫|说好/u.test(plan.query)) {
    const named=qualified.filter(a=>a.type==='CHAT_MOMENT' && a.value.activity==='NAMED_RITUAL');
    if (named.length===1) typed.push(named[0]);
  } else if (/我们|一起|上次改|改到哪/u.test(plan.query) && /改|简历|上次|一起做/u.test(plan.query)) {
    const named=plan.query.match(/第一段|第二段|项目经历/u)?.[0] || typed[0]?.value?.target;
    const matches = qualified.filter(a => a.type === 'CHAT_MOMENT' && a.value.semantic_domain === 'CHAT_INTERACTION' &&
      a.value.activity!=='NAMED_RITUAL' && (!named || named===a.value.checkpoint));
    const first=/第一次|最早|最初/u.test(plan.query);
    if (matches.length === 1) typed.push(matches[0]);
    else if (matches.length>1 && (first || /上次|最近|最后/u.test(plan.query))) {
      const time=a=>new Date(store.messages.get(a.automatic_source_message_id)?.created_at || a.created_at).getTime();
      matches.sort((a,b)=>first?(time(a)-time(b)):(time(b)-time(a)));
      if (time(matches[0])!==time(matches[1])) typed.push(matches[0]);
      else typed.ambiguous=true;
    } else if (matches.length>1) typed.ambiguous=true;
  }
  if (!plan.override && !scope.suspended('FEEDBACK') && /从哪.{0,3}下手|拆解|梳理任务|任务.*怎么做/u.test(plan.query)) {
    const feedback = qualified.filter(a => a.type === 'INTERACTION_FEEDBACK' && a.value.scene === 'TASK_PLANNING');
    const newItem = feedback.findLast(a => !p.attempts.has(a.asset_id));
    if (newItem && new Set(feedback.map(a => a.value.fact_value)).size === 1) typed.push(newItem);
  }
  return typed;
}

function claimFeedback(store, account, pack) {
  const p = scope.state(store,account.account_id);
  if (!p) return;
  const selected = pack.automatic_assets.find(a => a.type === 'INTERACTION_FEEDBACK');
  if (!selected) return;
  if (scope.suspended('FEEDBACK') || p.attempts.has(selected.asset_id)) throw scope.error(409,'MEMORY_CONTEXT_CHANGED','记忆状态已变化');
  require('./memory-v41-feedback').rank(store,p,selected,pack);
  p.attempts.set(selected.asset_id,{kind:'FEEDBACK',outcome:'UNKNOWN',version:selected.version,
    conversation_id:pack.conversation_id,control_revision:p.revision});
}

function reservePrompt(store, account, conversation, text, pack, currentId = null) {
  const id = account.account_id;
  const p = scope.state(store,id);
  if (!p || !p.grant || scope.suspended('PROMPT') || !arrival.test(clean(text)) || !scope.snapshot(store,account,conversation).readable ||
      pack.context_images?.length || pack.shared_dependencies?.length || !pack.character ||
      pack.confirmed_assets.some(a => ['boundary','commitment'].includes(a.type))) return null;
  for (const msg of store.messages.values()) {
    if (msg.conversation_id === conversation.conversation_id && msg.actor === 'USER' && msg.message_id!==currentId) return null;
  }
  if ([...p.attempts.values()].some(a=>a.kind!=='FEEDBACK' && a.conversation_id===conversation.conversation_id)) return null;
  const candidates = openTasks(store,id,conversation.character_id,p,Date.now()).filter(({state}) =>
    state.source_conversation !== conversation.conversation_id && state.opportunity === 'WAITING');
  if (candidates.length !== 1) return null;
  const { row, state } = candidates[0];
  if (scope.suppressed(store,row,'PROMPT') || !mayPrompt(account,row,state)) return null;
  const target = row.value.target;
  if (!['第一段','第二段','项目经历','面试'].includes(target)) return null;
  // The synchronous turn owns the slot before any await. No unknown result
  // ever reopens this slot. Persistent stores also require the transaction fence.
  state.opportunity = 'IN_FLIGHT';
  state.revision++;
  const token = randomUUID();
  const attempt = {token, id:row.asset_id, version:row.version, conversation_id:conversation.conversation_id,
    revision:state.revision, outcome:'UNKNOWN', control_revision:p.revision };
  p.attempts.set(row.asset_id,attempt);
  const reply = { reply_text:target === '面试' ? '上次说的面试，后来怎么样了？' : '要接着改简历的'+target+'吗？',
    provider:'LOCAL_RENDER', model_version:'continuation.v4.1', usage:{input_tokens:0,output_tokens:0}, ai_generated:true };
  return { row, state, attempt, reply };
}

function bindPrompt(store, account, prompt, message) {
  const {state,attempt,row} = prompt;
  const p = scope.state(store,account.account_id);
  const role=store.characters.get(state.character_id);
  if (role?.status!=='ACTIVE' || role.account_id!==account.account_id || role.version!==state.character_version ||
      p.revision !== attempt.control_revision || p.paused || state.revision !== attempt.revision ||
      state.opportunity !== 'IN_FLIGHT' || Date.now()<state.start || callExpiryTime(state,Date.now(),row)>=state.end ||
      !mayPrompt(account,row,state) || scope.suppressed(store,row,'PROMPT') || !scope.eligibleTyped(store,row) || message.text !== prompt.reply.reply_text) {
    throw scope.error(409,'MEMORY_CONTEXT_CHANGED','约定已变化');
  }
  state.opportunity = 'UNKNOWN';
  state.revision++;
  attempt.message_id = message.message_id;
  attempt.message_version = Number(message.version ?? message.source_version ?? 1);
  return { token:attempt.token, version:attempt.message_version, segment:'LOCAL_RENDER' };
}

function presentation(store, account, messageId, body) {
  scope.requireFields(body,['token','version','segment']);
  const p = scope.state(store,account.account_id);
  const msg = store.messages.get(messageId);
  const attempt = [...p.attempts.values()].find(a => a.message_id === messageId);
  const row = attempt && store.assets.get(attempt.id);
  const state = attempt && p.continuations.get(attempt.id);
  if (!msg || msg.deleted_at || msg.memory_revoked_at || retentionExpired(msg) || !attempt || !row || !state ||
      msg.conversation_id !== attempt.conversation_id || body?.segment !== 'LOCAL_RENDER' ||
      attempt.token !== body.token || body.version !== attempt.message_version ||
      Number(msg.version ?? msg.source_version ?? 1) !== attempt.message_version ||
      !scope.eligibleTyped(store,row)) throw scope.error(404,'RESOURCE_NOT_FOUND','当前回复不可用');
  if (attempt.outcome !== 'PRESENTED') {
    attempt.outcome = 'PRESENTED';
    if (state.opportunity === 'UNKNOWN') { state.opportunity='PRESENTED'; state.revision++; }
  }
  return { outcome:attempt.outcome };
}

function transition(store, account, assetId, body) {
  const fields=['action','expected_version','expected_control_revision','expected_continuation_revision'];
  if (body?.action==='RESCHEDULE') fields.push('scheduled_at');
  scope.requireFields(body,fields);
  const p = scope.state(store,account.account_id);
  const row = store.assets.get(assetId);
  const state = p.continuations.get(assetId);
  if (!row || row.account_id !== account.account_id || !state || row.character_id !== state.character_id || row.deleted_at) {
    throw scope.error(404,'RESOURCE_NOT_FOUND','约定不可用');
  }
  if (!['CANCEL','COMPLETE','RESCHEDULE'].includes(body?.action)) throw scope.error(400,'VALIDATION_ERROR','不支持此操作');
  const now=callExpiryTime(state,Date.now(),row);
  if (body.expected_version !== row.version || body.expected_control_revision !== p.revision ||
      body.expected_continuation_revision !== state.revision || state.task !== 'OPEN' || now>=state.end ||
      !withinAssetWindow(row) || !scope.eligibleTyped(store,row)) {
    throw scope.error(409,'VERSION_CONFLICT','约定状态已变化');
  }
  if (body.action === 'RESCHEDULE') {
    const start=Date.parse(body.scheduled_at);
    const role=store.characters.get(row.character_id);
    if (!automaticAllowed(account) || !scope.categoryEnabled('Q7') || scope.suppressed(store,row,'PROMPT') || !p.categories.includes('Q7') ||
        role?.account_id!==account.account_id || role.status!=='ACTIVE' || role.version!==state.character_version) {
      throw scope.error(409,'MEMORY_SCOPE_CHANGED','原约定不可改期');
    }
    const end=Math.min(start+DAY,Date.parse(row.valid_until));
    if (typeof body.scheduled_at!=='string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/u.test(body.scheduled_at) ||
        !(start>now && start<end && start<=now+7*DAY) ||
        new Date(start).toISOString().slice(0,19)!==body.scheduled_at.slice(0,19)) {
      throw scope.error(400,'VALIDATION_ERROR','请在原约定有效期内选择未来时间');
    }
    const id=store.next('asset');
    const changed={...row,asset_id:id,version:1,created_at:new Date(now).toISOString(),
      value:{...row.value,trigger:'RESCHEDULED',scheduled_at:new Date(start).toISOString()},supersedes_asset_id:assetId};
    row.state='SUPERSEDED';
    row.superseded_by=id;
    row.version++;
    state.task='SUPERSEDED';
    state.opportunity='CLOSED';
    state.revision++;
    store.assets.set(id,changed);
    p.evidence.set(id,{...p.evidence.get(assetId),version:1});
    p.continuations.set(id,{...state,id,task:'OPEN',opportunity:'WAITING',revision:1,start,end});
    p.revision++;
    return {result:'APPLIED',asset_id:id,version:1,task_state:'OPEN',opportunity_state:'WAITING',can_prompt:false,
      continuation_revision:1,control_revision:p.revision,independent_moment_unchanged:true};
  }
  state.task=body.action === 'COMPLETE' ? 'DONE':'CANCELLED';
  state.opportunity='CLOSED';
  state.revision++;
  p.revision++;
  return {result:'APPLIED',task_state:state.task,opportunity_state:state.opportunity,can_prompt:false,
    continuation_revision:state.revision,control_revision:p.revision,independent_moment_unchanged:true};
}

module.exports = { collect, control, typedRecall, claimFeedback, reservePrompt, bindPrompt, presentation, transition };
