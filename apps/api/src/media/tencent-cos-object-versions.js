'use strict';

async function assertVersionedBucket(client, { Bucket, Region }) {
  if (typeof client.getBucketVersioning !== 'function') throw Error('COS_BUCKET_VERSIONING_UNAVAILABLE');
  const result = await new Promise((resolve, reject) => {
    client.getBucketVersioning({ Bucket, Region },
      (error, data) => error ? reject(error) : resolve(data));
  });
  if (result?.VersioningConfiguration?.Status !== 'Enabled') {
    throw Error('COS_BUCKET_VERSIONING_NOT_ENABLED');
  }
}

async function listExactObjectVersions(client, { Bucket, Region, Key }) {
  if (typeof client.listObjectVersions !== 'function') throw Error('COS_VERSION_LIST_UNAVAILABLE');
  const versions = new Set();
  const deleteMarkers = new Set();
  const cursors = new Set();
  let cursor = {};
  for (let page = 0; page < 100; page++) {
    const result = await new Promise((resolve, reject) => {
      client.listObjectVersions({ Bucket, Region, Prefix: Key, ...cursor },
        (error, data) => error ? reject(error) : resolve(data));
    });
    if (!result || ![false, true, 'false', 'true'].includes(result.IsTruncated)) {
      throw Error('COS_VERSION_LIST_INVALID');
    }
    for (const [entries, target] of [[result.Versions, versions], [result.DeleteMarkers, deleteMarkers]]) {
      if (entries === undefined) continue;
      if (!Array.isArray(entries)) throw Error('COS_VERSION_LIST_INVALID');
      for (const entry of entries) {
        if (typeof entry?.Key !== 'string') throw Error('COS_VERSION_LIST_INVALID');
        if (entry.Key !== Key) continue;
        if (typeof entry.VersionId !== 'string' || !entry.VersionId.trim()) throw Error('COS_VERSION_LIST_INVALID');
        target.add(entry.VersionId);
      }
    }
    if (result.IsTruncated === false || result.IsTruncated === 'false') return [...versions, ...deleteMarkers];
    const { NextKeyMarker, NextVersionIdMarker } = result;
    const marker = JSON.stringify([NextKeyMarker, NextVersionIdMarker ?? '']);
    if (typeof NextKeyMarker !== 'string' || !NextKeyMarker || cursors.has(marker)) {
      throw Error('COS_VERSION_LIST_INVALID_CURSOR');
    }
    cursors.add(marker);
    cursor = { KeyMarker: NextKeyMarker, VersionIdMarker: NextVersionIdMarker ?? '' };
  }
  throw Error('COS_VERSION_LIST_PAGE_LIMIT');
}

module.exports = { assertVersionedBucket, listExactObjectVersions };
