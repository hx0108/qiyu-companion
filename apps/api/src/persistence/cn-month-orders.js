'use strict';

const {createHash,randomUUID}=require('node:crypto');
const {PLAN,CHANNEL,MONTH,CHECKOUT_TTL,error,isMonth,publicOrder}=require('../domain/cn-membership');
const {authorized,recordAcceptance}=require('../domain/cn-month-sales');
const hash = text=>createHash('sha256').update(text).digest('hex');
const uuid = value=>typeof value==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const conflict = ()=>error(409,'CN_PAYMENT_CONFLICT','订单状态不一致，请核对支付结果');
const notFound = ()=>error(404,'CN_ORDER_NOT_FOUND','找不到这笔订单');

function latest(store) {
  return [...store.subscriptionOrders.values()].filter(isMonth)
    .sort((a,b)=>Number(b.state==='PENDING_PAYMENT')-Number(a.state==='PENDING_PAYMENT') ||
      new Date(b.created_at)-new Date(a.created_at))[0];
}

function ownOrder(store,id) {
  const order=store.subscriptionOrders.get(id);
  if (!order || order.account_id!==store.accountId || !isMonth(order)) throw notFound();
  return order;
}

// Called under the existing account transaction lock. Persist only the
// idempotency hash. Re-signing a retry never moves the original deadline.
async function checkout(store, provider, body, key, policy) {
  if(!policy || !authorized(policy,store.accountId))throw error(403,'CN_SALE_RESTRICTED','暂未开放购买');
  if (typeof key!=='string'|| !/^[a-zA-Z0-9._:-]{8,128}$/.test(key) ||
      !body || Object.keys(body).length!==4 || body.sku!==PLAN.sku ||
      body.accepted_terms!==policy.terms.revision ||
      body.disclosure_version!==PLAN.disclosure_version || typeof body.mobile!=='boolean') {
    throw error(400,'CN_CHECKOUT_INVALID','请重新确认当前会员价格和购买说明');
  }
  const {client,accountId}=store;
  const keyHash=hash(key);
  const {rows:[attempt]}=await client.query('SELECT order_id,mobile FROM cn_month_attempts WHERE account_id=$1 AND key_hash=$2',[accountId,keyHash]);
  const {rows:[{now}]}=await client.query('SELECT clock_timestamp() AS now');
  let order=attempt ? ownOrder(store,attempt.order_id) : latest(store);
  if (attempt && (attempt.mobile!==body.mobile || publicOrder(order,now).state!=='PENDING_PAYMENT')) throw conflict();
  if (order?.state==='PENDING_PAYMENT' && publicOrder(order,now).state==='EXPIRED') {
    throw error(409,'CN_RECHECK_REQUIRED','请先刷新上笔订单，核对是否已经付款');
  }
  if (order?.state!=='PENDING_PAYMENT') {
    const id=randomUUID(), sub=randomUUID();
    await client.query(`INSERT INTO subscriptions(subscription_id,account_id,sku,channel,state,auto_renew,disclosure_version,created_at)
      VALUES ($1,$2,$3,$4,'PENDING',false,$5,$6)`,[sub,accountId,PLAN.sku,CHANNEL,PLAN.disclosure_version,now]);
    await client.query(`INSERT INTO subscription_orders(order_id,account_id,subscription_id,sku,amount_fen,currency,state,channel,auto_renew,disclosure_version,created_at)
      VALUES ($1,$2,$3,$4,$5,'CNY','PENDING_PAYMENT',$6,false,$7,$8)`,[id,accountId,sub,PLAN.sku,PLAN.price_fen,CHANNEL,PLAN.disclosure_version,now]);
    await recordAcceptance(store,id,policy,now);
    order={order_id:id,created_at:now,state:'PENDING_PAYMENT'};
  } else {
    // Never attach today's terms to an old link, or silently revise an accepted contract.
    if(!(await accepted(store,order,policy)))throw conflict();
  }
  if (!attempt) await client.query('INSERT INTO cn_month_attempts(account_id,key_hash,mobile,order_id) VALUES ($1,$2,$3,$4)',[accountId,keyHash,body.mobile,order.order_id]);
  const result=publicOrder(order,now);
  const {rows:[{issued}]}=await client.query('SELECT clock_timestamp() AS issued');
  if (Date.parse(result.expires_at)-issued.getTime()<1000) throw conflict();
  return {order:result, checkout_url:provider.checkoutUrl({
    orderId:result.order_id,amountFen:PLAN.price_fen,mobile:body.mobile,expiresAt:result.expires_at,now:issued
  })};
}

