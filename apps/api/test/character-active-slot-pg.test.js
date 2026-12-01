'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Client } = require('pg');

// Supply a disposable, local database migrated through 079 with no accounts.
// This test intentionally leaves its migration and synthetic rows for inspection.
const connectionString = process.env.QIYU_CHARACTER_SLOT_TEST_DATABASE_URL;
test('DB-A upgrades empty character storage and preserves legacy lifecycle writes', {
  skip: !connectionString && 'QIYU_CHARACTER_SLOT_TEST_DATABASE_URL is not configured'
}, async () => {
  const url = new URL(connectionString);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'local database required');
  assert.match(url.pathname, /^\/qiyu_character_slot_test_[a-z0-9]+$/);
  const client = new Client({ connectionString });
  await client.connect();
  try {
    const migrations = await client.query('SELECT migration_id FROM schema_migrations');
    assert.ok(migrations.rows.some(row => row.migration_id === '079_memory_v3_batch_coverage.sql'));
    assert.ok(!migrations.rows.some(row => /^08\d_/.test(row.migration_id)), 'fresh pre-080 test database required');
    assert.equal((await client.query('SELECT count(*)::int AS n FROM accounts')).rows[0].n, 0);
    const root = path.resolve(__dirname, '../../../infra/postgres');
    const migration = readFileSync(path.join(root, 'migrations/080_character_active_slot_compat.sql'), 'utf8');
    // Empty-storage rehearsal rolls back even though the migration contains COMMIT.
    await client.query('BEGIN');
    await client.query(migration.replace(/^BEGIN;/, '').replace(/COMMIT;\s*$/, ''));
    await client.query('ROLLBACK');
    const account = randomUUID();
    const character = randomUUID();
    await client.query('INSERT INTO accounts(account_id) VALUES($1)', [account]);
    await client.query('INSERT INTO characters(character_id, account_id) VALUES($1,$2)', [character, account]);
    await client.query(migration);
    assert.equal((await client.query('SELECT active_slot FROM characters WHERE character_id=$1', [character])).rows[0].active_slot, 1);
    await client.query(readFileSync(path.join(root, 'verify/verify_character_active_slot_compat.sql'), 'utf8'));
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    await client.end();
  }
});
