'use strict';
const { randomUUID } = require('node:crypto');
const {journalScope,sameJournalSource}=require('./interaction-journal-scope');
const SOURCE_TYPES = new Set(['MESSAGE', 'RELATIONSHIP_ASSET', 'LIFE_EVENT', 'ACTIVITY_MESSAGE','ROOM_MESSAGE']);
function fail(code, status = 409) { throw Object.assign(new Error(code), { code, status }); }
function own(store, accountId, id) {
  const entry = store.companionJournalEntries.get(id);
  if (!entry || entry.account_id !== accountId || entry.state === 'DELETED') fail('RESOURCE_NOT_FOUND', 404);
  return entry;
}
function sourceKey(source) { return `${source.source_type}:${source.source_id}`; }
function normalizeSources(sources) {
  if (!Array.isArray(sources) || !sources.length || sources.length > 10) fail('JOURNAL_SOURCE_REQUIRED', 400);
  for (const source of sources) {
    if (!source || !SOURCE_TYPES.has(source.source_type) || typeof source.source_id !== 'string' || !source.source_id ||
        !Number.isInteger(source.version) || source.version < 1 || !Number.isInteger(source.revocation_epoch ?? 0) || (source.revocation_epoch ?? 0) < 0) fail('JOURNAL_SOURCE_INVALID', 400);
  }
  if (new Set(sources.map(sourceKey)).size !== sources.length) fail('JOURNAL_SOURCE_INVALID', 400);
  return sources.map(source => ({ source_type: source.source_type, source_id: source.source_id, version: source.version, revocation_epoch: source.revocation_epoch ?? 0 }));
}
function normalizeParagraphs(content, sources, previous = []) {
  if (!Array.isArray(content) || !content.length || content.some(p => !p || typeof p !== 'object') || content.reduce((n, p) => n + String(p.text ?? '').length, 0) > 600) fail('JOURNAL_CONTENT_INVALID', 400);
  const ids = new Set();
  return content.map(p => {
    if (!['FACT', 'REFLECTION', 'USER_AUTHORED'].includes(p.kind) || typeof p.text !== 'string' || !p.text.trim() ||
        !Array.isArray(p.source_keys) || !p.source_keys.length || p.source_keys.some(key => !sources.some(source => sourceKey(source) === key))) fail('JOURNAL_SOURCE_REQUIRED', 400);
    if (p.paragraph_id && !previous.some(old => old.paragraph_id === p.paragraph_id)) fail('PARAGRAPH_NOT_FOUND', 400);
    const id = p.paragraph_id || randomUUID();
    if (ids.has(id)) fail('JOURNAL_CONTENT_INVALID', 400);
    ids.add(id);
    return { paragraph_id: id, kind: p.kind, text: p.text, source_keys: [...new Set(p.source_keys)], invalidated: false };
  });
}
function invalidKeys(entry, resolve) {
  return new Set(entry.sources.filter(ref => {
    const source = resolve(ref.source_type, ref.source_id);
    return !source || source.deleted_at || source.state === 'DELETED' || source.account_id !== entry.account_id ||
      !sameJournalSource(source,entry) || source.version !== ref.version ||
      (source.revocation_epoch ?? 0) !== ref.revocation_epoch;
  }).map(sourceKey));
}
function put(store, entry) {
  store.companionJournalEntries.set(entry.entry_id, entry);
  for (const [key, ref] of store.companionJournalSources) if (ref.entry_id === entry.entry_id) store.companionJournalSources.delete(key);
  for (const paragraph of entry.paragraphs) for (const key of paragraph.source_keys) {
    const source = entry.sources.find(ref => sourceKey(ref) === key);
    if (!source) fail('JOURNAL_SOURCE_INVALID', 400);
    const id = `${entry.entry_id}:${paragraph.paragraph_id}:${key}`;
    store.companionJournalSources.set(id, { journal_source_id: id, entry_id: entry.entry_id, paragraph_id: paragraph.paragraph_id, account_id: entry.account_id, character_id: entry.character_id, ...(entry.room_id?{room_id:entry.room_id}:{}), ...source });
  }
}
function validateRoomFacts(entry, resolve) {
  if (entry.domain !== 'ROOM_REAL') return;
  for (const paragraph of entry.paragraphs) {
    if (paragraph.kind !== 'FACT') continue;
    for (const key of paragraph.source_keys) {
      const ref = entry.sources.find(source => sourceKey(source) === key);
      if (resolve(ref.source_type, ref.source_id)?.actor !== 'USER') fail('JOURNAL_ROOM_FACT_UNSUPPORTED');
    }
  }
}
function createJournal(store, { accountId, characterId, roomId, domain = 'PRIVATE_REAL', paragraphs, sources, sourceResolver }) {
  const scope=journalScope(store,{accountId,characterId,roomId,domain});
  const refs = normalizeSources(sources);
  const entry = { entry_id: randomUUID(), account_id: accountId, ...scope, domain, state: 'DRAFT', version: 1,
    sources: refs, paragraphs: normalizeParagraphs(paragraphs, refs), created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
  if (invalidKeys(entry, sourceResolver).size) fail('JOURNAL_SOURCE_INVALID');
  validateRoomFacts(entry, sourceResolver);
  put(store, entry);
  return structuredClone(entry);
}
function editJournal(store, { accountId, entryId, expectedVersion, paragraphs, sourceResolver }) {
  const entry = own(store, accountId, entryId);
  if (entry.version !== expectedVersion) fail('VERSION_CONFLICT');
  const next = { ...entry, paragraphs: normalizeParagraphs(paragraphs, entry.sources, entry.paragraphs), state: 'DRAFT', version: entry.version + 1, updated_at: new Date().toISOString() };
  if (invalidKeys(next, sourceResolver).size) fail('JOURNAL_SOURCE_INVALID');
  validateRoomFacts(next, sourceResolver);
  put(store, next);
  return structuredClone(next);
}
function saveJournal(store, { accountId, entryId, expectedVersion, sourceResolver }) {
  const entry = own(store, accountId, entryId);
  if (entry.version !== expectedVersion) fail('VERSION_CONFLICT');
  // Failed save leaves the draft/version untouched; read-time projection redacts invalid sources.
  if (invalidKeys(entry, sourceResolver).size) fail('JOURNAL_SOURCE_INVALID');
  validateRoomFacts(entry, sourceResolver);
  const next = { ...entry, state: 'SAVED', version: entry.version + 1, updated_at: new Date().toISOString() };
  put(store, next);
  return structuredClone(next);
}
function readJournal(store, { accountId, entryId, sourceResolver }) {
  const entry = own(store, accountId, entryId), invalid = invalidKeys(entry, sourceResolver);
  const view = structuredClone(entry);
  if (invalid.size) view.state = 'NEEDS_REVIEW';
  for (const paragraph of view.paragraphs) if (paragraph.source_keys.some(key => invalid.has(key))) { paragraph.invalidated = true; paragraph.text = null; }
  return view;
}
module.exports = { createJournal, editJournal, saveJournal, readJournal };
