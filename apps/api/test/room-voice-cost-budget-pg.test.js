'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {Pool}=require('pg');
const {randomUUID}=require('node:crypto');
const {createRoomVoiceBudget}=require('../src/persistence/postgres-room-voice-budget');
test('global reservations serialize and unknown charges remain reserved', {skip:!process.env.QIYU_VOICE_BUDGET_TEST_URL},async()=>{
 const pool=new Pool({connectionString:process.env.QIYU_VOICE_BUDGET_TEST_URL});
 const a=await pool.connect(),b=await pool.connect();
 try {
  await a.query('CREATE ROLE qiyu_app; CREATE TABLE schema_migrations(migration_id text PRIMARY KEY)');
  await a.query(fs.readFileSync(path.join(__dirname,'../../../infra/postgres/migrations/109_room_voice_cost_budget.sql'),'utf8'));
  const budget=createRoomVoiceBudget(Object.fromEntries(['ASR','LLM','TTS','REVIEW'].map(k=>[`QIYU_ROOM_VOICE_MAX_${k}_FEN`,'600'])));
  const first={accountId:randomUUID(),requestId:randomUUID(),kind:'ASR'},second={accountId:randomUUID(),requestId:randomUUID(),kind:'REVIEW'};
  await a.query('BEGIN');await b.query('BEGIN');
  await budget.reserve({client:a},first);
  const blocked=budget.reserve({client:b},second);
  await budget.settle({client:a},{...first,notStarted:false});await a.query('COMMIT');
  await assert.rejects(blocked,/BUDGET_EXCEEDED/);await b.query('ROLLBACK');
  const row=await a.query('SELECT state FROM room_voice_cost_reservations');assert.equal(row.rows[0].state,'UNVERIFIED');
 } finally {a.release();b.release();await pool.end();}
});
