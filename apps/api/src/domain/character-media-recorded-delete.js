'use strict';
const { randomUUID } = require('node:crypto');
const { dispatchCharacterMediaDelete } = require('./character-media-delete-coordinator');

// Call only after the caller has authenticated and scoped the deletion job.
// A missing version is not evidence that the object has no other versions.
async function dispatchRecordedMediaVersion({ client, repository, provider, accountId, characterId, assetId }) {
  if (![accountId, characterId, assetId].every(x => typeof x === 'string' && x.trim())) throw new Error('MEDIA_DELETE_SCOPE_REQUIRED');
  const found = await client.query(
    'SELECT object_key, object_version FROM media_assets WHERE account_id=$1 AND character_id=$2 AND asset_id=$3',
    [accountId, characterId, assetId],
  );
  const asset = found.rows[0];
  if (!asset?.object_key || !asset?.object_version || asset.object_version === 'null') throw new Error('MEDIA_DELETE_VERSION_UNAVAILABLE');
  const pending = await repository.createPending({ attemptId: randomUUID(), objectIdentity: asset.object_key, objectVersion: asset.object_version });
  if (!pending) return { status: 'ALREADY_RECORDED' };
  return dispatchCharacterMediaDelete({ repository, provider, attemptId: pending.attempt_id });
}
// The cleanup coordinator must supply a proven account-owned key after
// disabling writers. The repository commits each claim before any COS call.
async function purgeCharacterMediaVersions({ repository, provider, objectKey }) {
  const versions = await provider.listObjectVersions(objectKey);
  if (versions.includes('null')) throw Error('MEDIA_DELETE_UNVERSIONED_OBJECT_REQUIRES_RECONCILIATION');
  for (const objectVersion of versions) {
    const attempt = await repository.createPending({
      attemptId: randomUUID(), objectIdentity: objectKey, objectVersion
    }) || await repository.findVersion(objectKey, objectVersion);
    if (attempt?.state !== 'PENDING') throw Error('MEDIA_DELETE_VERSION_REQUIRES_RECONCILIATION');
    const result = await dispatchCharacterMediaDelete({ repository, provider, attemptId: attempt.attempt_id });
    if (result.status !== 'COMPLETED') throw Error('MEDIA_DELETE_VERSION_REQUIRES_RECONCILIATION');
  }
  const remaining = await provider.listObjectVersions(objectKey);
  if (remaining.length) throw Error('MEDIA_DELETE_VERSIONS_REMAIN');
}

module.exports = { dispatchRecordedMediaVersion, purgeCharacterMediaVersions };
