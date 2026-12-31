'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createEmailOtpDelivery } = require('../src/providers/email-otp-delivery');

const env = {
  QIYU_SES_TEMPLATE_ID: '123', QIYU_SES_FROM: 'noreply@example.test',
  QIYU_SES_SECRET_ID: 'synthetic-id', QIYU_SES_SECRET_KEY: 'synthetic-key'
};
const input = { email: 'recipient@example.test', code: '032104' };

test('mail login submits one transactional template to SES and requires acknowledgment', async () => {
  const send = createEmailOtpDelivery(env, async (url, options) => {
    assert.equal(url, 'https://ses.tencentcloudapi.com');
    assert.equal(options.headers['x-tc-action'], 'SendEmail');
    const body = JSON.parse(options.body);
    assert.deepEqual(body.Destination, [input.email]);
    assert.equal(body.TriggerType, 1);
    assert.equal(body.Template.TemplateID, 123);
    assert.deepEqual(JSON.parse(body.Template.TemplateData), { code: input.code });
    return Response.json({ Response: { MessageId: 'accepted' } });
  });
  await send(input);
});

test('mail login fails on missing configuration or a missing provider receipt', async () => {
  assert.throws(() => createEmailOtpDelivery({}), /requires/);
  const send = createEmailOtpDelivery(env, async () => Response.json({ Response: {} }));
  await assert.rejects(send(input), /acknowledge/);
});

test('SES 拒发时区分欠费与额度不足，日志不包含收件人、验证码或未知错误原文', async t => {
  const log = t.mock.method(console, 'error', () => {});
  const failures = ['FailedOperation.InsufficientBalance', 'FailedOperation.InsufficientQuota', 'PrivateValue'];
  let requests = 0;
  const send = createEmailOtpDelivery(env, async () => {
    const Code = failures[requests++];
    return Response.json({ Response: Code
      ? { Error: { Code, Message: input.email + ' ' + input.code } }
      : { MessageId: 'accepted' } });
  });
  for (const reason of [...failures.slice(0, 2), 'TENCENT_UPSTREAM_REJECTED']) {
    await assert.rejects(send(input), { code: 'TENCENT_UPSTREAM_REJECTED' });
    assert.deepEqual(log.mock.calls.at(-1)?.arguments, ['Email OTP delivery failed', reason]);
  }
  await send(input);
  assert.equal(requests, 4);
  assert.equal(log.mock.callCount(), 3);
});
