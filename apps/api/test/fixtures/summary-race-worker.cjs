'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { Pool } = require('pg');
const { ConversationSummaryWorker } = require('../../src/workers/conversation-summary-worker');
const { PostgresConversationSummaryRepository } = require('../../src/persistence/postgres-conversation-summary-repository');

// A second Node process gets only a loopback test connection and a synthetic
// generator. The parent can inspect the lease while the provider is waiting.
async function run() {
  const url = new URL(process.env.QIYU_SUMMARY_SCOPE_PG_URL);
  assert.equal(url.hostname,'127.0.0.1');
  assert.match(url.pathname,/^\/qiyu_character_scope_test_/);
  const pool = new Pool({connectionString:url.toString(),max:1});
  try {
    const worker = new ConversationSummaryWorker({
      repository:new PostgresConversationSummaryRepository({pool}),
      summaryGenerator:async()=>{
        const resume=once(process,'message');
        process.send('DISPATCHED');
        const [command]=await resume;
        assert.equal(command,'RELEASE');
        return {text:'合成摘要',provider:'local',modelVersion:'fixture'};
      }
    });
    const result=await worker.runOnce(process.argv[2]);
    process.send(result.state);
  } finally {
    await pool.end();
    process.disconnect();
  }
}
run().catch(error=>{console.error(error.code || error.name);process.exitCode=1;});
