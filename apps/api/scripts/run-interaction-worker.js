'use strict';
const path=require('node:path');
const {Pool}=require('pg');
const {PostgresStore}=require('../src/persistence/postgres-store');
const {runInteractionWorkerOnce}=require('../src/domain/interaction-worker');
async function main(){
 if(!process.argv.includes('--once')||process.env.QIYU_INTERACTION_WORKER_ENABLED!=='true'||process.env.NODE_ENV!=='development')throw Error('WORKER_EXPLICIT_DEVELOPMENT_ONCE_REQUIRED');
 const providerPath=process.env.QIYU_INTERACTION_PROVIDER_MODULE;
 const purgeExpiredInteractions=process.env.QIYU_INTERACTION_RETENTION==='true';
 const reconcileRoomSummaries=process.env.QIYU_INTERACTION_RECONCILE_ROOM_SUMMARIES==='true';
 const reconcileRoomCalls=process.env.QIYU_INTERACTION_RECONCILE_ROOM_CALLS==='true';
 const reconcileRoomTurns=process.env.QIYU_INTERACTION_RECONCILE_ROOM_TURNS==='true';
 if((!providerPath&&!reconcileRoomCalls&&!reconcileRoomTurns&&!reconcileRoomSummaries&&!purgeExpiredInteractions)||(providerPath&&!path.isAbsolute(providerPath)))throw Error('WORKER_ABSOLUTE_PROVIDER_MODULE_REQUIRED');
 const accountIds=(process.env.QIYU_INTERACTION_ACCOUNT_ALLOWLIST||'').split(',').map(x=>x.trim()).filter(Boolean);
 const providers=providerPath?require(providerPath):{}; // Reconciliation needs no provider module.
 const pool=new Pool({connectionString:process.env.DATABASE_URL,max:2});
 const controller=new AbortController();process.once('SIGINT',()=>controller.abort());process.once('SIGTERM',()=>controller.abort());
 try{const result=await runInteractionWorkerOnce({pool,store:new PostgresStore({pool}),providers,signal:controller.signal,config:{enabled:true,environment:'development',accountIds,reconcileRoomCalls,reconcileRoomTurns,reconcileRoomSummaries,purgeExpiredInteractions,batch:Number(process.env.QIYU_INTERACTION_WORKER_BATCH||5)}});process.stdout.write(JSON.stringify(result)+'\n');if(hasWorkerFailures(result))process.exitCode=1;}
 finally{await pool.end();}
}
if(require.main===module)main().catch(()=>{process.stderr.write('INTERACTION_WORKER_FAILED\n');process.exitCode=1;});
function hasWorkerFailures(result){return result.stopped===true||result.receipts.some(receipt=>receipt.state==='FAILED');}
module.exports={main,hasWorkerFailures};

