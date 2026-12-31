'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.resolve(__dirname, '../../web/app.js'), 'utf8');
const decision=source.match(/function noteMemoryDecision\(response\) \{[\s\S]*?\n\}/);
assert.ok(decision,'load the actual memory decision handler used by synchronous and live replies');
const code = decision[0]+'\n'+source.slice(source.indexOf('async function sendMessage(form)'), source.indexOf('async function resumeInteraction()'));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return {promise, resolve}; };
function fixture(api, consumeSseStream = async () => {}) {
  const state = {character:{character_id:'a'}, conversation:{conversation_id:'ca',character_id:'a'},messages:[],candidates:[]};
  const effects = [];
  const context = {state, api, consumeSseStream, characterId:()=>state.character.character_id, bearerToken:()=> 'account-a',
    ensureConversation:async()=>state.conversation, primeMessageAudioContext(){}, setBusy:v=>effects.push(['busy',v]),
    uuid:()=> 'key', autosizeMessageInput(){}, render:()=>effects.push(['render']), prewarmLatestMessageAudio:()=>effects.push(['audio']),
    refreshMemoryAndAssets:async()=>effects.push(['memory']), pendingMemoryCandidates:()=>[], unwrap:(p,k)=>p[k],
    setToast:()=>effects.push(['toast']), serverMessage:()=> 'error'};
  vm.createContext(context);vm.runInContext(code,context);
  const form={elements:{message:{value:'hello'}}};
  const switchCharacter=()=>{state.character={character_id:'b'};state.conversation={conversation_id:'cb',character_id:'b'};state.messages=[];};
  return {state,effects,form,switchCharacter,send:()=>context.sendMessage(form)};
}
test('late synchronous reply cannot populate another character or clear its busy state',async()=>{
  const response=deferred(), entered=deferred();
  const f=fixture(async url=>{assert.equal(url,'/conversations/ca/messages');entered.resolve();return response.promise;});
  const sending=f.send();await entered.promise;f.switchCharacter();
  response.resolve({user_message:{text:'hello'},assistant_message:{text:'reply'}});await sending;
  assert.equal(f.state.messages.length,0);assert.deepEqual(f.effects,[['busy',true]]);assert.equal(f.form.elements.message.value,'hello');
});
test('late persisted live reply cannot prewarm audio or replace another conversation',async()=>{
  const final=deferred(), entered=deferred();
  const f=fixture(async url=>{
    if(url.startsWith('/conversations/'))return {status:'ACCEPTED',user_message:{text:'hello'},stream:{mode:'live',stream_url:'/stream'}};
    assert.equal(url,'/messages/reply-a');entered.resolve();return final.promise;
  },async(_,chunk)=>chunk('message.completed',{message_id:'reply-a'}));
  const sending=f.send();await entered.promise;f.switchCharacter();const before=f.effects.length;
  final.resolve({message:{text:'reply'}});await sending;
  assert.equal(f.state.messages.length,0);assert.equal(f.effects.length,before);
});
test('current synchronous reply still displays and releases busy state',async()=>{
  const f=fixture(async()=>({user_message:{text:'hello'},assistant_message:{text:'reply'}}));await f.send();
  assert.deepEqual(f.state.messages.map(m=>m.text),['hello','reply']);assert.deepEqual(f.effects.at(-1),['busy',false]);
});

test('late conversation creation cannot overwrite a newer conversation or login', async()=>{
  for (const change of ['conversation','account','character']) {
    const response=deferred();let token='original';
    const state={character:{character_id:'a'},conversation:null,messages:[]};
    const context={state,characterId:()=>state.character.character_id,conversationId:()=>state.conversation?.conversation_id,
      bearerToken:()=>token,api:()=>response.promise,uuid:()=> 'key',unwrap:(p,k)=>p[k]};
    vm.createContext(context);
    vm.runInContext(source.slice(source.indexOf('async function ensureConversation()'),source.indexOf('async function consumeSseStream')),context);
    const pending=context.ensureConversation();
    if(change==='conversation')state.conversation={conversation_id:'new',character_id:'a'};
    if(change==='account')token='new-login';
    if(change==='character')state.character={character_id:'a'}; // switched away and back, new selection object
    const expected=state.conversation;
    response.resolve({conversation:{conversation_id:'old',character_id:'a'}});
    await assert.rejects(pending,/角色会话不匹配/);
    assert.equal(state.conversation,expected);
  }
});

