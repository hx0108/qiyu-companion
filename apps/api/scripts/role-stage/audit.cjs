'use strict';
// This local evidence is only collected for the synthetic assessment slots.
// No message bodies, raw IDs, test credentials or user demo conversations.
const fs=require('node:fs'),path=require('node:path');
const {PostgresRepository}=require('../../src/persistence/postgres-repository');
const {stage}=require('./providers.cjs');
const fields=['characters','conversations','memory_candidates','daily_chat_usage','role_rehearsals',
  'role_rehearsal_turns','role_commits','conversation_intro_items'];
// Messages inherit their owner from conversations. Global billing tables
// are off limits to the app. Only check this account's operation receipts.
const statement='SELECT '+fields.map(t=>'(SELECT count(*)::int FROM '+t+' WHERE account_id=$1) AS '+t).join(',')+
  ",(SELECT count(*)::int FROM role_operations WHERE account_id=$1 AND payload ? 'call_reservation') AS pending_reservations"+
  ",(SELECT count(*)::int FROM messages JOIN conversations USING(conversation_id) WHERE conversations.account_id=$1) AS messages"+
  ",(SELECT count(*)::int FROM messages m JOIN conversations c USING(conversation_id) WHERE c.account_id=$1 AND m.actor='ASSISTANT' AND m.ai_generated AND m.deleted_at IS NULL) AS formal_ai"+
  ",(SELECT count(*)::int FROM conversation_intro_items WHERE account_id=$1 AND payload->>'source_kind'='CARRIED') AS carried";
async function check(db,user,phase,mode){
  const client=await db.pool.connect();
  const repo=new PostgresRepository(client);
  try{
    await repo.beginAccountScope(user.account_id,'off',{readOnly:true});
    const {rows:[counts]}=await client.query(statement,[user.account_id]);
    await repo.commit();
    fs.appendFileSync(path.join(stage,mode+'-audit.jsonl'),JSON.stringify({at:Date.now(),slot:user.slot,phase,...counts})+'\n');
  }catch(e){await repo.rollback();throw e;}finally{client.release();}
}
function observe(db,user,req,res,mode){
  if(!user || user.slot<=12 || user.slot>76&&user.slot<89)return;
  const pathname=req.url.split('?')[0];
  let phase;
  if(req.method==='GET'&&/^\/api\/v1\/role-rehearsals\/[\w-]+$/.test(pathname))phase='trial';
  if(req.method==='POST'&&pathname.endsWith('/commit'))phase='commit';
  if(req.method==='GET'&&pathname.endsWith('/messages'))phase='formal';
  if(!phase)return;
  res.once('finish',()=>{
    if(res.statusCode>=200&&res.statusCode<300)
      void check(db,user,phase,mode).catch(e=>console.error('STAGE_AUDIT_FAILURE',String(e.code||'UNKNOWN').slice(0,8)));
  });
}
module.exports={observe};
