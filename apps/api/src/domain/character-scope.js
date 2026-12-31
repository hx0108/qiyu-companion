'use strict';

// Resolve only from the authenticated account's loaded store. Callers must load
// the complete account character set before using legacy default resolution.
function resolveCharacterScope(store, accountId, { characterId, conversationId } = {}) {
  let conversation;
  if (conversationId !== undefined) {
    conversation = store.conversations.get(conversationId);
    if (!conversation || conversation.account_id !== accountId || conversation.status === 'DELETED' || conversation.deleted_at) {
      throw scopeError(404, 'RESOURCE_NOT_FOUND', '会话不存在');
    }
  }
  const selectedId = characterId === undefined ? conversation?.character_id : characterId;
  let character;
  if (selectedId !== undefined) {
    character = store.characters.get(selectedId);
    if (!character || character.account_id !== accountId || character.deleted_at || character.status === 'DELETED') {
      throw scopeError(404, 'RESOURCE_NOT_FOUND', '角色不存在');
    }
  } else {
    const active = [...store.characters.values()].filter((item) => item.account_id === accountId && item.status === 'ACTIVE' && !item.deleted_at);
    if (active.length > 1) throw scopeError(409, 'CHARACTER_SCOPE_REQUIRED', '请选择角色');
    character = active[0];
    if (!character) throw scopeError(404, 'RESOURCE_NOT_FOUND', '角色不存在');
  }
  if (conversation && conversation.character_id !== character.character_id) {
    throw scopeError(409, 'CHARACTER_SCOPE_MISMATCH', '会话与角色不一致');
  }
  if (character.status !== 'ACTIVE') throw scopeError(409, 'CHARACTER_NOT_ACTIVE', '角色当前不可交互');
  return { character, conversation };
}

function scopeError(status, code, message) {
  return Object.assign(new Error(message), { status, code, expose: true });
}

module.exports = { resolveCharacterScope };
