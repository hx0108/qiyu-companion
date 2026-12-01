'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.resolve(__dirname,'../../web/app.js'),'utf8');
function load(context,start,end){vm.createContext(context);vm.runInContext(source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start))),context);return context;}
test('creation retains original role composer and starts a cancellable flow',()=>{
 const state={route:'chat',characterDrafts:new Map(),pendingTranscript:'',contextImageAsset:{asset_id:'a'}};
 const c=load({state,characterId:()=> 'a',app:{querySelector:()=>({value:'unsent'})},render(){}},'function beginCharacterCreation()','function clearArchivedCharacterView()');
 c.beginCharacterCreation();assert.equal(state.characterDrafts.get('a').text,'unsent');assert.equal(state.characterCreationOrigin,'chat');assert.equal(state.route,'character');
});
test('creation draft preserves text and rights checkbox',()=>{
 const state={route:"character"};const c=load({state,app:{querySelector:()=>({querySelectorAll:()=>[{name:'character_name',value:'A',checked:false},{name:'rights_confirmed',value:'on',checked:true}]})}},'function captureCharacterCreationDraft()','function beginCharacterCreation()');
 c.captureCharacterCreationDraft();assert.equal(state.characterCreationDraft.character_name.value,'A');assert.equal(state.characterCreationDraft.rights_confirmed.checked,true);
});
test('last archived role removes private view data and stops playback',()=>{
 const effects=[];const state={character:{},conversation:{},messages:[{}],assets:[{}],contextImageAsset:{},pendingTranscript:'private',messageAudioStream:{controller:{abort:()=>effects.push('abort')},player:{stopAll:()=>effects.push('stop')}}};
 const c=load({state,app:{querySelectorAll:()=>[{pause:()=>effects.push('pause')}]}},'function clearArchivedCharacterView()','async function refreshCharacterManagement()');
 c.clearArchivedCharacterView();assert.equal(state.character,null);assert.equal(state.messages.length,0);assert.equal(state.assets.length,0);assert.equal(state.pendingTranscript,'');assert.equal(state.contextImageAsset,null);assert.deepEqual(effects,['abort','stop','pause']);
});

test('lifecycle cancellation and server failure preserve selected character and use its version',async()=>{
 for(const allowed of [false,true]){
  const character={character_id:'a',status:'ACTIVE',version:7};const state={characters:[character],character,characterManagement:{lifecycle_enabled:true}};const calls=[],toasts=[];
  const c=load({state,callClient:null,window:{confirm:()=>allowed},bearerToken:()=> 'token',characterId:()=>state.character?.character_id,uuid:()=> 'key',setBusy:v=>state.busy=v,setToast:v=>toasts.push(v),serverMessage:e=>e.message,api:async(url,options)=>{calls.push({url,options});throw Error('VERSION_CONFLICT');}},'async function manageCharacterLifecycle(','function renderCharacterPicker()');
  await c.manageCharacterLifecycle('a','archive');assert.equal(state.character,character);assert.equal(calls.length,allowed?1:0);
  if(allowed){assert.equal(calls[0].options.body.expected_version,7);assert.deepEqual(toasts,['VERSION_CONFLICT']);assert.equal(state.busy,false);}
 }
});
test('archiving last active role retains management access and restoring enters the restored role',async()=>{
 const character={character_id:'a',status:'ACTIVE',version:1};const state={characters:[character],character,characterManagement:{lifecycle_enabled:true}};const switched=[];
 const c=load({state,callClient:null,window:{confirm:()=>true},bearerToken:()=> 'token',characterId:()=>state.character?.character_id,uuid:()=> 'key',setBusy:v=>state.busy=v,setToast(){},api:async()=>{},refreshCharacterManagement:async()=>{state.characters=[{...character,status:'ARCHIVED'}];},clearArchivedCharacterView:()=>state.character=null,switchCharacter:async id=>switched.push(id)},'async function manageCharacterLifecycle(','function renderCharacterPicker()');
 await c.manageCharacterLifecycle('a','archive');assert.equal(state.route,'character');assert.equal(state.characterPickerOpen,true);
 c.refreshCharacterManagement=async()=>{state.characters=[character];};await c.manageCharacterLifecycle('a','restore');assert.deepEqual(switched,['a']);assert.equal(state.characterPickerOpen,false);
});

test('deletion requires confirmation and submits the impact version',async()=>{
 for(const confirmed of [false,true]){
  const state={characters:[{character_id:'a',name:'A'}],characterManagement:{lifecycle_enabled:true}},calls=[],toasts=[];
  const counts={conversations:1,messages:2,journals:0,activities:0,media_assets:0,referencing_journals:0,active_share_grants:0};
  const c=load({state,callClient:null,window:{confirm:()=>confirmed},bearerToken:()=> 'token',characterId:()=>null,uuid:()=> 'key',setBusy:v=>state.busy=v,setToast:v=>toasts.push(v),serverMessage:e=>e.message,refreshCharacterManagement:async()=>{},api:async(url,options)=>{calls.push({url,options});return options?{}:{impact:{expected_version:7,counts}};}},'async function requestCharacterDeletion(','function renderCharacterPicker()');
  await c.requestCharacterDeletion('a');assert.equal(calls.length,confirmed?2:1);assert.equal(state.busy,false);
  if(confirmed){assert.equal(calls[1].options.body.expected_version,7);assert.equal(calls[1].options.body.confirm,true);assert.match(toasts[0],/待完成/);}
 }
});
test('deletion failures release busy state and preserve the selected role',async()=>{
 for(const failure of ['VERSION_CONFLICT','NETWORK_ERROR']){
  const character={character_id:'a',name:'A'},state={characters:[character],character,characterManagement:{lifecycle_enabled:true}},toasts=[];
  const counts={conversations:1,messages:2,journals:0,activities:0,media_assets:0,referencing_journals:0,active_share_grants:0};
  const c=load({state,callClient:null,window:{confirm:()=>true},bearerToken:()=> 'token',characterId:()=> 'a',uuid:()=> 'key',setBusy:v=>state.busy=v,setToast:v=>toasts.push(v),serverMessage:e=>e.message,refreshCharacterManagement:async()=>{throw Error('unexpected refresh');},api:async(url,options)=>{if(options)throw Error(failure);return {impact:{expected_version:7,counts}};}},'async function requestCharacterDeletion(','function renderCharacterPicker()');
  await c.requestCharacterDeletion('a');assert.equal(state.character,character);assert.equal(state.busy,false);assert.deepEqual(toasts,[failure]);
 }
});
