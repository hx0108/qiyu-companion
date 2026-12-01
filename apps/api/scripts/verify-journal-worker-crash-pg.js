'use strict';
// Isolated synthetic database only. Kills a child after provider dispatch commits.
const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{fork}=require('node:child_process'),{Pool}=require('pg');
const {PostgresStore}=require('../src/persistence/postgres-store'),{runInteractionWorkerOnce}=require('../src/domain/interaction-worker');
const {enqueueJournalJob}=require('../src/domain/interaction-journal-jobs'),{journalSourceResolver}=require('../src/domain/interaction-journal-sources');
const url=process.env.QIYU_JOURNAL_PG_URL,parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.equal(parsed.port,'54364');assert.equal(parsed.pathname,'/qiyu_activities_test_journal');
const pool=new Pool({connectionString:url}),store=new PostgresStore({pool});
async function main(){
 if(process.argv[2]==='child'){
  const config={enabled:true,environment:'development',accountIds:[process.argv[3]],batch:1};
  await runInteractionWorkerOnce({pool,store,config,providers:{journal:{generator:async()=>{process.send('dispatched');return new Promise(()=>setInterval(()=>{},1000));},moderator:async()=>({allowed:true})}}});return;
 }
 const account=randomUUID(),character=randomUUID(),conversation=randomUUID(),message=randomUUID();
 await pool.query('INSERT INTO accounts(account_id) VALUES($1)',[account]);await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES($1)',[account]);await pool.query("INSERT INTO required_notices(account_id,type,notice_version,displayed_at) VALUES($1,'AI_IDENTITY','test',now())",[account]);
 await pool.query('INSERT INTO characters(character_id,account_id,active_persona_version) VALUES($1,$2,1)',[character,account]);await pool.query("INSERT INTO persona_versions(character_id,account_id,version,state,persona_json) VALUES($1,$2,1,'STABLE','{}')",[character,account]);
 await pool.query("INSERT INTO conversations(conversation_id,account_id,character_id,retention_expires_at) VALUES($1,$2,$3,now()+interval '1 day')",[conversation,account,character]);await pool.query("INSERT INTO messages(message_id,conversation_id,actor,content_ciphertext,retention_expires_at) VALUES($1,$2,'USER',convert_to('synthetic','UTF8'),now()+interval '1 day')",[message,conversation]);
 const job=await store.withAccountTransaction(account,s=>enqueueJournalJob(s,{accountId:account,characterId:character,sources:[{source_type:'MESSAGE',source_id:message}],sourceResolver:journalSourceResolver(s,{accountId:account,characterId:character})}),{lockMemory:true});
 const child=fork(__filename,['child',account],{stdio:['ignore','inherit','inherit','ipc']});await new Promise((resolve,reject)=>{child.once('message',resolve);child.once('error',reject);child.once('exit',()=>reject(Error('child exited before dispatch')));});
 const before=(await pool.query('SELECT state,lease_until FROM companion_jobs WHERE job_id=$1',[job.job_id])).rows[0];assert.equal(before.state,'RUNNING');child.kill();await new Promise(resolve=>child.once('exit',resolve));
 const delay=Math.max(0,new Date(before.lease_until).getTime()-Date.now()+500);await new Promise(resolve=>setTimeout(resolve,delay));
 let calls=0;const config={enabled:true,environment:'development',accountIds:[account],batch:1},providers={journal:{generator:async()=>{calls++;throw Error('unexpected generation');},moderator:async()=>({allowed:true})}};
 const first=await runInteractionWorkerOnce({pool,store,config,providers});const usage1=(await pool.query('SELECT reserved_input_tokens,billed_input_tokens FROM daily_chat_usage WHERE account_id=$1',[account])).rows;
 const second=await runInteractionWorkerOnce({pool,store,config,providers});const usage2=(await pool.query('SELECT reserved_input_tokens,billed_input_tokens FROM daily_chat_usage WHERE account_id=$1',[account])).rows;
 assert.equal(calls,0);assert.equal(first.receipts[0].state,'RECONCILED');assert.equal(second.receipts.length,0);assert.deepEqual(usage2,usage1);assert.equal(Number(usage1[0].reserved_input_tokens),0);assert.ok(Number(usage1[0].billed_input_tokens)>0);
 console.log('PASS: child killed after dispatch; expired lease reconciled once without regeneration or double settlement');
}
main().then(()=>pool.end()).catch(async e=>{console.error(e);await pool.end();process.exitCode=1;});
