'use strict';
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const {PostgresReviewerIdentityRepository} = require('../src/persistence/postgres-reviewer-identity-repository');
const {decidePresetEvidence} = require('../src/persistence/postgres-voice-preset-review');
const manifest = require('../../../deploy/email-pilot/room-voice-review.json');
const digest = value => createHash('sha256').update(value).digest('hex');
const fingerprint = digest(JSON.stringify(manifest));

async function reviewRoomPresets(pool, input) {
  if (input.fingerprint !== fingerprint || !['APPROVED','REJECTED'].includes(input.decision)) {
    throw Error('VOICE_REVIEW_DOCUMENT_CHANGED');
  }
  const identity = new PostgresReviewerIdentityRepository({pool});
  const login = await identity.login({username:'qiyu-voice-reviewer',password:input.password,totp_code:input.code});
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const actor = (await client.query('SELECT app.require_age_reviewer($1) AS id',[digest(login.session_token)])).rows[0].id;
      const account = await client.query('SELECT 1 FROM reviewer_accounts WHERE reviewer_id=$1 AND mfa_required AND mfa_secret IS NOT NULL',[actor]);
      if (!account.rowCount) throw Error('VOICE_REVIEW_MFA_REQUIRED');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('email-room-preset-review'))");
      const receipts = [];
      for (const {voice_id} of manifest.voices) {
        const existing = await client.query(`SELECT evidence_id,voice_id,state FROM voice_preset_review_evidence
          WHERE provider='TENCENT' AND voice_id=$1 AND evidence_sha256=$2 FOR UPDATE`,[voice_id,fingerprint]);
        if (existing.rowCount) {
          if (existing.rowCount !== 1 || existing.rows[0].state !== input.decision) throw Error('VOICE_REVIEW_CONFLICT');
          receipts.push(existing.rows[0]);
          continue;
        }
        const captured = await client.query(`INSERT INTO voice_preset_review_evidence(provider,voice_id,source_url,evidence_sha256,captured_by,state)
          VALUES ('TENCENT',$1,$2,$3,$4,'PENDING') RETURNING evidence_id`,[voice_id,manifest.catalog,fingerprint,actor]);
        const receipt = await decidePresetEvidence(client,{reviewerId:actor,evidenceId:captured.rows[0].evidence_id,decision:input.decision});
        await identity.auditOn(client,{actor_id:actor,action:manifest.scope_id === 'private-reply-v1' ? 'PRIVATE_REPLY_PRESET_REVIEWED' : 'ROOM_PRESET_REVIEWED',resource_type:'VOICE_PRESET_REVIEW',
          resource_id:receipt.evidence_id,after:{voice_id,state:receipt.state,fingerprint,manifest},reason:manifest.scope});
        receipts.push(receipt);
      }
      await client.query('COMMIT');
      return receipts;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await identity.revokeSession(login.session_token);
  }
}

async function main() {
  const {Pool} = require('pg');
  const pool = new Pool({host:'/var/run/postgresql',user:'postgres',database:'qiyu_email_pilot_20261127',
    max:2,connectionTimeoutMillis:5000,statement_timeout:10000,application_name:'qiyu-room-preset-review'});
  try {
    if (process.argv[2]==='--check') {
      const {rows:[row]}=await pool.query(`SELECT current_database() AS db,
        EXISTS(SELECT 1 FROM reviewer_accounts WHERE username='qiyu-voice-reviewer' AND state='ACTIVE' AND 'REVIEWER'=ANY(roles) AND mfa_required AND mfa_secret IS NOT NULL) AS reviewer_ready,
        (SELECT count(*)::int FROM voice_preset_review_evidence WHERE evidence_sha256=$1 AND state='APPROVED') AS approved`,[fingerprint]);
      console.log(JSON.stringify({...row,fingerprint}));
      return;
    }
    const input = JSON.parse(fs.readFileSync(0,'utf8'));
    console.log(JSON.stringify(await reviewRoomPresets(pool,input)));
  } finally {
    await pool.end();
  }
}
if (require.main === module) main().catch(error=>{
  console.error(error.code || (/^VOICE_REVIEW_[A-Z_]+$/.test(error.message) ? error.message : 'REVIEW_NOT_CONFIRMED'));
  process.exitCode=1;
});
module.exports={reviewRoomPresets,fingerprint};
