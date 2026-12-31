'use strict';

const { isPrivateRealEvidence } = require('./episode-memory');
const { blockedMemorySource } = require('./memory-reference-service');
const v41Scope = require('./memory-v41-scope');

// Resolve only explicit references. Never search another character's private data.
function journalSourceResolver(store, { accountId, characterId, roomId, domain = 'PRIVATE_REAL', now = Date.now() }) {
  const expired = value => value && (!Number.isFinite(Date.parse(value)) || Date.parse(value) <= Number(now));
  return (type, id) => {
    const account = store.accounts.get(accountId);
    if(domain==='ROOM_REAL'){
      const room=store.companionRooms.get(roomId),source=store.companionRoomMessages.get(id);
      if(type!=='ROOM_MESSAGE'||!account||!room||room.account_id!==accountId||!source||source.account_id!==accountId||source.room_id!==roomId||source.domain!=='ROOM_REAL'||source.state!=='COMMITTED'||source.deleted_at||source.revoked_at||expired(source.retention_expires_at)||!['USER','CHARACTER'].includes(source.actor)||typeof source.text!=='string'||!source.text.trim())return null;
      if(source.shared_dependencies?.length){
        const {sharedSourcesFor}=require('./companion-share-grants');
        const {sharedDependenciesValid}=require('./room-shared-provenance');
        if(room.state!=='ACTIVE'||!sharedDependenciesValid(source,sharedSourcesFor(store,{accountId,targetRoomId:roomId})))return null;
      }
      const version = Number(source.version ?? 1);
      if (!Number.isSafeInteger(version) || version < 1) return null;
      return {account_id:accountId,character_id:null,room_id:roomId,domain,version,revocation_epoch:Number(account.revocation_epoch??0),actor:source.actor,text:source.text};
    }
    const character = store.characters.get(characterId);
    if (!account || !character || character.account_id !== accountId || character.deleted_at || character.status === 'DELETED') return null;
    let source, text, version;
    if (type === 'MESSAGE' && domain === 'PRIVATE_REAL') {
      source = store.messages.get(id);
      const conversation = source && store.conversations.get(source.conversation_id);
      if (!conversation || conversation.account_id !== accountId || conversation.character_id !== characterId || conversation.deleted_at || conversation.state === 'DELETED' || conversation.status === 'DELETED') return null;
      // Generated replies are not evidence of events in the user's life.
      if (source.actor !== 'USER' || source.ai_generated || (source.domain && source.domain !== domain)) return null;
      if (!require('./memory-v41-controls').mayReuseMessage(store,accountId,source)) return null;
      text = source.text;
      version = Number(source.source_version ?? source.version ?? 1);
    } else if (type === 'RELATIONSHIP_ASSET' && domain === 'PRIVATE_REAL') {
      source = store.assets.get(id);
      if (!source || source.account_id !== accountId || source.character_id !== characterId || source.state !== 'ACTIVE' || expired(source.valid_until)) return null;
      if (!v41Scope.readableAsset(store,source) || source.automatic_policy_version==='v4.1') return null;
      text = source.display_text;
      version = Number(source.version);
    } else if (type === 'LIFE_EVENT' && domain === 'PRIVATE_REAL') {
      source = store.lifeEvents.get(id);
      if (!source || source.account_id !== accountId || source.character_id !== characterId) return null;
      const asset = store.assets.get(source.current_asset_id);
      if (!asset || asset.account_id !== accountId || asset.character_id !== characterId || asset.state !== 'ACTIVE' || asset.deleted_at || expired(asset.valid_until) || Number(asset.version) !== Number(source.asset_version)) return null;
      if (!isPrivateRealEvidence(asset) || blockedMemorySource(store, asset) || !v41Scope.readableAsset(store,asset)) return null;
      text = source.title;
      version = Number(source.version);
    } else if (type === 'ACTIVITY_MESSAGE' && domain === 'FICTION') {
      source = store.companionActivityMessages.get(id);
      const activity = source && store.companionActivities.get(source.activity_id);
      if (!source || source.account_id !== accountId || source.character_id !== characterId || source.domain !== 'FICTION' || !activity || activity.account_id !== accountId || activity.character_id !== characterId || activity.domain !== 'FICTION' || ['INVALIDATED', 'EXPIRED'].includes(activity.state)) return null;
      text = source.text;
      version = Number(source.version ?? 1);
    } else return null;
    if (domain === 'PRIVATE_REAL' && (!isPrivateRealEvidence(source) || blockedMemorySource(store, source))) return null;
    if (source.deleted_at || source.revoked_at || ['DELETED', 'SUPERSEDED', 'REVOKED'].includes(source.state) || expired(source.retention_expires_at) || typeof text !== 'string' || !text.trim() || !Number.isSafeInteger(version) || version < 1) return null;
    return { account_id: accountId, character_id: characterId, domain, version,
      revocation_epoch: Number(account.revocation_epoch ?? 0), text };
  };
}

function resolveJournalSources(store, { accountId, characterId, roomId, domain, sourceIds }) {
  if (!Array.isArray(sourceIds) || !sourceIds.length || sourceIds.length > 10) throw Object.assign(new Error('JOURNAL_SOURCE_REQUIRED'), { status: 400, code: 'JOURNAL_SOURCE_REQUIRED' });
  const resolve = journalSourceResolver(store, { accountId, characterId, roomId, domain });
  const seen = new Set();
  return sourceIds.map(ref => {
    const key = `${ref?.source_type}:${ref?.source_id}`;
    const source = typeof ref?.source_id === 'string' && resolve(ref.source_type, ref.source_id);
    if (!source || seen.has(key)) throw Object.assign(new Error('JOURNAL_SOURCE_INVALID'), { status: 409, code: 'JOURNAL_SOURCE_INVALID' });
    seen.add(key);
    return { source_type: ref.source_type, source_id: ref.source_id, version: source.version, revocation_epoch: source.revocation_epoch };
  });
}

module.exports = { journalSourceResolver, resolveJournalSources };
