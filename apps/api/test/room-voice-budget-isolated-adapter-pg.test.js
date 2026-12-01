'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {randomUUID}=require('node:crypto');const {Pool}=require('pg');
const {createIsolatedRoomVoiceBudget}=require('../src/persistence/postgres-room-voice-budget-isolated');
test('isolated adapter applies budget for every room provider stage',{skip:!process.env.QIYU_VOICE_BUDGET_FUNCTION_TEST_URL},async()=>{
 const pool=new Pool({connectionString:process.env.QIYU_VOICE_BUDGET_FUNCTION_TEST_URL});const client=await pool.connect();const old=process.env.NODE_ENV;process.env.NODE_ENV='test';
 try{
  await client.query('SET ROLE synthetic_budget_app');await client.query("SELECT set_config('app.account_id',$1,false)",[randomUUID()]);
  const budget=createIsolatedRoomVoiceBudget();
  for(const kind of ['ASR','REVIEW','LLM','REVIEW','TTS']){const requestId=randomUUID();await client.query('BEGIN');await budget.reserve({client},{kind,requestId});await budget.settle({client},{requestId,notStarted:false});await client.query('COMMIT');}
  await client.query('RESET ROLE');const r=await client.query("SELECT count(*)::int AS n FROM room_voice_cost_reservations WHERE state='UNVERIFIED'");assert.ok(r.rows[0].n>=5);
 }finally{process.env.NODE_ENV=old;client.release();await pool.end();}
});
