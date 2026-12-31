'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {decidePresetEvidence}=require('../src/persistence/postgres-voice-preset-review');
test('review decision rejects a missing pending record or inactive reviewer',async()=>{
 let calls=0;const client={query:async()=>{calls++;return {rowCount:0,rows:[]};}};
 await assert.rejects(decidePresetEvidence(client,{reviewerId:'reviewer',evidenceId:'evidence',decision:'APPROVED'}),{code:'VOICE_REVIEW_NOT_AVAILABLE'});
 await assert.rejects(decidePresetEvidence(client,{reviewerId:'reviewer',evidenceId:'evidence',decision:'INVALID'}),{code:'VOICE_REVIEW_INVALID'});
 assert.equal(calls,1);
});
