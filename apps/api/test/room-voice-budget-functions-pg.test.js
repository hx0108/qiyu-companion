'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const {randomUUID}=require('node:crypto');const {Pool}=require('pg');
test('restricted synthetic budget roles cannot access tables or settle other accounts',{skip:!process.env.QIYU_VOICE_BUDGET_FUNCTION_TEST_URL},async()=>{
 const pool=new Pool({connectionString:process.env.QIYU_VOICE_BUDGET_FUNCTION_TEST_URL});const c=await pool.connect();
 try{
  await c.query('CREATE TABLE schema_migrations(migration_id text PRIMARY KEY)');
  await c.query(fs.readFileSync(path.join(__dirname,'../../../infra/postgres/migrations/109_room_voice_cost_budget.sql'),'utf8'));
  await c.query(fs.readFileSync(path.join(__dirname,'../../../development/room-voice-budget-isolated-functions.sql'),'utf8'));
  await c.query('CREATE ROLE synthetic_budget_app NOLOGIN; CREATE ROLE synthetic_budget_admin NOLOGIN; GRANT SELECT,INSERT,UPDATE ON room_voice_budget_limits TO synthetic_budget_admin; GRANT EXECUTE ON FUNCTION room_voice_budget_reserve(uuid,text),room_voice_budget_settle(uuid,boolean) TO synthetic_budget_app');
  await c.query('SET ROLE synthetic_budget_admin');await c.query("INSERT INTO room_voice_budget_limits SELECT unnest(ARRAY['ASR','LLM','TTS','REVIEW']), 100");await c.query('RESET ROLE');
  const a=randomUUID(),b=randomUUID(),id=randomUUID();
  await c.query('SET ROLE synthetic_budget_app');await assert.rejects(c.query('SELECT * FROM room_voice_cost_reservations'),/permission denied/);
  await c.query("SELECT set_config('app.account_id',$1,false)",[a]);await c.query("SELECT room_voice_budget_reserve($1,'ASR')",[id]);
  await c.query("SELECT set_config('app.account_id',$1,false)",[b]);await assert.rejects(c.query('SELECT room_voice_budget_settle($1,true)',[id]),/SETTLEMENT_CONFLICT/);
  await c.query("SELECT set_config('app.account_id',$1,false)",[a]);await c.query('SELECT room_voice_budget_settle($1,true)',[id]);await c.query('RESET ROLE');
  const result=await c.query('SELECT state,reserved_fen FROM room_voice_cost_reservations WHERE request_id=$1',[id]);assert.deepEqual(result.rows[0],{state:'UNVERIFIED',reserved_fen:100});
 }finally{c.release();await pool.end();}
});