test('world state, reference image and timeline loads cannot overwrite a new selection', async()=>{
 for(const [start,end,name] of [
  ['async function refreshWorldState()','async function setTimelineFilter','refreshWorldState'],
  ['async function restoreReferenceImage()','async function bootstrap','restoreReferenceImage'],
  ['async function setTimelineFilter(','async function reviseTimelineAsset','setTimelineFilter'],
 ]) {
  const response=deferred();const paths=[];const effects=[];
  const state={character:{character_id:'a'},worldState:null,referenceImageAsset:null,timeline:[]};
  const context={state,characterId:()=>state.character.character_id,bearerToken:()=> 'token',api:url=>{paths.push(url);return response.promise;},unwrap:(p,k)=>p[k],setBusy:v=>effects.push(v),setToast:()=>effects.push('toast')};
  vm.createContext(context);vm.runInContext(source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start))),context);
  const pending=context[name]('all');state.character={character_id:'b'};
  response.resolve({world_state:{private:'a'},media_assets:[{asset_id:'a'}],entries:[{character_id:'a'}]});await pending;
  assert.equal(state.worldState,null);assert.equal(state.referenceImageAsset,null);assert.equal(state.timeline.length,0);
  if(name==='setTimelineFilter'){assert.ok(paths[0].includes('character_id=a'));assert.deepEqual(effects,[true]);}
 }
});
test('late restored history cannot overwrite a newly selected conversation',async()=>{
 const history=deferred(),entered=deferred();const state={character:null,conversation:null,messages:[]};
 const context={state,bearerToken:()=> 'token',characterId:()=>state.character?.character_id,conversationId:()=>state.conversation?.conversation_id,
  unwrap:(p,k)=>p[k],refreshWorldState:async()=>{},restoreReferenceImage:async()=>{},
  api:async url=>{if(url==='/characters')return {characters:[{character_id:'a',status:'ACTIVE'}]};if(url==='/conversations')return {conversations:[{conversation_id:'ca',character_id:'a',status:'OPEN'}]};entered.resolve();return history.promise;}};
 vm.createContext(context);vm.runInContext(source.slice(source.indexOf('async function restoreSession()'),source.indexOf('async function refreshTrialFeedback()')),context);
 const pending=context.restoreSession();await entered.promise;
 state.character={character_id:'b'};state.conversation={conversation_id:'cb'};const messages=[{text:'b'}];state.messages=messages;
 history.resolve({messages:[{text:'private-a'}]});await pending;assert.equal(state.messages,messages);
});

test('late ASR creation and confirmation cannot fill another character draft',async()=>{
 for(const name of ['createAsrJob','confirmAsrTranscript']) {
  const response=deferred(),entered=deferred();const effects=[];
  const state={character:{character_id:'a'},conversation:{conversation_id:'ca'},asrFile:{file:'audio',mimeType:'audio/wav'},asrJob:{job_id:'ja'},asrEdit:'a words',pendingTranscript:''};
  const context={state,bearerToken:()=> 'token',conversationId:()=>state.conversation.conversation_id,ensureConversation:async()=>state.conversation,
   base64Audio:async()=> 'encoded',uuid:()=> 'key',setBusy:v=>effects.push(v),setToast:()=>effects.push('toast'),serverMessage:()=> 'error',api:async()=>{entered.resolve();return response.promise;}};
  vm.createContext(context);vm.runInContext(source.slice(source.indexOf('async function createAsrJob()'),source.indexOf('async function deleteFailedAsrInput()')),context);
  const pending=context[name]();await entered.promise;state.character={character_id:'b'};state.conversation={conversation_id:'cb'};
  const input={file:'new'};state.asrFile=input;state.asrJob=null;
  response.resolve({asr_job:{job_id:'ja',state:'COMPLETED',transcript:{text:'private-a',state:'PENDING_CONFIRMATION'}}});await pending;
  assert.equal(state.pendingTranscript,'');assert.equal(state.asrJob,null);assert.equal(state.asrFile,input);assert.deepEqual(effects,[true]);
 }
});

