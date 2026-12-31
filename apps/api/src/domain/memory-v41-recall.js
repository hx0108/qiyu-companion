'use strict';

const { rankRelationshipAssets } = require('./relationship-recall');
const { withinAssetWindow, retentionExpired } = require('./memory-validity');
const { blockedMemorySource } = require('./memory-reference-service');
const { eligibleEpisodeForRecall } = require('./episode-memory');
const { factRecallFilter } = require('./memory-fact-controls');
const scope = require('./memory-v41-scope');
const { typedRecall } = require('./memory-v41-interactions');
const { planRecall, classify, drinkGroups, normalize, factOf } = require('./memory-v41-query');
const { eventEvidence, eventMatch, progressOf, eventAlias, genericEventQuery, needsStage } = require('./memory-v41-events');
const { expand } = require('./memory-v41-relations');

const required = asset => ['boundary', 'commitment'].includes(asset.type);
const privateTypes = new Set(['INTERACTION_FEEDBACK', 'CHAT_CONTINUATION', 'CHAT_MOMENT']);
const privateCategories={INTERACTION_FEEDBACK:'Q8',CHAT_CONTINUATION:'Q7',CHAT_MOMENT:'Q5'};
const decisions = new WeakMap();
const decisionFor = rows => decisions.get(rows);
const singles = rows => rows.map(row=>[row]);

function eligible(store, row, id, role, plan) {
  if (!row || row.account_id !== id || row.character_id !== role || row.state !== 'ACTIVE' ||
      ['OPEN','RESOLVED_NEW'].includes(row.fact_conflict) ||
      !withinAssetWindow(row) || blockedMemorySource(store,row) || row.room_id || row.activity_id ||
      !eligibleEpisodeForRecall(row,plan.query) || !scope.readableAsset(store,row)) return false;
  const v = row.value ?? row.value_json ?? {};
  if (v.subject && !['USER','SELF','self'].includes(v.subject)) return false;
  if (v.participant_scope === 'USER_WITH_OTHERS' || v.participant_scope === 'UNKNOWN' ||
      v.clarification_required || v.character_id && v.character_id !== role) return false;
  if (row.origin === 'AUTOMATIC' && row.automatic_source_message_id) {
    const m = store.messages.get(row.automatic_source_message_id);
    const c = m && store.conversations.get(m.conversation_id);
    if (!m || m.actor !== 'USER' || !c || c.account_id !== id || c.character_id !== role ||
        retentionExpired(m) || retentionExpired(c)) return false;
  }
  const domains = [row.domain,row.semantic_domain,v.domain,v.semantic_domain,v.life_event?.domain].filter(Boolean);
  if (domains.includes('FICTIONAL_SHARED')) {
    return plan.story && row.type === 'relationship_episode' && domains.every(d => d === 'FICTIONAL_SHARED');
  }
  if (domains.some(d => !['REAL_LIFE','PRIVATE_REAL','CHAT_INTERACTION'].includes(d))) return false;
  if (privateTypes.has(row.type)) {
    if(row.automatic_policy_version!=='v4.1' || v.semantic_domain!=='CHAT_INTERACTION' ||
       scope.state(store,id)?.evidence.get(row.asset_id)?.category!==privateCategories[row.type])return false;
    if(row.type==='INTERACTION_FEEDBACK'){
      if(v.scene!=='TASK_PLANNING' || v.method!=='BREAK_INTO_STEPS')return false;
      return v.fact_value==='HELPFUL' ? row.display_text==='梳理任务时可以分步说明' :
        v.fact_value==='UNHELPFUL' && row.display_text==='梳理任务时避免分步清单';
    }
    return true;
  }
  if (required(row)) return true;
  return !plan.story && (!domains.includes('CHAT_INTERACTION') || /我们|一起|聊过/u.test(plan.subject));
}

