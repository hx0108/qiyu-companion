'use strict';

// Run explicitly against the disposable native PG16 test database only.
// A separate connection holds the account lock until both contenders have
// reached PostgreSQL. Promise.all by itself is insufficient evidence of a race.
const test = require('node:test');
const assert = require('node:assert/strict');
const {Pool} = require('pg');
const {randomUUID} = require('node:crypto');
const {setTimeout:delay} = require('node:timers/promises');
const {PostgresStore} = require('../src/persistence/postgres-store');
const {checkout,settle} = require('../src/persistence/cn-month-orders');
const {requireMonthSchema} = require('../src/domain/cn-membership');
const {consumeQuota,readUsage,reserveVoice,settleVoice} = require('../src/domain/cn-membership-usage');
const {reserveDailyChatUsage,commitDailyChatUsage,currentDailyChatUsage} = require('../src/domain/daily-chat-usage');

const database = 'qiyu_cn_month_race_test';
const runTag = 'month-race-' + randomUUID();
function nativePool() {
  const value = process.env.QIYU_CN_MONTH_RACE_URL;
  if (!value) throw Error('Dedicated disposable PG16 database required');
  let url;
  try { url = new URL(value); } catch { throw Error('Invalid isolated PG16 connection'); }
  if (!['postgres:','postgresql:'].includes(url.protocol) || url.hostname!=='127.0.0.1' ||
      url.pathname!=='/'+database || !url.port || !url.username || url.search || url.hash) {
    throw Error('Refusing non-test target');
  }
  return new Pool({host:'127.0.0.1',port:Number(url.port),database,ssl:false,
    user:decodeURIComponent(url.username),password:decodeURIComponent(url.password),
    max:6, application_name:runTag, connectionTimeoutMillis:5000, statement_timeout:20000});
}

async function compete(pool, accounts, contenders) {
  const holder = await pool.connect();
  let results;
  try {
    await holder.query('BEGIN');
    const locked = await holder.query('SELECT account_id FROM accounts WHERE account_id=ANY($1::uuid[]) ORDER BY account_id FOR UPDATE',[accounts]);
    assert.equal(locked.rowCount,accounts.length);
    results = Promise.allSettled(contenders.map(run=>Promise.resolve().then(run)));
    const end = Date.now()+10000;
    let waiting=0;
    while (Date.now()<end) {
      const {rows:[row]} = await pool.query(`SELECT count(DISTINCT pid)::int AS waiting
        FROM pg_stat_activity WHERE datname=current_database() AND application_name=$1
        AND wait_event_type='Lock' AND state='active' AND cardinality(pg_blocking_pids(pid))>0`,[runTag]);
      waiting=row.waiting;
      if (waiting===contenders.length) break;
      await delay(15);
    }
    assert.equal(waiting,contenders.length,'Expected two concurrent account lock waiters');
  } finally {
    try { await holder.query('ROLLBACK'); } finally { holder.release(); }
    if (results) await results;
  }
  return results;
}

const values=results=>results.map(item=>{
  if (item.status==='rejected') throw item.reason;
  return item.value;
});
function winner(results,code) {
  const failed=results.filter(r=>r.status==='rejected');
  assert.equal(failed.length,1);
  assert.equal(failed[0].reason.code,code);
  return results.findIndex(r=>r.status==='fulfilled');
}