test('character switch retains separate drafts and clears the previous view and audio',async()=>{
 const a={character_id:'a',status:'ACTIVE'},b={character_id:'b',status:'ACTIVE'};
 const input={value:'draft-a'},effects=[];
 const state={character:a,characters:[a,b],characterDrafts:new Map([['b',{text:'draft-b'}]]),messages:[{text:'private-a'}],contextImageAsset:{asset_id:'image-a'},contextImagePreviewUrl:'blob:a',pendingTranscript:'',asrFile:null,
 messageAudioStream:{controller:{abort:()=>effects.push('abort')},player:{stopAll:()=>effects.push('stop')}}};
 const context={state,callClient:null,app:{querySelector:()=>input,querySelectorAll:()=>[{pause:()=>effects.push('pause')}]},
 characterId:()=>state.character.character_id,bearerToken:()=> 'token',setToast:()=>{},render:()=>{},setBusy:v=>state.busy=v,
 loadSelectedCharacterSession:async()=>effects.push('load')};
 vm.createContext(context);vm.runInContext(source.slice(source.indexOf('async function switchCharacter('),source.indexOf('async function refreshTrialFeedback()')),context);
 await context.switchCharacter('b');assert.equal(state.character,b);assert.equal(state.messages.length,0);assert.equal(input.value,'draft-b');assert.equal(state.contextImageAsset,null);assert.equal(state.busy,false);
 assert.deepEqual(effects,['pause','abort','stop','load']);assert.equal(state.characterDrafts.get('a').text,'draft-a');
 await context.switchCharacter('a');assert.equal(input.value,'draft-a');assert.equal(state.contextImageAsset.asset_id,'image-a');
 context.callClient={};await context.switchCharacter('b');assert.equal(state.character,a);
});

test('late image upload and removal preserve the new character attachment',async()=>{
 for(const name of ['uploadContextImage','removePendingContextImage']) {
  const response=deferred(),entered=deferred();const effects=[];
  const state={character:{character_id:'a'},conversation:{conversation_id:'ca'},contextImageAsset:{asset_id:'a'},contextImagePreviewUrl:'blob:a'};
  const context={state,CONTEXT_IMAGE_MAX_BYTES:1000,bearerToken:()=> 'token',conversationId:()=>state.conversation.conversation_id,
   ensureConversation:async()=>state.conversation,downscaleContextImage:async file=>file,uuid:()=> 'key',btoa:()=> 'encoded',
   setBusy:v=>effects.push(v),setToast:()=>effects.push('toast'),URL:{revokeObjectURL:()=>effects.push('revoke'),createObjectURL:()=> 'blob:old'},
   api:async()=>{entered.resolve();return response.promise;}};
  vm.createContext(context);vm.runInContext(source.slice(source.indexOf('async function uploadContextImage('),source.indexOf('async function deleteAttachedContextImage')),context);
  const pending=context[name]({type:'image/png',size:1,arrayBuffer:async()=>new Uint8Array([1]).buffer});await entered.promise;
  state.character={character_id:'b'};state.conversation={conversation_id:'cb'};const asset={asset_id:'b'};state.contextImageAsset=asset;state.contextImagePreviewUrl='blob:b';
  response.resolve({media_asset:{asset_id:'old',state:'AVAILABLE'}});await pending;
  assert.equal(state.contextImageAsset,asset);assert.equal(state.contextImagePreviewUrl,'blob:b');assert.deepEqual(effects,name==='removePendingContextImage'?[true,'revoke']:[true]);
 }
});
test('late hangup history cannot replace another character conversation',async()=>{
 const response=deferred(),entered=deferred();const state={character:{character_id:'a'},conversation:{conversation_id:'ca'},call:{}};
 const context={state,callClient:{hangup:async()=>({end_reason:'USER'})},callTimerTimer:null,window:{clearInterval(){}},
 bearerToken:()=> 'token',conversationId:()=>state.conversation.conversation_id,render(){},setToast(){},unwrap:(p,k)=>p[k],
 api:async()=>{entered.resolve();return response.promise;}};
 vm.createContext(context);vm.runInContext(source.slice(source.indexOf('async function hangupCall()'),source.indexOf('function renderSubscription()')),context);
 const pending=context.hangupCall();await entered.promise;state.character={character_id:'b'};state.conversation={conversation_id:'cb'};const messages=[];state.messages=messages;
 response.resolve({messages:[{text:'a-private'}]});await pending;assert.equal(state.messages,messages);
});

