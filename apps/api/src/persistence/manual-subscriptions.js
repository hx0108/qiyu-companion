'use strict';

// Internal ops only. Never grant reviewer-table access to the email application.
const {stableHash}=require('../domain/request-body-hash');
const {PostgresRequestStore}=require('./postgres-store');
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const fail=(status,code,message)=>Object.assign(new Error(message),{status,code});
const missing=()=>fail(404,'RESOURCE_NOT_FOUND','目标账户或订阅不存在');

async function run({store,body,req,url,publicRequestPolicy},reviewer,operation) {
  if (publicRequestPolicy || !reviewer.session_id) throw fail(403,'PERMISSION_DENIED','仅限内部运营会话');
  const key=req.headers['idempotency-key'];
  if (!key || key.length>200) throw fail(400,'IDEMPOTENCY_KEY_REQUIRED','请提供有效的幂等键');
  const path=url.pathname, grant=path==='/internal/subscriptions/manual-grant';
  const actor=reviewer.reviewer_id, action=grant?'SUBSCRIPTION_MANUAL_GRANT':'SUBSCRIPTION_REVOKED';
  const receipt=stableHash([actor,path,key]), request=stableHash(body);
  const client=await store.pool.connect();
  const one=async(sql,params)=>(await client.query(sql,params)).rows[0];
  const audit=entry=>store.reviewerIdentity.auditOn(client,{actor_type:'REVIEWER',actor_id:actor,...entry});
  try {
    await client.query('BEGIN');
    // Serialize retries even when the second request changes the target account.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[receipt]);
    const session=await one(`SELECT 1 FROM reviewer_sessions s JOIN reviewer_accounts a USING(reviewer_id)
      WHERE current_user=session_user AND session_id=$1 AND reviewer_id=$2 AND revoked_at IS NULL
      AND expires_at>clock_timestamp() AND a.state='ACTIVE' AND 'SECURITY_ADMIN'=ANY(a.roles) FOR SHARE`,
      [reviewer.session_id,actor]);
    if (!session) throw fail(403,'PERMISSION_DENIED','需要有效的安全管理员会话');
    const prior=await one(`SELECT after_json FROM ops_audit_events
      WHERE actor_id=$1 AND action=$2 AND after_json->>'receipt'=$3`,[actor,action,receipt]);
    if (prior) {
      if (prior.after_json.request!==request) throw fail(409,'IDEMPOTENCY_CONFLICT','幂等键已用于其他请求');
      await client.query('COMMIT');
      return prior.after_json.result;
    }
    let id=typeof body?.account_id==='string'?body.account_id.trim():'';
    if (!grant) {
      const sub=path.split('/')[3];
      if (!uuid.test(sub)) throw missing();
      id=(await one('SELECT account_id FROM subscriptions WHERE subscription_id=$1',[sub]))?.account_id;
    }
    if (!uuid.test(id)) throw missing();
    // Only the target account is loaded and written, with the same lock as checkout.
    await client.query('SET LOCAL ROLE qiyu_app');
    await client.query("SELECT set_config('app.account_id',$1,true),set_config('app.character_id','',true)",[id]);
    if (!await one('SELECT 1 FROM accounts WHERE account_id=$1 AND deleted_at IS NULL FOR UPDATE',[id])) throw missing();
    if (grant && await one(`SELECT 1 WHERE EXISTS(SELECT FROM subscriptions s WHERE s.account_id=$1
        AND s.state IN ('ACTIVE','TRIAL') AND s.period_end>now() AND s.channel IN ('MANUAL_OFFLINE_PAYMENT','ALIPAY_H5','DEVELOPMENT_TRIAL'))
        OR EXISTS(SELECT FROM subscription_orders o WHERE o.account_id=$1 AND o.sku='CN_MONTH_30'
          AND o.channel='ALIPAY_H5' AND o.state='PENDING_PAYMENT')`,[id]))
      throw fail(409,'STATE_TRANSITION_INVALID','请先核对现有权益和未完成订单');
    const scoped=new PostgresRequestStore(client,id);
    scoped.accounts.set(id,{account_id:id});
    if (!grant) {
      const cycle=await one(`SELECT subscription_id,account_id,sku,channel,state,auto_renew,disclosure_version,
        period_start,period_end,grace_period_end,refund_status,transaction_ref_hash,created_at,updated_at
        FROM subscriptions WHERE subscription_id=$1 AND account_id=$2 FOR UPDATE`,[path.split('/')[3],id]);
      if (!cycle) throw missing();
      scoped.subscriptions.set(cycle.subscription_id,cycle);
    }
    // The caller is an authenticated ops connection, never the public web pool.
    // Approval, its audit and the account writes must commit or roll back together.
    await client.query('SET LOCAL ROLE NONE');
    scoped.reviewerIdentity={
      async requireApprovedFor({action,target_id}) {
        const row=await one(`SELECT approval_id FROM dual_approval_requests WHERE action=$1 AND target_id=$2
          AND approved_by<>requested_by AND state='APPROVED' AND expires_at>clock_timestamp()
          ORDER BY decided_at DESC LIMIT 1 FOR UPDATE`,[action,target_id]);
        if (!row) throw fail(409,'DUAL_APPROVAL_REQUIRED','撤销订阅需要双人审批');
        return row;
      },
      async markExecuted({approval_id}) {
        const done=await one(`UPDATE dual_approval_requests SET state='EXECUTED',executed_at=clock_timestamp()
          WHERE approval_id=$1 AND state='APPROVED' AND expires_at>clock_timestamp() RETURNING approval_id`,[approval_id]);
        if (!done) throw fail(409,'DUAL_APPROVAL_REQUIRED','审批已失效');
        await audit({action:'DUAL_APPROVAL_EXECUTED',resource_type:'DUAL_APPROVAL',resource_id:approval_id,
          before:{state:'APPROVED'},after:{state:'EXECUTED'}});
      }
    };
    const result=await operation(scoped);
    const sub=result.body.subscription;
    if (grant || sub.manual_revoke) {
      await audit({action,resource_type:'SUBSCRIPTION',resource_id:sub.subscription_id,reason:body.reason,
        before:grant?null:{state:'ACTIVE'},after:{state:sub.state,refund_status:sub.refund_status,receipt,request,result}});
      await client.query('SET LOCAL ROLE qiyu_app');
      await scoped.flushManualCycle(sub,grant);
    }
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally { client.release(); }
}
module.exports={run};
