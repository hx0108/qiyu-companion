'use strict';

// Keep the email companion's existing notice versions independent of memory consent.
const versions = Object.freeze({ text: 'bailian-tencent-v1', voice: 'volcengine-tencent-v1' });

const kimiVersion='bailian-kimi-tencent-v2';
async function companionFeatures(client, accountId, apiError, change, allowKimi=false) {
  if (change !== undefined) {
    const kimi=change?.feature==='text' && change.version===kimiVersion && (allowKimi || change.enabled===false);
    if (!Object.hasOwn(versions, change?.feature) || (!kimi && versions[change.feature] !== change.version) ||
        typeof change.enabled !== 'boolean') {
      throw apiError(400, 'FEATURE_NOTICE_INVALID', '功能告知已更新，请刷新后重试。');
    }
    await client.query(
      'INSERT INTO companion_feature_access(account_id,feature,notice_version,enabled) VALUES($1,$2,$3,$4) ' +
      'ON CONFLICT(account_id,feature) DO UPDATE SET notice_version=excluded.notice_version,enabled=excluded.enabled,updated_at=now()',
      [accountId, change.feature, change.version, change.enabled]);
  }
  const { rows } = await client.query('SELECT feature, notice_version, enabled FROM companion_feature_access WHERE account_id=$1', [accountId]);
  const kimiGranted=rows.some(r=>r.feature==='text'&&r.notice_version===kimiVersion&&r.enabled===true);
  const granted=Object.fromEntries(Object.entries(versions).map(([feature, version]) => [feature,
    rows.some(r => r.feature === feature && r.notice_version === version && r.enabled === true)]));
  if(kimiGranted)granted.text=true;
  if(allowKimi||kimiGranted)granted.kimi_text=kimiGranted;
  return granted;
}

async function requireCompanionFeature(client, accountId, method, path, apiError) {
  const start = method === 'POST' && /^\/api\/v1\/conversations\/[\w-]+\/(messages|realtime-calls)$/.exec(path);
  const consume = method === 'GET' && /^\/api\/v1\/conversation-streams\/[\w-]+$/.test(path);
  if (!start && !consume) return;
  const feature = start && start[1] === 'realtime-calls' ? 'voice' : 'text';
  const result = await client.query(
    "SELECT xmin::text AS grant_revision FROM companion_feature_access WHERE account_id=$1 AND feature=$2 AND (notice_version=$3 OR (feature='text' AND notice_version='bailian-kimi-tencent-v2')) AND enabled",
    [accountId, feature, versions[feature]]);
  if (!result.rowCount) throw apiError(403, 'FEATURE_NOT_ENABLED', '请先开启此功能。');
  // The row version is private to a short-lived call, never a client credential.
  if (feature === 'voice') {
    const revision = result.rows?.[0]?.grant_revision;
    if (!revision) throw apiError(409, 'REALTIME_CONTEXT_CHANGED', '无法确认语音授权，请重新接通');
    return revision;
  }
}

async function checkVoiceGrant(client, accountId, revision, apiError) {
  const {rows} = await client.query(
    "SELECT xmin::text AS grant_revision FROM companion_feature_access WHERE account_id=$1 AND feature='voice' AND notice_version=$2 AND enabled",
    [accountId, versions.voice]);
  if (!revision || rows[0]?.grant_revision !== revision) {
    throw apiError(409, 'REALTIME_CONTEXT_CHANGED', '语音授权已变化，请重新接通');
  }
}

module.exports = { companionFeatures, requireCompanionFeature, checkVoiceGrant, voiceNotice: versions.voice };