test('attachment deletion propagates to saved role draft only after server success',async()=>{
 for(const succeed of [true,false]) {
  let resolve,reject;const response=new Promise((yes,no)=>{resolve=yes;reject=no;});
  const original={asset_id:'image-a'};const draft={text:'keep text',contextImageAsset:original,contextImagePreviewUrl:'blob:a'};
  const state={character:{character_id:'a'},contextImageAsset:original,contextImagePreviewUrl:'blob:a',characterDrafts:new Map([['a',draft]])};
  const revoked=[];const context={state,bearerToken:()=> 'token',uuid:()=> 'key',setBusy(){},setToast(){},serverMessage:()=> 'failed',URL:{revokeObjectURL:url=>revoked.push(url)},api:()=>response};
  vm.createContext(context);vm.runInContext(source.slice(source.indexOf('async function removePendingContextImage()'),source.indexOf('async function deleteAttachedContextImage')),context);
  const pending=context.removePendingContextImage();state.character={character_id:'b'};const next={asset_id:'image-b'};state.contextImageAsset=next;state.contextImagePreviewUrl='blob:b';
  if(succeed)resolve({});else reject(Error('offline'));await pending;
  assert.equal(state.contextImageAsset,next);assert.equal(state.contextImagePreviewUrl,'blob:b');assert.equal(draft.text,'keep text');
  assert.equal(draft.contextImageAsset,succeed?null:original);assert.deepEqual(revoked,succeed?['blob:a']:[]);
 }
});

test('switching during profile rename cannot submit the old persona to the new character',async()=>{
 const response=deferred(),entered=deferred();const paths=[];
 const state={character:{character_id:'a',name:'old',version:1,persona:{}}};
 const context={state,characterId:()=>state.character.character_id,bearerToken:()=> 'token',setBusy(){},setToast(){},uuid:()=> 'key',unwrap:(p,k)=>p[k],
 personaFromForm:()=>({description:'private-a'}),api:async url=>{paths.push(url);entered.resolve();return response.promise;}};
 vm.createContext(context);vm.runInContext(source.slice(source.indexOf('async function saveCharacterProfile('),source.indexOf('function captureProfileDraft()')),context);
 const pending=context.saveCharacterProfile({elements:{character_name:{value:'renamed'}}});await entered.promise;
 const b={character_id:'b',name:'B',version:1};state.character=b;
 response.resolve({character:{character_id:'a',name:'renamed',version:2}});await pending;
 assert.equal(state.character,b);assert.deepEqual(paths,['/characters/a']);
});

test('current profile save carries the renamed version into persona update',async()=>{
 const requests=[];const state={character:{character_id:'a',name:'old',version:1,persona:{}}};
 const context={state,characterId:()=>state.character.character_id,bearerToken:()=> 'token',setBusy:v=>state.busy=v,setToast(){},uuid:()=> 'key',unwrap:(p,k)=>p[k],
 personaFromForm:()=>({description:'new'}),refreshWorldState:async()=>{},api:async(url,options)=>{requests.push({url,body:options.body});return {character:{character_id:'a',name:'renamed',version:requests.length+1,persona:options.body.persona}};}};
 vm.createContext(context);vm.runInContext(source.slice(source.indexOf('async function saveCharacterProfile('),source.indexOf('function captureProfileDraft()')),context);
 await context.saveCharacterProfile({elements:{character_name:{value:'renamed'}}});
 assert.deepEqual(requests.map(r=>r.url),['/characters/a','/characters/a/persona-versions']);assert.equal(requests[1].body.expected_version,2);assert.equal(state.character.version,3);assert.equal(state.busy,false);
});