// Allocate complete groups, never a prefix of a preference without its limits.
// Reserve slots for hard boundaries before the shared reference cap is applied.
function pack(hard, groups, limit, failures) {
  const cap = Math.min(limit, 20 - hard.length);
  const selected = new Map();
  let bytes = 2;
  for (const group of groups) {
    const extra = group.filter(r=>!selected.has(r.asset_id));
    if (!extra.length) continue;
    let cost = 0;
    for (const {asset_id,type,display_text,version,origin,valid_until,automatic_policy_version,value} of extra) {
      const payload = {asset_id,type,display_text,version};
      if (origin === 'AUTOMATIC') {
        Object.assign(payload,{origin,valid_until:valid_until || null});
        // Match buildContextPack's wire projection, including polarity.
        if (automatic_policy_version==='v4.1' && type==='PREFERENCE' &&
            value?.fact_key?.startsWith('user.preference.drink:') && ['like','dislike'].includes(value.fact_value)) {
          payload.user_preference=value.fact_value;
        }
      }
      cost += Buffer.byteLength(JSON.stringify(payload)) + 1;
    }
    if (!selected.size) cost--;
    if (selected.size + extra.length > cap || bytes + cost > 1200) {
      failures.add('OVER_BUDGET');
      continue;
    }
    for (const row of extra) selected.set(row.asset_id,row);
    bytes += cost;
  }
  return [...hard,...selected.values()];
}

async function optional(name, ms, failures, work) {
  const controller = new AbortController();
  let timer;
  try {
    const expiry = new Promise((_,reject)=>{
      timer = setTimeout(()=>{ controller.abort(); reject(controller.signal.reason); }, ms);
    });
    return await Promise.race([work(controller.signal),expiry]);
  } catch (error) {
    if (error?.code === 'MEMORY_CONTEXT_CHANGED' || error?.code === 'MEMORY_SCOPE_UNAVAILABLE') throw error;
    failures.add(name + (controller.signal.aborted ? '_TIMEOUT' : '_UNAVAILABLE'));
    return null;
  } finally { clearTimeout(timer); }
}

// Only a separately approved, versioned and cancellable embedding path can run.
// Never issue a remote query while a PostgreSQL transaction holds the account.
async function vectorHits(store, accountId, characterId, provider, plan, candidates, failures, deadline) {
  const policy = store.memoryV41VectorPolicy;
  if (store.client || policy?.allowed!==true || typeof provider?.embed!=='function' ||
      typeof store.rankActiveAssetsByVector!=='function' ||
      !['provider','modelVersion','dimensions','preprocessingVersion'].every(k=>policy[k] && policy[k]===provider[k]) ||
      !Number.isInteger(policy.dimensions) || policy.dimensions<1 || policy.dimensions>2048) return [];
  const ready = new Map(candidates.filter(a=>a.index_state==='READY').map(a=>[a.asset_id,a]));
  if (!ready.size || !plan.terms.length || performance.now()>=deadline) return [];
  const remaining = Math.min(deadline-performance.now(),Math.max(1,policy.timeoutMs || 40));
  const hits = await optional('VECTOR',remaining,failures,async signal=>{
    const vector = await provider.embed(plan.terms.slice(0,16).join(' '),{signal});
    signal.throwIfAborted();
    if (!Array.isArray(vector) || vector.length!==policy.dimensions || !vector.every(Number.isFinite)) {
      throw new TypeError('INVALID_EMBEDDING');
    }
    const rows = await store.rankActiveAssetsByVector({accountId,characterId,queryVector:vector,
      embeddingModelVersion:policy.modelVersion,limit:20,signal,matchedAssetIds:[...ready.keys()]});
    return rows.filter(r=>ready.has(r.asset_id) && String(ready.get(r.asset_id).version)===String(r.version) &&
      Number.isFinite(r.score) && r.score>=0.5 && r.score<=1).sort((a,b)=>b.score-a.score);
  });
  return hits || [];
}

function rankEvidence(byId, plan, lexical, vectors, topics) {
  const scores = new Map();
  function merge(rows) {
    const ids = new Set(rows.map(r=>r.asset_id));
    let rank=0;
    for (const id of ids) scores.set(id,(scores.get(id)||0)+1/(60 + ++rank));
  }
  merge(lexical);
  merge(vectors);
  const matches = new Set(topics.filter(t=>String(byId.get(t.asset_id)?.version)===String(t.version)).map(t=>t.asset_id));
  merge(lexical.filter(r=>matches.has(r.asset_id)).slice(0,2));
  return [...scores.keys()].sort((a,b)=>scores.get(b)-scores.get(a) || String(a).localeCompare(String(b))).map(id=>byId.get(id));
}

