'use strict';

const { normalizeFact, isFactBlocked, isExplicitResave, isMemoryRefusal } = require('./memory-fact-controls');
const { sameAuthorization } = require('./memory-turn');
const { eventProgress } = require('./memory-v3-events');
const { retentionExpired, withinAssetWindow } = require('./memory-validity');
const scope = require('./memory-v41-scope');
const interactions = require('./memory-v41-interactions');
const reinforcement = require('./memory-v41-reinforcement');
const { progressFact } = require('./memory-v41-progress');
const { localProposal } = require('./memory-v41-proposal');
const { calendarWindow } = require('./memory-v41-window');

const DAY = 86400000;
const unsafe = /[?？“”「」]|如果|假设|假如|要是|开玩笑|反话|才怪|可能|扮演|故事|虚构|剧情|同事|朋友|闺蜜|亲戚|转述|住院|身份证|诊断|验证码|银行卡|密码|过敏/u;
const aboutOthers = /(?:同事|朋友|同学|闺蜜|别人|他|她)(?:说|的原话|告诉我)|(?:这|以下|下面)是.{0,8}原话/u;
const stage = /(?:在|继续|进入|扮演).{0,6}(?:故事|剧情|角色扮演)|假设一下/u;
const back = /(?:回到现实|说回我自己|结束(?:剧情|扮演|转述)|下面说我自己)/u;
const { names:drinks } = require('./memory-v41-query');
const hobbies = new Set(['跑步','游泳','攀岩','烘焙','陶艺','折纸','爵士乐','摄影','羽毛球','看电影','读书','听音乐']);
const todayDrink = /^(?:我)?今天不想喝(咖啡|拿铁|热美式|美式|热茶|茶|牛奶|豆浆|气泡水|柠檬水)?了?$/u;
const normalize = text => String(text || '').normalize('NFKC').trim().replace(/[。！!]+$/u, '');

function activeRows(store, accountId, characterId) {
  return [...store.assets.values()].filter(a => a.account_id === accountId && a.character_id === characterId &&
    a.state === 'ACTIVE' && !a.deleted_at && withinAssetWindow(a));
}

function rolePlay(store, conversation, user, text) {
  if (back.test(text)) return false;
  if (stage.test(text) || aboutOthers.test(text)) return true;
  const previous = [...store.messages.values()].findLast(m => m.actor === 'USER' &&
    m.message_id !== user?.message_id && m.conversation_id === conversation.conversation_id &&
    !m.deleted_at && !retentionExpired(m));
  return Boolean(previous?.memory_turn?.v41?.reported);
}

