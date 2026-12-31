'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveCharacterScope } = require('../src/domain/character-scope');

function fixture() {
  return { characters: new Map([['a', { character_id: 'a', account_id: 'owner', status: 'ACTIVE' }], ['foreign', { character_id: 'foreign', account_id: 'other', status: 'ACTIVE' }]]), conversations: new Map([['chat', { conversation_id: 'chat', account_id: 'owner', character_id: 'a', status: 'ACTIVE' }]]) };
}
test('legacy default resolves only the sole owned active character', () => {
  assert.equal(resolveCharacterScope(fixture(), 'owner').character.character_id, 'a');
});
test('multiple characters require scope, while a conversation resolves its own character', () => {
  const store = fixture();
  store.characters.set('b', { character_id: 'b', account_id: 'owner', status: 'ACTIVE' });
  assert.throws(() => resolveCharacterScope(store, 'owner'), { code: 'CHARACTER_SCOPE_REQUIRED' });
  assert.equal(resolveCharacterScope(store, 'owner', { conversationId: 'chat' }).character.character_id, 'a');
  assert.throws(() => resolveCharacterScope(store, 'owner', { conversationId: 'chat', characterId: 'b' }), { code: 'CHARACTER_SCOPE_MISMATCH' });
});
test('foreign and absent objects have indistinguishable errors', () => {
  for (const characterId of ['foreign', 'missing', null, '']) {
    assert.throws(() => resolveCharacterScope(fixture(), 'owner', { characterId }), { status: 404, code: 'RESOURCE_NOT_FOUND' });
  }
  assert.throws(() => resolveCharacterScope(fixture(), 'other', { conversationId: 'chat' }), { status: 404, code: 'RESOURCE_NOT_FOUND' });
});
test('archived characters cannot interact and deleted conversations cannot resolve', () => {
  const store = fixture();
  store.characters.get('a').status = 'ARCHIVED';
  assert.throws(() => resolveCharacterScope(store, 'owner', { conversationId: 'chat' }), { code: 'CHARACTER_NOT_ACTIVE' });
  store.conversations.get('chat').deleted_at = new Date().toISOString();
  assert.throws(() => resolveCharacterScope(store, 'owner', { conversationId: 'chat' }), { code: 'RESOURCE_NOT_FOUND' });
});
