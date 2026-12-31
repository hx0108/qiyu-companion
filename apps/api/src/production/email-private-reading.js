'use strict';

const {TencentStreamTtsAdapter} = require('../providers/tencent-tts-adapter');
const version = 'private-tencent-reply-v1';
const fail = (status, code, message) => Object.assign(Error(message), {status, code});

async function preference(store, accountId, update) {
  if (update !== undefined) {
    if (update?.version !== version || typeof update.enabled !== 'boolean') {
      throw fail(400,'FEATURE_NOTICE_INVALID','朗读告知已更新，请刷新后重试。');
    }
    await store.client.query(
      "INSERT INTO companion_feature_access(account_id,feature,notice_version,enabled) VALUES($1,'private_reading',$2,$3) " +
      "ON CONFLICT(account_id,feature) DO UPDATE SET notice_version=excluded.notice_version,enabled=excluded.enabled,updated_at=now()",
      [accountId,version,update.enabled]);
  }
  const result = await store.client.query(
    "SELECT 1 FROM companion_feature_access WHERE account_id=$1 AND feature='private_reading' AND notice_version=$2 AND enabled FOR SHARE",
    [accountId,version]);
  return {version, enabled: Boolean(result.rowCount)};
}

function readingSpeed(style, text, moodSpeed = 0) {
  const base = /舒缓|缓慢|慢条斯理|慢声|语速慢/.test(style) ? -0.35
    : /轻快|活泼|语速快|明快/.test(style) ? 0.25 : 0;
  const cue = /慢慢来|别着急|不着急|我陪着你|我在听|take your time/i.test(text) ? -0.25
    : /太好了|真棒|恭喜|congratulations/i.test(text) ? 0.2 : moodSpeed;
  return Number(Math.max(-0.6,Math.min(0.5,base + cue)).toFixed(2));
}

function createPrivateReading(env, {wsFactory} = {}) {
  return async function forCharacter(store, accountId, character) {
    if (!character || character.account_id !== accountId) throw fail(404,'RESOURCE_NOT_FOUND','角色不存在');
    if (!(await preference(store,accountId)).enabled) throw fail(403,'PRIVATE_READING_CONSENT_REQUIRED','请先开启私聊朗读。');
    const {rows:[review]} = await store.client.query('SELECT * FROM app.email_private_reading_voice($1)',[character.character_id]);
    if (!review) throw fail(409,'PRIVATE_READING_VOICE_UNAVAILABLE','这个角色的朗读音色暂不可用。');
    const adapter = new TencentStreamTtsAdapter({secretId:env.TENCENT_SECRET_ID,secretKey:env.TENCENT_SECRET_KEY,
      appId:env.TENCENT_TTS_APP_ID,voiceType:Number(review.voice_id),wsFactory});
    const generate = ({text, speed, sessionId, signal, onAudioSegment}) =>
      adapter.synthesizeStream({text,sessionId,signal,onAudioSegment,speed:readingSpeed(character.persona?.expression_style,text,speed)});
    generate.voiceProfile = {voice_id:review.voice_id,voice_version:'private-reply-v1',authorization_record_id:'private-reply:'+review.evidence_id,
      rights_review_id:review.evidence_id,rights_review_state:'APPROVED'};
    return generate;
  };
}
module.exports = {preference, createPrivateReading, readingSpeed};
