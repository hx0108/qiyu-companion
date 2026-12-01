'use strict';

// Exercise the same incremental source overlay and migration sequence as the deployed baseline.
const { cpSync, mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join, resolve } = require('node:path');
const { spawnSync } = require('node:child_process');

const api = resolve(__dirname, '..');
const releases = resolve(api, '../../development');
const fixture = mkdtempSync(join(tmpdir(), 'qiyu-email-candidate-'));
const src = join(fixture, 'apps/api/src');
try {
  cpSync(join(api, 'src'), src, { recursive: true });
  cpSync(join(releases, '.analytics-release/candidate/apps/api/src'), src, { recursive: true });
  cpSync(join(releases, '.email-release/candidate/apps/api/src'), src, { recursive: true });
  cpSync(join(releases, '.email-release/candidate/apps/web'), join(fixture, 'apps/web'), { recursive: true });
  const run = spawnSync(process.execPath, ['--test', 'test/production-email-auth-postgres.test.js', 'test/email-age-operator.test.js', 'test/email-room-preset-operator.test.js'], {
    cwd: api, stdio: 'inherit',
    env: { ...process.env, NODE_PATH: join(api, 'node_modules'), QIYU_EMAIL_NATIVE_PG_TEST: '1',
      QIYU_EMAIL_SCHEMA_BASELINE: '079-analytics', QIYU_EMAIL_TEST_API_SRC: src }
  });
  if (run.error) throw run.error;
  process.exitCode = run.status ?? 1;
} finally {
  if (dirname(fixture) === resolve(tmpdir())) rmSync(fixture, { recursive: true, force: true });
}
