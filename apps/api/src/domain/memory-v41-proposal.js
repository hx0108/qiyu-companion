'use strict';

// Local, read-only Q7/Q8 proposal validation. Never a write receipt.
// The caller owns aliases, versions, the byte budget and the clock. Only
// parsed JSON from the proposal is untrusted. Do not log input or sources.
const scope = require('./memory-v41-scope');
const { sameAuthorization } = require('./memory-turn');
const { isMemoryRefusal } = require('./memory-fact-controls');
const { retentionExpired } = require('./memory-validity');
const { calendarWindow } = require('./memory-v41-window');
const VERSION='memory_evidence.v4.1';
const DAY=86400000;
const INVALID='INVALID_EVIDENCE', OUT='OUT_OF_SCOPE', STALE='STALE', AMBIGUOUS='AMBIGUOUS';
const common=['kind','source','quote','related','domain'];
const fields={
  INTERACTION_FEEDBACK:[...common,'scene','method','polarity'],
  CONTINUATION:[...common,'trigger','action','object_text','time_text']
};
const plain=x=>x!==null && typeof x==='object' && Object.getPrototypeOf(x)===Object.prototype;
const exact=(x,keys)=>plain(x) && Object.keys(x).length===keys.length && keys.every(k=>Object.hasOwn(x,k));
const short=s=>typeof s==='string' && s.length<=320 && s.trim().length>0 && s.isWellFormed() && [...s].length<=160;
const array=(x,n)=>Array.isArray(x) && x.length<=n && Object.keys(x).length===x.length;
const alias=(x,re)=>typeof x==='string' && re.test(x);

// Use the same bounded language for local proposals and for checking a
// proposed label against its source. Negations may not be skipped as filler.
function localProposal(quote) {
  if(!short(quote))return null;
  const text=quote.normalize('NFKC').trim().replace(/[。!]+$/u,'');
  const base={source:'u1',quote,domain:'CHAT_INTERACTION'};
  const verdict=/^(?:刚才|刚刚|上次)你(?:把事情|把任务|帮我|给我)?(?:分成两步|拆成两步|分步|拆解)(?:[, ]*(?:这样|这)?(?:对我)?(?:很|真|挺)?)(没有帮助|没有用|没用|没帮助|有用|有帮助|轻松多了|更烦了|不喜欢)$/u.exec(text);
  if(verdict)return {...base,kind:'INTERACTION_FEEDBACK',scene:'TASK_PLANNING',method:'BREAK_INTO_STEPS',
    related:['a1'],polarity:['有用','有帮助','轻松多了'].includes(verdict[1])?'HELPFUL':'UNHELPFUL'};
  const resume=/^(?:就按这个来[, ]+)?(下次|明天|明晚|周[一二三四五六日天])(?:我)?(?:来|回来|上线|聊天)?(?:时)?[, ]*(?:我们)?(?:再|接着|继续|接着继续)(?:一起)?(?:改|修改|写)(?:简历的?)?(第一段|第二段|项目经历)吧?$/u.exec(text);
  const ask=/^(下次|明天|明晚|周[一二三四五六日天])(?:我)?(?:来|回来|上线)?(?:时)?[, ]*(?:记得|先)?问(?:问)?我(?:面试(?:的)?(?:结果|进展|怎么样了?|顺不顺)|面得怎么样)吧?$/u.exec(text);
  const match=resume||ask;
  return match?{...base,kind:'CONTINUATION',trigger:'NEXT_VISIT',related:[],
    action:resume?'RESUME_TASK':'ASK_ON_RETURN',object_text:resume?resume[2]:'面试',time_text:match[1]}:null;
}

function itemSchema(x) {
  if (!plain(x) || typeof x.kind!=='string' || !Object.hasOwn(fields,x.kind) || !exact(x,fields[x.kind]) ||
      !alias(x.source,/^u[1-9]\d{0,2}$/) || !short(x.quote) || x.domain!=='CHAT_INTERACTION' ||
      !array(x.related,4) || !x.related.every(k=>alias(k,/^[ua][1-9]\d{0,2}$/))) return false;
  if(x.kind==='INTERACTION_FEEDBACK')return x.scene==='TASK_PLANNING' && x.method==='BREAK_INTO_STEPS' &&
    ['HELPFUL','UNHELPFUL'].includes(x.polarity);
  return x.trigger==='NEXT_VISIT' && ['RESUME_TASK','ASK_ON_RETURN'].includes(x.action) &&
    short(x.object_text) && short(x.time_text);
}

