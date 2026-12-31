'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {Pool} = require('pg');
const {createCharacterMediaAttemptRepository} = require('../src/persistence/postgres-character-media-attempt');
const url = process.env.QIYU_MEDIA_CAS_SYNTHETIC_URL;
test('PostgreSQL serializes media claims and rejects cross-account access', {skip: !url}, async () => {
  const pool = new Pool({connectionString:url});
  try {
    await pool.query("DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='qiyu_app') THEN CREATE ROLE qiyu_app; END IF; END $$; CREATE TABLE schema_migrations (migration_id text PRIMARY KEY)");
    await pool.query(fs.readFileSync(path.resolve(__dirname,'../../../infra/postgres/migrations/107_character_media_delete_attempt.sql'),'utf8'));
    const account='00000000-0000-4000-8000-000000000001', other='00000000-0000-4000-8000-000000000002', id='00000000-0000-4000-8000-000000000003';
    await pool.query("INSERT INTO character_media_delete_attempt (attempt_id,account_id,object_identity,object_version,state) VALUES ($1,$2,'synthetic','v1','PENDING')",[id,account]);
    await assert.rejects(pool.query("INSERT INTO character_media_delete_attempt (attempt_id,account_id,object_identity,object_version,state) VALUES ('00000000-0000-4000-8000-000000000004',$1,'synthetic','v1','PENDING')",[account]), {code:'23505'});
    const repo=createCharacterMediaAttemptRepository(pool,account);
    assert.equal(await createCharacterMediaAttemptRepository(pool,other).claimPending(id), null);
    const results=await Promise.all([repo.claimPending(id),repo.claimPending(id)]);
    assert.equal(results.filter(Boolean).length,1);
    assert.ok(await repo.markUnknown(id));
    assert.equal(await repo.claimPending(id), null);
  } finally {await pool.end();}
});
