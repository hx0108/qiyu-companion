'use strict';
const { randomInt } = require('node:crypto');
const { createGame, applyGameAction, publicGame } = require('./interaction-games');
const { getContent } = require('./interaction-game-content');
const { startStory, actStory, SCENARIOS } = require('./interaction-stories');
const {publicStoryNode,storyRegistryCatalog}=require('./interaction-story-graph');
const { resolveCharacterScope } = require('./character-scope');
const { applyChainUserLineAndEnqueue, enqueueChainJob, invalidateChainJobs } = require('./interaction-chain-jobs');
function error(code,status=409){return Object.assign(new Error(code),{code,status});}
function ownActivity(store,accountId,id){
  const activity=store.companionActivities.get(id);
  if(!activity||activity.account_id!==accountId)throw error('RESOURCE_NOT_FOUND',404);
  return activity;
}
function publicActivity(activity){
  if(activity.story_protocol==='STORY_GRAPH_V2')return {activity_id:activity.activity_id,character_id:activity.character_id,type:'STORY',domain:'FICTION',version:activity.version,state:activity.state,story_protocol:activity.story_protocol,checkpoint:{},node:null,result:null};
  if(activity.retention_redacted_at||require('./interaction-retention').expired(activity))return {activity_id:activity.activity_id,character_id:activity.character_id,type:activity.type,domain:activity.domain,state:'EXPIRED',version:activity.version,checkpoint:{},node:null,result:null};
  if(activity.type!=='STORY')return publicGame(activity);
  const {activity_id,character_id,type,domain,state,version,content_version,persona_version,checkpoint_json,result}=activity;
  return {activity_id,character_id,type,domain,state,version,content_version,persona_version,
    checkpoint:structuredClone(checkpoint_json),node:publicStoryNode(activity),result:structuredClone(result),...(activity.memento?{memento:structuredClone(activity.memento)}:{})};
}
function createActivity(store,accountId,body,{storyRegistry,releaseContent}={}){
  const character=resolveCharacterScope(store,accountId,{characterId:body?.character_id}).character;
  if(typeof body?.content_id!=='string')throw error('VALIDATION_ERROR',400);
  if(body.type==='STORY'){
    return publicActivity(startStory(store,{accountId,characterId:character.character_id,scenarioId:body.content_id,personaVersion:character.active_persona_version,storyRegistry}));
  }
  const pack=releaseContent ? releaseContent.getGame(body.content_id) : getContent(body.content_id);
  if(body.type!==pack.type)throw error('CONTENT_TYPE_MISMATCH',400);
  return createGame(store,{accountId,characterId:character.character_id,type:pack.type,content:pack.content,contentVersion:pack.version,
    lockedAnswers:pack.type==='CHOICE'?Array.from({length:5},()=>randomInt(2)):[]});
}
function actActivity(store,accountId,id,body){
  const activity=ownActivity(store,accountId,id);
  if(activity.story_protocol==='STORY_GRAPH_V2')throw error('STORY_V2_REQUIRED');
  if(!Number.isInteger(body?.expected_version)||typeof body.client_action_id!=='string'||!body.client_action_id||body.client_action_id.length>128)throw error('VALIDATION_ERROR',400);
  if(body.action==='CHARACTER_LINE')throw error('INVALID_ACTION',400);
  if(activity.type==='STORY')return { activity: publicActivity(actStory(store,{accountId,activityId:id,expectedVersion:body.expected_version,actionId:body.client_action_id,action:body.action,choiceId:body.payload?.choice_id})) };
  const command={accountId,activityId:id,expectedVersion:body.expected_version,idempotencyKey:body.client_action_id,action:body.action,payload:body.payload||{}};
  if(activity.type==='CHAIN'&&body.action==='USER_LINE')return applyChainUserLineAndEnqueue(store,command);
  const result=applyGameAction(store,command);
  if(activity.type==='CHAIN'&&body.action==='CANCEL')invalidateChainJobs(store,{accountId,activityId:id});
  if(activity.type==='CHAIN'&&body.action==='RESUME'&&activity.checkpoint_json.turns.length%2===1)return {activity:result,job:enqueueChainJob(store,{accountId,activityId:id})};
  return {activity:result};
}
function activityCatalog({ chainEnabled = false, storyRegistry, releaseContent } = {}) {
  if (releaseContent) return [...releaseContent.games.filter(game=>game.type!=='CHAIN'||chainEnabled),
    ...storyRegistryCatalog(releaseContent.storyRegistry).map(({id,title})=>({content_id:id,type:'STORY',title}))];
  return [
    { content_id: 'choice-dev-v1', type: 'CHOICE', title: '默契二选一' },
    { content_id: 'clues-dev-v1', type: 'CLUES', title: '三条线索' },
    ...(chainEnabled ? [{ content_id: 'chain-dev-v1', type: 'CHAIN', title: '接龙故事' }] : []),
    ...(storyRegistry?storyRegistryCatalog(storyRegistry):Object.values(SCENARIOS)).map(item => ({ content_id: item.id, type: 'STORY', title: item.title })),
  ];
}
module.exports={createActivity,actActivity,ownActivity,publicActivity,activityCatalog};