function singleFacts(text) {
  const s = normalize(text).replace(/^(?:请|麻烦)?(?:你)?(?:帮我)?(?:重新)?(?:记住|记一下|记下|保存)[, :：]*/u,'')
    .replace(/^(?:更正一下|纠正一下|其实)[, ]*/u,'');
  if (unsafe.test(s) || isMemoryRefusal(s) || s.length > 120) return [];
  const out = [];
  const add = (category,key,value,label,extra={}) => out.push({ category, key, value, label, ...extra });
  const two=/^(.{1,4}?)(?:和|跟|、)(.{1,4}?)我都(?:喜欢|爱)(?:喝)?$/u.exec(s);
  if (two && two[1]!==two[2] && drinks.has(two[1]) && drinks.has(two[2])) {
    for (const name of two.slice(1)) add('Q2','user.preference.drink:'+drinks.get(name),'like','我喜欢喝'+name,{object:name});
  }
  const m = /^我(?:现在|最近|已经|平时|一般|通常)?(?:很|最|更|挺)?(喜欢|爱|偏爱|讨厌|不喜欢|不爱)?(?:喝)?(无糖|不加糖的?)?(咖啡|拿铁|热美式|美式|热茶|茶|牛奶|豆浆|气泡水|柠檬水)(?:了)?(?:,?不加糖)?$/u.exec(s);
  if (m && (m[1] || /一般|通常|平时/u.test(s))) {
    const polarity = /讨厌|不喜欢|不爱/u.test(m[1]) ? 'dislike' : 'like';
    add('Q2', 'user.preference.drink:'+drinks.get(m[3]), polarity, s, { object: m[3], sugar: m[2] || /不加糖/u.test(s) ? 'NONE' : undefined });
  }
  const changed = /^不喜欢喝(咖啡|拿铁|热美式|美式|热茶|茶|牛奶|豆浆|气泡水|柠檬水)了$/u.exec(s);
  if (changed) add('Q2','user.preference.drink:'+drinks.get(changed[1]),'dislike',s,
    {object:changed[1], requiresPrior:true});
  const daily = todayDrink.exec(s);
  if (daily?.[1]) add('Q2','restriction.drink:'+drinks.get(daily[1])+':TODAY','avoid',s,
    {object:daily[1], daypart:'TODAY'});
  const restriction = /^我?(?:最近|现在|以后)?(晚上|晚间|早上|上午|下午)(不喝|不要|不再喝)(咖啡|拿铁|美式|茶)了?$/u.exec(s);
  if (restriction) {
    const daypart = ({晚上:'EVENING',晚间:'EVENING',早上:'MORNING',上午:'MORNING',下午:'AFTERNOON'})[restriction[1]];
    add('Q2','restriction.drink:'+drinks.get(restriction[3])+':'+daypart, 'avoid', s,
      { object:restriction[3], daypart });
  }
  const h = /^我(?:最近|现在)?(喜欢|爱|不喜欢|讨厌)(?:去|听)?(.{2,5}?)了?$/u.exec(s);
  if (h && hobbies.has(h[2])) add('Q2','v2:preference:'+h[2], /不喜欢|讨厌/u.test(h[1])?'dislike':'like', s);
  const nickname = /^(?:以后|今后|往后)(?:请你?|你)?(?:就|可以)?叫我([\p{Script=Han}a-zA-Z]{1,10}?)(?:吧)?$/u.exec(s);
  if (nickname && !/外卖|出租车|起床|帮忙|打车|爸爸|妈妈/u.test(nickname[1])) add('Q1','role.nickname',nickname[1],s);
  const name=/^(?:我的名字是|我的姓名是)([\p{Script=Han}]{2,4}|[A-Za-z]{2,16})$/u.exec(s);
  if (name && !/外卖|什么|谁|朋友|不知/u.test(name[1])) add('Q1','user.name',name[1],s);
  const aim=/^我(?:最近|近期|这阶段|现在|目前)?的目标是(找工作|换工作|准备面试|修改简历|学英语|练习口语|学游泳)$/u.exec(s);
  const ended=/^我(?:已经)?(?:取消|放弃|完成)了?(?:之前)?(?:的)?(找工作|换工作|准备面试|修改简历|学英语|练习口语|学游泳)(?:的目标)?了?$/u.exec(s);
  const goal=aim?.[1] || ended?.[1] || (/^我(?:已经)?找到工作了$/u.test(s)?'找工作':null);
  if (goal) {
    const stage=aim?'ACTIVE':/取消|放弃/u.test(s)?'CANCELLED':'DONE';
    add('Q6','goal:'+goal,stage,s,{type:'GOAL',goal,stage,days:30});
  }
  const city = /^我(?:现在|目前|已经)?(?:常住|住在|搬到|搬来|搬去了)([\p{Script=Han}]{2,6}?)市?了?$/u.exec(s);
  const move=/^我(?:最近|已经|现在)?从([\p{Script=Han}]{2,6}?)市?搬(?:到|去|来)了?([\p{Script=Han}]{2,6}?)市?了?$/u.exec(s);
  if (move && move[1]!==move[2] && cities.has(move[1]) && cities.has(move[2])) {
    add('Q1','user.residence',move[2],'我现在住在'+move[2]);
    add('Q1','user.residence.history:'+move[1],move[1],'我曾住在'+move[1],{temporal_scope:'HISTORY'});
  }
  if (city && !/酒店|宾馆|医院|朋友|家里|宿舍|街|区|路|楼|家|巷|号|小区|县|镇|村|公司|过|没有|出差|工作/u.test(city[1])) {
    // ICU's city time zones are incomplete. Only use reviewed canonical names.
    if (cities.has(city[1])) add('Q1','user.residence',city[1],s);
  }
  const style = /^(?:以后|今后|每次)(?:我)?(?:抱怨|吐槽|聊|说起)工作(?:时|的时候)?[, ]*(?:你)?先(?:听我(?:说完|说|讲完)|让我说完)(?:[, ]*再(?:给|提)建议)?$/u.test(s);
  if (style) add('Q4','style.work_vent','LISTEN_FIRST','聊工作烦恼时先听我说完',{ scene:'WORK_VENT', method:'LISTEN_FIRST' });
  const fact = normalizeFact(s);
  if (fact?.key === 'communication.response_style' && /以后|今后|往后/u.test(s)) add('Q4',fact.key,fact.value,s);
  const event = eventProgress(s);
  if (event && event.anchor.endsWith('面试') && !/[\d]{6}/u.test(event.anchor)) {
    add('Q3', 'event:'+event.anchor+(event.round?':'+event.round:''), event.progress || event.stage, s, { event,days:30 });
  }
  return out;
}