// Both the verified callback and a verified query use this transaction. Do not
// hold a DB connection while contacting the gateway. No user-provided event is accepted.
async function settle(pool, event, expectedAccount=null) {
  if (!uuid(event?.orderId) || event.amountFen!==PLAN.price_fen || !event.tradeNo || !event.notifyId ||
      !['TRADE_SUCCESS','TRADE_FINISHED','TRADE_CLOSED','WAIT_BUYER_PAY'].includes(event.status)) throw conflict();
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE qiyu_app');
    const {rows:[lookup]}=await client.query('SELECT app.cn_month_owner($1) AS owner',[event.orderId]);
    const accountId=lookup?.owner;
    if (!accountId || expectedAccount && expectedAccount!==accountId) throw notFound();
    await client.query("SELECT set_config('app.account_id',$1,true)",[accountId]);
    await client.query('SELECT account_id FROM accounts WHERE account_id=$1 FOR UPDATE',[accountId]);
    const {rows:[order]}=await client.query(`SELECT o.*,s.transaction_ref_hash,s.state AS cycle_state,clock_timestamp() AS observed
        FROM subscription_orders o JOIN subscriptions s USING(account_id,subscription_id,channel,sku)
        WHERE o.account_id=$1 AND o.order_id=$2 AND NOT o.auto_renew AND NOT s.auto_renew FOR UPDATE`,[accountId,event.orderId]);
    if (!order || !isMonth(order) || order.amount_fen!==event.amountFen || order.currency!=='CNY' ||
        order.disclosure_version!==PLAN.disclosure_version) throw conflict();
    const tradeHash=hash(event.tradeNo);
    if (order.transaction_ref_hash && order.transaction_ref_hash!==tradeHash) throw conflict();
    await apply(client,order,event,tradeHash);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code==='23505') throw conflict();
    throw err;
  } finally { client.release(); }
}