test('character picker exposes only active roles and escapes names with current indication',()=>{
 const context={state:{characters:[{character_id:'a',status:'ACTIVE',name:'old'},{character_id:'b',status:'ACTIVE',name:'B'},{character_id:'c',status:'ARCHIVED',name:'hidden'}],character:{character_id:'a',status:'ACTIVE',name:'<A>'}},characterId:()=> 'a',prototypeIcon:()=>'',escapeHtml:v=>String(v).replaceAll('<','&lt;').replaceAll('>','&gt;')};
 vm.createContext(context);vm.runInContext(source.slice(source.indexOf('function renderCharacterPicker()'),source.indexOf('function closeCharacterPicker()')),context);
 const html=context.renderCharacterPicker();assert.match(html,/role="dialog"/);assert.match(html,/aria-pressed="true"/);assert.match(html,/&lt;A&gt;/);assert.doesNotMatch(html,/hidden|>old</);assert.equal((html.match(/data-action="select-character"/g)||[]).length,2);
});

test('late profile reads and persona restore do not replace another role or navigate its page',async()=>{
 for(const [name,end] of [['openCharacterProfile','async function savePreferences('],['openPersonaVersions','async function restorePersonaVersion('],['restorePersonaVersion','async function submitPersonaVersionFeedback(']]) {
  const response=deferred(),entered=deferred();const effects=[];
  const state={character:{character_id:'a',persona_restore_supported:true},personaRestore:{version:1,expectedVersion:2},route:'chat',preferences:null};
  const context={state,characterId:()=>state.character.character_id,bearerToken:()=> 'token',setBusy:v=>effects.push(v),setToast:()=>effects.push('toast'),uuid:()=> 'key',unwrap:(p,k)=>p[k],api:async()=>{entered.resolve();return response.promise;}};
  vm.createContext(context);const start=source.indexOf('async function '+name+'(');vm.runInContext(source.slice(start,source.indexOf(end,start)),context);
  const pending=context[name]({elements:{restore_reason:{value:'synthetic reason'}}});await entered.promise;
  const b={character_id:'b'};state.character=b;state.personaRestore=null;response.resolve({character:{character_id:'a'}});await pending;
  assert.equal(state.character,b);assert.equal(state.route,'chat');assert.equal(state.personaRestore,null);assert.deepEqual(effects,[true]);
 }
});

test('picker permits pending chat only for its originating character and preserves other busy gates',()=>{
 const state={busy:true,character:{character_id:'a'},chatSendOperation:null};const context={state};vm.createContext(context);
 vm.runInContext(source.slice(source.indexOf('function canOpenCharacterPicker()'),source.indexOf('function renderCharacterPicker()')),context);
 assert.equal(context.canOpenCharacterPicker(),false);
 state.chatSendOperation={character:state.character};assert.equal(context.canOpenCharacterPicker(),true);
 state.character={character_id:'b'};assert.equal(context.canOpenCharacterPicker(),false);
 state.busy=false;assert.equal(context.canOpenCharacterPicker(),true);
});
test('old send completion does not clear the new role send operation',async()=>{
 const response=deferred(),entered=deferred();const f=fixture(async()=>{entered.resolve();return response.promise;});
 const pending=f.send();await entered.promise;assert.ok(f.state.chatSendOperation);
 f.switchCharacter();const newer={character:f.state.character};f.state.chatSendOperation=newer;
 response.resolve({assistant_message:{text:'old'}});await pending;assert.equal(f.state.chatSendOperation,newer);
});

