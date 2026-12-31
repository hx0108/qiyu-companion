'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readdir, readFile } = require('node:fs/promises');
const { resolve } = require('node:path');
const { startNativeEmailDatabase } = require('./helpers/native-email-database');

test('public email schema accepts the missing interaction migrations and preserves existing character chats', {
  skip: process.env.QIYU_EMAIL_NATIVE_PG_TEST !== '1' && 'requires isolated Docker PostgreSQL'
}, async t => {
  assert.equal(process.env.QIYU_EMAIL_SCHEMA_BASELINE, '079-analytics');
  const { admin } = await startNativeEmailDatabase(t);
  const account = (await admin.query('INSERT INTO accounts DEFAULT VALUES RETURNING account_id')).rows[0].account_id;
  const role = (await admin.query('INSERT INTO characters(account_id) VALUES ($1) RETURNING character_id', [account])).rows[0].character_id;
  const chat = (await admin.query("INSERT INTO conversations(account_id,character_id,retention_expires_at) VALUES ($1,$2,now()+interval '1 day') RETURNING conversation_id", [account, role])).rows[0].conversation_id;
  const dir = resolve(__dirname, '../../../infra/postgres/migrations');
  const upgrades = (await readdir(dir)).filter(name => /^(08\d|09\d|10\d|11[01])_.*\.sql$/.test(name)).sort();
  assert.equal(upgrades.length, 32);
  for (const name of upgrades) {
    try { await admin.query(await readFile(resolve(dir, name), 'utf8')); }
    catch (cause) { throw new Error('Email schema upgrade failed at ' + name, {cause}); }
  }
  assert.equal((await admin.query('SELECT character_id FROM conversations WHERE conversation_id=$1', [chat])).rows[0].character_id, role);
  await admin.query('INSERT INTO characters(account_id) VALUES ($1),($1)', [account]);
  assert.deepEqual((await admin.query('SELECT active_slot FROM characters WHERE account_id=$1 ORDER BY active_slot', [account])).rows.map(r=>r.active_slot), [1,2,3]);
  await assert.rejects(admin.query('INSERT INTO characters(account_id) VALUES ($1)', [account]), /CHARACTER_CAPACITY_REACHED/);
});
