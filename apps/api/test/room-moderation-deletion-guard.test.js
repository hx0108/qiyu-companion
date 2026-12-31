'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {runAccountDeletionCleanup}=require('../src/domain/deletion-orchestration');
test('account cleanup refuses new moderation records before external deletes',async()=>{
 let deletes=0;const store={client:{query:async sql=>({rows:[sql.includes('to_regclass')?{name:'present'}:{n:1}]})}};
 await assert.rejects(runAccountDeletionCleanup(store,{account_id:'a',account_status:'CLOSING'},{scope:'ACCOUNT',state:'ONLINE_DISABLED'},{mediaStore:{deleteAsset:async()=>{deletes++;}}}),{code:'ACCOUNT_CLEANUP_ROOM_MODERATION_REQUIRED'});assert.equal(deletes,0);
});
