'use strict';
const { allocateCharacterSlot } = require('./character-capacity');

function changeCharacterState(store, accountId, characterId, action, expectedVersion, { stopActiveCalls, capacity = 1 } = {}) {
  const character = store.characters.get(characterId);
  const fail = (status, code, message) => { throw Object.assign(new Error(message), { status, code, expose: true }); };
  if (!character || character.account_id !== accountId || character.deleted_at || character.status === 'DELETED') fail(404, 'RESOURCE_NOT_FOUND', '角色不存在');
  if (!Number.isInteger(expectedVersion)) fail(400, 'VALIDATION_ERROR', 'expected_version 必须为整数');
  if (expectedVersion !== character.version) fail(409, 'VERSION_CONFLICT', '角色版本已变化');
  const desired = action === 'archive' ? 'ARCHIVED' : action === 'restore' ? 'ACTIVE' : null;
  if (!desired) fail(400, 'VALIDATION_ERROR', '未知角色操作');
  if (character.status === desired) return character;
  if (!['ACTIVE', 'ARCHIVED'].includes(character.status)) fail(409, 'CHARACTER_NOT_ACTIVE', '角色状态不支持此操作');
  const restoredSlot = action === 'restore' ? allocateCharacterSlot(store, accountId, { capacity, excludeCharacterId: characterId }) : null;
  if (action === 'archive' && !stopActiveCalls && [...(store.callSessions?.values() || [])].some(call => call.account_id === accountId && call.character_id === characterId && call.state === 'ACTIVE')) fail(409, 'CHARACTER_BUSY', '请先结束通话');
  if (action === 'archive') {
    stopActiveCalls?.();
    require('./room-call').revokeCharacterRoomCalls(store, accountId, characterId);
    for (const room of store.companionRooms?.values() || []) {
      if (room.account_id === accountId && room.state === 'ACTIVE' && room.participant_ids.includes(characterId)) {
        require('./room-service').stopRoom(store, { accountId, roomId: room.room_id });
        room.state = 'CANCELLED';
      }
    }
    for (const [id, activity] of store.companionActivities || []) {
      if (activity.account_id === accountId && activity.character_id === characterId && ['READY', 'ACTIVE', 'PAUSED'].includes(activity.state)) {
        store.companionActivities.set(id, { ...activity, state: 'CANCELLED', version: activity.version + 1,
          epoch: (activity.epoch || 0) + 1, updated_at: new Date().toISOString(), cancellation_reason: 'CHARACTER_ARCHIVED' });
      }
    }
    for (const job of store.companionJobs?.values() || []) {
      if (job.account_id === accountId && job.character_id === characterId && ['PENDING', 'RUNNING', 'FAILED'].includes(job.state)) {
        job.state = 'CANCELLED'; job.version++; job.epoch++;
        job.lease_owner = null; job.lease_token = null; job.lease_until = null;
        job.error_code = 'CHARACTER_ARCHIVED'; job.updated_at = new Date().toISOString();
      }
    }
    const conversations = new Set([...(store.conversations?.values() || [])].filter(c => c.account_id === accountId && c.character_id === characterId).map(c => c.conversation_id));
    for (const [id, job] of store.conversationSummaryJobs || []) {
      if (job.account_id === accountId && conversations.has(job.conversation_id) && ['PENDING', 'PROCESSING'].includes(job.state)) store.conversationSummaryJobs.set(id, { ...job, state: 'CANCELLED', completed_at: new Date().toISOString(), last_error: 'CHARACTER_ARCHIVED' });
    }
    for (const [id, job] of store.followupJobs || []) {
      if (job.account_id === accountId && job.character_id === characterId && ['PENDING', 'LEASED', 'READY'].includes(job.state)) store.followupJobs.set(id, { ...job, state: 'CANCELLED', lease_owner: null, lease_expires_at: null });
    }
    if (Array.isArray(store.automaticMemoryJobs)) store.automaticMemoryJobs = store.automaticMemoryJobs.filter(job => !conversations.has(store.messages?.get(job.messageId)?.conversation_id));
    // Close only pending prompts for this role. The task, any prior presentation
    // evidence and other roles' control versions must survive an archive.
    for (const task of store.memoryV41State?.get(accountId)?.continuations?.values() || []) {
      if (task.character_id === characterId && ['WAITING','RESERVED','IN_FLIGHT'].includes(task.opportunity)) {
        require('./memory-v41-scope').closeOpportunity(task);
      }
    }
  }
  character.status = desired;
  character.active_slot = restoredSlot;
  character.version += 1;
  character.updated_at = new Date().toISOString();
  return character;
}
module.exports = { changeCharacterState };
