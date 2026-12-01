'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const {sharedDependencies,sharedDependenciesValid}=require('../src/domain/room-shared-provenance');
test('shared dependencies propagate across multiple generated replies without copying private text',()=>{
 const source={domain:'SHARED_REAL',grant_id:'g',grant_version:1,source_type:'MESSAGE',source_id:'s',source_version:2,text:'private'};
 const first={shared_dependencies:sharedDependencies([source])};
 const second={shared_dependencies:sharedDependencies([first,source])};
 assert.equal(second.shared_dependencies.length,1);assert.equal(JSON.stringify(second).includes('private'),false);
 assert.equal(sharedDependenciesValid(second,[source]),true);
 assert.equal(sharedDependenciesValid(second,[]),false);
 assert.equal(sharedDependenciesValid(second,[{...source,grant_version:2}]),false);
 assert.equal(sharedDependenciesValid(second,[{...source,source_version:3}]),false);
});
