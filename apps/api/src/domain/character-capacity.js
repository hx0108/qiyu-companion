'use strict';

// Caller must hold the account transaction lock and load all account characters.
function allocateCharacterSlot(store, accountId, { capacity = 3, excludeCharacterId } = {}) {
  if (![1, 3].includes(capacity)) throw new TypeError('Unsupported character capacity');
  const active = [...store.characters.values()].filter(c => c.account_id === accountId && c.character_id !== excludeCharacterId && c.status === 'ACTIVE' && !c.deleted_at);
  const occupied = new Set();
  for (const character of active) {
    const slot = character.active_slot ?? (active.length === 1 ? 1 : null);
    if (!Number.isInteger(slot) || slot < 1 || slot > 3 || occupied.has(slot)) {
      throw Object.assign(new Error('角色槽位数据不一致'), { status: 409, code: 'CHARACTER_SLOT_CONFLICT' });
    }
    occupied.add(slot);
  }
  if (active.length < capacity) {
    for (let slot = 1; slot <= capacity; slot++) if (!occupied.has(slot)) return slot;
  }
  throw Object.assign(new Error('活跃角色名额已满'), { status: 409, code: 'CHARACTER_CAPACITY_REACHED' });
}
function characterCapacityForAccount(accountId, { emailAuthenticated = false, membership } = {}) {
  if (membership?.tier==='FREE') return 1;
  if (process.env.QIYU_THREE_CHARACTERS !== 'enabled') return 1;
  if (emailAuthenticated && process.env.QIYU_THREE_CHARACTER_EMAIL_ROLLOUT === 'enabled') return 3;
  const accounts = (process.env.QIYU_THREE_CHARACTER_ACCOUNTS || '').split(',').map(value => value.trim()).filter(Boolean);
  return accounts.includes(accountId) ? 3 : 1;
}
module.exports = { allocateCharacterSlot, characterCapacityForAccount };
