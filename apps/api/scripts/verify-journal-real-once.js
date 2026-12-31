'use strict';
const {randomUUID}=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const {buildEnvironment}=require('./start-local-real-interactions');
const {createApp}=require('../src/app'),{DevelopmentStore}=require('../src/domain/store');
const {createTencentTextModeratorFromEnvironment}=require('../src/providers/tencent-moderation-adapter');
const {createQwenInteractionProviders}=require('../src/providers/qwen-interaction-provider');
async function main({environment,fetchImpl,once=process.argv.includes('--once')}={}){
 if(!once)throw Error('EXPLICIT_ONCE_REQUIRED');
 const env=environment||buildEnvironment(fs.readFileSync(path.resolve(__dirname,'../../../.env'),'utf8'));Object.assign(process.env,{NODE_ENV:'development',QIYU_JOURNAL:'enabled'});
 const moderate=createTencentTextModeratorFromEnvironment(env,{fetchImpl});if(!moderate)throw Error('MODERATOR_UNAVAILABLE');
 const providers=createQwenInteractionProviders(env,{moderateText:moderate,fetchImpl});if(!providers?.journal)throw Error('GENERATOR_UNAVAILABLE');
 const stages={generator:'NOT_STARTED',moderation:'NOT_STARTED'};
 for(const [name,key] of [['generator','generator'],['moderator','moderation']]){const original=providers.journal[name];providers.journal[name]=async(...args)=>{stages[key]='STARTED';try{const value=await original(...args);stages[key]='RETURNED';return value;}catch(error){stages[key]='FAILED_OR_UNKNOWN';throw error;}};}
 const store=new DevelopmentStore(),account=store.accounts.get('acct_dev_alice');account.age_status='AGE_PASS';account.required_notice.state='DISPLAYED'; account.required_notice.displayed_at=new Date().toISOString();
 const server=createApp({store,interactionProviders:providers});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 try{
  const base=`http://127.0.0.1:${server.address().port}/api/v1`;let seq=0;
  async function req(p,body){const r=await fetch(base+p,{method:body?'POST':'GET',headers:{authorization:'Bearer dev-alice-token','content-type':'application/json','idempotency-key':`synthetic-${++seq}-${randomUUID()}`},body:body?JSON.stringify(body):undefined});const v=await r.json();if(!r.ok)throw Error(`HTTP_${r.status}_${v.error?.code||'UNKNOWN'}`);return v;}
  const character=(await req('/characters',{name:'合成角色'})).character;store.conversations.set('synthetic-conversation',{conversation_id:'synthetic-conversation',account_id:account.account_id,character_id:character.character_id});store.messages.set('synthetic-message',{message_id:'synthetic-message',conversation_id:'synthetic-conversation',actor:'USER',text:'今天参观了公园。',source_version:'1'});
  const accepted=await req('/journal-entries',{character_id:character.character_id,domain:'PRIVATE_REAL',source_ids:[{source_type:'MESSAGE',source_id:'synthetic-message'}]});let job;
  for(let i=0;i<60;i++){job=(await req(`/companion-jobs/${accepted.job_id}`)).job;if(!['PENDING','RUNNING'].includes(job.state))break;await new Promise(r=>setTimeout(r,1000));}
  if(job?.state!=='COMPLETED')throw Error(`JOB_${job?.state||'UNKNOWN'}_${job?.error_code||'NONE'}`);
  const result=await req(`/journal-entries/${job.result_entry_id}`);if(!result.entry?.paragraphs?.length)throw Error('EMPTY_RESULT');
  const provider = env.QWEN_BASE_URL === 'https://api.deepseek.com' ? 'DeepSeek' : 'Qwen';
  console.log(JSON.stringify({status:'COMPLETED',provider,moderation:'Tencent',paragraphs:result.entry.paragraphs.length,storage:'isolated-memory',billing:'unverified'}));
 }catch(error){error.diagnostics={...stages};throw error;}finally{await server.interactionRuntime.drain();server.closeAllConnections();await new Promise(r=>server.close(r));}
}
if(require.main===module)main().catch(e=>{const candidate=String(e.code||e.message||'UNKNOWN');const code=/^(?:HTTP_\d{3}_[A-Z0-9_]+|JOB_[A-Z0-9_]+|[A-Z][A-Z0-9_]{0,80})$/.test(candidate)?candidate:'UNCLASSIFIED';console.error(JSON.stringify({status:'FAILED',code,...(e.diagnostics?{stages:e.diagnostics}:{})}));process.exitCode=1;});
module.exports={main};
