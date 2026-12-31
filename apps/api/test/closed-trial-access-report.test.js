'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const query = readFileSync(join(__dirname, '../scripts/closed-trial-access-report.sql'), 'utf8');

test('首次领取属于左闭右开队列；后续登录、邀请撤销不改变首次领取事实', () => {
  const database = new DatabaseSync(':memory:');
  try {
    database.exec(`CREATE TABLE trial_invites(account_id TEXT, first_claimed_at TEXT, last_login_at TEXT, status TEXT);
      INSERT INTO trial_invites VALUES
        ('prior','2026-11-01','2026-11-19','ACTIVE'),
        ('start','2026-11-18','2026-11-21','ACTIVE'),
        ('inside','2026-11-19','2026-11-19','REVOKED'),
        ('next','2026-11-20','2026-11-20','ACTIVE'),
        (NULL,NULL,NULL,'ACTIVE');`);
    const statement = database.prepare(query);
    assert.deepEqual({ ...statement.get({ '$1': '2026-11-18', '$2': '2026-11-20' }) }, { access_activated_accounts: 2 });
    assert.equal(statement.get({ '$1': '2026-11-21', '$2': '2026-11-22' }).access_activated_accounts, 0);
  } finally {
    database.close();
  }
});
