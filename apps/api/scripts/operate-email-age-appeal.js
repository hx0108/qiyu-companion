'use strict';

const { readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { Client } = require('pg');

async function main() {
  const url = process.env.QIYU_AGE_OPS_DATABASE_URL;
  const session = process.env.QIYU_REVIEWER_SESSION_TOKEN;
  if (!url || !session) throw new Error('AGE_OPS_CONFIGURATION_REQUIRED');
  const sessionHash = createHash('sha256').update(session).digest('hex');
  const request = JSON.parse(readFileSync(0, 'utf8'));
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    await client.query("SET statement_timeout='15s'");
    const { rows } = await client.query("SELECT app.email_runtime_role_ready('qiyu_email_age_ops') AS ready");
    if (rows[0]?.ready !== true) throw new Error('AGE_OPS_ROLE_INVALID');
    let result;
    if (request.action === 'read') {
      result = await client.query('SELECT app.read_email_age_appeal($1,$2) AS receipt',
        [sessionHash, request.account_id]);
    } else if (request.action === 'decide') {
      result = await client.query('SELECT app.decide_email_age_appeal($1,$2,$3,$4,$5,$6) AS receipt',
        [sessionHash, request.account_id, request.version, request.request_id, request.decision, request.reason]);
    } else {
      throw new Error('UNKNOWN_REVIEW_ACTION');
    }
    console.log(JSON.stringify(result.rows[0].receipt));
  } finally {
    await client.end();
  }
}

main().catch(error => {
  // Driver messages may include untrusted operator input. Only emit known identifiers.
  const safe = /^[A-Z][A-Z_]+$/.test(error.message) ? error.message : error.code || 'AGE_REVIEW_FAILED';
  console.error(safe);
  process.exitCode = 1;
});