// Split only at explicit sentence boundaries, keeping the original quote for
// validation. An unknown prefix may introduce a quote or a hypothetical, and
// an unknown suffix may retract what precedes it. Never salvage those spans.
function planStatements(text) {
  const empty={facts:[],items:[]};
  if(typeof text!=='string' || text.length>1280 || unsafe.test(text) || isMemoryRefusal(text))return empty;
  const parts=text.split(/[。！!；;]/u).map(s=>s.trim()).filter(Boolean);
  if(!parts.length || parts.length>8)return empty;
  const facts=new Map(),items=[];
  let count=0;
  for(const quote of parts) {
    const item=localProposal(quote);
    if(item) {items.push(item);count++;continue;}
    const direct=singleFacts(quote);
    if(!direct.length || (parts.length>1 && direct.some(f=>f.category==='Q3')))return empty;
    count+=direct.length;
    for(const f of direct){
      const old=facts.get(f.key);
      if(old===null || old && (old.value!==f.value || old.sugar!==f.sugar))facts.set(f.key,null);
      else facts.set(f.key,f);
    }
  }
  if(count>8)return empty;
  return {facts:[...facts.values()].filter(Boolean),items};
}

function directFacts(text) {return planStatements(text).facts;}

// Losing a preference is not evidence of the opposite. Require a complete
// first-person statement or an explicit withdrawal of a specific assertion.
// Never reparse a fragment of a question, a quote or a negated instruction.
function withdrawnDrink(text) {
  const ended = /^我(?:现在|已经|最近)?不再(?:喜欢|爱|偏爱)(?:喝)?([\p{Script=Han}]{1,4}?)了?$/u.exec(text);
  const forget = /^(?:请|麻烦)?(?:你)?(?:帮我)?(?:忘记|忘掉)我(喜欢|爱|偏爱|不喜欢|不爱|讨厌)(?:喝)?([\p{Script=Han}]{1,4}?)(?:这件事|这回事|这一点|这个偏好)?$/u.exec(text);
  const drink = drinks.get(ended?.[1] || forget?.[2]);
  if (!drink) return null;
  return { key:'user.preference.drink:'+drink, value:forget && /^(?:不喜欢|不爱|讨厌)$/u.test(forget[1])?'dislike':'like',
    reason:forget?'WITHDRAWN':'CHANGED' };
}

const cities = new Set('北京 上海 天津 重庆 广州 深圳 杭州 苏州 南京 成都 武汉 长沙 郑州 西安 福州 厦门 合肥 济南 青岛 南昌 宁波 温州 大连 沈阳 哈尔滨 长春 南宁 昆明 贵阳 兰州 西宁 拉萨 石家庄 太原 呼和浩特 银川 海口 乌鲁木齐 珠海 佛山 东莞 无锡 常州 南通'.split(' '));

function evidence(message) {
  return { id:message.message_id, actor:message.actor, version:String(message.version ?? message.source_version ?? 1) };
}

