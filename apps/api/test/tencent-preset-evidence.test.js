'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const {captureTencentPresetEvidence}=require('../src/providers/tencent-preset-evidence');
test('official catalogue evidence is bounded, fixed source and never approval',async()=>{
 let request;const fetchImpl=async(url,options)=>{request={url,options};return new Response('<table><tr><td>402000</td><td>preset</td></tr></table>');};
 const evidence=await captureTencentPresetEvidence('402000',{fetchImpl});
 assert.equal(request.url,'https://cloud.tencent.com/document/product/1073/92668');assert.equal(request.options.redirect,'error');assert.equal(evidence.review_state,'PENDING');assert.equal(evidence.account_authorized,false);assert.match(evidence.sha256,/^[a-f0-9]{64}$/);
 await assert.rejects(()=>captureTencentPresetEvidence('999999',{fetchImpl}),/VOICE_CATALOG_UNKNOWN/);
 await assert.rejects(()=>captureTencentPresetEvidence('402001',{fetchImpl}),/VOICE_CATALOG_NOT_FOUND/);
 await assert.rejects(()=>captureTencentPresetEvidence('402000',{fetchImpl:async()=>new Response('x'.repeat(2*1024*1024+1))}),/VOICE_CATALOG_TOO_LARGE/);
});