function ordinaryCandidates(byId, plan) {
  const eventIds = new Set(), drinks = [], lexical = [], vector = [], direct = [], goals = [], style = [];
  const facts=new Map();
  for (const row of byId.values()) {
    if (row.type === 'life_event') continue; // Handled by the scoped event projection.
    // A shared word such as "旅行" is not a story identity. Legacy episodes
    // have no stable story id, so require one unique explicit continuation.
    if(plan.story){
      if(plan.storyKey.length>=2 && normalize(row.display_text).includes(plan.storyKey))lexical.push(row);
      continue;
    }
    const event = progressOf(row);
    if (event) {
      if (eventMatch(event,plan)) eventIds.add(row.asset_id);
      continue;
    }
    const kind = classify(row,plan);
    if (!kind) continue;
    if(kind==='goal')goals.push(row);
    else if(kind==='lexical') {
      const content = normalize(row.display_text);
      if (plan.terms.some(t=>content.includes(t))) lexical.push(row);
      if (!plan.story && !plan.overview && !plan.event) vector.push(row);
    } else {
      const fact=factOf(row),v=row.value||{};
      const key=typeof kind==='object' ? (kind.restriction?'limit:':'drink:')+kind.drink :
        fact.key==='residence.current_city'?'user.residence':fact.key;
      const identity=JSON.stringify([key,v.temporal_scope||'CURRENT',v.daypart,v.conditions]);
      const value=JSON.stringify([fact.value,v.sugar]);
      const entry=facts.get(identity);
      if(!entry)facts.set(identity,{row,kind,value});
      else if(entry.value!==value)entry.conflict=true;
      else if(String(row.asset_id)<String(entry.row.asset_id))Object.assign(entry,{row,kind});
    }
  }
  // Equivalence is checked before stable ID ordering. A semantic conflict
  // (including legacy aliases) must not be decided by insertion order.
  for(const {row,kind,conflict} of facts.values()){
    if(conflict)continue;
    if(typeof kind==='object')drinks.push(kind);
    else if(kind==='style')style.push(row);
    else direct.push(row);
  }
  const storyAmbiguous=plan.story && lexical.length>1;
  return {eventIds, drinks, lexical:storyAmbiguous?[]:lexical, vector, direct, goals, style,storyAmbiguous};
}

// An elliptical refusal is not a durable fact. It can only remove a
// recommendation in the same conversation, during the evidenced local day.
function declinedToday(store,id,role,conversationId,drinks) {
  const c=conversationId && store.conversations.get(conversationId);
  if(!c || c.account_id!==id || c.character_id!==role || !drinks.length)return [];
  const account=store.account(id);
  const {calendarWindow,offsetFor}=require('./memory-v41-window');
  const offset=offsetFor(account);
  if(offset===null)return [];
  const todayEnd=calendarWindow(account,'明天',Date.now())?.start;
  const p=scope.state(store,id),snap=scope.snapshot(store,account,c);
  if(!snap.writable || !p.categories.includes('Q2'))return [];
  const permitted=m=>m.memory_turn?.source_id===m.message_id && !m.memory_turn.v41?.reported &&
    !m.memory_turn.role_intro_derived && scope.sameInterval(m,snap) &&
    scope.permittedSource(store,id,role,{id:m.message_id,actor:'USER',version:String(m.version??m.source_version??1)},'Q2');
  const result=new Set();
  let previous;
  for(const m of store.messages.values()) {
    if(m.conversation_id!==conversationId || m.actor!=='USER')continue;
    const prior=previous;
    previous=m;
    if(!prior || m.memory_turn?.v41?.today_offset!==offset || m.memory_turn.v41.today_end!==todayEnd ||
        !/^(?:我)?今天不想喝了?[。！!]?$/u.test(m.text.trim()) ||
        !permitted(m) || !permitted(prior))continue;
    const at=new Date(m.created_at).getTime();
    if(!(new Date(prior.created_at).getTime()<=at && at<todayEnd && Date.now()<todayEnd))continue;
    const direct=drinks.filter(d=>!d.restriction && d.row.automatic_source_message_id===prior.message_id);
    if(direct.length!==1)continue;
    const proof=p.evidence.get(direct[0].row.asset_id);
    if(proof?.category==='Q2' && proof.sources.length===1 && !proof.independent &&
       proof.sources[0].id===prior.message_id)result.add(direct[0].drink);
  }
  return [...result];
}