function stopRow(store, p, row, reason) {
  if (row.state !== 'ACTIVE') return;
  row.state = 'SUPERSEDED';
  row.version++;
  row.index_state = 'PENDING';
  const link = p.evidence.get(row.asset_id);
  if (link) link.stopped = reason;
  scope.closeOpportunity(p.continuations.get(row.asset_id));
  for (const edge of p.relations.values()) if (edge.active && (edge.from_id===row.asset_id || edge.to_id===row.asset_id)) {
    edge.active=false;
    edge.version++;
  }
  const sources = link ? reinforcement.allSources(link).map(s => s.id) : [row.automatic_source_message_id,
    store.candidates.get(row.source_candidate_id)?.source_message_id].filter(Boolean);
  const ids = new Set(sources);
  for (const m of store.messages.values()) {
    if (ids.has(m.message_id) || ids.has(m.memory_turn?.source_id)) {
      m.memory_turn = { ...m.memory_turn, context_blocked: true };
    }
  }
  p.revision++;
}

// Only restrictions can take effect before the response. Successful generation
// and continuous grant are separately required for positive facts.
function prepareTurn(store, account, conversation, text, stamp, current = null) {
  const id = account.account_id;
  const p = scope.state(store,id);
  if (!p) return;
  let snap = scope.snapshot(store,account,conversation);
  const reported = rolePlay(store, conversation, current, text);
  const replaced = [];
  const cleaned=normalize(text);
  let refused = !/别记错|我忘了/u.test(text) && (isMemoryRefusal(text) || /^(?:请)?把上(?:一)?[条句]忘掉$/u.test(cleaned));
  let ambiguous = false;
  let change;
  if (p.grant && !reported && /^(?:这段(?:先)?别记|接下来都别记|结束临时聊天|恢复正常聊天)$/u.test(cleaned)) {
    const mode=cleaned.endsWith('别记')?'TEMPORARY':'RESUME';
    scope.setMode(store,account,conversation,{mode,expected_version:snap.interval});
    snap=scope.snapshot(store,account,conversation);
    refused=true;
  }
  if (p.grant && !reported && snap.readable) {
    change=interactions.control(store, id, conversation, text, p, current, snap);
    const rows = activeRows(store,id,conversation.character_id);
    const withdrawal=withdrawnDrink(cleaned);
    if (withdrawal) {
      for (const row of rows) {
        if (row.automatic_policy_version==='v4.1' && p.evidence.get(row.asset_id)?.category==='Q2' &&
            row.value?.fact_key===withdrawal.key && row.value.fact_value===withdrawal.value) {
          stopRow(store,p,row,withdrawal.reason);
        }
      }
      refused=true;
    }
    const restrict=/^(?:以后|今后|往后)?(?:你)?(?:请)?(?:别|不要|不用)(?:再)?(?:主动)?(?:提起?|问)(?:我)?(咖啡|茶|拿铁|游泳|面试|面试结果|结果|[\p{L}]{2,12}?)了?$/u.exec(cleaned);
    if (restrict) {
      const topic=restrict[1];
      const kind=/主动|问/u.test(cleaned)?'NO_PROMPT':'SUPPRESS';
      const resumeTarget=/^(?:简历的?)?(第一段|第二段|项目经历)$/u.exec(topic);
      const key=resumeTarget?'continuation:RESUME_TASK:'+resumeTarget[1]:
        ['结果','面试','面试结果','面试进展'].includes(topic)?'topic:interview':
        drinks.has(topic)?'user.preference.drink:'+drinks.get(topic):hobbies.has(topic)?'v2:preference:'+topic:
        'topic:company:'+topic.replace(/(?:公司)?面试$/u,'').toLowerCase();
      if (![...p.controls.values()].some(c=>c.active && c.kind===kind && c.character_id===conversation.character_id && c.fact_key===key)) {
        require('./memory-v41-controls').add(p,conversation.character_id,kind,null,key);
        for (const row of rows) if (scope.suppressed(store,row,'PROMPT')) scope.closeOpportunity(p.continuations.get(row.asset_id));
      }
      refused=true;
    }
    const never=/^我(?:从来|从|就)?没(?:有)?住过([\p{Script=Han}]{2,6}?)市?$/u.exec(cleaned);
    if (never && cities.has(never[1])) {
      for (const row of rows) if (row.value?.fact_key?.startsWith('user.residence') && row.value.fact_value===never[1]) {
        stopRow(store,p,row,'WRONG_RESIDENCE');
      }
      refused=true;
    }
    const correction=/^(?:那|这)(?:是|说的是)我(?:的)?朋友(?:的事)?(?:,?不是我)?$/u.test(cleaned);
    const uncertain=/^(?:那个|这个|那件事|那条|前面那个)?(?:请)?(?:别|不要)(?:记|保存|记住|记录)$/u.test(cleaned);
    if (correction || uncertain || (refused && /刚才|刚刚|上一句|上一条|上轮|之前|那件事/u.test(text))) {
      const history=[...store.messages.values()].filter(m=>m.actor==='USER' && m.message_id!==current?.message_id &&
        m.conversation_id===conversation.conversation_id && m.memory_turn?.completed && scope.sameInterval(m,snap));
      const labels=['面试','咖啡','简历','游泳','拿铁','喝茶'].filter(t=>text.includes(t));
      const ids=new Set(history.slice(uncertain?-2:labels.length?-12:-1).map(m=>m.message_id));
      const matches=rows.filter(row=>(ids.has(row.automatic_source_message_id) ||
        p.evidence.get(row.asset_id)?.alternatives?.some(src=>ids.has(src.id))) &&
        (!labels.length || labels.some(t=>row.display_text.includes(t))));
      if (!uncertain && matches.length===1) stopRow(store,p,matches[0],correction?'WRONG_SUBJECT':'WITHDRAWN');
      else {
        ambiguous=true;
        for(const row of matches) if(!scope.suppressed(store,row)) {
          require('./memory-v41-controls').add(p,conversation.character_id,'SUPPRESS',row);
        }
        if (!matches.length && history.length) {
          const msg=history.at(-1);
          if (uncertain || labels.length===0 || labels.some(t=>msg.text.includes(t))) {
            const c=require('./memory-v41-controls').add(p,conversation.character_id,'SUPPRESS');
            c.source_id=msg.message_id;
          }
        }
      }
      refused=true;
    }
    const facts=directFacts(text);
    const progress=progressFact(store,account,conversation,text,current);
    if (progress) facts.push(progress.fact);
    for (const fact of facts) {
      for (const row of rows) {
        const prior = row.value?.fact_key ?? normalizeFact(row)?.key;
        const value = row.value?.fact_value ?? normalizeFact(row)?.value;
        if (prior !== fact.key || (value === fact.value && row.value?.sugar === fact.sugar &&
            row.value?.event?.scheduled_date===fact.event?.scheduled_date)) continue;
        if (!p.categories.includes(fact.category) || scope.suppressed(store,row)) continue;
        stopRow(store,p,row,'CHANGED');
        replaced.push({ asset_id:row.asset_id, key:fact.key });
      }
    }
    snap = scope.snapshot(store,account,conversation);
  }
  stamp.v41 = { ...snap, reported, replaced, refused, ambiguous, ...(change?{change}:{}) };
  if (snap.writable && !reported && !refused && p.categories.includes('Q2') && todayDrink.test(cleaned)) {
    // Some transports materialize the user message only after generation.
    // Anchor the local day at acceptance, before a delayed reply can cross midnight.
    const tomorrow = calendarWindow(account, '明天', Date.now());
    if (tomorrow) {
      stamp.v41.today_offset = tomorrow.offset;
      stamp.v41.today_end = tomorrow.start;
    }
  }
  return {refused,ambiguous,savedAssetIds:[]};
}

