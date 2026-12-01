'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const source = fs.readFileSync(require('node:path').resolve(__dirname,'../../web/app.js'), 'utf8');
test('live draft and repair never appear before persisted final, and provisional reply has no playback ID', async () => {
 const state={character:{character_id:"a"},conversation:{conversation_id:"c",character_id:"a"},messages:[],candidates:[],contextImageAsset:null}; const frames=[];
 const final={message_id:'final',actor:'ASSISTANT',text:'确认后的回复'};
 const context={state,characterId:()=>"a",bearerToken:()=>"synthetic",pendingMemoryCandidates:()=>[],primeMessageAudioContext(){},setBusy(){},ensureConversation:async()=>state.conversation,conversationId:()=> 'c',uuid:()=> 'key',autosizeMessageInput(){},render(){frames.push(state.messages.map(x=>({...x})))},prewarmLatestMessageAudio(){},refreshMemoryAndAssets:async()=>{},unwrap:p=>p.message,setToast(){},serverMessage:String,
 api:async(path)=>path.startsWith('/messages/')?{message:final}:{status:'ACCEPTED',stream:{mode:'live',stream_url:'/stream'}},
 consumeSseStream:async(url,emit)=>{emit('message.accepted',{assistant_message_id:'provisional'});emit('message.chunk',{text:'会被替换的草稿'});context.render();emit('message.replaced',{reason:'OOC_REPAIR'});emit('message.completed',{message_id:'final'});}};
 vm.createContext(context);vm.runInContext(source.slice(source.indexOf('async function sendMessage('),source.indexOf('async function resumeInteraction(')),context);
 await context.sendMessage({elements:{message:{value:'你好'}}});
 assert.equal(state.messages[0].text,final.text);
 assert.ok(frames.flat().every(x=>x.text!== '会被替换的草稿' && x.message_id!=='provisional'));
 assert.equal(frames.at(-1)[0].message_id,'final');
});


