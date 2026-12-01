'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync(require('node:path').resolve(__dirname,'../../web/app.js'),'utf8');
const code=source.slice(source.indexOf('async function ensureConversation()'),source.indexOf('async function consumeSseStream('));
for(const [name,expiry,renew] of [['expired','2000-01-01T00:00:00Z',true],['valid','2099-01-01T00:00:00Z',false],['legacy missing',undefined,false]])test(`call preparation ${name} conversation`,async()=>{
 const old={conversation_id:'old',character_id:'character',retention_expires_at:expiry};
 const state={conversation:old,messages:[{text:'old'}]};let requests=0;
 const ctx={state,Date,bearerToken:()=>"synthetic",characterId:()=> 'character',conversationId:()=>state.conversation?.conversation_id,uuid:()=> 'key',unwrap:p=>p.conversation,api:async(path,options)=>{requests++;assert.equal(path,'/conversations');assert.equal(options.body.character_id,'character');return {conversation:{conversation_id:'new',character_id:'character'}}}};
 vm.createContext(ctx);vm.runInContext(code,ctx);const result=await ctx.ensureConversation();
 assert.equal(result.conversation_id,renew?'new':'old');assert.equal(requests,renew?1:0);assert.equal(old.retention_expires_at,expiry);assert.equal(state.messages.length,renew?0:1);
});

