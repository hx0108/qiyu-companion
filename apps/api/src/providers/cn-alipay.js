'use strict';

// Alipay OpenAPI 2.0, RSA2 public-key mode. No client-supplied payment fields or keys.
const { createPrivateKey, createPublicKey, sign, verify } = require('node:crypto');

const GATEWAY = 'https://openapi.alipay.com/gateway.do';
const TRADE_STATES = new Set(['TRADE_SUCCESS', 'TRADE_FINISHED', 'TRADE_CLOSED', 'WAIT_BUYER_PAY']);
const ORDER = /^[a-zA-Z0-9_-]{1,64}$/;

function check(valid) {
  if (!valid) throw new Error('Invalid Alipay data');
}

// Keep provider responses, signed URLs, PEM errors and buyer data out of callers' logs.
function failure(code) {
  return Object.assign(new Error(code), { code });
}

function beijing(value) {
  return new Date(new Date(value).getTime() + 8 * 3600_000).toISOString().slice(0, 19).replace('T', ' ');
}

function paymentTime(value) {
  check(typeof value === 'string' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value));
  const date = new Date(value.replace(' ', 'T') + '+08:00');
  check(beijing(date) === value);
  return date.toISOString();
}

function toFen(value) {
  // Parse decimal strings directly. The gateway can omit trailing zeroes.
  check(typeof value === 'string' && /^\d{1,9}(?:\.\d{1,2})?$/.test(value));
  const [whole, fraction = ''] = value.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

function canonical(fields) {
  return Object.keys(fields).sort().map(key => key + '=' + fields[key]).join('&');
}

function verifyPlatform(publicKey, data, signature) {
  check(typeof signature === 'string' && /^[a-zA-Z0-9+/]+={0,2}$/.test(signature));
  check(verify('RSA-SHA256', Buffer.from(data), publicKey, Buffer.from(signature, 'base64')));
}

// Shared by callbacks and active queries. Check the local order's expected amount
// and lock its transaction identity in the same transaction as granting access.
function tradeEvent(fields, notifyId, time) {
  const { out_trade_no: orderId, trade_no: tradeNo, trade_status: status } = fields;
  check(typeof orderId === 'string' && ORDER.test(orderId));
  check(typeof tradeNo === 'string' && /^\d{1,64}$/.test(tradeNo));
  check(TRADE_STATES.has(status) && fields.additional_status !== 'SELLER_NOT_RECEIVED');
  check(fields.trans_currency === undefined || fields.trans_currency === 'CNY');
  check(fields.currency === undefined || fields.currency === 'CNY');
  const amountFen = toFen(fields.total_amount);
  const paidAt = time ? paymentTime(time) : null;
  if (status === 'TRADE_SUCCESS' || status === 'TRADE_FINISHED') check(paidAt);
  // A CLOSED query may omit refund_fee. Only a previously paid trade implies
  // a full refund; an unpaid timeout is also reported as CLOSED.
  const refundFen = fields.refund_fee !== undefined ? toFen(fields.refund_fee)
    : status === 'TRADE_CLOSED' && paidAt ? amountFen : 0;
  check(amountFen > 0 && refundFen <= amountFen);
  if (status === 'WAIT_BUYER_PAY') check(!paidAt && refundFen === 0);
  // A paid trade cannot be treated as an unpaid timeout just because it closed.
  if (status === 'TRADE_CLOSED' && paidAt) check(refundFen > 0);
  return { orderId, amountFen, tradeNo, notifyId, status, refundFen, paidAt };
}

function readConfig(env) {
  try {
    const appId = env.QIYU_CN_ALIPAY_APP_ID;
    const sellerId = env.QIYU_CN_ALIPAY_SELLER_ID;
    check(/^\d{16}$/.test(appId) && /^\d{16}$/.test(sellerId));
    const origin = new URL(env.QIYU_CN_ALIPAY_ORIGIN);
    check(origin.protocol === 'https:' && origin.href === origin.origin + '/');
    const privateKey = createPrivateKey(env.QIYU_CN_ALIPAY_PRIVATE_KEY.replaceAll('\\n', '\n'));
    const platform = env.QIYU_CN_ALIPAY_PUBLIC_KEY.replaceAll('\\n', '\n').trim();
    check(platform.startsWith('-----BEGIN PUBLIC KEY-----'));
    const publicKey = createPublicKey(platform);
    for (const key of [privateKey, publicKey]) {
      check(key.asymmetricKeyType === 'rsa' && key.asymmetricKeyDetails.modulusLength >= 2048);
    }
    check(!createPublicKey(privateKey).equals(publicKey));
    return { appId, sellerId, privateKey, publicKey, base: origin.origin + '/api/email-pilot/app/api/v1' };
  } catch {
    throw failure('CN_ALIPAY_CONFIG_INVALID');
  }
}

function createCnAlipay(environment = process.env, fetchImpl = globalThis.fetch) {
  if (environment.QIYU_CN_ALIPAY_ENABLED !== 'true') return null;
  const { appId, sellerId, privateKey, publicKey, base } = readConfig(environment);

  function signed(method, biz, now, extra = {}) {
    const fields = {
      app_id: appId, method, format: 'JSON', charset: 'utf-8', sign_type: 'RSA2',
      timestamp: beijing(now), version: '1.0', ...extra, biz_content: JSON.stringify(biz)
    };
    fields.sign = sign('RSA-SHA256', Buffer.from(canonical(fields)), privateKey).toString('base64');
    return new URLSearchParams(fields);
  }

  function checkoutUrl({ orderId, amountFen, mobile = false, expiresAt, now = new Date() }) {
    check(typeof orderId === 'string' && ORDER.test(orderId) && typeof mobile === 'boolean');
    check(Number.isSafeInteger(amountFen) && amountFen > 0 && amountFen <= 99999999999);
    const deadline = beijing(expiresAt);
    check(deadline > beijing(now));
    const returnUrl = base + '/cn-membership/return';
    const biz = {
      out_trade_no: orderId,
      total_amount: Math.floor(amountFen / 100) + '.' + String(amountFen % 100).padStart(2, '0'),
      subject: '栖语会员 30 天', time_expire: deadline,
      product_code: mobile ? 'QUICK_WAP_WAY' : 'FAST_INSTANT_TRADE_PAY'
    };
    if (mobile) biz.quit_url = returnUrl;
    const params = signed(mobile ? 'alipay.trade.wap.pay' : 'alipay.trade.page.pay', biz, now, {
      notify_url: base + '/callbacks/payments/cn-alipay', return_url: returnUrl
    });
    return GATEWAY + '?' + params.toString().replaceAll('+', '%20');
  }

  function verifyNotification(rawBody) {
    try {
      check(typeof rawBody === 'string' || Buffer.isBuffer(rawBody));
      check(Buffer.byteLength(rawBody) <= 65536);
      const body = typeof rawBody === 'string' ? rawBody : new TextDecoder('utf-8', { fatal: true }).decode(rawBody);
      const fields = Object.create(null);
      for (const [key, value] of new URLSearchParams(body)) {
        check(/^[a-z][a-z0-9_]*$/.test(key) && !Object.hasOwn(fields, key));
        check(!value.includes('\uFFFD') && !/&[a-z][a-z0-9_]*=/.test(value));
        fields[key] = value;
      }
      const { sign: signature, sign_type: signType, ...data } = fields;
      check(signType === 'RSA2');
      verifyPlatform(publicKey, canonical(data), signature);
      check(data.app_id === appId && data.seller_id === sellerId && data.notify_type === 'trade_status_sync');
      check(data.notify_id && data.notify_id.length <= 128 && !/\s/.test(data.notify_id));
      return tradeEvent(data, data.notify_id, data.gmt_payment);
    } catch {
      throw failure('CN_ALIPAY_NOTIFICATION_INVALID');
    }
  }

  async function queryOrder({ orderId }) {
    try {
      check(typeof orderId === 'string' && ORDER.test(orderId));
      const params = signed('alipay.trade.query', { out_trade_no: orderId }, new Date());
      const body = new URLSearchParams({ biz_content: params.get('biz_content') });
      params.delete('biz_content');
      const response = await fetchImpl(GATEWAY + '?' + params, {
        method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(5000)
      });
      check(response.ok);
      // Verify the exact JSON token from the wire; re-serialization can change signed bytes.
      const raw = await response.text();
      check(raw.length <= 262144);
      const match = /^\s*\{\s*"alipay_trade_query_response"\s*:\s*(\{[\s\S]*\})\s*,\s*"sign"\s*:\s*"([^"]+)"\s*\}\s*$/.exec(raw);
      check(match);
      verifyPlatform(publicKey, match[1], match[2]);
      const data = JSON.parse(match[1]);
      // Public-key query responses normally omit app_id and seller_id.
      check(data.app_id === undefined || data.app_id === appId);
      check(data.seller_id === undefined || data.seller_id === sellerId);
      if (data.code === '40004' && data.sub_code === 'ACQ.TRADE_NOT_EXIST') {
        // Only an unambiguous absence may release an expired checkout for repurchase.
        check(data.out_trade_no === undefined || data.out_trade_no === orderId);
        check(data.trade_status === undefined && data.trade_no === undefined && data.send_pay_date === undefined);
        return null;
      }
      check(data.code === '10000' && data.out_trade_no === orderId);
      return tradeEvent(data, 'query:' + orderId + ':' + data.trade_status, data.send_pay_date);
    } catch {
      throw failure('CN_ALIPAY_QUERY_FAILED');
    }
  }

  return Object.freeze({ checkoutUrl, verifyNotification, queryOrder });
}

module.exports = { createCnAlipay };
