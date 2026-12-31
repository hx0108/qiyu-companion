'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DevelopmentStore } = require('../src/domain/store');
const { journalSourceResolver, resolveJournalSources } = require('../src/domain/interaction-journal-sources');
const { createJournal, readJournal, saveJournal } = require('../src/domain/interaction-journal');
function fixture() {
  const store = new DevelopmentStore();
  const accountId = 'acct_dev_alice', characterId = 'c';
  store.characters.set('c', { character_id: 'c', account_id: accountId, status: 'ACTIVE' });
  store.conversations.set('conv', { account_id: accountId, character_id: 'c' });
  store.messages.set('m', { conversation_id: 'conv', actor: 'USER', text: '周六去看展', source_version: '1' });
  const options = { accountId, characterId, domain: 'PRIVATE_REAL' };
  return { store, options, resolve: journalSourceResolver(store, options) };
}
test('only explicit owned user sources provide evidence; generated and foreign messages fail closed', () => {
  const { store, options, resolve } = fixture();
  assert.equal(resolve('MESSAGE', 'm').text, '周六去看展');
  const refs = resolveJournalSources(store, { ...options, sourceIds: [{ source_type: 'MESSAGE', source_id: 'm', version: 99, revocation_epoch: 99 }] });
  assert.equal(refs[0].version, 1);
  for (const patch of [{ actor: 'ASSISTANT' }, { ai_generated: true }, { domain: 'FICTION' }, { deleted_at: 'now' }, { retention_expires_at: '2000-01-01' }]) {
    const before = store.messages.get('m'); store.messages.set('m', { ...before, ...patch });
    assert.equal(resolve('MESSAGE', 'm'), null); store.messages.set('m', before);
  }
  store.conversations.get('conv').character_id = 'other';
  assert.equal(resolve('MESSAGE', 'm'), null);
  store.conversations.get('conv').character_id = 'c'; store.conversations.get('conv').account_id = 'acct_dev_bob';
  assert.equal(resolve('MESSAGE', 'm'), null);
});
test('source revision and account revocation redact existing journal and reject saving without mutation', () => {
  const { store, options, resolve } = fixture();
  const sources = resolveJournalSources(store, { ...options, sourceIds: [{ source_type: 'MESSAGE', source_id: 'm' }] });
  const entry = createJournal(store, { ...options, sources, paragraphs: [{ kind: 'FACT', text: '周六去看展', source_keys: ['MESSAGE:m'] }], sourceResolver: resolve });
  store.messages.get('m').source_version = '2';
  assert.equal(readJournal(store, { ...options, entryId: entry.entry_id, sourceResolver: resolve }).paragraphs[0].text, null);
  store.messages.get('m').source_version = '1'; store.accounts.get(options.accountId).revocation_epoch += 1;
  assert.throws(() => saveJournal(store, { ...options, entryId: entry.entry_id, expectedVersion: 1, sourceResolver: resolve }), /JOURNAL_SOURCE_INVALID/);
  assert.equal(store.companionJournalEntries.get(entry.entry_id).version, 1);
});
test('life events require current active backing asset and do not confuse topic with visibility', () => {
  const { store, options, resolve } = fixture();
  store.assets.set('a', { account_id: options.accountId, character_id: 'c', state: 'ACTIVE', version: 2, display_text: '看展' });
  store.lifeEvents.set('e', { account_id: options.accountId, character_id: 'c', domain: 'LEISURE', current_asset_id: 'a', asset_version: 2, version: 1, title: '看展' });
  assert.equal(resolve('LIFE_EVENT', 'e').domain, 'PRIVATE_REAL');
  store.assets.get('a').state = 'SUPERSEDED';
  assert.equal(resolve('LIFE_EVENT', 'e'), null);
  assert.equal(resolve('RELATIONSHIP_ASSET', 'a'), null);
  assert.equal(resolve('ACTIVITY_MESSAGE', 'm'), null);
});