test('国内月卡 · 原生 PG16 同时争用账户、交易号和最后一个名额', {timeout:120000},async t=>{
  const pool=nativePool();
  t.after(()=>pool.end());
  const {rows:[db]}=await pool.query(`SELECT current_database() AS db, current_setting('server_version_num')::int AS version,
    EXISTS(SELECT 1 FROM schema_migrations WHERE migration_id='148_cn_membership_usage.sql') AND
    EXISTS(SELECT 1 FROM schema_migrations WHERE migration_id='149_cn_manual_subscription_compat.sql') AND
    EXISTS(SELECT 1 FROM schema_migrations WHERE migration_id='150_cn_month_sales.sql') AS migrated`);
  assert.equal(db.db,database);
  assert.equal(Math.floor(db.version/10000),16);
  assert.equal(db.migrated,true);
  await requireMonthSchema(pool,{QIYU_CN_MEMBERSHIP_ENABLED:'true'});
  const store=new PostgresStore({pool,cnMembershipEnabled:true});
  const [a,b,c]=[randomUUID(),randomUUID(),randomUUID()];
  for (const id of [a,b,c]) {
    await pool.query("INSERT INTO accounts(account_id,age_status) VALUES($1,'AGE_PASS')",[id]);
    await pool.query('INSERT INTO account_interaction_controls(account_id) VALUES ($1)',[id]);
    await pool.query(`INSERT INTO required_notices(account_id,type,notice_version,state,displayed_at)
      VALUES ($1,'AI_IDENTITY','ai_identity_m1.0','DISPLAYED',now())`,[id]);
    await pool.query(`INSERT INTO subscriptions(account_id,sku,channel,state,disclosure_version,period_start,period_end)
      VALUES ($1,'fixture-trial','DEVELOPMENT_TRIAL','EXPIRED','test',now()-interval '8 days',now()-interval '1 day')`,[id]);
  }
  const provider={checkoutUrl:({orderId})=>'https://example.invalid/'+orderId};
  const policy=require('./helpers/cn-sale-policy.cjs').fixtureSales(a,b,c);
  const purchase=(id,key=randomUUID(),sales=policy,mobile=true)=>store.withAccountTransaction(id,scoped=>{
    assert.equal(scoped.cnMonth.tier,'FREE');
    assert.equal(scoped.cnMonth.trialEligible,false);
    return checkout(scoped,provider,{sku:'CN_MONTH_30',disclosure_version:'cn-month-v1',mobile,
      accepted_terms:sales.terms.revision},key,sales);
  },{lockPayment:true});
  const makeEvent=(order,tradeNo)=>({orderId:order.order_id,tradeNo,notifyId:randomUUID(),
    amountFen:1990,refundFen:0,status:'TRADE_SUCCESS',paidAt:new Date().toISOString()});
  let paymentForA;
  const read=id=>store.withAccountTransaction(id,async s=>({
    tier:s.cnMonth.tier, quota:await readUsage(s), text:currentDailyChatUsage(s,id),
    granted:[...s.paymentEvents.values()].filter(x=>x.event_type==='PURCHASE_SUCCEEDED').length
  }));
  const transact=(id,fn)=>store.withAccountTransaction(id,fn,{lockDailyUsage:true});
  const round=(s,id)=>commitDailyChatUsage(s,reserveDailyChatUsage(s,{accountId:id}),{billedInputTokens:1});

  await t.test('one free text slot admits just one transaction, upgrade preserves usage',async()=>{
    await transact(a,s=>{for(let i=0;i<19;i++)round(s,a);});
    const enter=()=>transact(a,s=>round(s,a));
    winner(await compete(pool,[a],[enter,enter]),'DAILY_CHAT_LIMIT_REACHED');
    assert.equal((await read(a)).text.chat_rounds,20);
    assert.equal((await read(a)).text.reserved_input_tokens,0);
  });

  await t.test('two different keys, one payable order, callback and query settle only once',async()=>{
    const [one,two]=values(await compete(pool,[a],[()=>purchase(a),()=>purchase(a)]));
    assert.equal(one.order.order_id,two.order.order_id);
    assert.equal((await pool.query("SELECT order_id FROM subscription_orders WHERE account_id=$1",[a])).rowCount,1);
    const event=makeEvent(one.order,randomUUID());
    paymentForA=event;
    values(await compete(pool,[a],[()=>settle(pool,event),()=>settle(pool,{...event,notifyId:randomUUID()},a)]));
    const active=await read(a);
    assert.equal(active.tier,'MEMBER');
    assert.equal(active.granted,1);
    assert.equal(active.text.remaining_chat_rounds,80);
  });

  await t.test('last member photo, daily text rollback and final second of call time remain atomic',async()=>{
    await transact(a,async s=>{
      for(let i=0;i<4;i++)await consumeQuota(s,'IMAGE');
      const first=await reserveVoice(s,900000);
      await settleVoice(s,first,900000);
      const second=await reserveVoice(s,900000);
      await settleVoice(s,second,299000);
    });
    const photo=()=>transact(a,async s=>{round(s,a);await consumeQuota(s,'IMAGE');});
    winner(await compete(pool,[a],[photo,photo]),'CN_MEMBERSHIP_QUOTA_EXCEEDED');
    const updated=await read(a);
    assert.equal(updated.text.chat_rounds,21);
    assert.deepEqual(updated.quota.image,{used:5,limit:5});
    const call=()=>transact(a,s=>reserveVoice(s,900000));
    const outcomes=await compete(pool,[a],[call,call]);
    const ticket=outcomes[winner(outcomes,'CN_MEMBERSHIP_QUOTA_EXCEEDED')].value;
    assert.equal(ticket.units,1);
    await transact(a,s=>settleVoice(s,ticket,1000));
    assert.deepEqual((await read(a)).quota.voice_seconds,{used:1200,limit:1200});
  });

  await t.test('PC and H5 compete for final shared slot, loser rolls back and winner can retry',async()=>{
    const used=await pool.query("SELECT reserved_fen FROM cn_month_daily WHERE sale_day=(now() AT TIME ZONE 'Asia/Shanghai')::date");
    const last={...policy,dailyFen:used.rows[0].reserved_fen+1990};
    const results=await compete(pool,[b,c],[()=>purchase(b,randomUUID(),last,false),()=>purchase(c,randomUUID(),last,true)]);
    const i=winner(results,'CN_SALE_LIMIT');
    assert.equal((await purchase([b,c][i],randomUUID(),last)).order.order_id,results[i].value.order.order_id);
    for(const table of ['subscription_orders','cn_month_acceptances']){
      assert.equal((await pool.query('SELECT * FROM '+table+' WHERE account_id=ANY($1::uuid[])',[[b,c]])).rowCount,1);
    }
    assert.equal((await pool.query("SELECT reserved_fen FROM cn_month_daily WHERE sale_day=(now() AT TIME ZONE 'Asia/Shanghai')::date")).rows[0].reserved_fen,last.dailyFen);
  });

  await t.test('only one owner can settle a given provider trade, loser transaction is rolled back',async()=>{
    const [first,second]=await Promise.all([purchase(b),purchase(c)]);
    const shared=randomUUID();
    const receipts=[makeEvent(first.order,shared),makeEvent(second.order,shared)];
    // The API host may be ahead of PostgreSQL. After a successful verified
    // payment, the very first independent read must already see the cycle.
    const now=Date.now;
    let result;
    try {
      Date.now=()=>now()+15000;
      result=await compete(pool,[b,c],receipts.map(e=>()=>settle(pool,e)));
    } finally {Date.now=now;}
    const index=winner(result,'CN_PAYMENT_CONFLICT');
    const ids=[b,c];
    const active=await read(ids[index]);
    const waiting=await read(ids[1-index]);
    if(active.tier!=='MEMBER'){
      const {rows}=await pool.query(`SELECT state,channel,
        extract(epoch FROM period_start-clock_timestamp())*1000 AS ms_to_start,
        extract(epoch FROM clock_timestamp())*1000-$2 AS db_clock_offset
        FROM subscriptions WHERE account_id=$1 AND channel='ALIPAY_H5'`,[ids[index],Date.now()]);
      t.diagnostic(JSON.stringify({rows,granted:active.granted}));
    }
    assert.equal(active.tier,'MEMBER');
    assert.equal(active.granted,1);
    assert.equal(waiting.tier,'FREE');
    assert.equal(waiting.granted,0);
    assert.equal((await pool.query('SELECT state FROM subscription_orders WHERE account_id=$1',[ids[1-index]])).rows[0].state,'PENDING_PAYMENT');
    await assert.rejects(settle(pool,receipts[index],ids[1-index]),{code:'CN_ORDER_NOT_FOUND'});
  });

  await t.test('late purchase cannot reverse full refund or reopen the daily free allowance',async()=>{
    const {rows:[order]}=await pool.query('SELECT order_id FROM subscription_orders WHERE account_id=$1',[a]);
    const {rows:[receipt]}=await pool.query("SELECT provider_event_id FROM payment_events WHERE account_id=$1 AND event_type='PURCHASE_SUCCEEDED'",[a]);
    assert.ok(receipt.provider_event_id);
    const paid=paymentForA;
    assert.equal(paid.orderId,order.order_id);
    const refund={...paid,refundFen:1990,status:'TRADE_CLOSED',notifyId:randomUUID()};
    values(await compete(pool,[a],[()=>settle(pool,refund),()=>settle(pool,{...paid,notifyId:randomUUID()})]));
    const ended=await read(a);
    assert.equal(ended.tier,'FREE');
    assert.equal(ended.granted,1);
    assert.equal(ended.text.remaining_chat_rounds,0);
    assert.deepEqual(ended.quota.image,{used:5,limit:1});
    assert.equal((await pool.query("SELECT 1 FROM payment_events WHERE account_id=$1 AND event_type='REFUND_FULL'",[a])).rowCount,1);
  });
});
