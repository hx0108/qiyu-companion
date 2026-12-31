'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync, sign, verify } = require('node:crypto');
const { createCnAlipay } = require('../src/providers/cn-alipay');

const keyPair = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
const app = keyPair();
const platform = keyPair();
const publicPem = key => key.export({ type: 'spki', format: 'pem' });
const env = {
  QIYU_CN_ALIPAY_ENABLED: 'true',
  QIYU_CN_ALIPAY_APP_ID: '2026000000000001',
  QIYU_CN_ALIPAY_SELLER_ID: '2088000000000001',
  QIYU_CN_ALIPAY_ORIGIN: 'https://cn.example.test',
  QIYU_CN_ALIPAY_PRIVATE_KEY: app.privateKey.export({ type: 'pkcs8', format: 'pem' }).replaceAll('\n', '\\n'),
  QIYU_CN_ALIPAY_PUBLIC_KEY: publicPem(platform.publicKey)
};
const order = {
  orderId: 'e0920cdf-0cc6-4b56-a27e-014908bd6579', amountFen: 1990,
  now: '2026-12-29T16:00:01.849Z', expiresAt: '2026-12-29T16:15:01.849Z'
};
const trade = {
  out_trade_no: order.orderId, trade_no: '2026123022001100000000000001',
  total_amount: '19.90', trade_status: 'TRADE_SUCCESS'
};
const event = {
  orderId: order.orderId, amountFen: 1990, tradeNo: trade.trade_no,
  status: 'TRADE_SUCCESS', paidAt: '2026-12-29T16:01:00.000Z', refundFen: 0, notifyId: 'test-id-1'
};
const signature = text => sign('RSA-SHA256', Buffer.from(text), platform.privateKey).toString('base64');
function notify(overrides = {}) {
  const fields = {
    ...trade, app_id: env.QIYU_CN_ALIPAY_APP_ID, seller_id: env.QIYU_CN_ALIPAY_SELLER_ID,
    notify_type: 'trade_status_sync', notify_id: 'test-id-1', gmt_payment: '2026-12-30 00:01:00',
    subject: '栖语 100% +', ...overrides
  };
  const content = Object.keys(fields).sort().map(key => key + '=' + fields[key]).join('&');
  return new URLSearchParams({ ...fields, sign_type: 'RSA2', sign: signature(content) }).toString();
}
function queryResponse(values, mutate = value => value) {
  const raw = JSON.stringify(values, null, 1);
  return new Response(mutate('{"alipay_trade_query_response":' + raw + ',"sign":"' + signature(raw) + '"}'));
}
function verifyRequest(params) {
  const supplied = params.get('sign');
  params.delete('sign');
  params.sort();
  const text = Array.from(params, ([name, value]) => name + '=' + value).join('&');
  assert.equal(verify('RSA-SHA256', Buffer.from(text), app.publicKey, Buffer.from(supplied, 'base64')), true);
  assert.equal(params.get('app_id'), env.QIYU_CN_ALIPAY_APP_ID);
  assert.equal(params.get('sign_type'), 'RSA2');
  return JSON.parse(params.get('biz_content'));
}

test('Alipay stays disabled without opt-in and rejects incomplete or unsafe production config', () => {
  assert.equal(createCnAlipay({}), null);
  assert.equal(createCnAlipay({ ...env, QIYU_CN_ALIPAY_ENABLED: 'false' }), null);
  for (const bad of [
    { QIYU_CN_ALIPAY_PUBLIC_KEY: '' }, { QIYU_CN_ALIPAY_PUBLIC_KEY: publicPem(app.publicKey) },
    { QIYU_CN_ALIPAY_PRIVATE_KEY: 'unknown-secret' }, { QIYU_CN_ALIPAY_APP_ID: '' },
    { QIYU_CN_ALIPAY_SELLER_ID: 'wrong' }, { QIYU_CN_ALIPAY_ORIGIN: 'http://cn.example.test' },
    { QIYU_CN_ALIPAY_ORIGIN: 'https://user:pass@cn.example.test/' },
    { QIYU_CN_ALIPAY_ORIGIN: 'https://cn.example.test/pay?redirect=elsewhere' }
  ]) assert.throws(() => createCnAlipay({ ...env, ...bad }), { code: 'CN_ALIPAY_CONFIG_INVALID' });
});

