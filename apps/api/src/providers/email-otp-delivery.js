'use strict';

const { TencentTc3Client } = require('./tencent-tc3-client');

// Only these fixed categories may enter logs, never the raw SES error or mail payload.
const billingErrors = new Set(['FailedOperation.InsufficientBalance', 'FailedOperation.InsufficientQuota']);

function createEmailOtpDelivery(env = process.env, fetchImpl = globalThis.fetch) {
  const templateId = Number(env.QIYU_SES_TEMPLATE_ID);
  const sender = env.QIYU_SES_FROM;
  if (!Number.isSafeInteger(templateId) || templateId < 1 || !sender ||
      !env.QIYU_SES_SECRET_ID || !env.QIYU_SES_SECRET_KEY) {
    throw new Error('Email login requires a configured SES sender, template and credentials');
  }
  const client = new TencentTc3Client({
    secretId: env.QIYU_SES_SECRET_ID,
    secretKey: env.QIYU_SES_SECRET_KEY,
    region: env.QIYU_SES_REGION || 'ap-guangzhou',
    fetchImpl
  });
  return async ({ email, code }) => {
    const result = await client.request({
      service: 'ses', action: 'SendEmail', version: '2020-10-02',
      body: {
        FromEmailAddress: sender, Destination: [email], Subject: '栖语登录验证码',
        TriggerType: 1, Template: { TemplateID: templateId, TemplateData: JSON.stringify({ code }) }
      }
    }).catch(error => {
      if (error.code === 'TENCENT_UPSTREAM_REJECTED') {
        const reason = error.details?.upstream_error_code;
        console.error('Email OTP delivery failed', billingErrors.has(reason) ? reason : 'TENCENT_UPSTREAM_REJECTED');
      }
      throw error;
    });
    if (typeof result.MessageId !== 'string' || !result.MessageId.trim()) {
      throw new Error('SES did not acknowledge the message');
    }
  };
}

module.exports = { createEmailOtpDelivery };
