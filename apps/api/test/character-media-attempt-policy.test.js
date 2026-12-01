'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{transition}=require('../src/domain/character-media-attempt-policy');
test('unknown media deletion never retries without verified presence',()=>{
 const attempt={attempt_id:'attempt-1',object_identity:'object-hash',object_version:'v1'},evidence={...attempt,request_status:'SETTLED',verification_receipt:'trusted-verification',object_status:'PRESENT'};
 assert.equal(transition('PENDING','CLAIM'),'DISPATCHED');assert.equal(transition('DISPATCHED','UNKNOWN'),'NEEDS_RECONCILIATION');
 assert.throws(()=>transition('NEEDS_RECONCILIATION','CLAIM'),/TRANSITION_INVALID/);
 for(const invalid of [undefined,{...evidence,object_version:'v2'},{...evidence,object_identity:'other'},{...evidence,attempt_id:'other'},{...evidence,request_status:'IN_FLIGHT'},{...evidence,request_status:'UNKNOWN'},{...evidence,verification_receipt:''},{...evidence,object_status:'ABSENT'}])assert.throws(()=>transition('NEEDS_RECONCILIATION','VERIFIED_PRESENT',{attempt,evidence:invalid}),/EVIDENCE_INVALID/);
 assert.equal(transition('NEEDS_RECONCILIATION','VERIFIED_ABSENT',{attempt,evidence:{...evidence,object_status:'ABSENT'}}),'COMPLETED');assert.equal(transition('NEEDS_RECONCILIATION','VERIFIED_PRESENT',{attempt,evidence}),'PENDING');
 assert.equal(transition('DISPATCHED','CONFIRMED'),'COMPLETED');assert.throws(()=>transition('COMPLETED','CLAIM'),/TRANSITION_INVALID/);
});
