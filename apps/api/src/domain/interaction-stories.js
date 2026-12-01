'use strict';
const {retentionFields,expired}=require('./interaction-retention');
const {recordActivityMessages}=require('./interaction-activity-messages');
const graph = require('./interaction-story-graph');
const {snapshotRoomSpeaker,assertRoomSpeakerSnapshot}=require('./room-speaker-profile');

const { randomUUID, createHash } = require('node:crypto');
const OPEN_STATES = new Set(['READY', 'ACTIVE', 'PAUSED']);
const SCENARIOS = Object.freeze(Object.fromEntries([
  ['rain-bookstore', '雨夜书店', ['躲雨走进书店', '选一本书', '交换书中一句话', '雨停后的决定']],
  ['night-store', '深夜便利店', ['走进便利店', '挑选热饮', '窗边闲聊', '告别前的选择']],
  ['weekend-walk', '周末散步', ['在公园门口碰面', '选择步道', '长椅小憩', '回程的决定']],
].map(([id, title, nodes]) => [id, {
  id, title, version: 1,
  nodes: nodes.map((text, i) => ({ id: String(i), text, choices: i === 1 ? ['quiet', 'talk'] : i === 3 ? ['farewell', 'continue'] : ['next'] })),
  endings: { farewell: '道别，把今天的故事停在这里。', continue: '再走一小段，故事在平静中收尾。' },
  review_status: 'DRAFT_REQUIRES_CONTENT_REVIEW',
}])));

function fail(code, status = 409) { throw Object.assign(new Error(code), { code, status }); }
function validPersona(character, version) {
  return Number.isInteger(version) && version > 0 && (character.persona_history || []).some(persona =>
    persona.version === version && !persona.deleted_at && !['DELETED', 'INVALIDATED', 'UNAVAILABLE'].includes(persona.state));
}

function startStory(store, { accountId, characterId, scenarioId, personaVersion, storyRegistry, developmentPack, allowUnreviewedDevelopment=false }) {
  const character = store.characters.get(characterId);
  if (!character || character.account_id !== accountId) fail('RESOURCE_NOT_FOUND', 404);
  if (character.status !== 'ACTIVE' || character.deleted_at) fail('CHARACTER_NOT_ACTIVE');
  const compiled = storyRegistry ? graph.registryStory(storyRegistry,scenarioId)
    : developmentPack && allowUnreviewedDevelopment ? graph.compileStoryGraph(developmentPack,{allowUnreviewedDevelopment:true}) : null;
  const pack = compiled?.content || (!storyRegistry&&!developmentPack?SCENARIOS[scenarioId]:null);
  if (!pack) fail('SCENARIO_NOT_FOUND', 404);
  if(pack.id!==scenarioId)fail('SCENARIO_NOT_FOUND',404);
  if (!validPersona(character, personaVersion)) fail('PERSONA_VERSION_UNAVAILABLE');
  if (!Number.isInteger(character.version) || character.version < 1) fail('CHARACTER_VERSION_INVALID');
  if ([...store.companionActivities.values()].some(activity => activity.account_id === accountId &&
      activity.character_id === characterId && OPEN_STATES.has(activity.state))) fail('ACTIVITY_ALREADY_ACTIVE');
  const content = structuredClone(pack), now = new Date().toISOString();
  let personaSnapshot=null;
  if(compiled){try{personaSnapshot=snapshotRoomSpeaker(store,{accountId,characterId});}catch{fail('PERSONA_VERSION_UNAVAILABLE');}}
  if(personaSnapshot&&personaSnapshot.persona_version!==personaVersion)fail('PERSONA_VERSION_UNAVAILABLE');
  const activity = {
    activity_id: randomUUID(), account_id: accountId, character_id: characterId, type: 'STORY', domain: 'FICTION',
    state: 'ACTIVE', version: 1, epoch: 1, content_version: pack.version, persona_version: personaVersion,
    character_version: character.version, ...retentionFields(store,accountId,new Date(now)), updated_at: now,
    content_hash: compiled?.content_hash||createHash('sha256').update(JSON.stringify(content)).digest('hex'), content,
    ...(compiled?{story_graph:true,development_only:compiled.development_only,review_receipt:compiled.review_receipt,persona_snapshot:personaSnapshot}:{}),
    checkpoint_json: compiled?{node_id:pack.start,choices:[]}:{ node: 0, choices: [] }, result: null,
  };
  recordActivityMessages(store,{after:activity,action:'START'});
  store.companionActivities.set(activity.activity_id, activity);
  return structuredClone(activity);
}

