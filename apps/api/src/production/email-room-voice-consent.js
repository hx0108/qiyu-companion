'use strict';

// Room ASR/TTS use Tencent. The private Volcengine call preference covers a different flow.
const version = 'room-tencent-bailian-v1';

async function hasRoomVoiceConsent(store, accountId) {
  const result = await store.client.query(
    "SELECT 1 FROM companion_feature_access WHERE account_id=$1 AND feature='room_voice' AND notice_version=$2 AND enabled",
    [accountId, version]);
  return result.rowCount > 0;
}

async function requireRoomVoiceConsent(store, accountId) {
  if (!await hasRoomVoiceConsent(store, accountId)) {
    throw Object.assign(Error('请先开启房间语音。'), {status:403, code:'ROOM_VOICE_CONSENT_REQUIRED', authorizationRevoked:true});
  }
}

async function setRoomVoiceConsent(store, accountId, body) {
  if (body?.version !== version || typeof body.enabled !== 'boolean') {
    throw Object.assign(Error('功能告知已更新，请刷新后重试。'), {status:400, code:'FEATURE_NOTICE_INVALID'});
  }
  await store.client.query(
    "INSERT INTO companion_feature_access(account_id,feature,notice_version,enabled) VALUES($1,'room_voice',$2,$3) " +
    'ON CONFLICT(account_id,feature) DO UPDATE SET notice_version=excluded.notice_version,enabled=excluded.enabled,updated_at=now()',
    [accountId,version,body.enabled]);
  return {enabled:body.enabled, version};
}

module.exports = {version, hasRoomVoiceConsent, requireRoomVoiceConsent, setRoomVoiceConsent};