function schema(payload,limit) {
  if (!exact(payload,['schema_version','items']) || payload.schema_version!==VERSION ||
      !array(payload.items,8) || !payload.items.every(itemSchema)) return false;
  return Number.isSafeInteger(limit) && limit>0 && Buffer.byteLength(JSON.stringify(payload))<=limit;
}

// Match the original string first. The returned UTF-16 interval is safe for
// String.slice even with supplementary code points. Normalize only afterwards.
function locate(text,quote) {
  const start=text.indexOf(quote);
  if(start<0)return INVALID;
  if(text.indexOf(quote,start+1)!==-1)return AMBIGUOUS;
  const end=start+quote.length;
  const before=text.slice(0,start).trimEnd(),after=text.slice(end).trimStart();
  if((before && !/[。！!；;]$/u.test(before)) || (after && !/^[。！!；;]/u.test(after)))return INVALID;
  return {start,end};
}

function validateProposal(payload,ctx={}) {
  const count=Array.isArray(payload?.items)?payload.items.length:0;
  const accepted=[],rejected=[];
  if(!schema(payload,ctx.byteLimit))return {structureValid:false,count,accepted,rejected:[{reason:'UNSUPPORTED'}]};
  const result={structureValid:true,count,accepted,rejected};
  if(!count)return result;
  const {store,accountId,conversationId,currentId,aliases,now=Date.now()}=ctx;
  const account=store?.accounts?.get(accountId), c=store?.conversations?.get(conversationId);
  const p=store?.memoryV41State?.get(accountId);
  const denyAll=reason=>({...result,rejected:payload.items.map((_,index)=>({index,reason}))});
  // snapshot/state would otherwise initialize missing in-memory state.
  if(!p || !account || !c || account.account_id!==accountId || c.account_id!==accountId || c.status!=='OPEN' ||
    c.deleted_at || !scope.enabled(accountId) || (store.client && !store.memoryV41Loaded) ||
    !Number.isSafeInteger(now) || !(aliases instanceof Map))return denyAll(OUT);
  const role=c.character_id, current=scope.snapshot(store,account,c);
  if(!current?.writable)return denyAll(OUT);
  const conversationExpiry=Date.parse(c.retention_expires_at);
  if(!(conversationExpiry>now) || retentionExpired(c,now))return denyAll(STALE);
  const user=store.messages.get(currentId);
  const messages=[...store.messages.values()].filter(m=>m.conversation_id===conversationId);
  const at=messages.indexOf(user);

  function check(m,ref,actor,category) {
    if(!m || !ref || m.message_id!==ref.id || m.actor!==actor || typeof m.text!=='string')return INVALID;
    const stamp=m.memory_turn;
    if(m.conversation_id!==conversationId || m.account_id && m.account_id!==accountId ||
        m.character_id && m.character_id!==role || stamp?.v41?.character_id!==role ||
        !stamp?.completed || !p.categories.includes(category) || !scope.sameInterval(m,current) ||
        stamp.v41.reported || stamp.v41.refused || stamp.v41.ambiguous || stamp.role_intro_derived ||
        actor==='USER' && (m.ai_generated || isMemoryRefusal(m.text)) ||
        m.attachments?.length || m.shared_dependencies?.length || m.safety_level && m.safety_level!=='R0')return OUT;
    if(!(Date.parse(m.retention_expires_at)>now) || retentionExpired(m,now) ||
        String(m.version??m.source_version??1)!==ref.version || stamp.v41.character_version!==current.character_version ||
        !sameAuthorization(account,stamp))return STALE;
    if(!scope.permittedSource(store,accountId,role,{id:ref.id,version:ref.version,actor},category))return OUT;
    return null;
  }

  function validate(item,index) {
    const feedback=item.kind==='INTERACTION_FEEDBACK',category=feedback?'Q8':'Q7';
    const source=aliases.get(item.source);
    const bad=check(user,source,'USER',category);
    if(bad)return bad;
    if(!scope.sameScope(user.memory_turn.v41,current))return STALE;
    const span=locate(user.text,item.quote);
    if(typeof span==='string')return span;
    const parsed=localProposal(item.quote);
    if(parsed?.kind!==item.kind)return INVALID;
    const evidence=[user];
    const proposed={index,category,kind:item.kind,span};
    let key,deadline;
    if (feedback) {
      if(item.related.length!==1)return item.related.length>1?AMBIGUOUS:INVALID;
      const ref=aliases.get(item.related[0]);
      if(!ref || !item.related[0].startsWith('a'))return INVALID;
      const answer=store.messages.get(ref.id);
      const invalid=check(answer,ref,'ASSISTANT',category);
      if(invalid)return invalid;
      const inputId=answer.memory_turn.source_id,input=store.messages.get(inputId);
      const missing=check(input,{id:inputId,version:ref.inputVersion},'USER',category);
      if(missing)return missing;
      if(answer.ai_generated!==true || messages[at-1]!==answer || messages[at-2]!==input ||
         !/任务|计划|工作|拆解/u.test(input.text) ||
         !/(?:^|[，。！？,:\n：])\s*(?:(?:可以|建议你|我们|你可以|咱们|不妨)\s*)?(?:先[^。！？\n]{1,64}再|第一步.{1,64}第二步)/u.test(answer.text) ||
         /(?:不(?:能|必|用|要|建议)|没(?:有)?|并未|假设|如果|并非).{0,12}(?:先|第一步)/u.test(answer.text))return INVALID;
      const polarity=parsed.polarity;
      if(item.polarity!==polarity)return INVALID;
      Object.assign(proposed,{scene:item.scene,method:item.method,polarity});
      evidence.push(input,answer);
      key='feedback:task:'+answer.message_id;
      deadline=Date.parse(user.created_at)+14*DAY;
    } else {
      if(item.related.length)return INVALID;
      if(item.object_text!==parsed.object_text || item.time_text!==parsed.time_text || item.action!==parsed.action)return INVALID;
      const target=parsed.object_text,action=item.action;
      const created=Date.parse(user.created_at);
      const window=calendarWindow(account,parsed.time_text,created);
      if(!window)return 'UNSUPPORTED';
      deadline=window.end;
      key='continuation:'+action+':'+target;
      const nodes=[];
      for(const state of p.continuations.values()) {
        if(state.character_id!==role || state.task!=='OPEN' || !(state.end>now))continue;
        const row=store.assets.get(state.id);
        if(row?.value?.fact_key!==key || row.account_id!==accountId || row.character_id!==role)continue;
        if(row.type!=='CHAT_CONTINUATION' || row.automatic_policy_version!=='v4.1' ||
          p.evidence.get(state.id)?.category!=='Q7' || !Number.isSafeInteger(state.character_version) ||
          state.character_version<1 || !Number.isSafeInteger(current.character_version) || state.character_version>current.character_version ||
          !(Date.parse(row.valid_until)>now))return STALE;
        if(!scope.readableAsset(store,row) || scope.suppressed(store,row,'PROMPT'))return OUT;
        // A new explicit agreement after a role change must stand on its own
        // evidence. Never bind it to the old generation or bypass its controls.
        if(state.character_version<current.character_version)continue;
        nodes.push({id:state.id,version:row.version,revision:state.revision});
      }
      if(nodes.length>1)return AMBIGUOUS;
      Object.assign(proposed,{target,action,...window});
      if(nodes.length)proposed.node=nodes[0];
    }
    if(scope.suppressed(store,{account_id:accountId,character_id:role,value:{fact_key:key,target:proposed.target}},
      feedback?'READ':'PROMPT'))return OUT;
    proposed.end=Math.min(deadline,conversationExpiry,...evidence.map(m=>Date.parse(m.retention_expires_at)));
    if(!(Date.parse(user.created_at)<=now && proposed.end>Math.max(now,proposed.start??now)))return STALE;
    proposed.sources=evidence.map(m=>({id:m.message_id,actor:m.actor,version:String(m.version??m.source_version??1)}));
    return proposed;
  }

  // A single assistant method or continuation target cannot be split into
  // conflicting proposals. Independent targets survive a sibling's failure.
  const keys=payload.items.map(x=>x.kind==='CONTINUATION'?['task',x.object_text]:['feedback',...x.related]);
  const groups=keys.map(k=>JSON.stringify(k));
  for(const [index,item] of payload.items.entries()) {
    const key=groups[index];
    const checked=groups.indexOf(key)!==groups.lastIndexOf(key)?AMBIGUOUS:validate(item,index);
    if(typeof checked==='string')rejected.push({index,reason:checked});
    else accepted.push(checked);
  }
  return result;
}

module.exports={VERSION,validateProposal,localProposal};
