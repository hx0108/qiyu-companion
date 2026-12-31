'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const {allocateCharacterSlot} = require('../src/domain/character-capacity');
const row=(id,slot,status='ACTIVE',account='a')=>({character_id:id,account_id:account,active_slot:slot,status});
test('three active slots fill deterministically; fourth is rejected; archive frees its slot',()=>{
 const store={characters:new Map()};
 for(let i=1;i<=3;i++){const slot=allocateCharacterSlot(store,'a');assert.equal(slot,i);store.characters.set(String(i),row(String(i),slot));}
 assert.throws(()=>allocateCharacterSlot(store,'a'),{code:'CHARACTER_CAPACITY_REACHED'});
 store.characters.get('2').status='ARCHIVED';store.characters.get('2').active_slot=null;
 assert.equal(allocateCharacterSlot(store,'a'),2);
 assert.equal(allocateCharacterSlot(store,'b'),1);
});
test('slot allocation rejects corrupt or ambiguous slots and preserves legacy single capacity',()=>{
 const store={characters:new Map([['1',row('1',1)],['2',row('2',1)]])};
 assert.throws(()=>allocateCharacterSlot(store,'a'),{code:'CHARACTER_SLOT_CONFLICT'});
 store.characters.delete('2');delete store.characters.get('1').active_slot;
 assert.equal(allocateCharacterSlot(store,'a'),2);
 assert.throws(()=>allocateCharacterSlot(store,'a',{capacity:1}),{code:'CHARACTER_CAPACITY_REACHED'});
});

test('email rollout grants three slots only to authenticated email users with the master switch on', t => {
  const { characterCapacityForAccount } = require('../src/domain/character-capacity');
  const names = ['QIYU_THREE_CHARACTERS', 'QIYU_THREE_CHARACTER_ACCOUNTS', 'QIYU_THREE_CHARACTER_EMAIL_ROLLOUT'];
  const prior = names.map(name => process.env[name]);
  t.after(() => names.forEach((name, i) => {
    if (prior[i] === undefined) delete process.env[name];
    else process.env[name] = prior[i];
  }));
  process.env.QIYU_THREE_CHARACTERS = 'enabled';
  process.env.QIYU_THREE_CHARACTER_ACCOUNTS = 'pilot';
  delete process.env.QIYU_THREE_CHARACTER_EMAIL_ROLLOUT;
  const email = { emailAuthenticated: true };
  assert.equal(characterCapacityForAccount('ordinary', email), 1);
  assert.equal(characterCapacityForAccount('pilot'), 3);
  process.env.QIYU_THREE_CHARACTER_EMAIL_ROLLOUT = 'enabled';
  assert.equal(characterCapacityForAccount('ordinary', email), 3);
  assert.equal(characterCapacityForAccount('ordinary'), 1);
  delete process.env.QIYU_THREE_CHARACTERS;
  assert.equal(characterCapacityForAccount('ordinary', email), 1);
});
