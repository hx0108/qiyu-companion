'use strict';
// Offline only. One disposable PGlite socket, no service URLs or credentials.
// Compare the same email app with the feature absent and present. Model latency
// cannot be estimated from these numbers.
const assert=require('node:assert/strict');
const {performance}=require('node:perf_hooks');
const {randomUUID}=require('node:crypto');
const {createApp}=require('../src/app');
const {PostgresStore}=require('../src/persistence/postgres-store');
const {startEmailDatabase}=require('../test/helpers/email-database');

function stats(values) {
  const list=[...values].sort((a,b)=>a-b);
  const q=p=>Number(list[Math.ceil(p*list.length)-1].toFixed(2));
  return {samples:list.length,p50:q(.5),p95:q(.95),max:q(1)};
}
async function main() {
  const cleanup=[];
  try {
    let sql=0,external=0;
    const pool=await startEmailDatabase({after:fn=>cleanup.unshift(fn)});
    const client=await pool.connect();
    const query=client.query.bind(client);
    client.query=(...args)=>{sql++;return query(...args);};
    client.release();
    const store=new PostgresStore({pool});
    const aid=store.resolveAccountId('acct_dev_alice');
    const servers=[];
    const forbidden=()=>{external++;throw Error('Unexpected provider');};
    const flags={enabled:true,demo:true,maxExternalCalls:1,generate:forbidden,moderate:forbidden};
    for(const roleCreation of [null,flags]) {
      const server=createApp({store,roleCreation,publicProfile:'email-companion',publicRequestPolicy:()=>true,
        emailSessionReader:{resolveSession:()=>({account_id:aid,has_trial_access:false})},
        summaryEnabled:false,mediaStore:{},imageStore:{},replyGenerator:forbidden});
      await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
      cleanup.unshift(()=>new Promise(resolve=>server.close(resolve)));
      const url='http://127.0.0.1:'+server.address().port+'/api/v1';
      servers.push(async(path,body)=>{
        const response=await fetch(url+path,{method:body?'POST':'GET',
          headers:{authorization:'Bearer offline','content-type':'application/json','idempotency-key':randomUUID()},
          body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
        const result=await response.json();
        assert(response.ok,path+' '+response.status+' '+result.error?.code);
        return result;
      });
    }
    const [old,api]=servers;
    const home='/home-bootstrap';
    const [n]=(await old(home)).notices;
    await old('/required-notices/'+n.notice_id+'/displayed',{notice_version:n.notice_version});
    await old('/age/declarations',{date_of_birth:'1990-01-01',confirmed_18_plus:true});
    await api('/privacy/companion-features',{feature:'text',enabled:true,version:'bailian-tencent-v1'});
    const {items,catalog_version}=await api('/role-catalog');
    const {template_id,revision}=items[0];
    const draft=await api('/role-drafts',{origin:'official',template_ref:{template_id,revision}});
    const before=performance.now();
    const ack=await api('/role-drafts/'+draft.draft_id+'/commit',{mode:'direct',expected_rev:draft.rev,opening_ref:draft.opening_ref,declarations:[]});
    const commit_ms=performance.now()-before;
    assert(ack.character_id && ack.conversation_id);
    const elapsed={},calls={},wall={};
    const paths={
      control_home:async()=>assert.equal((await old(home)).character.character_id,ack.character_id),
      enabled_home:async()=>assert.equal((await api(home)).role_presentation.has_intro,true),
      catalog:async()=>assert.equal((await api('/role-catalog')).items.length,4),
      match:async()=>assert.ok((await api('/role-matches',{catalog_version,text:'想找一位温柔有耐心的男生',tags:[]})).matches.length),
    };
    const once=async (name,count)=>{
      const start=performance.now(),queries=sql;
      for(let i=0;i<count;i++) {
        const tick=performance.now();
        await paths[name]();
        (elapsed[name]??=[]).push(performance.now()-tick);
      }
      calls[name]=(calls[name]||0)+sql-queries;
      wall[name]=(wall[name]||0)+performance.now()-start;
    };
    const names=Object.keys(paths);
    for(const name of names) await paths[name]();
    const cpu=process.cpuUsage();
    for(let i=0;i<3;i++) for(const name of i%2?[...names].reverse():names) await once(name,7);
    const metrics=Object.fromEntries(names.map(k=>[k,{...stats(elapsed[k]),meanSQL:+(calls[k]/elapsed[k].length).toFixed(2),
      reqPerSec:+(elapsed[k].length*1000/wall[k]).toFixed(1)}]));
    const result={environment:'PGlite/loopback, synthetic identity, serial, 3 x 7 warm samples',metrics,
      homeDeltaMs:+(metrics.enabled_home.p50-metrics.control_home.p50).toFixed(2),singleCommitMs:+commit_ms.toFixed(2),
      cpuMicros:process.cpuUsage(cpu),maxRSSKiB:process.resourceUsage().maxRSS,external};
    console.log(JSON.stringify(result,null,2));
    assert.equal(external,0);
    assert.ok(result.homeDeltaMs<=100 && metrics.catalog.p95<=300 && metrics.match.p95<=300,'Review local perf regression before release');
  } finally {
    for(const close of cleanup) await close();
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
