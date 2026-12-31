'use strict';
// Durable reservations and receipts contain references only. Model inputs live in the
// dispatch closure, outside the transaction, and are never used to retry a lost call.
const {DAY,MIN,day,iso,id,valid,own,put,output,flag,access,consent,usage,remaining,requireThat,stableHash,error,exact,noPending} = require('./core');
const {getDraft,version,trial,guardImport} = require('./drafts');
const formal = require('./formal');

function keyFor(x,method,path,key) {
  requireThat(typeof key==='string' && /^[\x21-\x7e]{1,160}$/.test(key),400,'IDEMPOTENCY_KEY_REQUIRED','请提供本次操作标识。');
  return stableHash([x.aid,method,path,key]);
}
function present(x,op) {
  requireThat(valid(op,x.now),410,'CONTENT_REVOKED','记录已过期。');
  if(op.purpose) consent(x,op.purpose);
  const stale=['RESERVED','RUNNING'].includes(op.phase) && Date.parse(op.lease_until)<=x.now;
  const phase=stale?'UNKNOWN':op.phase;
  return {operation_id:op.op_id,phase,...(op.result_ref && phase==='SUCCEEDED'?{result_ref:op.result_ref}:{}),
    ...(['RUNNING','RESERVED'].includes(phase)?{retry_after_ms:500}:{}),...(op.error?{error:op.error}:{})};
}
function entry(x,method,path,key,b) {
  const hash=keyFor(x,method,path,key),digest=stableHash(b);
  const existing=x.state.operations.get(hash);
  if(existing) {
    requireThat(existing.body_digest===digest,409,'IDEMPOTENCY_CONFLICT','该操作已绑定其他内容，请先核对结果。');
    return {existing};
  }
  return {op:{id:hash,op_id:id(),body_digest:digest,method,route_ref:path,phase:'RESERVED',created_at:iso(x.now),
    expires_at:iso(x.now+DAY),lease_until:iso(x.now+MIN)}};
}
function save(x,op,response) {
  if(response.status>=400) return response;
  if(!response.job) {
    op.phase='SUCCEEDED';
    if(response.ref) op.result_ref=response.ref;
    // Only non-content control acknowledgements and deletion receipts may be kept.
    else if(response.body && Object.keys(response.body).every(k=>['deleted','item_id','enabled','version','discarded','recorded'].includes(k)))
      op.receipt=response.body;
  }
  put(x,'operations',op.id,op);
  return response;
}
function queue(x,op,{kind,target,baseline,purpose='creation',quota='creative',run,finish,verify,rehearsalId}) {
  consent(x,purpose);
  if(purpose==='text') flag(x,'rehearsal');
  else if(quota) flag(x,'generation');
  if(target) noPending(x,target);
  verify?.(x);
  const u=usage(x);
  requireThat(Number.isSafeInteger(x.config.maxExternalCalls) && x.config.maxExternalCalls>0 && typeof x.config.moderate==='function' &&
    (!quota || typeof x.config.generate==='function'),503,'DEPENDENCY_UNAVAILABLE','服务或预算未配置，仍可查看原有内容。');
  requireThat(!quota || remaining(x)[quota]>0,429,'CREATION_BUDGET_REACHED','已达到今日次数上限。',{});
  const maxCalls=quota?4:1;
  requireThat(u.external_calls+(u.calls_reserved||0)+maxCalls<=x.config.maxExternalCalls,
    429,'CREATION_BUDGET_REACHED','当前额度已用完。');
  if(quota) u[quota+'_reserved']++;
  u.calls_reserved=(u.calls_reserved||0)+maxCalls;
  put(x,'usage',u.id,u);
  Object.assign(op,{kind,target_ref:target,purpose,quota,usage_date:u.id,epoch:x.epoch,base_versions:baseline,
    catalog_version:x.catalogVersion,rehearsal_id:rehearsalId,max_calls:maxCalls,attempted:0,charges:[]});
  delete op.expires_at;
  return {status:202,body:{operation_id:op.op_id,phase:'RESERVED'},job:{key:op.id,run,finish,verify}};
}
function check(x,op) {
  access(x,op.purpose==='text'?'SEND_MESSAGE':'CREATE_CHARACTER');
  requireThat(['RESERVED','RUNNING'].includes(op.phase) && x.now<Date.parse(op.lease_until),
    409,'OPERATION_CANCELLED','操作已失效。');
  consent(x,op.purpose);
  exact(x.epoch,op.epoch);exact(x.catalogVersion,op.catalog_version);
  flag(x,op.purpose==='text'?'rehearsal':op.quota?'generation':'enabled');
  if(op.target_ref) {
    if(op.base_versions?.draft_rev) {
      const d=getDraft(x,op.target_ref);
      exact(version(x,d),op.base_versions);
      if(!d.import_ref) guardImport(x,[d.fields,d.description,d.tags]);
    } else {
      flag(x,'adjustment');
      const c=formal.character(x,op.target_ref);
      exact(formal.state(x,c).base_versions,op.base_versions);
    }
  }
  if(op.rehearsal_id) {
    const r=trial(x,op.rehearsal_id);
    requireThat(r.draft_id===op.target_ref,409,'VERSION_CONFLICT','试聊已变化。');
  }
}
function settle(x,op,phase,code) {
  const u=x.state.usage.get(op.usage_date);
  requireThat(u && u.account_id===x.aid,503,'DEPENDENCY_UNAVAILABLE','调用额度需要人工核对。');
  op.phase=phase;
  if(code) op.error={code,message:phase==='UNKNOWN'?'正在确认上一次调用结果，请勿重复提交。':'本次操作未完成，已保留原有设置。'};
  if(phase==='BLOCKED'&&code==='POLICY_BLOCKED'&&['generate','reroll'].includes(op.kind)){
    // Only a recorded review of the returned candidate proves the input passed.
    const review=op.charges.at(-1);
    if(review?.kind==='moderation'&&review.direction==='OUTPUT'){
      op.error.message='这次生成的角色未通过审核，原描述已保留。可以手动填写角色。';
    }else if(review?.kind==='moderation'&&review.direction==='INPUT'){
      op.error.message='这段描述未通过审核，请修改后再试。';
    }
  }
  if(phase==='UNKNOWN') return;
  if(op.quota) {
    u[op.quota+'_reserved']--;
    if(phase==='SUCCEEDED') u[op.quota]++;
  }
  u.calls_reserved-=op.max_calls-op.attempted;
  op.expires_at=iso(x.now+DAY);
  op.completed_at=iso(x.now);
}
// Use the same short PG transaction for a model attempt and its mandatory
// output review. A rejected second reservation rolls the whole admission back.
// An unneeded review keeps its conservative budget charge, not its concurrency slot.
async function reserveDispatch(client,op,config,{kind,direction}) {
  const reserve=channel=>require('../persistence/postgres-role-creation').reserveRoleCall(client,{
    hourlyLimit:config.hourlyLimit,dailyLimit:config.dailyLimit,kind:channel,callLimits:config.callLimits,production:config.demo!==true
  });
  if(config.demo!==true && kind==='model' && !op.output_reservation){
    op.output_reservation=await reserve('moderation');
  }
  if(direction==='OUTPUT' && kind==='moderation' && op.output_reservation){
    op.call_reservation=op.output_reservation;
    delete op.output_reservation;
  } else op.call_reservation=await reserve(kind);
}
async function freeUnusedOutput(x,op) {
  if(!op.output_reservation)return;
  await require('../persistence/postgres-role-creation').releaseRoleCall(x.store.client,op.output_reservation);
  delete op.output_reservation;
}
async function release(x,op) {
  if(!op.call_reservation) return;
  await require('../persistence/postgres-role-creation').releaseRoleCall(x.store.client,op.call_reservation);
  delete op.call_reservation;
}
// Internal only. The operator must have checked the supplier receipt first.
// This is deliberately absent from public routes. Never retry or reconstruct
// a lost response. Keep the conservative cost and free only the pending slot.
async function reconcile(x,{operationId,decision,ticket,reviewer}) {
  const uuid=/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
  requireThat(uuid.test(operationId) && uuid.test(ticket) && uuid.test(reviewer) &&
    ['CHARGED','NOT_CHARGED'].includes(decision));
  const op=[...x.state.operations.values()].find(v=>v.op_id===operationId && v.account_id===x.aid);
  requireThat(op && (op.phase==='UNKNOWN' || (['RESERVED','RUNNING'].includes(op.phase) &&
    Date.parse(op.lease_until)<=x.now)),409,'VERSION_CONFLICT','只允许核对待确认的请求。');
  await release(x,op);
  await freeUnusedOutput(x,op);
  settle(x,op,'FAILED','OPERATION_RECONCILED');
  op.reconciliation={decision,ticket,reviewer,at:op.completed_at};
  return {operation_id:op.op_id,phase:op.phase,decision};
}
async function execute(transaction,config,job) {
  const {key,run,finish}=job;
  const signal=AbortSignal.timeout(15000);
  const change=fn=>transaction(x=>fn(x,own(x,'operations',key)));
  const deps={generate:config.generate,moderate:config.moderate,signal,allowRepair:true,
    beforeCall:meta=>change(async (x,op)=>{
      check(x,op);
      job.verify?.(x);
      requireThat(op.attempted<op.max_calls && day(x.now)===op.usage_date &&
        (op.purpose!=='text'||x.flags.rehearsal),429,'CREATION_BUDGET_REACHED','请返回后重试。');
      if(x.store.client)await reserveDispatch(x.store.client,op,config,meta);
      const u=own(x,'usage',op.usage_date);
      op.phase='RUNNING';op.attempted++;u.external_calls++;u.calls_reserved--;
    }),
    onUsage:charge=>change(async (x,op)=>{
      if(op.phase!=='RUNNING') return;
      await release(x,op);
      op.charges.push(charge);
    })};
  try {
    const result=await run(deps);
    await change(async (x,op)=>{
      check(x,op);
      requireThat(!signal.aborted,503,'DEPENDENCY_UNAVAILABLE','结果超时。');
      job.verify?.(x);
      op.result_ref=finish(x,result,op);
      settle(x,op,'SUCCEEDED');
      if(op.kind!=='review') {
        const name=op.kind==='turn'?'rehearsal_turn_done':op.kind==='match'?'match_completed':'candidate_ready';
        await require('./events').record(x.store,x.aid,name,op.op_id,{
          count:result.matches?.length??x.state.rehearsals.get(op.rehearsal_id)?.turn_count,
          origin:x.state.drafts.get(op.target_ref)?.origin
        },x.now);
      }
    });
  } catch(e) {
    await change(async(x,op)=>{
      if(!['RESERVED','RUNNING'].includes(op.phase)) return;
      await freeUnusedOutput(x,op);
      const phase=(e.unknown || op.attempted>op.charges.length)?'UNKNOWN':e.status===422?'BLOCKED':'FAILED';
      const code=/^[A-Z_]{3,72}$/.test(e.code||'')?e.code:'DEPENDENCY_UNAVAILABLE';
      settle(x,op,phase,code);
    });
  }
}
module.exports={keyFor,present,entry,save,queue,execute,reconcile,reserveDispatch};
