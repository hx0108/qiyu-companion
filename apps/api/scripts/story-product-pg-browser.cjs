'use strict';
// Complete desktop product entry with an isolated, freshly migrated PG-compatible store.
const {resolve}=require('node:path');
const {createApp}=require('../src/app');
const {startEmailDatabase}=require('../test/helpers/email-database');
const {PostgresStore}=require('../src/persistence/postgres-store');
const {visit,seed}=require('./story-product-browser');
async function runStoryPG({channel,card='lin-yu',exercise=visit}={}){
  process.env.QIYU_ANALYTICS_PGLITE_MODULE=resolve(__dirname,'../../../output/memory-v31-release-6cf69a0e/test-runtime/node_modules/@electric-sql/pglite');
  process.env.QIYU_ACTIVITIES='enabled';
  const cleanup=[];
  try{
    const pool=await startEmailDatabase({after:fn=>cleanup.unshift(fn)},{baseline:'all'});
    const store=new PostgresStore({pool});
    const app=createApp({store,storyV2:{channel}});
    await new Promise(ok=>app.listen(0,'127.0.0.1',ok));
    cleanup.unshift(async()=>{await app.storyRuntime.drain();await new Promise(r=>app.close(r))});
    const origin='http://127.0.0.1:'+app.address().port;
    await seed(origin,{card});
    return await exercise(origin,{live:!!channel?.live});
  }finally{for(const fn of cleanup)await fn()}
}
module.exports={runStoryPG};
if(require.main===module)runStoryPG().then(console.log).catch(e=>{console.error(e.message,e.stack.split('\n').slice(-4));process.exitCode=1});
