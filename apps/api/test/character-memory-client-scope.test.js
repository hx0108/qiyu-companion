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

const emailWeb=fs.readFileSync(path.resolve(__dirname,'../../../development/.email-release/candidate/apps/web/app.js'),'utf8');
for (const [profile,source] of [['web',web],['email',emailWeb]]) {
  function fixture(api) {
    const state={route:'assets',timelineFilter:'all',candidates:[],assets:[],timeline:[],homeEvents:[]};
    const ctx=vm.createContext({state,characterId:()=> 'role',bearerToken:()=> 'token',api,unwrap:(v,k)=>v[k],
      loadMemoryThreads:async()=>{},refreshDeletionJob:async()=>{},serverMessage:()=> 'failed',setToast(){},render(){}});
    vm.runInContext(source.slice(source.indexOf('async function refreshMemoryAndAssets()'),source.indexOf('async function loadMemoryThreads')),ctx);
    return ctx;
  }
  const snapshot=id=>{
    const rows=id?[{character_id:'role',asset_id:id,entry_type:'LIFE_EVENT'}]:[];
    return {assets:rows,entries:rows,candidates:rows};
  };
  test(profile+' T20 an older read of the same character cannot refill a deleted memory after a newer read',async()=>{
    let done,requests=0;
    const delayed=new Promise(resolve=>done=resolve);
    const ctx=fixture(async()=>++requests<=3?delayed:snapshot(null));
    const old=ctx.refreshMemoryAndAssets();
    await ctx.refreshMemoryAndAssets();
    done(snapshot('removed'));
    await old;
    for(const field of ['assets','timeline','candidates','homeEvents'])assert.equal(ctx.state[field].length,0,field);
  });
  test(profile+' T20 entering memories discards cached text even if reloading fails',async()=>{
    let receiptReads=0,errors=0;
    const ctx=fixture(async()=>{throw Error('offline');});
    ctx.refreshDeletionJob=async latest=>{assert.equal(latest,true);receiptReads++;};
    ctx.setToast=()=>errors++;
    for(const field of ['assets','timeline','candidates','homeEvents'])ctx.state[field]=snapshot('removed').assets;
    ctx.state.memoryThreads={roleId:'role',threads:[{id:'removed'}]};
    const opening=ctx.refreshMemoryPage();
    for(const field of ['assets','timeline','candidates','homeEvents'])assert.equal(ctx.state[field].length,0,field);
    await opening;
    assert.equal(ctx.state.memoryThreads,null);
    assert.equal(receiptReads,1);
    assert.equal(errors,1);
  });
}
