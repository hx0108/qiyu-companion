'use strict';

const PLAN = Object.freeze({
  sku:'CN_MONTH_30', price_fen:1990, currency:'CNY', days:30, auto_renew:false,
  disclosure_version:'cn-month-v1'
});
const MONTH = PLAN.days * 86400000;
const CHECKOUT_TTL = 15 * 60000;
const CHANNEL = 'ALIPAY_H5';

function error(status, code, message) {
  return Object.assign(new Error(message),{status,code});
}

function monthFor(accountId, createdAt, cycles, legacy, now) {
  const active = item => new Date(item.period_start) <= now && new Date(item.period_end) > now;
  const paid = cycles.find(item => item.channel===CHANNEL && item.sku===PLAN.sku && item.state==='ACTIVE' && active(item));
  const trial = cycles.find(item => item.channel==='DEVELOPMENT_TRIAL');
  const protectedCycle = cycles.find(item =>
    (item.channel==='DEVELOPMENT_TRIAL' && item.state==='TRIAL' ||
      item.channel==='MANUAL_OFFLINE_PAYMENT' && item.state==='ACTIVE') && active(item));
  if (legacy || protectedCycle) {
    return {tier:legacy?'CLOSED_TRIAL':'TRIAL', trialEligible:false,
      periodEnd:legacy?null:new Date(protectedCycle.period_end).toISOString(), quota:null};
  }
  const anchor = new Date(createdAt).getTime();
  const start = paid ? new Date(paid.period_start).getTime() : anchor + Math.max(0,Math.floor((now-anchor)/MONTH))*MONTH;
  const periodEnd = new Date(paid ? paid.period_end : start+MONTH).toISOString();
  const tier = paid?'MEMBER':'FREE';
  return {tier, trialEligible:!trial && !paid, periodEnd:paid?periodEnd:null,
    quota:{accountId,tier,periodStart:new Date(start).toISOString(),periodEnd}};
}

// Shared by the email business, room, story, reading and realtime transactions.
// No membership switch is inferred from a client header, SKU, or a model response.
async function attachMembership(store) {
  const {rows} = await store.client.query(
    `SELECT a.created_at, app.cn_has_legacy_invite() AS legacy, statement_timestamp() AS observed,
      s.sku,s.channel,s.state,s.period_start,s.period_end
     FROM accounts a LEFT JOIN subscriptions s ON s.account_id=a.account_id
       AND (s.channel='DEVELOPMENT_TRIAL' OR s.state='ACTIVE' AND s.channel IN ('MANUAL_OFFLINE_PAYMENT','ALIPAY_H5'))
     WHERE a.account_id=$1`, [store.accountId]);
  if (!rows.length) throw error(403,'ACCOUNT_NOT_OPEN','账号不可用');
  const row=rows[0];
  store.cnMonth = monthFor(store.accountId,row.created_at,rows,row.legacy,new Date(row.observed));
  store.cnMembership = store.cnMonth.quota;
}

async function requireMonthSchema(pool, environment) {
  if (environment.QIYU_CN_MEMBERSHIP_ENABLED!=='true') return;
  const client=await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    await client.query('SET LOCAL ROLE qiyu_app');
    const {rows:[row]}=await client.query(`SELECT
      app.cn_month_owner('00000000-0000-0000-0000-000000000000'::uuid) IS NULL
      AND NOT app.cn_has_legacy_invite()
      AND EXISTS (SELECT 1 FROM public.schema_migrations WHERE migration_id='149_cn_manual_subscription_compat.sql')
      AND EXISTS (SELECT 1 FROM public.schema_migrations WHERE migration_id='150_cn_month_sales.sql')
      AND has_table_privilege(current_user,'cn_month_acceptances','INSERT')
      AND has_table_privilege(current_user,'cn_month_acceptances','SELECT')
      AND has_table_privilege(current_user,'cn_month_daily','SELECT')
      AND has_function_privilege(current_user,'app.cn_reserve_month(date,integer)','EXECUTE')
      AND has_table_privilege(current_user,'cn_month_attempts','INSERT')
      AND has_column_privilege(current_user,'cn_membership_usage','next_segment','UPDATE')
      AND has_table_privilege(current_user,'cn_membership_usage','INSERT')
      AND has_table_privilege(current_user,'payment_events','INSERT') AS ready`);
    if (!row?.ready) throw Error('unavailable');
  } catch {
    throw Object.assign(Error('CN_MEMBERSHIP_SCHEMA_REQUIRED'),{code:'CN_MEMBERSHIP_SCHEMA_REQUIRED'});
  } finally { try { await client.query('ROLLBACK'); } finally { client.release(); } }
}

function isMonth(order) {
  return order.channel===CHANNEL && order.sku===PLAN.sku;
}
function publicOrder(order, now=new Date()) {
  if (!order) return null;
  const created = new Date(order.created_at);
  const expires = new Date(created.getTime()+CHECKOUT_TTL);
  return {order_id:order.order_id,created_at:created.toISOString(),expires_at:expires.toISOString(),
    state:order.state==='PENDING_PAYMENT' && expires<=now?'EXPIRED':order.state};
}

module.exports={requireMonthSchema,PLAN,CHANNEL,MONTH,CHECKOUT_TTL,error,monthFor,attachMembership,isMonth,publicOrder};