test('signed page and WAP orders bind the same server amount, merchant callback and Beijing deadline', () => {
  const provider = createCnAlipay(env);
  for (const mobile of [false, true]) {
    const url = new URL(provider.checkoutUrl({ ...order, mobile }));
    const params = url.searchParams;
    assert.equal(url.origin + url.pathname, 'https://openapi.alipay.com/gateway.do');
    assert.equal(params.get('method'), mobile ? 'alipay.trade.wap.pay' : 'alipay.trade.page.pay');
    assert.equal(params.get('timestamp'), '2026-12-30 00:00:01');
    assert.equal(params.get('notify_url'), env.QIYU_CN_ALIPAY_ORIGIN + '/api/email-pilot/app/api/v1/callbacks/payments/cn-alipay');
    assert.equal(params.get('return_url'), env.QIYU_CN_ALIPAY_ORIGIN + '/api/email-pilot/app/api/v1/cn-membership/return');
    const biz = verifyRequest(params);
    assert.equal(biz.out_trade_no, order.orderId);
    assert.equal(biz.total_amount, '19.90');
    assert.equal(biz.product_code, mobile ? 'QUICK_WAP_WAY' : 'FAST_INSTANT_TRADE_PAY');
    assert.equal(biz.time_expire, '2026-12-30 00:15:01');
    assert.match(biz.subject, /栖语.*30/);
    if (mobile) assert.equal(biz.quit_url, params.get('return_url'));
  }
  for (const bad of [{ amountFen: 19.9 }, { amountFen: 0 }, { orderId: 'id&other' }, { expiresAt: order.now }]) {
    assert.throws(() => provider.checkoutUrl({ ...order, ...bad }));
  }
});

test('signed callbacks are decoded once and preserve payment identity across retries and refunds', () => {
  const provider = createCnAlipay(env);
  assert.deepEqual(provider.verifyNotification(Buffer.from(notify())), event);
  assert.deepEqual(provider.verifyNotification(notify({ total_amount: '19.9' })), event);
  assert.deepEqual(provider.verifyNotification(notify({ trade_status: 'TRADE_CLOSED', refund_fee: '19.90' })),
    { ...event, status: 'TRADE_CLOSED', refundFen: 1990 });
  assert.equal(provider.verifyNotification(notify({ refund_fee: '0.01' })).refundFen, 1);
  assert.equal(provider.verifyNotification(notify({ trade_status: 'TRADE_FINISHED' })).status, 'TRADE_FINISHED');
  assert.deepEqual(provider.verifyNotification(notify({ trade_status: 'WAIT_BUYER_PAY', gmt_payment: '' })),
    { ...event, status: 'WAIT_BUYER_PAY', paidAt: null });
});

test('invalid signatures, duplicate fields, wrong seller, invalid amount and bad source never pass', () => {
  const provider = createCnAlipay(env);
  for (const raw of [
    notify().replace('19.90', '29.90'), notify().replace('RSA2', 'RSA'),
    notify() + '&%74rade_status=TRADE_CLOSED', notify() + '&sign=abc',
    notify({ app_id: '2026999999999999' }), notify({ seller_id: '2088999999999999' }),
    notify({ notify_type: 'fake' }), notify({ trade_status: 'UNKNOWN' }), notify({ total_amount: '19.901' }),
    notify({ trans_currency: 'USD' }), notify({ currency: 'USD' }), notify({ refund_fee: '20' }), notify({ total_amount: '1.99e1' }),
    notify({ trade_status: 'WAIT_BUYER_PAY', refund_fee: '19.90' }),
    notify({ gmt_payment: '2026-02-31 10:00:00' }), notify({ gmt_payment: '' }), notify({ notify_id: '' }),
    notify({ additional_status: 'SELLER_NOT_RECEIVED' }), Buffer.from([0xFF]), { sign: 'no' }
  ]) assert.throws(() => provider.verifyNotification(raw), { code: 'CN_ALIPAY_NOTIFICATION_INVALID' });
});

