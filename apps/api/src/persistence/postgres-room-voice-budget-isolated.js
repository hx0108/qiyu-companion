'use strict';
// Test-only synthetic database adapter. It does not authorize real spending.
function createIsolatedRoomVoiceBudget() {
 async function check(store) {
  if(process.env.NODE_ENV!=='test'||!store.client)throw Error('ROOM_VOICE_SYNTHETIC_BUDGET_ONLY');
  const r=await store.client.query('SELECT current_database() AS db, current_user AS role');
  if(!/^qiyu_budget_func_test(?:_[a-z0-9]+)?$/.test(r.rows[0].db)||!['synthetic_budget_app','qiyu_app'].includes(r.rows[0].role))throw Error('ROOM_VOICE_SYNTHETIC_BUDGET_ONLY');
 }
 return {
  async reserve(store,{requestId,kind}) {await check(store);await store.client.query('SELECT public.room_voice_budget_reserve($1,$2)',[requestId,kind]);},
  async settle(store,{requestId,notStarted}) {await check(store);await store.client.query('SELECT public.room_voice_budget_settle($1,$2)',[requestId,Boolean(notStarted)]);}
 };
}
module.exports={createIsolatedRoomVoiceBudget};
