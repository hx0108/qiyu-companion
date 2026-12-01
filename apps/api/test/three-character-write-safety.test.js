'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const script=path.resolve(__dirname,'../scripts/benchmark-three-character-write.js');
test('write benchmark rejects unsafe connection targets before database access',()=>{
 const base='postgres://synthetic:synthetic@127.0.0.1:54369/qiyu_write_benchmark_disposable';
 for(const [url,confirmation] of [[base,''],['http://127.0.0.1:54369/qiyu_write_benchmark_disposable','disposable-synthetic-only'],[base+'?host=example.com','disposable-synthetic-only'],[base.replace('54369','54368'),'disposable-synthetic-only'],[base.replace('qiyu_write_benchmark_disposable','other'),'disposable-synthetic-only']]){
  const result=spawnSync(process.execPath,[script],{env:{...process.env,QIYU_ROOMS_PG_URL:url,QIYU_WRITE_BENCHMARK_CONFIRM:confirmation},encoding:'utf8',timeout:10000});
  assert.equal(result.status,1);assert.match(result.stderr,/ISOLATED_DATABASE_REQUIRED/);
 }
});
test('missing disposable marker stops before any write',()=>{
 const harness=`const Module=require('node:module');const original=Module._load;Module._load=function(name,...args){if(name==='pg')return {Pool:class{async query(sql){if(!String(sql).startsWith('SELECT marker'))throw Error('UNEXPECTED_WRITE');return {rowCount:0};}async end(){}}};return original.call(this,name,...args)};require(${JSON.stringify(script)});`;
 const result=spawnSync(process.execPath,['-e',harness],{env:{...process.env,QIYU_ROOMS_PG_URL:'postgres://synthetic:synthetic@127.0.0.1:54369/qiyu_write_benchmark_disposable',QIYU_WRITE_BENCHMARK_CONFIRM:'disposable-synthetic-only'},encoding:'utf8',timeout:10000});
 assert.equal(result.status,1);assert.match(result.stderr,/DISPOSABLE_MARKER_REQUIRED/);assert.doesNotMatch(result.stderr,/UNEXPECTED_WRITE/);
});