test('late live acceptance still consumes original stream and clears only the matching saved draft',async()=>{
 for(const edited of [false,true]) {
  const response=deferred(),entered=deferred();const streams=[];
  const f=fixture(async()=>{entered.resolve();return response.promise;},async url=>streams.push(url));
  const pending=f.send();await entered.promise;f.switchCharacter();
  const draft={text:edited?'new edit':'hello',contextImageAsset:null};f.state.characterDrafts=new Map([['a',draft]]);
  response.resolve({status:'ACCEPTED',user_message:{message_id:'ua'},stream:{mode:'live',stream_url:'/original-a'}});await pending;
  assert.deepEqual(streams,['/original-a']);assert.equal(draft.text,edited?'new edit':'');assert.equal(f.state.messages.length,0);assert.deepEqual(f.effects,[['busy',true]]);
 }
});

test('returned original conversation refreshes on completion and rejects a switch during history fetch',async()=>{
 for(const switched of [false,true]) {
  const response=deferred();let reads=0,renders=0;
  const state={character:{character_id:'a'},conversation:{conversation_id:'ca'},messages:[],busy:false,route:'chat'};
  const context={state,bearerToken:()=> 'token',api:()=>{reads++;return response.promise;},unwrap:(p,k)=>p[k],render:()=>renders++,setToast(){}};
  vm.createContext(context);vm.runInContext(source.slice(source.indexOf('async function refreshReturnedConversation('),source.indexOf('async function resumeInteraction()')),context);
  const pending=context.refreshReturnedConversation({conversation_id:'ca'},'token');assert.equal(reads,1);
  if(switched){state.character={character_id:'b'};state.conversation={conversation_id:'cb'};}
  response.resolve({messages:[{text:'final-a'}]});await pending;
  assert.equal(state.messages.length,switched?0:1);assert.equal(renders,switched?0:1);
 }
});

test('busy completion queues a conversation refresh and idle transition consumes it',async()=>{
 const state={character:{character_id:'a'},conversation:{conversation_id:'ca'},messages:[],busy:true,route:'chat',pendingConversationRefresh:new Map()};
 let reads=0;let finished;const done=new Promise(resolve=>finished=resolve);
 const context={state,bearerToken:()=> 'token',api:async()=>{reads++;return {messages:[{text:'final'}]};},unwrap:(p,k)=>p[k],app:{setAttribute(){}},render:()=>{if(state.messages.length)finished();},setToast(){}};
 vm.createContext(context);
 vm.runInContext(source.slice(source.indexOf('function rememberConversationFailure('),source.indexOf('async function refreshReturnedConversation(')),context);
 const start=source.indexOf('function setBusy(');vm.runInContext(source.slice(start,source.indexOf('\n}',start)+2),context);
 vm.runInContext(source.slice(source.indexOf('async function refreshReturnedConversation('),source.indexOf('async function resumeInteraction()')),context);
 await context.refreshReturnedConversation({conversation_id:'ca'},'token');assert.equal(reads,0);assert.equal(state.pendingConversationRefresh.size,1);
 context.setBusy(false);await done;assert.equal(reads,1);assert.equal(state.pendingConversationRefresh.size,0);assert.equal(state.messages[0].text,'final');
});

test('background failure notice appears only in the original conversation and login',()=>{
 let token='original';const shown=[];const state={conversation:{conversation_id:'b'},route:'chat',busy:false};
 const context={state,bearerToken:()=>token,setToast:text=>shown.push(text)};vm.createContext(context);
 vm.runInContext(source.slice(source.indexOf('function rememberConversationFailure('),source.indexOf('async function refreshReturnedConversation(')),context);
 context.rememberConversationFailure({conversation_id:'a'},token);context.showConversationNotice();assert.equal(shown.length,0);
 state.conversation={conversation_id:'a'};token='other';context.showConversationNotice();assert.equal(shown.length,0);
 token='original';state.busy=true;context.showConversationNotice();assert.equal(shown.length,0);
 state.busy=false;context.showConversationNotice();assert.equal(shown.length,1);context.showConversationNotice();assert.equal(shown.length,1);
});