async function recall({store,accountId,characterId,query,recentContext,assets,embeddingProvider,limit=20,conversationId}) {
  const role = store.characters.get(characterId);
  const p = scope.state(store,accountId);
  if (!p || p.paused || !role || role.account_id !== accountId || role.status !== 'ACTIVE' || role.deleted_at) return [];
  const revision = p.revision, roleVersion = role.version;
  const epoch=store.accounts.get(accountId)?.revocation_epoch;
  const plan = planRecall(query,recentContext);
  const failures = new Set();
  const valid = a=>eligible(store,a,accountId,characterId,plan);
  const allowed = assets.filter(valid);
  const versions=new Map(allowed.map(row=>[row,row.version]));
  const hard = allowed.filter(required);
  const typed = typedRecall(store, accountId, characterId, plan, allowed.filter(a=>privateTypes.has(a.type)));
  const ambiguousTask = typed.ambiguous===true && !plan.park && !plan.other && !plan.story;
  const typedDirect = ambiguousTask ? [] : typed.filter(a=>a.type!=='INTERACTION_FEEDBACK');
  const byId = new Map(allowed.filter(a=>!required(a) && !privateTypes.has(a.type)).map(a=>[a.asset_id,a]));
  const groups = [];
  const preferenceTargets = [];
  let targets = [],targetRows=[];
  if (!plan.omit) {
    const {eventIds, drinks, lexical, vector, direct, goals, style, storyAmbiguous} = ordinaryCandidates(byId,plan);
    const deadline = performance.now()+50;
    // Never embed a restricted subject or use generic similarity to guess
    // one. Explicit unrelated objects still use their own structured paths.
    const skipSimilarity=ambiguousTask || scope.suppressed(store,{account_id:accountId,
      character_id:characterId,display_text:plan.subject});
    if (skipSimilarity) lexical.length=0;
    const vectors = skipSimilarity || scope.suspended('VECTOR') ? [] : await vectorHits(store,accountId,characterId,embeddingProvider,plan,vector,failures,deadline);
    const matched = new Set([...eventIds,...[...direct,...goals,...lexical,...vectors,...drinks.map(d=>d.row)].map(a=>a.asset_id)]);
    let index = null;
    if (matched.size && typeof store.loadMemoryV3Recall === 'function') {
      const load = signal=>store.loadMemoryV3Recall({accountId,characterId,matchedAssetIds:[...matched],signal});
      // Do not leave a query running on a transaction-scoped PG client. A
      // database error there must abort that transaction, never be swallowed.
      index = store.client ? await load() : await optional('INDEX',Math.max(1,deadline-performance.now()),failures,load);
    }
    const events = eventEvidence(index?.threads || [],byId,plan,eventIds,store);
    targets = events.states;
    if(storyAmbiguous)targets.push('ambiguous');
    targetRows=events.resolved;
    const ordinary = rankRelationshipAssets(lexical,{accountId,characterId,query:plan.subject,limit:lexical.length});
    const ranked = rankEvidence(byId,plan,ordinary,vectors,index?.topicAssets || []);
    const declined=plan.recommend && plan.drink ? declinedToday(store,accountId,characterId,conversationId,drinks) : [];
    groups.push(...singles(events.resolved),...singles(direct),...drinkGroups(drinks,plan,declined,preferenceTargets),
      ...singles(goals),...singles(typedDirect),...singles(style));
    const taskScene=!(plan.event || plan.drink || plan.residence || plan.name || plan.nickname || plan.overview) ||
      /(?:[,;?。!]|另外)(?:还有|另外|我|这一堆|一堆|工作)*任务.{0,12}(?:怎么做|从哪.{0,3}下手)/u.test(plan.query);
    if (taskScene && plan.taskPlanning && !ambiguousTask && !plan.override && !style.length && !targets.includes('ambiguous')) {
      groups.push(...singles(typed.filter(a=>a.type==='INTERACTION_FEEDBACK').slice(0,1)));
    }
    groups.push(...singles(ranked.filter(row=>!events.owned.has(row.asset_id))));
  } else {
    groups.push(...singles(typedDirect));
    // With no current focus, ask only for a distinction. Do not load threads,
    // name either candidate or cross a parked topic to restore an old focus.
    if (plan.needsFocus) {
      const anchors=new Set();
      for (const row of byId.values()) {
        const anchor=progressOf(row)?.anchor;
        if (anchor && (!plan.query.includes('面试') || anchor.endsWith('面试'))) anchors.add(anchor);
        if (anchors.size>1) { targets=['ambiguous']; break; }
      }
    }
  }
  if (ambiguousTask) targets.push('ambiguous');
  const changed=row=>store.assets.get(row.asset_id)!==row || versions.get(row)!==row.version || !valid(row);
  if (scope.state(store,accountId)!==p || p.revision!==revision || p.paused ||
      store.accounts.get(accountId)?.revocation_epoch!==epoch || store.characters.get(characterId)!==role ||
      role.status!=='ACTIVE' || role.version!==roleVersion || role.deleted_at || [...hard,...groups.flat()].some(changed)) {
    throw scope.error(409,'MEMORY_CONTEXT_CHANGED','记忆状态已变化');
  }
  let result = pack(hard, groups, limit, failures);
  if (store.memoryV41RelationsEnabled===true && !scope.suspended('RELATIONS') && !plan.omit && !plan.story &&
      !plan.event && !targets.includes('ambiguous') && !targets.includes('missing')) {
    // The expansion is optional. A clipped root must not expand, and the
    // expansion cannot displace an already selected explicit target.
    const children=expand(store,accountId,characterId,result.filter(a=>a.type==='GOAL'),allowed).filter(row=>!changed(row));
    if (children.length) result=pack(hard,[...groups,...singles(children)],limit,failures);
  }
  const ordinary = result.slice(hard.length);
  let i=0;
  targets=targets.map(state=>state==='resolved' && !ordinary.includes(targetRows[i++])?'missing':state);
  for(const alternatives of preferenceTargets) {
    targets.push(alternatives.some(row=>ordinary.includes(row))?'resolved':'missing');
  }
  const action = targets.includes('ambiguous') ? 'CLARIFY' :
    ordinary.some(r=>r.type!=='INTERACTION_FEEDBACK' && !/^(?:style\.|communication\.)/u.test(factOf(r).key)) ? 'ANSWER' :
      ordinary.length ? 'ADAPT' : plan.omit ? 'OMIT' : 'UNKNOWN';
  decisions.set(result,{action,targets,failures:[...failures]});
  return result;
}