function correctionHistory(store,p,account,conversation,user,fact) {
  if(fact.category!=='Q2' || !fact.key.startsWith('user.preference.drink:') ||
     !['like','dislike'].includes(fact.value) || user.actor!=='USER' || user.ai_generated ||
     user.conversation_id!==conversation.conversation_id || !user.memory_turn?.completed) return;
  const changed=user.memory_turn.v41?.replaced?.filter(r=>r.key===fact.key);
  if(changed?.length!==1)return;
  const previous=store.assets.get(changed[0].asset_id);
  if(!previous || previous.superseded_by || previous.value?.fact_value===fact.value)return;
  // Walk backwards only from this turn's actual replacement. An unrelated
  // tombstone, historical rejection or manual conflict still blocks the key.
  const predecessors=new Map();
  for(const row of store.assets.values()){
    if(row.account_id!==account.account_id || row.character_id!==conversation.character_id ||
       row.state!=='SUPERSEDED' || row.deleted_at || row.value?.fact_key!==fact.key ||
       row.automatic_policy_version!=='v4.1' || row.origin!=='AUTOMATIC' ||
       p.evidence.get(row.asset_id)?.stopped!=='CHANGED' || !row.superseded_by)continue;
    if(predecessors.has(row.superseded_by))return;
    predecessors.set(row.superseded_by,row);
  }
  const chain=new Set();
  for(let row=previous;row;row=predecessors.get(row.asset_id)){
    const evidence=p.evidence.get(row.asset_id);
    if(row.state!=='SUPERSEDED' || row.deleted_at || row.account_id!==account.account_id ||
       row.character_id!==conversation.character_id || row.automatic_policy_version!=='v4.1' ||
       row.origin!=='AUTOMATIC' || row.value?.fact_key!==fact.key || evidence?.category!=='Q2' ||
       evidence.stopped!=='CHANGED' || row.fact_conflict==='RESOLVED_NEW' || chain.has(row))return;
    chain.add(row);
  }
  return chain;
}

