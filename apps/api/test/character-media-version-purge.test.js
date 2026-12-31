'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { purgeCharacterMediaVersions } = require('../src/domain/character-media-recorded-delete');

function fixture({ fail = false, retain = false } = {}) {
  const versions = new Set(['v1', 'v2']);
  const attempts = new Map();
  const calls = [];
  const repository = {
    async createPending({ attemptId, objectIdentity, objectVersion }) {
      if (attempts.has(objectVersion)) return null;
      const attempt = { attempt_id: attemptId, object_identity: objectIdentity, object_version: objectVersion, state: 'PENDING' };
      attempts.set(objectVersion, attempt);
      return attempt;
    },
    async findVersion(_key, version) { return attempts.get(version); },
    async claimPending(id) {
      const attempt = [...attempts.values()].find(item => item.attempt_id === id && item.state === 'PENDING');
      if (attempt) attempt.state = 'DISPATCHED';
      return attempt;
    },
    async markCompleted() { return true; },
    async markUnknown(id) {
      [...attempts.values()].find(item => item.attempt_id === id).state = 'NEEDS_RECONCILIATION';
    }
  };
  const provider = {
    async listObjectVersions() { return [...versions]; },
    async deleteVersion(key, version) {
      calls.push([key, version]);
      if (fail) throw Error('timeout');
      if (!retain) versions.delete(version);
      return 'synthetic-receipt';
    }
  };
  return { run: () => purgeCharacterMediaVersions({ repository, provider, objectKey: 'object' }), calls };
}

test('purge deletes every listed version and can rerun after confirming absence', async () => {
  const f = fixture();
  await f.run();
  await f.run();
  assert.deepEqual(f.calls, [['object', 'v1'], ['object', 'v2']]);
});

test('purge does not resend a version after an unknown deletion result', async () => {
  const f = fixture({ fail: true });
  await assert.rejects(f.run(), /REQUIRES_RECONCILIATION/);
  await assert.rejects(f.run(), /REQUIRES_RECONCILIATION/);
  assert.deepEqual(f.calls, [['object', 'v1']]);
});

test('provider receipt alone cannot complete a purge if a version remains', async () => {
  const f = fixture({ retain: true });
  await assert.rejects(f.run(), /VERSIONS_REMAIN/);
});
