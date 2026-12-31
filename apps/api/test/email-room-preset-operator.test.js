'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {startNativeEmailDatabase}=require('./helpers/native-email-database');
const {hashPassword,generateTotpSecret,totpAt}=require('../src/domain/reviewer-identity');
const {reviewRoomPresets,fingerprint}=require('../scripts/review-email-room-presets');

test('a reviewer signs the exact room voice scope with MFA; retries preserve decisions, revocations and audit', {
  skip:process.env.QIYU_EMAIL_NATIVE_PG_TEST!=='1' && 'isolated PostgreSQL required',timeout:120000
},async t=>{
  const {admin,businessPool}=await startNativeEmailDatabase(t,{baseline:'upgrade-from-invite'});
  const owner=(await admin.query('INSERT INTO accounts DEFAULT VALUES RETURNING account_id')).rows[0].account_id;
  await admin.query('INSERT INTO email_login_identities(email_key,account_id) VALUES($1,$2)',[randomBytes(32),owner]);
  const createCharacter=async()=>(await admin.query('INSERT INTO characters(account_id) VALUES($1) RETURNING character_id',[owner])).rows[0].character_id;
  const first=await createCharacter();
  const bindings=async()=>(await admin.query('SELECT character_id,voice_id,state FROM character_voice_bindings WHERE account_id=$1 ORDER BY voice_id',[owner])).rows;
  assert.deepEqual(await bindings(),[]);
  const password=randomBytes(24).toString('hex'), secret=generateTotpSecret();
  await admin.query("INSERT INTO reviewer_accounts(username,display_name,password_hash,roles,mfa_required,mfa_secret) VALUES ('qiyu-voice-reviewer','fixture',$1,ARRAY['REVIEWER'],true,$2)",[hashPassword(password),secret]);
  const input=()=>({password,code:totpAt(secret,Date.now()/1000),decision:'APPROVED',fingerprint});
  await assert.rejects(reviewRoomPresets(admin,{...input(),fingerprint:'obsolete'}),/DOCUMENT_CHANGED/);
  await assert.rejects(reviewRoomPresets(admin,{...input(),code:'invalid'}),{code:'REVIEWER_LOGIN_FAILED'});
  const receipts=await reviewRoomPresets(admin,input());
  assert.deepEqual(receipts.map(row=>row.voice_id),['402000','402001','402002']);
  const second=await createCharacter(),third=await createCharacter();
  assert.deepEqual(await bindings(),[first,second,third].map((id,index)=>({character_id:id,voice_id:String(402000+index),state:'APPROVED'})));
  const other=(await admin.query('INSERT INTO accounts DEFAULT VALUES RETURNING account_id')).rows[0].account_id;
  await admin.query('INSERT INTO characters(account_id) VALUES($1)',[other]);
  assert.equal((await admin.query('SELECT 1 FROM character_voice_bindings WHERE account_id=$1',[other])).rowCount,0);
  await admin.query('INSERT INTO email_login_identities(email_key,account_id) VALUES($1,$2)',[randomBytes(32),other]);
  assert.equal((await admin.query('SELECT 1 FROM character_voice_bindings WHERE account_id=$1',[other])).rowCount,1);
  const business=await businessPool.connect();
  try {
    await business.query('SET ROLE qiyu_app');
    assert.equal((await business.query("SELECT has_function_privilege(current_user,'app.sync_email_room_character_voice(uuid,uuid)','EXECUTE') AS allowed")).rows[0].allowed,false);
    await assert.rejects(business.query("UPDATE character_voice_bindings SET state='APPROVED'"),{code:'42501'});
  } finally {business.release(true);}
  assert.deepEqual(await reviewRoomPresets(admin,input()),receipts);
  await assert.rejects(reviewRoomPresets(admin,{...input(),decision:'REJECTED'}),/CONFLICT/);
  await admin.query("UPDATE voice_preset_review_evidence SET state='REVOKED' WHERE voice_id='402001'");
  assert.equal((await bindings())[1].state,'REVOKED');
  await admin.query("UPDATE characters SET status='DELETED',deleted_at=now() WHERE character_id=$1",[third]);
  assert.equal((await bindings()).length,2);
  await assert.rejects(reviewRoomPresets(admin,input()),/CONFLICT/);
  const events=(await admin.query("SELECT after_json FROM ops_audit_events WHERE action='ROOM_PRESET_REVIEWED'")).rows;
  assert.equal(events.length,3);
  assert.ok(events.every(({after_json})=>after_json.fingerprint===fingerprint && after_json.manifest.scope));
  assert.equal((await admin.query('SELECT 1 FROM reviewer_sessions WHERE revoked_at IS NULL')).rowCount,0);
});
