'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const vm=require('node:vm');const fs=require('node:fs');const path=require('node:path');
const web=fs.readFileSync(path.resolve(__dirname,'../../web/app.js'),'utf8');
const api=fs.readFileSync(path.resolve(__dirname,'../src/app.js'),'utf8');
test('character read filters preserve account-wide and archived reads but reject foreign or deleted characters',()=>{
 const scope=vm.runInNewContext(api.slice(api.indexOf('function filterCharacterRead('),api.indexOf('function ownCandidates('))+'\nfilterCharacterRead',{
 ownCharacter:(store,account,id)=>{const c=store.characters.get(id);if(!c||c.account_id!==account)throw Error('not found');return c;},apiError:()=>Error('not found')});
 const store={characters:new Map([['a',{account_id:'owner',status:'ARCHIVED'}],['b',{account_id:'other'}],['d',{account_id:'owner',status:'DELETED'}]])};
 const rows=[{character_id:'a'},{character_id:'b'}];
 assert.equal(scope(store,'owner',new URL('http://local/'),rows),rows);
 assert.deepEqual(scope(store,'owner',new URL('http://local/?character_id=a'),rows),[rows[0]]);
 for(const id of ['b','d','missing'])assert.throws(()=>scope(store,'owner',new URL('http://local/?character_id='+id),rows),/not found/);
});
test('memory refresh requests explicit character and discards responses after switching',async()=>{
 let finish;const pending=new Promise(r=>finish=r);const paths=[];let role='a';
 const state={timelineFilter:'all',candidates:[],assets:[],timeline:[]};
 const context={state,characterId:()=>role,bearerToken:()=> 'token',api:async url=>{paths.push(url);return pending;},unwrap:(v,k)=>v[k]};
 vm.createContext(context);vm.runInContext(web.slice(web.indexOf('async function refreshMemoryAndAssets()'),web.indexOf('async function loadMemoryThreads')),context);
 const task=context.refreshMemoryAndAssets();role='b';finish({candidates:[{character_id:'a'}],assets:[{}],entries:[{}]});await task;
 assert.equal(paths.length,3);assert.ok(paths.every(p=>p.includes('character_id=a')));assert.equal(state.candidates.length,0);assert.equal(state.assets.length,0);assert.equal(state.timeline.length,0);
});