function actStory(store, { accountId, activityId, expectedVersion, actionId, action, choiceId }) {
  const activity = store.companionActivities.get(activityId);
  if (!activity || activity.account_id !== accountId || activity.type !== 'STORY') fail('RESOURCE_NOT_FOUND', 404);
  if(activity.retention_redacted_at||expired(activity,store.accounts?.get(accountId)))fail('ACTIVITY_EXPIRED');
  const character = store.characters.get(activity.character_id);
  if (!character || character.account_id !== accountId) fail('RESOURCE_NOT_FOUND', 404);
  if (character.status !== 'ACTIVE' || character.deleted_at) fail('CHARACTER_NOT_ACTIVE');
  if (!validPersona(character, activity.persona_version)) fail('PERSONA_VERSION_UNAVAILABLE');
  if(activity.story_graph){
    if(graph.storyContentHash(activity.content)!==activity.content_hash)fail('STORY_CONTENT_CHANGED');
    try{assertRoomSpeakerSnapshot(store,{accountId,snapshot:activity.persona_snapshot});}catch{fail('PERSONA_VERSION_UNAVAILABLE');}
  }
  if (typeof actionId !== 'string' || !actionId) fail('ACTION_ID_REQUIRED', 400);
  const key = `${activityId}:${actionId}`, fingerprint = JSON.stringify({ action, choiceId, expectedVersion });
  const old = store.companionActivityActions.get(key);
  if (old) {
    if(old.retention_redacted_at)fail('ACTIVITY_EXPIRED');
    if (old.fingerprint !== fingerprint) fail('IDEMPOTENCY_CONFLICT');
    return structuredClone(old.result);
  }
  if (activity.version !== expectedVersion) fail('VERSION_CONFLICT');
  const saveMemento=action==='SAVE_MEMENTO'&&activity.state==='COMPLETED'&&activity.story_graph;
  if (['CANCELLED', 'COMPLETED', 'INVALIDATED', 'EXPIRED'].includes(activity.state)&&!saveMemento) fail('ACTIVITY_TERMINAL');
  const before=structuredClone(activity);
  if(saveMemento){
    if(activity.result?.memento?.save!=='OPT_IN'||activity.memento)fail('MEMENTO_UNAVAILABLE');
    activity.memento={domain:'FICTION',kind:'TEXT_CARD',text:activity.result.memento.text,saved_at:new Date().toISOString(),source_ending_id:activity.result.ending};
  }
  else if (action === 'PAUSE' && activity.state === 'ACTIVE') activity.state = 'PAUSED';
  else if (action === 'RESUME' && activity.state === 'PAUSED') activity.state = 'ACTIVE';
  else if (action === 'CANCEL') { activity.state = 'CANCELLED'; activity.epoch++; }
  else if (action === 'CHOOSE' && activity.state === 'ACTIVE') {
    const node = graph.storyNode(activity);
    if(activity.story_graph){
      const choice=node?.choices.find(item=>item.id===choiceId);
      if(!choice)fail('CHOICE_INVALID',400);
      activity.checkpoint_json.choices.push({node:node.id,choice_id:choice.id});
      const ending=activity.content.endings.find(item=>item.id===choice.next);
      if(ending){activity.state='COMPLETED';activity.result={ending:ending.id,text:ending.text,domain:'FICTION',...(ending.memento?{memento:structuredClone(ending.memento)}:{})};}
      else activity.checkpoint_json.node_id=choice.next;
    }else{
    if (!node.choices.includes(choiceId)) fail('CHOICE_INVALID', 400);
    activity.checkpoint_json.choices.push({ node: node.id, choice_id: choiceId });
    if (activity.checkpoint_json.node === activity.content.nodes.length - 1) {
      activity.state = 'COMPLETED';
      activity.result = { ending: choiceId, text: activity.content.endings[choiceId], domain: 'FICTION' };
    } else activity.checkpoint_json.node++;
    }
  } else fail('ACTION_INVALID', 400);
  activity.version++;
  activity.updated_at = new Date().toISOString();
  recordActivityMessages(store,{before,after:activity,action,payload:{choice_id:choiceId}});
  const response = structuredClone(activity);
  store.companionActivityActions.set(key, {
    action_id: randomUUID(), client_action_id: actionId, activity_id: activityId, account_id: accountId,
    fingerprint, result: response, created_at: new Date().toISOString(),
  });
  return response;
}

module.exports = { SCENARIOS, startStory, actStory };
