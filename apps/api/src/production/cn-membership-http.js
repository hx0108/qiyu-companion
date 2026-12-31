'use strict';

const { PLAN, error, publicOrder } = require('../domain/cn-membership');
const { currentDailyChatUsage } = require('../domain/daily-chat-usage');
const { authorizeAction, currentNoticeDisplayed } = require('../domain/authorize-action');
const { readUsage } = require('../domain/cn-membership-usage');
const { checkout, settle, ownOrder, latest, history, accepted } = require('../persistence/cn-month-orders');
const { salesPolicy, authorized, capacity } = require('../domain/cn-month-sales');
const { evaluateAccess } = require('../domain/access-policy');
const { readObject } = require('./request-json');

const root='/api/v1/cn-membership';
const callback='/api/v1/callbacks/payments/cn-alipay';
function accepts(method,path) {
  return method==='GET' && (path===root || path===root+'/return' || path===root+'/orders') ||
    method==='POST' && (path===root+'/checkout' || path===root+'/refresh' || path===callback);
}

function configure(environment) {
  if (environment.QIYU_CN_MEMBERSHIP_ENABLED!=='true') return null;
  const provider=require('../providers/cn-alipay').createCnAlipay(environment);
  // Suspending new sales must not prevent previously paid orders from settling.
  return {provider,...salesPolicy(environment)};
}

async function notify(req,res,pool,provider) {
  res.setHeader('Content-Type','text/plain; charset=utf-8');
  let event;
  try {
    if (!provider || !/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(req.headers['content-type'] || '')) throw Error();
    const chunks=[];
    let bytes=0;
    for await (const chunk of req.iterator({destroyOnReturn:false})) {
      bytes+=chunk.length;
      if (bytes>12288) {res.setHeader('Connection','close');throw Error();}
      chunks.push(chunk);
    }
    event=provider.verifyNotification(Buffer.concat(chunks));
  } catch {
    res.statusCode=400;
    return res.end('failure');
  }
  try {
    await settle(pool,event);
    res.end('success');
  } catch (err) {
    res.statusCode=err.status || 500;
    res.end('failure');
  }
}

function state(scoped,session) {
  if (session.has_trial_access) return {tier:'CLOSED_TRIAL',periodEnd:null,trialEligible:false};
  if (!scoped.cnMonth) throw error(503,'CN_MEMBERSHIP_UNAVAILABLE','会员服务暂不可用');
  return scoped.cnMonth;
}
function eligible(current) {
  return current.tier==='FREE' && !current.trialEligible;
}
async function databaseTime(scoped) {
  return (await scoped.client.query('SELECT clock_timestamp() AS observed')).rows[0].observed;
}
async function view(scoped,session,config) {
  const current=state(scoped,session);
  const usage=current.tier==='MEMBER'||current.tier==='FREE' ? await readUsage(scoped) : null;
  if (usage) usage.text={used:currentDailyChatUsage(scoped,session.account_id).chat_rounds,limit:current.tier==='MEMBER'?100:20};
  const id=session.account_id;
  const enabled=Boolean(config.provider && authorized(config,id));
  const now=await databaseTime(scoped);
  const order=publicOrder(latest(scoped),now);
  const allowed=enabled && eligible(current) && evaluateAccess(scoped.account(id),'START_TRIAL',
    {noticeDisplayed:currentNoticeDisplayed(scoped.noticeFor(id))}).allowed;
  const pending=order?.state==='PENDING_PAYMENT';
  const limitReached=allowed && !pending && order?.state!=='EXPIRED' && !await capacity(scoped.client,config,now);
  const canBuy=allowed && !limitReached && order?.state!=='EXPIRED' && (!pending || await accepted(scoped,order,config));
  return {plan:PLAN, tier:current.tier, period_end:current.periodEnd, trial_eligible:current.trialEligible,
    terms:config.terms??null, payment_enabled:enabled,query_enabled:Boolean(config.provider),
    sale_limit_reached:limitReached,can_purchase:canBuy,order,usage};
}

async function handle({req,res,path,store,reader,config,send,requestId}) {
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Referrer-Policy','no-referrer');
  const {provider,salesPaused}=config;
  if (path===callback) return notify(req,res,store.pool,provider);
  if (path===root+'/return') {
    res.writeHead(303,{Location:'/api/email-pilot/app/#cn-membership'});
    return res.end();
  }
  const session=await reader.resolveSession(String(req.headers.authorization||'').replace(/^Bearer\s+/i,''));
  const owner=session?.account_id;
  if (!owner) throw error(401,'AUTH_REQUIRED','请先登录');
  const body=req.method==='POST'?await readObject(req,1024):null;
  const reply=data=>send(res,200,data,requestId);
  if(path===root+'/orders'){
    const params=new URL(req.url,'http://localhost').searchParams;
    const page=params.get('page')??'0';
    if(params.size>1 || params.size && !params.has('page') || !/^(0|[1-9]\d{0,5})$/.test(page))
      throw error(400,'VALIDATION_ERROR','页码无效');
    return reply(await store.withAccountTransaction(owner,scoped=>history(scoped,Number(page))));
  }
  if (path===root+'/checkout') {
    if (!provider || salesPaused!==false) throw error(503,'CN_PAYMENT_DISABLED','暂未开放购买');
    if (!authorized(config,owner)) throw error(403,'CN_SALE_RESTRICTED','暂未开放购买');
    const result=await store.withAccountTransaction(owner,async scoped=>{
      authorizeAction(scoped.account(owner),'START_TRIAL',scoped);
      if (!eligible(state(scoped,session))) throw error(409,'CN_PURCHASE_UNAVAILABLE','请在体验或会员结束后再购买');
      return checkout(scoped,provider,body,req.headers['idempotency-key'],config);
    },{lockPayment:true});
    return reply(result);
  }
  if (path===root+'/refresh') {
    if (!provider) throw error(503,'CN_PAYMENT_DISABLED','支付查询暂不可用');
    if (!body || Object.keys(body).length!==1 || typeof body.order_id!=='string') throw error(400,'VALIDATION_ERROR','请提供订单号');
    const {order,expiredAtQuery}=await store.withAccountTransaction(owner,async scoped=>{
      const order=ownOrder(scoped,body.order_id);
      return {order,expiredAtQuery:publicOrder(order,await databaseTime(scoped)).state==='EXPIRED'};
    });
    if (order.state==='PENDING_PAYMENT' || order.state==='PAID') {
      let event;
      try { event=await provider.queryOrder({orderId:order.order_id}); }
      catch { throw error(502,'CN_QUERY_FAILED','暂时无法核实支付结果，请稍后刷新'); }
      if (event) {
        if (event.orderId!==order.order_id) throw error(409,'CN_PAYMENT_CONFLICT','订单信息不一致');
        await settle(store.pool,event,owner);
      } else if (expiredAtQuery) {
        // Signed TRADE_NOT_EXIST only. Timeouts and unresolved WAIT states
        // never clear the checkout. A concurrent callback always takes priority.
        await store.withAccountTransaction(owner,async scoped=>{
          const current=ownOrder(scoped,order.order_id);
          if (publicOrder(current,await databaseTime(scoped)).state==='EXPIRED') {
            await scoped.client.query("UPDATE subscription_orders SET state='CLOSED' WHERE account_id=$1 AND order_id=$2 AND state='PENDING_PAYMENT'",[owner,order.order_id]);
          }
        },{lockPayment:true});
      }
    }
  }
  return reply(await store.withAccountTransaction(owner,scoped=>view(scoped,session,config)));
}

module.exports={accepts,configure,handle};
