'use strict';
const {retentionFields,expired}=require('./interaction-retention');
const {recordActivityMessages}=require('./interaction-activity-messages');
const {
  randomUUID
}=require('node:crypto');
const {
  getContent
}=require('./interaction-game-content');
function fail(code,
status=409){
  throw Object.assign(new Error(code),
  {
    code,
    status
  });
}
function owner(store,
accountId,
characterId){
  const c=store.characters.get(characterId);
  if(!c||c.account_id!==accountId)fail('RESOURCE_NOT_FOUND',
  404);
  if(c.status!=='ACTIVE'||c.deleted_at)fail('CHARACTER_NOT_ACTIVE');
  return c;
}
function createGame(store,
{
  accountId,
  characterId,
  type,
  content,
  contentVersion,
  contentId,
  lockedAnswers=[]
}){
  if(contentId){
    const pack=getContent(contentId);
    type=pack.type;
    content=pack.content;
    contentVersion=pack.version;
  }
  const c=owner(store,
  accountId,
  characterId);
  if(!['CHOICE',
  'CLUES',
  'CHAIN'].includes(type)||!contentVersion||!Array.isArray(content)||!content.length)fail('VALIDATION_ERROR',
  400);
  if([...store.companionActivities.values()].some(a=>a.account_id===accountId&&a.character_id===characterId&&['READY',
  'ACTIVE',
  'PAUSED'].includes(a.state)))fail('ACTIVITY_ALREADY_ACTIVE');
  if(type==='CHOICE'&&(content.length!==5||lockedAnswers.length!==5||lockedAnswers.some(a=>![0,
  1].includes(a))))fail('ANSWERS_NOT_LOCKED',
  400);
  if(type==='CLUES'&&content.some(q=>!Array.isArray(q.aliases)||!q.aliases.length||!Array.isArray(q.clues)||q.clues.length!==3))fail('VALIDATION_ERROR',
  400);
  const a={
    activity_id:randomUUID(),
    account_id:accountId,
    character_id:characterId,
    type,
    domain:'ACTIVITY',
    content_version:contentVersion,
    persona_version:c.active_persona_version??1,
    character_version:c.version,
    state:'READY',
    version:1,
    ...retentionFields(store,accountId),
    checkpoint_json:{
      round:0,
      attempts:0,
      turns:[],
      locked_answers:[...lockedAnswers],
      content:structuredClone(content)
    }
  };
  store.companionActivities.set(a.activity_id,
  a);
  return publicGame(a);
}
function applyGameAction(store,
{
  accountId,
  activityId,
  expectedVersion,
  idempotencyKey,
  action,
  payload={
  }
}){
  const a=store.companionActivities.get(activityId);
  if(!a||a.account_id!==accountId)fail('RESOURCE_NOT_FOUND',
  404);
  if(a.retention_redacted_at||expired(a,store.accounts?.get(accountId)))fail('ACTIVITY_EXPIRED');
  const c=owner(store,
  accountId,
  a.character_id);
  const persona = (c.persona_history || []).find(item => item.version === a.persona_version);
  const available = persona ? !persona.deleted_at && !['DELETED', 'INVALIDATED', 'UNAVAILABLE'].includes(persona.state) : (!c.persona_history && (c.active_persona_version ?? 1) === a.persona_version);
  if (!available) fail('PERSONA_VERSION_UNAVAILABLE');
  if(typeof idempotencyKey!=='string'||!idempotencyKey)fail('IDEMPOTENCY_KEY_REQUIRED',
  400);
  const fingerprint=JSON.stringify({
    action,
    payload
  });
  const actionKey=`${activityId}:${idempotencyKey}`;
  const previous=store.companionActivityActions.get(actionKey);
  if(previous){
    if(previous.retention_redacted_at)fail('ACTIVITY_EXPIRED');
    if(previous.fingerprint!==fingerprint)fail('IDEMPOTENCY_CONFLICT');
    return structuredClone(previous.result);
  }
  if(a.version!==expectedVersion)fail('VERSION_CONFLICT');
  const next=structuredClone(a),
  p=next.checkpoint_json;
  if(action==='CANCEL'&&['READY',
  'ACTIVE',
  'PAUSED'].includes(a.state))next.state='CANCELLED';
  else if(action==='START'&&a.state==='READY')next.state='ACTIVE';
  else if(action==='PAUSE'&&a.state==='ACTIVE')next.state='PAUSED';
  else if(action==='RESUME'&&a.state==='PAUSED')next.state='ACTIVE';
  else {
    if(a.state!=='ACTIVE')fail('ACTIVITY_NOT_ACTIVE');
    if(payload.round!==p.round)fail('ROUND_CONFLICT');
    if(a.type==='CHOICE'&&action==='ANSWER'){
      if(![0,
      1].includes(payload.answer))fail('VALIDATION_ERROR',
      400);
      p.turns.push({
        round:p.round,
        user_answer:payload.answer,
        character_answer:p.locked_answers[p.round],
        match:payload.answer===p.locked_answers[p.round]
      });
      p.round++;
      if(p.round===5)next.state='COMPLETED';
    }else if(a.type==='CLUES'&&['GUESS',
    'REVEAL'].includes(action)){
      const q=p.content[p.round];
      if(action==='GUESS'&&(typeof payload.answer!=='string'||payload.answer.length>200))fail('VALIDATION_ERROR',
      400);
      const correct=action==='GUESS'&&q.aliases.some(v=>v.normalize('NFKC').trim().toLowerCase()===payload.answer.normalize('NFKC').trim().toLowerCase());
      if(action==='GUESS') p.attempts++;
      const revealed=correct||action==='REVEAL'||p.attempts===3;
      p.turns.push({
        round:p.round,
        guess:payload.answer??null,
        correct,
        revealed,
        answer:revealed?q.aliases[0]:undefined
      });
      if(correct||action==='REVEAL'||p.attempts===3){
        p.round++;
        p.attempts=0;
        if(p.round===p.content.length)next.state='COMPLETED';
      }
    }else if(a.type==='CHAIN'&&['USER_LINE',
    'CHARACTER_LINE'].includes(action)){
      if(typeof payload.text!=='string'||!payload.text.trim()||payload.text.length>500)fail('VALIDATION_ERROR',
      400);
      const expected=p.turns.length%2===0?'USER_LINE':'CHARACTER_LINE';
      if(action!==expected)fail('TURN_CONFLICT');
      p.turns.push({
        round:p.round,
        actor:action==='USER_LINE'?'USER':'CHARACTER',
        text:payload.text.trim()
      });
      if(action==='CHARACTER_LINE')p.round++;
      if(p.round===5)next.state='COMPLETED';
    }else fail('INVALID_ACTION',
    400);
  }
  next.version++;
  next.updated_at=new Date().toISOString();
  recordActivityMessages(store,{before:a,after:next,action,payload});
  const result=publicGame(next);
  store.companionActivityActions.set(actionKey,
  {
    action_id:randomUUID(),
    activity_id:activityId,
    account_id:accountId,
    client_action_id:idempotencyKey,
    fingerprint,
    result
  });
  store.companionActivities.set(activityId,
  next);
  return result;
}
function publicGame(a){
  if(a.retention_redacted_at||expired(a))return {activity_id:a.activity_id,character_id:a.character_id,type:a.type,domain:a.domain,state:'EXPIRED',version:a.version,content_version:a.content_version,turns:[],question:null,round:0,attempts:0};
  const p=a.checkpoint_json;
  return {
    activity_id:a.activity_id,
    character_id:a.character_id,
    type:a.type,
    domain:a.domain,
    state:a.state,
    version:a.version,
    content_version:a.content_version,
    round:p.round,
    attempts:p.attempts,
    turns:structuredClone(p.turns),
    question:a.type==='CHOICE'?structuredClone(p.content[p.round]??null):a.type==='CLUES'?{
      clues:p.content[p.round]?.clues??[]
    }:p.content[0],
    matches:a.type==='CHOICE'?p.turns.filter(t=>t.match).length:undefined
  };
}
module.exports={
  createGame,
  applyGameAction,
  publicGame,
  getContent
};
