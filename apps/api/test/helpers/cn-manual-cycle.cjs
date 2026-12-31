'use strict';
const assert=require('node:assert/strict');
const {randomUUID,randomBytes}=require('node:crypto');

// Local test fixtures only. Both the app and the ops endpoint use disposable accounts.
async function checkManualCycle({pool,api,id,other,compete}) {
  const {createApp}=api('./src/app');
  const {PostgresStore}=api('./src/persistence/postgres-store');
  const store=new PostgresStore({pool,cnMembershipEnabled:true});
  const server=createApp({store});
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  const grant='/internal/subscriptions/manual-grant';
  const body={account_id:id,sku:'qiyu_public_quarterly_v1',reason:'synthetic reconciliation'};
  const one=async(sql,params)=>(await pool.query(sql,params)).rows[0];
  async function operator(role) {
    const username=randomBytes(10).toString('hex'),password=randomBytes(24).toString('hex');
    const passwordHash=api('./src/domain/reviewer-identity').hashPassword(password);
    const {reviewer_id}=await one("INSERT INTO reviewer_accounts(username,display_name,password_hash,roles) VALUES ($1,'fixture',$2,$3) RETURNING reviewer_id",[username,passwordHash,[role]]);
    const session=await store.reviewerIdentity.login({username,password});
    return {id:reviewer_id,token:session.session_token};
  }
  async function post(actor,path,data,status,key=randomUUID()){
    const res=await fetch('http://127.0.0.1:'+server.address().port+path,{method:'POST',redirect:'error',
      headers:{authorization:'Bearer '+actor.token,'idempotency-key':key,'content-type':'application/json'},body:JSON.stringify(data)});
    const result=await res.json();
    assert.equal(res.status,status,path+' '+(result.error?.code||''));
    return result;
  }
  const read=()=>store.withAccountTransaction(id,s=>s.cnMonth.tier);
  try {
    const admin=await operator('SECURITY_ADMIN'),second=await operator('SECURITY_ADMIN'),viewer=await operator('REVIEWER');
    const key=randomUUID();
    await post(viewer,grant,body,403);
    await post(admin,grant,{...body,sku:'CN_MONTH_30'},400);
    await post(admin,grant,{...body,reason:''},400);
    // Force the last write to fail. The audit, grant, ledger, order and
    // idempotency receipt must all roll back before we retry the same key.
    await pool.query("CREATE FUNCTION fixture_reject_notice() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture'; END $$;"+
      "CREATE TRIGGER fixture_notice BEFORE INSERT ON notifications FOR EACH ROW WHEN (NEW.type='SUBSCRIPTION_MANUAL_GRANT') EXECUTE FUNCTION fixture_reject_notice()");
    try {
      await post(admin,grant,body,500,key);
      for(const name of ['subscription_orders','entitlement_ledgers','notifications'])
        assert.equal((await one('SELECT count(*)::int AS n FROM '+name+' WHERE account_id=$1',[id])).n,0);
      assert.equal((await one("SELECT count(*)::int AS n FROM subscriptions WHERE account_id=$1 AND channel='MANUAL_OFFLINE_PAYMENT'",[id])).n,0);
      assert.equal((await one("SELECT count(*)::int AS n FROM ops_audit_events WHERE actor_id=$1 AND action='SUBSCRIPTION_MANUAL_GRANT'",[admin.id])).n,0);
    } finally {
      await pool.query('DROP TRIGGER fixture_notice ON notifications; DROP FUNCTION fixture_reject_notice()');
    }
    const issue=()=>post(admin,grant,body,201,key);
    const issued=compete?await compete(issue):await issue();
    const sub=issued.subscription.subscription_id;
    assert.equal(issued.order.state,'PAID_OFFLINE');
    assert.equal((await post(admin,grant,body,201,key)).subscription.subscription_id,sub);
    await post(admin,grant,{...body,account_id:other},409,key);
    await post(admin,grant,body,409);
    assert.equal(await read(),'TRIAL');
    const ledger=async()=>Number((await one("SELECT count(*) AS n FROM entitlement_ledgers WHERE account_id=$1 AND source_event_id=$2",[id,'manual-'+sub])).n);
    const granted=await ledger();
    assert.equal(granted,3);
    assert.equal((await one("SELECT count(*)::int AS n FROM subscription_orders WHERE account_id=$1 AND state='PAID_OFFLINE'",[id])).n,1);
    assert.equal((await one("SELECT count(*)::int AS n FROM notifications WHERE account_id=$1 AND type='SUBSCRIPTION_MANUAL_GRANT'",[id])).n,1);
    assert.equal((await one("SELECT count(*)::int AS n FROM ops_audit_events WHERE resource_id=$1 AND action='SUBSCRIPTION_MANUAL_GRANT'",[sub])).n,1);
    const path='/internal/subscriptions/'+sub+'/revoke', reason={reason:'synthetic full reversal'};
    await post(admin,path,reason,409);
    assert.equal(await read(),'TRIAL');
    const approval=await one("INSERT INTO dual_approval_requests(action,target_id,requested_by,approved_by,state,request_reason,expires_at,decided_at) VALUES ('SUBSCRIPTION_MANUAL_REVOKE',$1,$2,$3,'APPROVED','fixture',now()+interval '1 hour',now()) RETURNING approval_id",[sub,admin.id,second.id]);
    const revokeKey=randomUUID();
    await post(viewer,path,reason,403);
    await post(admin,path,{reason:''},400);
    assert.equal((await one('SELECT state FROM dual_approval_requests WHERE approval_id=$1',[approval.approval_id])).state,'APPROVED');
    await pool.query("CREATE FUNCTION fixture_reject_revoke() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture'; END $$;"+
      "CREATE TRIGGER fixture_revoke BEFORE UPDATE ON subscriptions FOR EACH ROW WHEN (NEW.state='REVOKED') EXECUTE FUNCTION fixture_reject_revoke()");
    try {
      await post(admin,path,reason,500,revokeKey);
      assert.equal(await read(),'TRIAL');
      assert.equal((await one('SELECT state FROM dual_approval_requests WHERE approval_id=$1',[approval.approval_id])).state,'APPROVED');
      assert.equal((await one("SELECT count(*)::int AS n FROM ops_audit_events WHERE resource_id=$1 AND action='SUBSCRIPTION_REVOKED'",[sub])).n,0);
    } finally {
      await pool.query('DROP TRIGGER fixture_revoke ON subscriptions; DROP FUNCTION fixture_reject_revoke()');
    }
    for(let n=0;n<2;n++)assert.equal((await post(admin,path,reason,200,revokeKey)).subscription.state,'REVOKED');
    assert.equal((await one('SELECT state FROM dual_approval_requests WHERE approval_id=$1',[approval.approval_id])).state,'EXECUTED');
    assert.equal(await read(),'FREE');
    assert.equal((await issue()).subscription.subscription_id,sub);
    assert.equal(await read(),'FREE');
    assert.equal(await ledger(),granted);
    assert.equal((await one("SELECT count(*)::int AS n FROM ops_audit_events WHERE resource_id=$1 AND action='SUBSCRIPTION_REVOKED'",[sub])).n,1);
    assert.equal((await one("SELECT count(*)::int AS n FROM payment_events WHERE account_id=$1",[id])).n,0);
  } finally {
    server.closeAllConnections();
    await new Promise(ok=>server.close(ok));
  }
}
module.exports={checkManualCycle};
