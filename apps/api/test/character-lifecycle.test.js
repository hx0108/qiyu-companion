'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { changeCharacterState } = require('../src/domain/character-lifecycle');
function fixture() { return { characters: new Map([['a', { character_id: 'a', account_id: 'owner', status: 'ACTIVE', version: 1, active_slot: 1 }]]), callSessions: new Map() }; }
test('archive releases the slot and restore reclaims it without losing identity', () => {
 const store = fixture();
 const original = store.characters.get('a');
 assert.equal(changeCharacterState(store, 'owner', 'a', 'archive', 1), original);
 assert.equal(original.active_slot, null);
 assert.equal(original.status, 'ARCHIVED');
 assert.equal(changeCharacterState(store, 'owner', 'a', 'restore', 2).active_slot, 1);
 assert.equal(original.version, 3);
});
test('foreign, stale, invalid and busy requests cannot mutate character state', () => {
 const store = fixture();
 assert.throws(() => changeCharacterState(store, 'other', 'a', 'archive', 1), {code:'RESOURCE_NOT_FOUND'});
 assert.throws(() => changeCharacterState(store, 'owner', 'a', 'archive', null), {code:'VALIDATION_ERROR'});
 assert.throws(() => changeCharacterState(store, 'owner', 'a', 'archive', 2), {code:'VERSION_CONFLICT'});
 store.callSessions.set('call', {account_id:'owner',character_id:'a',state:'ACTIVE'});
 assert.throws(() => changeCharacterState(store, 'owner', 'a', 'archive', 1), {code:'CHARACTER_BUSY'});
 assert.equal(store.characters.get('a').status, 'ACTIVE');
});
test('restore enforces compatibility capacity and duplicate desired state is unchanged', () => {
 const store = fixture();
 changeCharacterState(store, 'owner', 'a', 'archive', 1);
 assert.equal(changeCharacterState(store, 'owner', 'a', 'archive', 2).version, 2);
 store.characters.set('b', {character_id:'b',account_id:'owner',status:'ACTIVE'});
 assert.throws(() => changeCharacterState(store, 'owner', 'a', 'restore', 2), {code:'CHARACTER_CAPACITY_REACHED'});
 assert.equal(store.characters.get('a').active_slot, null);
});

test('archive cancels scoped queued work and restore does not revive it', () => {
 const store = fixture();
 store.conversations = new Map([['c',{account_id:'owner',character_id:'a',conversation_id:'c'}]]);
 store.messages = new Map([['m',{conversation_id:'c'}]]);
 store.automaticMemoryJobs = [{messageId:'m'},{messageId:'other'}];
 store.conversationSummaryJobs = new Map([['s',{account_id:'owner',conversation_id:'c',state:'PROCESSING'}]]);
 store.followupJobs = new Map([['f',{account_id:'owner',character_id:'a',state:'LEASED'}],['other',{account_id:'owner',character_id:'b',state:'PENDING'}]]);
 changeCharacterState(store,'owner','a','archive',1);
 changeCharacterState(store,'owner','a','restore',2);
 assert.equal(store.conversationSummaryJobs.get('s').state,'CANCELLED');
 assert.equal(store.followupJobs.get('f').state,'CANCELLED');
 assert.equal(store.followupJobs.get('other').state,'PENDING');
 assert.deepEqual(store.automaticMemoryJobs,[{messageId:'other'}]);
});