async function apply(client,order,event,tradeHash) {
  const owner=order.account_id, sub=order.subscription_id;
  if (event.status==='WAIT_BUYER_PAY' || order.state==='REFUNDED') return;
  const closed=event.status==='TRADE_CLOSED';
  const refund=event.refundFen===PLAN.price_fen;
  if (event.refundFen!==0 && !refund) throw conflict(); // no partial-refund product
  if (closed && !refund && order.state==='PAID') throw conflict();
  const next=refund?'REFUNDED':closed?'CLOSED':'PAID';
  if (order.state===next) return;
  const when=Date.parse(event.paidAt);
  const created=new Date(order.created_at).getTime();
  if (next==='PAID' && (!Number.isFinite(when) || when<created-1000 ||
      when>created+CHECKOUT_TTL || when>order.observed.getTime()+60000)) throw conflict();
  const id='cn:'+hash(event.notifyId);
  const type=refund?'REFUND_FULL':closed?'PAYMENT_FAILED':'PURCHASE_SUCCEEDED';
  const fingerprint=hash(JSON.stringify([order.order_id,tradeHash,type,event.amountFen,event.refundFen]));
  await client.query(`INSERT INTO payment_events(provider_event_id,account_id,subscription_id,event_type,transaction_ref_hash,event_hash,outcome,effective_at,
      refund_ref_hash,refund_amount_fen,refund_currency) VALUES ($1,$2,$3,$4,$5,$6,'APPLIED',now(),$7,$8,$9)`,
    [id,owner,sub,type,tradeHash,fingerprint,refund?hash(id):null,refund?event.refundFen:null,refund?'CNY':null]);
  if (next==='PAID') {
    // A verified late payment may arrive after a second checkout. Preserve
    // both purchased cycles without overlapping benefits or resetting today's usage.
    const {rows:[prior]}=await client.query(`SELECT max(period_end) AS last_end FROM subscriptions
      WHERE account_id=$1 AND channel=$2 AND sku=$3 AND state='ACTIVE'`,[owner,CHANNEL,PLAN.sku]);
    // Entitlement reads use PostgreSQL time, including the first read after COMMIT.
    const start=Math.max(order.observed.getTime(),new Date(prior.last_end).getTime());
    await client.query(`UPDATE subscriptions SET state='ACTIVE',period_start=$3,period_end=$4,
        transaction_ref_hash=$5 WHERE account_id=$1 AND subscription_id=$2`,
      [owner,sub,new Date(start),new Date(start+MONTH),tradeHash]);
  } else if (refund) {
    // Refund notifications can precede the payment notification. A terminal
    // subscription must still carry a period under the existing schema.
    await client.query(`UPDATE subscriptions SET state='REFUNDED',refund_status='FULL',
        period_start=COALESCE(period_start,created_at),period_end=COALESCE(period_end,created_at+interval '720 hours'),
        transaction_ref_hash=$3 WHERE account_id=$1 AND subscription_id=$2`,[owner,sub,tradeHash]);
    // Shift only unstarted months into the gap left by a full refund.
    const {rows:queue}=await client.query(`SELECT subscription_id,period_start,period_end
      FROM subscriptions WHERE account_id=$1 AND channel=$2 AND sku=$3 AND state='ACTIVE'
      AND period_end>$4 ORDER BY period_start FOR UPDATE`,[owner,CHANNEL,PLAN.sku,order.observed]);
    let start=order.observed.getTime();
    for (const item of queue) {
      if (item.period_start<=start) { start=item.period_end.getTime(); continue; }
      await client.query('UPDATE subscriptions SET period_start=$3,period_end=$4 WHERE account_id=$1 AND subscription_id=$2',
        [owner,item.subscription_id,new Date(start),new Date(start+MONTH)]);
      start+=MONTH;
    }
  } else {
    await client.query('UPDATE subscriptions SET transaction_ref_hash=$3 WHERE account_id=$1 AND subscription_id=$2',[owner,sub,tradeHash]);
  }
  await client.query('UPDATE subscription_orders SET state=$3 WHERE account_id=$1 AND order_id=$2',[owner,order.order_id,next]);
}

async function accepted(store,order,policy) {
  const {rows:[record]}=await store.client.query(
    "SELECT terms->>'revision' AS revision FROM cn_month_acceptances WHERE account_id=$1 AND order_id=$2",
    [store.accountId,order.order_id]);
  return record?.revision===policy.terms.revision;
}

async function history(store,page) {
  const {rows}=await store.client.query(`SELECT o.order_id,o.created_at,o.state,o.amount_fen,a.accepted_at,a.terms,statement_timestamp() AS observed
    FROM subscription_orders o LEFT JOIN cn_month_acceptances a USING (account_id,order_id)
    WHERE o.account_id=$1 AND o.channel=$2 AND o.sku=$3 AND o.currency='CNY'
    ORDER BY o.created_at DESC,o.order_id DESC LIMIT 11 OFFSET $4`,[store.accountId,CHANNEL,PLAN.sku,page*10]);
  return {more:rows.length>10,orders:rows.slice(0,10).map(o=>({...publicOrder(o,o.observed),
    amount_fen:o.amount_fen,accepted_at:o.accepted_at,terms:o.terms}))};
}

module.exports={checkout,settle,latest,ownOrder,accepted,history};
