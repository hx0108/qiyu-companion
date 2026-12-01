'use strict';
// Sampling observes lock waits, not their exact duration; short waits may be missed.
async function sampleLockWaits(pool, applicationName) {
 if (!applicationName || !applicationName.startsWith('qiyu-write-bench-')) throw Error('BENCHMARK_APPLICATION_REQUIRED');
 const result=await pool.query(`SELECT wait_event, count(*)::int AS waiters FROM pg_stat_activity WHERE datname=current_database() AND application_name=$1 AND wait_event_type='Lock' GROUP BY wait_event`,[applicationName]);
 return result.rows.map(row=>({wait_event:row.wait_event,waiters:row.waiters}));
}
function startLockSampling(pool, applicationName, intervalMs=20) {
 let stopped=false;const result={samples:0,samples_with_locks:0,observed_waiters:0,errors:0,interval_ms:intervalMs};
 const running=(async()=>{while(!stopped){try{const rows=await sampleLockWaits(pool,applicationName);result.samples++;if(rows.length)result.samples_with_locks++;result.observed_waiters+=rows.reduce((n,row)=>n+row.waiters,0);}catch{result.errors++;}if(!stopped)await new Promise(resolve=>setTimeout(resolve,intervalMs));}})();
 return async()=>{stopped=true;await running;return result;};
}
module.exports={sampleLockWaits,startLockSampling};
