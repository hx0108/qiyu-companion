'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { PostgresConversationSummaryRepository } = require('../src/persistence/postgres-conversation-summary-repository');
const url = process.env.QIYU_SUMMARY_SCOPE_PG_URL;
test('real summary worker cancels archive-restore output and commits unchanged scope', { skip: !url }, async () => {
  const parsed = new URL(url);
  assert.equal(parsed.hostname, '127.0.0.1');
  assert.match(parsed.pathname, /^\/qiyu_character_scope_test_/);
  const pool = new Pool({ connectionString: url });
  try {
    const repo = new PostgresConversationSummaryRepository({ pool });
    for (const changed of [true, false]) {
      const [a,c,v,m,j] = Array.from({length:5}, randomUUID);
      await pool.query('INSERT INTO accounts(account_id) VALUES($1)', [a]);
      await pool.query('INSERT INTO characters(character_id,account_id) VALUES($1,$2)', [c,a]);
      await pool.query("INSERT INTO conversations(conversation_id,account_id,character_id,retention_expires_at) VALUES($1,$2,$3,now()+interval '1 day')", [v,a,c]);
      await pool.query("INSERT INTO messages(message_id,conversation_id,actor,content_ciphertext,retention_expires_at) VALUES($1,$2,'USER',convert_to('喜欢喝茶','UTF8'),now()+interval '1 day')", [m,v]);
      await pool.query("INSERT INTO conversation_summary_jobs(job_id,account_id,conversation_id,source_to_id,captured_revocation_epoch,state) VALUES($1,$2,$3,$4,0,'PENDING')", [j,a,v,m]);
      const job = await repo.claimNext(); assert.equal(job.job_id,j);
      if(changed) {
        await pool.query("UPDATE characters SET status='ARCHIVED' WHERE character_id=$1",[c]);
        await pool.query("UPDATE characters SET status='ACTIVE' WHERE character_id=$1",[c]);
      }
      const result = await repo.complete(job,{text:'用户喜欢喝茶。',modelVersion:'fixture'});
      assert.equal(result.state,changed?'CANCELLED':'COMPLETED');
      assert.equal(Number((await pool.query('SELECT count(*) FROM conversation_summaries WHERE conversation_id=$1',[v])).rows[0].count),changed?0:1);
    }
  } finally { await pool.end(); }
});
