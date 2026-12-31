'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createShareGrantFromBody,revokeShareGrantFromBody,listShareGrants}=require('../src/domain/companion-share-grant-api');
const valid={source_type:'MESSAGE',source_id:'source',expected_source_version:1,target_room_id:'room'};
test('authorization request rejects trusted fields and ambiguous recipients before accessing store',()=>{
 for(const body of [null,[],{...valid,state:'ACTIVE'},{...valid,account_id:'other'},{...valid,domain:'SHARED_REAL'},{...valid,target_character_id:'role'},{...valid,target_room_id:null},{...valid,expected_source_version:0},{...valid,source_id:' source'},{...valid,source_type:'MODEL_OUTPUT'}]){
  assert.throws(()=>createShareGrantFromBody({},'owner',body),{code:'INVALID_SHARE_REQUEST',status:400});
 }
 for(const body of [{expected_version:1,state:'REVOKED'},{expected_version:'1'},{}])assert.throws(()=>revokeShareGrantFromBody({},'owner','grant',body),{code:'INVALID_SHARE_REQUEST'});
});
test('inventory includes only owner metadata and never leaks stored text or internal fields',()=>{
 const grants=new Map([['a',{grant_id:'a',account_id:'owner',granted_at:'2026-01-01',text:'private',source_text:'secret',revocation_epoch:99}],['b',{grant_id:'b',account_id:'other',granted_at:'2026-01-02'}]]);
 const result=listShareGrants({companionShareGrants:grants},'owner');
 assert.equal(result.length,1);assert.equal(result[0].grant_id,'a');
 for(const key of ['text','source_text','account_id','revocation_epoch'])assert.equal(Object.hasOwn(result[0],key),false);
 assert.equal(JSON.stringify(result).includes('private'),false);
});