function commitFact(store, account, conversation, user, fact, sources = [user]) {
  const p = scope.state(store,account.account_id);
  const { category, key, value, label, type='PREFERENCE', days=90, evidenceEnd=Infinity, requiresPrior, ...extra } = fact;
  if (!p.categories.includes(category) || !scope.categoryEnabled(category)) return null;
  if (requiresPrior && !user.memory_turn?.v41?.replaced?.some(prior => prior.key === key)) return null;
  const charId = conversation.character_id;
  if (scope.suppressed(store,{account_id:account.account_id,character_id:charId,value:{fact_key:key,...extra}})) return null;
  if (category==='Q6' && value!=='ACTIVE' && !user.memory_turn.v41.replaced.some(old=>old.key===key)) return null;
  const already = activeRows(store,account.account_id,charId).find(a => a.value?.fact_key === key &&
    a.value.fact_value === value && a.value.sugar === fact.sugar && a.automatic_policy_version === 'v4.1' && scope.eligibleTyped(store,a));
  if (already && category!=='Q2') return already;
  if (!already && !isExplicitResave(user.text) && isFactBlocked(store, account.account_id, charId,
      {display_text:label, value:{fact_key:key,fact_value:value}},
      {correctedVersions:correctionHistory(store,p,account,conversation,user,fact)})) return null;
  const now = Date.now();
  let dailyEnd = Infinity;
  if (category === 'Q2' && extra.daypart === 'TODAY') {
    // Do not infer a timezone at completion or roll an in-flight turn into tomorrow.
    const window = calendarWindow(account, '明天', Date.parse(user.created_at));
    if (!window || user.memory_turn?.v41?.today_offset !== window.offset ||
        user.memory_turn.v41.today_end !== window.start) return null;
    dailyEnd = window.start;
  }
  const deadline = Math.min(now+days*DAY, evidenceEnd, dailyEnd, ...sources.map(s => Date.parse(s.retention_expires_at)),
    ...sources.map(s => Date.parse(store.conversations.get(s.conversation_id)?.retention_expires_at)));
  const proof = sources.map(evidence);
  if (!(deadline > now) || !proof.every(s => scope.permittedSource(store,account.account_id,charId,s,category))) return null;
  if (already) {
    if (proof.length===1) reinforcement.reinforce(store,p,already,fact,proof[0],deadline);
    return already;
  }
  const previous=[...store.assets.values()].filter(a=>a.account_id===account.account_id && a.character_id===charId &&
    a.state==='ACTIVE' && !a.deleted_at && a.value?.fact_key===key);
  // A stale automatic index entry may still own the unique fact key.
  // Never replace a manual record or a still-valid concurrent write here.
  if (previous.some(a=>a.origin!=='AUTOMATIC' || (withinAssetWindow(a) &&
      (a.automatic_policy_version!=='v4.1' || scope.eligibleTyped(store,a))))) return null;
  if (category==='Q3') {
    const prior=[...store.messages.values()].findLast(m=>m.actor==='USER' && m.conversation_id===conversation.conversation_id &&
      m.message_id!==user.message_id && m.memory_turn?.completed);
    const match=prior && activeRows(store,account.account_id,charId).find(a=>a.automatic_source_message_id===prior.message_id &&
      a.value?.event?.anchor===extra.event.anchor && scope.eligibleTyped(store,a));
    const round=r=> ' 一二三四'.indexOf(r?.match(/[一二三四]/u)?.[0] || '');
    if (match && extra.event.round && match.value.event.round && round(extra.event.round)===round(match.value.event.round)+1) {
      extra.event.instance_id=match.value.event.instance_id || match.asset_id;
    }
  }
  const row = { asset_id: store.next('asset'), account_id:account.account_id, character_id:charId, version:1,
    state:'ACTIVE', type, index_state:'PENDING', origin:'AUTOMATIC', activation_actor:'SYSTEM',
    automatic_source_message_id:user.message_id, automatic_policy_version:'v4.1',
    created_at:new Date(now).toISOString(), valid_from:new Date(now).toISOString(), valid_until:new Date(deadline).toISOString(),
    display_text:label, value:{ fact_key:key, fact_value:value, semantic_domain:'REAL_LIFE', ...extra } };
  const canReinforce=category==='Q2' && !requiresPrior && ['like','dislike'].includes(value);
  p.evidence.set(row.asset_id, { version:row.version, category, character_id:charId, sources:proof,
    ...(canReinforce?{until:row.valid_until}:{}) });
  for (const old of previous) {
    stopRow(store,p,old,'SOURCE_EXPIRED');
    old.superseded_by=row.asset_id;
  }
  store.assets.set(row.asset_id, row);
  for (const prior of user.memory_turn.v41.replaced || []) {
    const old = store.assets.get(prior.asset_id);
    if (prior.key === key && old?.state === 'SUPERSEDED' && old.account_id === account.account_id &&
        old.character_id === charId && !old.superseded_by) old.superseded_by = row.asset_id;
  }
  return row;
}

