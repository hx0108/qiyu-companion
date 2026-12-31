'use strict';

const {createHash}=require('node:crypto');
const {PLAN,CHECKOUT_TTL,error}=require('./cn-membership');
const account=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const email=/^[a-zA-Z0-9_+.-]{1,64}@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/;

function agreement(environment) {
  const operator=environment.QIYU_CN_OPERATOR?.trim();
  const support=environment.QIYU_CN_SUPPORT_EMAIL?.trim();
  if(!operator || operator.length>60 || /[<>\x00-\x1f]/.test(operator) ||
      !support || support.length>254 || !email.test(support)) return null;
  const text={
    version:'cn-month-terms-v1',operator,support,
    service:'栖语为成年人提供 AI 角色互动。月卡仅供本账号使用，19.90 元一次，支付宝付款经核实后生效，连续 30 天（720 小时）。不自动续费。到期转免费，角色与记忆按原保存和删除规则处理。会员不改变年龄、安全、授权和内容限制。',
    quota:'每天 100 轮对话、5 次图片、20 次朗读。北京时间零点更新，开通不重置当日用量。私聊、图片、剧场和小客厅共用对话额度，32 万输入 token 日限可能先用完。每期实时通话 20 分钟，单次最多 15 分钟，出声后按秒计。小客厅 90 次角色回复、剧场 20 局（含重演和新分支），可有 3 个活跃角色。',
    refund:'重复扣款、付款未到账、未按约提供服务，或有其他退款诉求，可在购买记录核对订单号后联系人工客服。请说明订单号、问题和诉求。客服核对交易及履行情况后回复，可要求补履行或依法退款。符合条件的款项按原支付路径退回，到账以渠道处理为准。提交申请不会自动退款。全额退款确认后该期权益终止。依法享有的解除、退款、赔偿等权利不受限制。',
    dispute:'如服务调整或停止，将依法告知并处理未履行部分。违约方依法承担相应责任。如有异议，可通过客服或站内服务投诉申请复核，也可依法投诉或诉讼。',
    privacy:'为订立和履行合同、处理售后，栖语记录账号关联、协议内容与确认时间、订单、支付渠道、金额、状态、交易校验摘要和权益。向支付宝传递订单号、商品、金额等支付所需信息，不附聊天内容。订单与售后资料按履约、争议处理及法定留存所需的最短期限保存。可联系经营者查询、更正、复制或申请删除。请勿发送密码、验证码、聊天记录或完整支付截图。'
  };
  return Object.freeze({...text,revision:createHash('sha256').update(JSON.stringify(text)).digest('hex')});
}

// Separate from gateway credentials. A bad sales setting must leave settlement available.
function salesPolicy(env) {
  const terms=agreement(env);
  const list=(env.QIYU_CN_SALE_ACCOUNTS||'').split(',').map(x=>x.trim().toLowerCase());
  const accounts=new Set(list.every(x=>account.test(x)) ? list : []);
  function cap(raw,max) {
    if(raw===undefined)return max;
    return /^[1-9]\d{0,5}$/.test(raw) && Number(raw)<=max ? Number(raw) : 0;
  }
  const dailyFen=cap(env.QIYU_CN_DAILY_FEN,100000);
  const singleFen=cap(env.QIYU_CN_SINGLE_FEN,5000);
  return {terms,accounts,dailyFen,singleFen,salesPaused:env.QIYU_CN_SALES_PAUSED!=='false' ||
    !terms || !accounts.size || singleFen<PLAN.price_fen || dailyFen<PLAN.price_fen};
}

function authorized(config,id) {
  return config.salesPaused===false && Boolean(config.terms && config.accounts?.has(id)) &&
    config.singleFen<=5000 && config.singleFen>=PLAN.price_fen && withinLimit(config,0);
}
function withinLimit(config,used) {
  return Number.isSafeInteger(config.dailyFen) && config.dailyFen<=100000 &&
    Number.isSafeInteger(used) && used>=0 && used+PLAN.price_fen<=config.dailyFen;
}
function businessDays(now) {
  const date=ms=>new Date(ms+8*3600000).toISOString().slice(0,10);
  return [...new Set([date(now.getTime()),date(now.getTime()+CHECKOUT_TTL)])];
}
async function capacity(client,config,now) {
  const {rows:[row]}=await client.query(
    'SELECT coalesce(max(reserved_fen),0) AS used FROM cn_month_daily WHERE sale_day=ANY($1::date[])',[businessDays(now)]);
  return withinLimit(config,row.used);
}

// The counter, order and proof of acceptance commit together. Never reuse slots for
// closures or refunds. A link spanning midnight could be paid on either day.
async function recordAcceptance(store,id,config,now) {
  for(const day of businessDays(now)){
    const {rows:[row]}=await store.client.query('SELECT app.cn_reserve_month($1::date,$2::int) AS ok',[day,config.dailyFen]);
    if(!row.ok)throw error(409,'CN_SALE_LIMIT','今日可售额度不足，请稍后再试');
  }
  await store.client.query('INSERT INTO cn_month_acceptances(order_id,account_id,terms) VALUES ($1,$2,$3)',
    [id,store.accountId,config.terms]);
}

module.exports={salesPolicy,authorized,businessDays,withinLimit,capacity,recordAcceptance};
