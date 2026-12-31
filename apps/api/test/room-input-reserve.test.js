'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {reserveRoomInputRequest}=require('../src/persistence/postgres-room-input-reserve');
test('reservation applies account gate before storing moderation request',async()=>{
 let queries=0;
 const account={account_id:'a',account_status:'OPEN',age_status:'AGE_PASS',user_pause_state:'ACTIVE',safety_mode:'R0_NORMAL',service_mode:'FULL',revocation_epoch:4};
 const scoped={accounts:new Map([['a',account]]),companionRooms:new Map([['r',{account_id:'a',state:'ACTIVE',epoch:3}]]),noticeFor:()=>({state:'DISPLAYED',notice_version:'ai_identity_m1.0',displayed_at:'2026-01-01'}),client:{query:async(sql)=>{queries++;if(sql.startsWith('INSERT INTO companion_room_input_moderation('))return {rowCount:1,rows:[{state:'RESERVED'}]};if(sql.startsWith('SELECT canonical_key'))return {rows:[{canonical_key:'k'}]};return {rowCount:1,rows:[]};}}};
 const store={withAccountTransaction:async(_id,fn)=>fn(scoped)};
 const args={store,accountId:'a',roomId:'r',requestKey:'k',body:{client_message_id:'x',text:'hello'}};
 account.age_status='AGE_REVIEW';await assert.rejects(reserveRoomInputRequest(args),{code:'AGE_NOT_PASSED'});assert.equal(queries,0);
 account.age_status='AGE_PASS';const result=await reserveRoomInputRequest(args);assert.equal(result.reservation.created,true);assert.equal(result.clientActionId,'x');assert.equal(queries,3);
});