// Select all scoped projections before applying the five-event display cap.
// A linked asset already serialized for this request must not appear twice.
function lifeEventsForContext(store,accountId,characterId,text,recentContext=[],rankedAssets=[]) {
  const plan = planRecall(text,recentContext);
  const role = store.characters.get(characterId);
  const capacity = Math.min(5,20-rankedAssets.length);
  if (capacity<=0 || plan.omit || plan.story || needsStage(plan) || role?.account_id!==accountId || role.status!=='ACTIVE' ||
      role.deleted_at || scope.state(store,accountId)?.paused) return [];
  const filter = factRecallFilter(store,accountId,characterId,text);
  const sent = new Set(rankedAssets.map(a=>a.asset_id));
  const candidates = new Map();
  for (const e of store.lifeEvents?.values() || []) {
    if (e.account_id!==accountId || e.character_id!==characterId || e.domain!=='REAL_LIFE' ||
        !['PLANNED','IN_PROGRESS','COMPLETED','CANCELLED'].includes(e.status) ||
        blockedMemorySource(store,e) || sent.has(e.current_asset_id) || scope.suppressed(store,e)) continue;
    const row = store.assets.get(e.current_asset_id);
    if (!eligible(store,row,accountId,characterId,plan) || row.version!==e.asset_version ||
        !filter.allowAsset(row) || privateTypes.has(row.type)) continue;
    const title = normalize(e.title);
    const alias = eventAlias(title,plan.subject);
    if (plan.overview && ['CANCELLED','COMPLETED'].includes(e.status)) continue;
    if (!plan.overview && !alias && !genericEventQuery(plan,title)) continue;
    const {event_id,version,domain,event_kind,status,scheduled_at,time_precision} = e;
    const key=alias || event_id;
    if(candidates.has(key))candidates.set(key,null);
    else candidates.set(key,{event_id,version,domain,event_kind,title:e.title,status,scheduled_at:scheduled_at ?? null,time_precision});
  }
  const rows=[...candidates.values()].filter(Boolean);
  return !plan.overview && !plan.multi && rows.length>1 ? [] : rows.slice(0,capacity);
}

module.exports = { enabled:scope.enabled, planRecall, recall, decisionFor, lifeEventsForContext };
