'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {hasWorkerFailures}=require('../scripts/run-interaction-worker');
const {spawn,spawnSync}=require('node:child_process');
const path=require('node:path');
test('worker reports failed receipts to its process supervisor',()=>{
 assert.equal(hasWorkerFailures({receipts:[{state:'COMPLETED'},{state:'FAILED'}]}),true);
 assert.equal(hasWorkerFailures({receipts:[{state:'RECONCILED'}]}),false);
 assert.equal(hasWorkerFailures({receipts:[]}),false);
 assert.equal(hasWorkerFailures({receipts:[],stopped:true}),true);
});
test('worker interrupted by operating system signal cannot report success',async()=>{
 const script=path.resolve(__dirname,'../scripts/run-interaction-worker.js');
 const childScript=`const Module=require('node:module');const original=Module._load;Module._load=function(id,...args){if(id==='pg')return {Pool:class {async end(){}}};if(id.endsWith('/postgres-store'))return {PostgresStore:class {}};if(id.endsWith('/interaction-worker'))return {runInteractionWorkerOnce:async({signal})=>{process.stdout.write('READY\\n');return new Promise(resolve=>signal.addEventListener('abort',()=>resolve({receipts:[],stopped:true}),{once:true}));}};return original.call(this,id,...args)};process.argv.push('--once');require(process.argv[1]).main().catch(()=>{process.exitCode=1});`;
 const child=spawn(process.execPath,['-e',childScript,script],{env:{...process.env,NODE_ENV:'development',QIYU_INTERACTION_WORKER_ENABLED:'true',QIYU_INTERACTION_RETENTION:'true',QIYU_INTERACTION_PROVIDER_MODULE:''}});
 let stdout='';child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>{stdout+=chunk;if(stdout.includes('READY\n')&&!child.killed)child.kill('SIGTERM');});
 const result=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',(code,signal)=>resolve({code,signal}));});
 assert.ok(stdout.includes('READY\n'));
 assert.ok(result.code!==0 || result.signal,JSON.stringify(result));
 if(process.platform!=='win32'){assert.equal(result.code,1);assert.deepEqual(JSON.parse(stdout.split('\n')[1]),{receipts:[],stopped:true});}
});
test('worker process emits failure receipt and exits nonzero',()=>{
 const script=path.resolve(__dirname,'../scripts/run-interaction-worker.js');
 const child=`const Module=require('node:module');const original=Module._load;Module._load=function(id,...args){if(id==='pg')return {Pool:class {async end(){}}};if(id.endsWith('/postgres-store'))return {PostgresStore:class {}};if(id.endsWith('/interaction-worker'))return {runInteractionWorkerOnce:async()=>({receipts:[{state:'FAILED',code:'SYNTHETIC'}]})};return original.call(this,id,...args)};process.argv.push('--once');require(process.argv[1]).main().catch(()=>{process.exitCode=1});`;
 const result=spawnSync(process.execPath,['-e',child,script],{encoding:'utf8',env:{...process.env,NODE_ENV:'development',QIYU_INTERACTION_WORKER_ENABLED:'true',QIYU_INTERACTION_RETENTION:'true',QIYU_INTERACTION_PROVIDER_MODULE:''}});
 assert.equal(result.status,1,result.stderr);
 assert.deepEqual(JSON.parse(result.stdout),{receipts:[{state:'FAILED',code:'SYNTHETIC'}]});
});