test('query verifies the original signed JSON, checks order and returns no buyer information', async () => {
  let request;
  const provider = createCnAlipay(env, async (url, init) => {
    request = { url, init };
    return queryResponse({ code: '10000', ...trade, send_pay_date: '2026-12-30 00:01:00', buyer_user_id: 'private' });
  });
  assert.deepEqual(await provider.queryOrder(order), { ...event, notifyId: 'query:' + order.orderId + ':TRADE_SUCCESS' });
  const url = new URL(request.url);
  assert.equal(url.origin + url.pathname, 'https://openapi.alipay.com/gateway.do');
  assert.equal(request.init.method, 'POST');
  assert.equal(request.init.redirect, 'error');
  assert.ok(request.init.signal instanceof AbortSignal);
  const params = new URLSearchParams(request.init.body);
  for (const [key, value] of url.searchParams) params.append(key, value);
  assert.equal(params.get('method'), 'alipay.trade.query');
  assert.deepEqual(verifyRequest(params), { out_trade_no: order.orderId });
});

test('signed missing-trade responses cannot release an order when identities or payment details conflict', async () => {
  const query = extra => createCnAlipay(env, async () => queryResponse({
    code:'40004', sub_code:'ACQ.TRADE_NOT_EXIST', ...extra
  })).queryOrder(order);
  assert.equal(await query({out_trade_no:order.orderId, app_id:env.QIYU_CN_ALIPAY_APP_ID,
    seller_id:env.QIYU_CN_ALIPAY_SELLER_ID}), null);
  for(const extra of [{out_trade_no:'another'}, {app_id:'other'}, {seller_id:'other'},
    {trade_status:'TRADE_SUCCESS'}, {trade_no:'10001'}, {send_pay_date:'2026-12-30 00:01:00'}]) {
    await assert.rejects(query(extra), {code:'CN_ALIPAY_QUERY_FAILED'});
  }
});

test('a closed trade with a payment date and explicit zero refund is unresolved, never unpaid', async () => {
  const closed = {trade_status:'TRADE_CLOSED',refund_fee:'0.00'};
  const provider = createCnAlipay(env, async () => queryResponse({
    ...trade,...closed,code:'10000',send_pay_date:'2026-12-30 00:01:00'
  }));
  await assert.rejects(provider.queryOrder(order), {code:'CN_ALIPAY_QUERY_FAILED'});
  assert.throws(()=>provider.verifyNotification(notify(closed)), {code:'CN_ALIPAY_NOTIFICATION_INVALID'});
  assert.equal(provider.verifyNotification(notify({...closed,refund_fee:'19.90'})).refundFen,1990);
});

test('query distinguishes a missing trade, unpaid close, refunded close and unreliable provider data', async () => {
  const query = (payload, mutate) => createCnAlipay(env, async () => queryResponse(payload, mutate)).queryOrder(order);
  assert.equal(await query({ code: '40004', sub_code: 'ACQ.TRADE_NOT_EXIST' }), null);
  const closed = { ...trade, code: '10000', trade_status: 'TRADE_CLOSED' };
  assert.equal((await query(closed)).refundFen, 0);
  assert.equal((await query({ ...closed, send_pay_date: '2026-12-30 00:01:00' })).refundFen, 1990);
  for (const payload of [
    { code: '20000' }, { ...closed, out_trade_no: 'other' }, { ...closed, seller_id: 'wrong' },
    { ...closed, app_id: 'other' }, { ...closed, total_amount: 'NaN' }
  ]) await assert.rejects(query(payload), { code: 'CN_ALIPAY_QUERY_FAILED' });
  await assert.rejects(query(closed, raw => raw.replace('19.90', '99.90')), { code: 'CN_ALIPAY_QUERY_FAILED' });
  await assert.rejects(createCnAlipay(env, async () => { throw Error('private'); }).queryOrder(order),
    error => error.code === 'CN_ALIPAY_QUERY_FAILED' && !error.message.includes('private'));
});
