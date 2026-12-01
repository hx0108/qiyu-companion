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
