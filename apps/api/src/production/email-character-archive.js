'use strict';

const { switches } = require('../role-creation/core');
const { changeCharacterState } = require('../domain/character-lifecycle');

// The companion's archive flag never exposes character deletion or the generic lifecycle API.
function archiveRoute(method, pathname) {
  return process.env.QIYU_EMAIL_CHARACTER_ARCHIVE === 'enabled' && method === 'POST' &&
    /^\/api\/v1\/characters\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/(archive|restore)$/.test(pathname);
}
function enabled(context, accountId, capacity) {
  return process.env.QIYU_EMAIL_CHARACTER_ARCHIVE === 'enabled' && context.emailAuthenticated === true &&
    context.publicProfile === 'email-companion' && (capacity === 3 || context.store.cnMembership?.tier==='FREE') &&
    switches(context.roleCreation, accountId).enabled === true;
}
function summary({character_id,name,status,version}) {
  return {character_id,name,status,version};
}
function management(context, accountId, capacity, characters) {
  return enabled(context,accountId,capacity) ? {
    archive_enabled:true,
    archived_characters:characters.filter(c=>c.status==='ARCHIVED').map(summary)
  } : {};
}
function confirm(body, apiError) {
  if (!body || body.confirm !== true || !Number.isSafeInteger(body.expected_version) || body.expected_version < 1 ||
      Object.keys(body).some(k=>k!=='confirm' && k!=='expected_version')) {
    throw apiError(400,'VALIDATION_ERROR','请确认操作并提供角色版本');
  }
}

// The account lock serializes conflicting archive, restore and create requests.
// An in-flight text provider releases that lock and keeps only its dispatch marker.
async function transition(context, accountId, capacity, streamTokens, apiError) {
  const { store, body, realtimeRegistry, url } = context;
  const [id,action] = url.pathname.split('/').slice(-2);
  const character = store.characters.get(id);
  if (!character || character.account_id!==accountId || character.deleted_at || character.status==='DELETED') {
    throw apiError(404,'RESOURCE_NOT_FOUND','角色不存在');
  }
  if (body.expected_version!==character.version) throw apiError(409,'VERSION_CONFLICT','角色版本已变化，请刷新');
  if (action==='archive' && character.status==='ACTIVE') {
    const active=[...store.characters.values()].filter(c=>c.account_id===accountId && !c.deleted_at && c.status==='ACTIVE');
    if (active.length<=1) throw apiError(409,'LAST_ACTIVE_CHARACTER','请至少保留一位可聊天的角色');
    const belongs=cid=>store.conversations.get(cid)?.character_id===id;
    const live=[...realtimeRegistry.sessions.values()].some(s=>s.accountId===accountId && !s.closed && belongs(s.conversationId));
    const pending=[...streamTokens.values()].some(s=>s.accountId===accountId && s.mode==='live' &&
      !s.used && s.expiresAt>Date.now() && belongs(s.conversationId));
    if (live || pending || await require('../persistence/postgres-role-creation').archiveBusy(store,accountId,id)) {
      throw apiError(409,'CHARACTER_BUSY','请等当前回复或通话结束后再归档');
    }
  }
  const updated=changeCharacterState(store,accountId,id,action,body.expected_version,{capacity});
  return { ...summary(updated), active_slot:updated.active_slot };
}
module.exports={archiveRoute,enabled,management,confirm,transition};
