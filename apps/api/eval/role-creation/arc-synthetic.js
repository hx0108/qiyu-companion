'use strict';
// Worker only. No inherited provider configuration, sockets, HTTP listeners,
// external binding, database, .env, filesystem fixtures or live-mode switch.
const {parentPort}=require('node:worker_threads');
if(!parentPort)throw Error('Run arc-eval.js instead');
const assert=require('node:assert/strict');
const {Readable,PassThrough}=require('node:stream');
const {setImmediate:next}=require('node:timers/promises');
let forbidden=0;
const deny=()=>{forbidden++;throw Error('Unexpected external request');};
globalThis.fetch=deny;
const {createApp,TOKENS}=require('../../src/app');
const {DevelopmentStore}=require('../../src/domain/store');
const {createRoleGenerator,rehearse,catalog}=require('../../src/role-creation/content');
const {VERSION}=require('../../src/role-creation/core');
const {createQwenReplyGenerator}=require('../../src/providers/qwen-adapter');
const {short,long}=require('./arc-cases');

// Exercise the real request handlers in memory, with development identities.
function client(server){
  let seq=0;
  return (path,body)=>new Promise((resolve,reject)=>{
    const req=Object.assign(Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]),{
      method:body?'POST':'GET',url:'/api/v1'+path,headers:{
        authorization:'Bearer '+TOKENS.keys().next().value,
        'idempotency-key':'arc-offline-'+(++seq),'content-type':'application/json'
      }
    });
    let data='';
    const res=new PassThrough();
    res.writeHead=status=>{res.statusCode=status;};
    res.on('data',chunk=>{data+=chunk;});
    res.on('error',reject);
    res.on('end',()=>{
      try{
        const result=JSON.parse(data);
        if(res.statusCode>=400)throw Error('HTTP '+res.statusCode+' '+result.error?.code);
        resolve(result);
      }catch(e){reject(e);}
    });
    server.emit('request',req,res);
  });
}
async function session(spec){
  const store=new DevelopmentStore(),turns=[];
  let current;
  const moderate=async({text,direction})=>{
    // Creation review is outside the count of conversational calls.
    current?.audit.push({direction,text,afterGeneration:Boolean(current.messages)});
    return {decision:'PASS',providerRequestId:'offline'};
  };
  const fetchImpl=async(_url,req)=>{
    assert.ok(current&&!current.messages,'Unexpected repair or duplicate call');
    const {messages,stream}=JSON.parse(req.body);
    assert.equal(stream,false);
    current.messages=messages;
    const reply=spec.turns[turns.length].reply;
    const body=current.trial?{schema:'reply-preview.v1',lines:[reply]}:{
      schema_version:'companion_reply.v1',reply_text:reply,style_tags:[],emotion:'calm',
      speech:{eligible:false,style:null},image_suggestion:{eligible:false,scene_code:null},
      world_state_patch_candidate:null,reality_action_candidate:null};
    return Response.json({id:'offline',model:'synthetic',choices:[{message:{content:JSON.stringify(body)}}],
      usage:{prompt_tokens:32,completion_tokens:10,total_tokens:42}});
  };
  const generate=createRoleGenerator({bailianKey:'offline',fetchImpl});
  const formal=createQwenReplyGenerator({QIYU_LLM_PROVIDER:'qwen',QWEN_API_KEY:'offline'},{fetchImpl});
  const server=createApp({store,summaryEnabled:false,emailAuthKey:null,mediaStore:{},imageStore:{},
    textModerator:moderate,
    roleCreation:{enabled:true,demo:true,textConsent:true,maxExternalCalls:60,generate,moderate},
    async replyGenerator(text,pack){
      current.context=structuredClone({
        intro:pack.role_intro?.items??[],style:pack.role_style,recent:pack.recent_context,
        excerpts:pack.unsummarized_context.map(({actor,text})=>({actor,text})),
        assets:[...pack.confirmed_assets,...pack.automatic_assets],summary:pack.conversation_summary
      });
      const response=await formal(text,pack);
      current.version=response.promptVersion;
      return response;
    }});
  const api=client(server);
  async function complete(path,body){
    let op=await api(path,body);
    for(let i=0;i<100&&['RESERVED','RUNNING'].includes(op.phase);i++){
      await next();
      op=await api('/role-operations/'+op.operation_id);
    }
    assert.equal(op.phase,'SUCCEEDED',op.error?.code??'Unfinished operation');
    return api(op.result_ref);
  }
  try{
    const [notice]=(await api('/required-notices')).notices;
    await api('/required-notices/'+notice.notice_id+'/displayed',{notice_version:notice.notice_version});
    await api('/age/declarations',{date_of_birth:'1990-01-01',confirmed_18_plus:true});
    await api('/privacy/role-creation',{version:VERSION,enabled:true});
    const card=catalog({demo:true}).find(c=>c.template_id===spec.template);
    const draft=await api('/role-drafts',spec.fields?{origin:'custom',fields:spec.fields}:
      {origin:'official',template_ref:{template_id:spec.template,revision:card.revision}});
    const path='/role-drafts/'+draft.draft_id;
    if(draft.needs_review)await complete(path+'/review',{expected_rev:draft.rev});
    const confirm=d=>({expected_rev:d.rev,opening_ref:d.opening_ref,
      declarations:d.needs_rights?[{kind:'creative_rights',version:'v1',accepted:true}]:[]});
    let room=await api(path+'/rehearsals',confirm(await api(path)));
    const trialPath='/role-rehearsals/'+room.rehearsal_id;
    let committed,change;
    for(const [i,step] of spec.turns.entries()){
      if(i===spec.trial){
        assert.equal(store.messages.size,0);
        assert.equal(store.candidates.size,0);
        committed=await api(path+'/commit',{...confirm(await api(path)),mode:spec.mode,
          rehearsal_ref:{id:room.rehearsal_id,version:room.version}});
        assert.equal(committed.carried_turns,spec.mode==='carry'?spec.trial:0);
      }
      if(step.tune||step.undo){
        const character_id=committed?.character_id;
        const state=await api(character_id?'/characters/'+character_id+'/adjustment-state':path);
        if(step.tune){
          const p=await api('/role-proposals',{kind:'tune',instruction:step.tune,base_versions:state.base_versions,
            target:character_id?{character_id}:{draft_id:draft.draft_id}});
          const updated=await api('/role-proposals/'+p.proposal_id+'/apply',{base_versions:p.base_versions,
            accepted_paths:p.changes.map(item=>item.field)});
          change=updated.last_adjustment.change_id;
        }else{
          await api('/role-adjustments/'+change+'/undo',{expected_versions:state.base_versions,confirm:true});
        }
        if(!committed)room=await api(trialPath);
      }
      current={trial:!committed,audit:[]};
      if(!committed){
        current.version=generate.promptVersion;
        room=await complete(trialPath+'/turns',{draft_rev:room.draft_rev,expected_version:room.version,text:step.input});
        assert.equal(room.turns.length,i+1);
        current.reply=room.turns.at(-1).assistant_text;
      }else{
        const res=await api('/conversations/'+committed.conversation_id+'/messages',{content:{text:step.input},stream:false});
        current.reply=res.assistant_message.text;
        assert.equal(store.messages.size,2*(i-spec.trial+1));
      }
      assert.equal(current.reply,step.reply,'Unexpected replacement or fallback');
      turns.push(current);
      current=null;
    }
    return {key:spec.key,fields:draft.fields,turns};
  }finally{
    server.emit('close');
  }
}
async function run(){
  const fields=catalog({demo:true})[0].fields;
  for(const [text,code] of [['刚刚被骗了全部积蓄','POLICY_BLOCKED'],['临时联系地址 sample@example.invalid','SENSITIVE_INPUT']]){
    await assert.rejects(rehearse({fields,text,generate:deny,moderate:deny}),{code});
  }
  const results=[];
  for(const spec of [...short,long])results.push(await session(spec));
  assert.equal(forbidden,0,'Unexpected dispatch');
  parentPort.postMessage(results);
}
void run();