function publish(store, account, conversation, user, assistant, stamp) {
  const snapshot = scope.snapshot(store, account, conversation);
  if (!scope.sameScope(stamp.v41,snapshot) || !snapshot.writable || stamp.v41.reported ||
      !sameAuthorization(account,stamp) || !user.memory_turn.completed || user.memory_refused ||
      isMemoryRefusal(user.text) || user.attachments?.length || user.memory_turn.role_intro_derived ||
      assistant.memory_turn?.role_intro_derived || user.safety_level && user.safety_level !== 'R0') return null;
  const {facts,items}=planStatements(user.text);
  const commit=(fact,sources)=>{
    const row=commitFact(store,account,conversation,user,fact,sources);
    // Only independently recognized statements can survive a sibling's
    // withdrawal. Never attach this mark to a reused row or inferred node.
    if (row?.version===1 && row.automatic_source_message_id===user.message_id && facts.length+items.length>1 &&
        (facts.includes(fact) || fact.category==='Q7' || fact.category==='Q8')) {
      scope.state(store,account.account_id).evidence.get(row.asset_id).independent=true;
    }
    return row;
  };
  for (const fact of facts) commit(fact);
  const progress=progressFact(store,account,conversation,user.text,user,stamp.v41.replaced);
  if (progress) commitFact(store,account,conversation,user,progress.fact,progress.root?[user,progress.root]:[user]);
  interactions.collect(store,account,conversation,user,assistant,commit,items);
  if (store.memoryV41RelationsEnabled===true && !scope.suspended('RELATIONS')) require('./memory-v41-relations').collect(store,account,conversation,user);
  return null;
}

module.exports = { directFacts, prepareTurn, publish, commitFact, activeRows, stopRow };
