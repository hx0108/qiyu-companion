'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createRoomVoiceBudget}=require('../src/persistence/postgres-room-voice-budget');
test('missing maximum refuses a paid request before accessing the database',async()=>{
 let calls=0;const budget=createRoomVoiceBudget({});
 await assert.rejects(budget.reserve({client:{query:async()=>{calls++;}}},{kind:'ASR'}),/CONFIGURATION_REQUIRED/);
 assert.equal(calls,0);
});
test('conservative reservations enforce the daily maximum',async()=>{
 const env=Object.fromEntries(['ASR','LLM','TTS','REVIEW'].map(k=>[`QIYU_ROOM_VOICE_MAX_${k}_FEN`,'2']));
 let n=0;const client={query:async()=>{n++;return n===2?{rows:[{day_total:'999',month_total:'999'}]}:{rowCount:1};}};
 await assert.rejects(createRoomVoiceBudget(env).reserve({client},{kind:'REVIEW'}),/BUDGET_EXCEEDED/);
 assert.equal(n,2);
});
