'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFile, readdir } = require('node:fs/promises');
const path = require('node:path');
const { Pool } = require('pg');
const url = process.env.QIYU_CHARACTER_UPGRADE_PG_URL;

test('populated single-character database upgrades without losing character or conversation identity', {
  skip: !url && 'dedicated empty upgrade database not configured',
}, async () => {
  const parsed = new URL(url);
  assert.equal(parsed.hostname, '127.0.0.1');
  assert.match(parsed.pathname, /^\/qiyu_character_upgrade_test_/);
  const pool = new Pool({ connectionString: url });
  try {
    assert.equal((await pool.query("SELECT to_regclass('public.accounts') AS existing")).rows[0].existing, null,
      'Requires an empty bootstrapped database; never modifies an existing application database');
    const root = path.resolve(__dirname, '../../../infra/postgres/migrations');
    const migrations = (await readdir(root)).filter(n => /^\d{3}_.*\.sql$/.test(n)).sort();
    const apply = async name => pool.query(await readFile(path.join(root, name), 'utf8'));
    for (const name of migrations.filter(n => Number(n.slice(0, 3)) < 80)) await apply(name);
    const account = randomUUID();
    await pool.query('INSERT INTO accounts(account_id) VALUES($1)', [account]);
    const active = (await pool.query("INSERT INTO characters(account_id,display_name) VALUES($1,'legacy') RETURNING character_id", [account])).rows[0].character_id;
    const archived = (await pool.query("INSERT INTO characters(account_id,status,display_name) VALUES($1,'ARCHIVED','archive') RETURNING character_id", [account])).rows[0].character_id;
    const conversation = (await pool.query("INSERT INTO conversations(account_id,character_id,retention_expires_at) VALUES($1,$2,now()+interval '30 days') RETURNING conversation_id", [account, active])).rows[0].conversation_id;
    for (const name of migrations.filter(n => Number(n.slice(0, 3)) >= 80 && Number(n.slice(0, 3)) <= 82)) await apply(name);
    const slots = async () => (await pool.query('SELECT character_id,active_slot,display_name FROM characters WHERE account_id=$1 ORDER BY display_name', [account])).rows;
    assert.deepEqual(await slots(), [
      { character_id: archived, active_slot: null, display_name: 'archive' },
      { character_id: active, active_slot: 1, display_name: 'legacy' },
    ]);
    // DB-A still rejects a legacy writer attempting to create a second active character.
    await assert.rejects(pool.query('INSERT INTO characters(account_id) VALUES($1)', [account]), e => e.code === '23505');
    await apply('083_three_character_capacity.sql');
    assert.equal((await pool.query('SELECT character_id FROM conversations WHERE conversation_id=$1', [conversation])).rows[0].character_id, active);
    assert.equal((await slots()).find(r => r.character_id === active).active_slot, 1);
    // DB-B accepts writes which omit the new column and preserves the original slot.
    await pool.query("UPDATE characters SET status='ACTIVE' WHERE character_id=$1", [archived]);
    await pool.query('INSERT INTO characters(account_id) VALUES($1)', [account]);
    assert.deepEqual((await slots()).map(r => r.active_slot).sort(), [1, 2, 3]);
    await assert.rejects(pool.query('INSERT INTO characters(account_id) VALUES($1)', [account]), /CHARACTER_CAPACITY_REACHED/);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM conversations WHERE account_id=$1', [account])).rows[0].n, 1);
  } finally { await pool.end(); }
});
