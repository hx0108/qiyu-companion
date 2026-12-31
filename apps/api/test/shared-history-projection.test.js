'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {sharedHistoryProjection}=require('../src/domain/shared-history-projection');
test('malformed persisted dependencies cannot bypass source validation for history or export',()=>{
 for(const dependencies of [{},'invalid',[null],[{}],[{source_type:'MESSAGE',source_id:'m',source_version:0}]]){
  const message={message_id:'reply',text:'derived private content',shared_dependencies:dependencies};
  const projected=sharedHistoryProjection({},'owner',message);
  assert.equal(projected.text,null);assert.equal(projected.source_invalidated,true);assert.equal(projected.message_id,'reply');
  assert.equal(message.text,'derived private content','projection must not silently mutate persistent state');
 }
});
test('legacy independent messages and empty dependency arrays preserve their body',()=>{
 for(const message of [{text:'independent'},{text:'independent',shared_dependencies:[]}])assert.equal(sharedHistoryProjection({},'owner',message),message);
});
