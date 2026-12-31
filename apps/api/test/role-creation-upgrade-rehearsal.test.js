'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {startEmailDatabase} = require('./helpers/email-database');

const options = {skip:!process.env.QIYU_ANALYTICS_PGLITE_MODULE && '需要本地隔离 PGlite 运行时',timeout:150000};
test('the historical 079 analytics fixture stops at 128 without installing interaction objects',options,async t=>{
  const pool=await startEmailDatabase(t,{baseline:'079-analytics'});
  const {rows:[row]}=await pool.query(`SELECT count(*)::int AS migrations,
    to_regclass('public.voice_preset_review_evidence') AS evidence,
    to_regclass('public.role_drafts') AS drafts FROM schema_migrations`);
  assert.deepEqual(row,{migrations:96,evidence:null,drafts:null});
});

test('upgrading 079 analytics installs the missing 32 migrations before 129+ and preserves the old chat',options,async t=>{
  let chat;
  const pool=await startEmailDatabase(t,{baseline:'upgrade-from-079-analytics',
    beforeUpgrade:async db=>{
      const {rows:[row]}=await db.query(`SELECT count(*)::int AS migrations,
        to_regclass('public.voice_preset_review_evidence') AS evidence FROM schema_migrations`);
      assert.deepEqual(row,{migrations:96,evidence:null});
      const {rows:[a]}=await db.query('INSERT INTO accounts DEFAULT VALUES RETURNING account_id');
      const {rows:[c]}=await db.query('INSERT INTO characters(account_id) VALUES ($1) RETURNING character_id',[a.account_id]);
      const result=await db.query(`INSERT INTO conversations(account_id,character_id,retention_expires_at)
        VALUES ($1,$2,now()+interval '1 day') RETURNING account_id,character_id,conversation_id`,[a.account_id,c.character_id]);
      chat=result.rows[0];
    }});
  assert.ok(chat,'upgrade step must run against the historical baseline');
  const {rows:[row]}=await pool.query(`SELECT account_id,character_id,conversation_id FROM conversations
    WHERE conversation_id=$1`,[chat.conversation_id]);
  assert.deepEqual(row,chat);
  const {rows:[m]}=await pool.query(`SELECT count(*)::int AS migrations,
    to_regclass('public.voice_preset_review_evidence') IS NOT NULL AS evidence,
    to_regclass('public.role_drafts') IS NOT NULL AS drafts FROM schema_migrations`);
  assert.ok(m.migrations>=144 && m.evidence && m.drafts);
});
