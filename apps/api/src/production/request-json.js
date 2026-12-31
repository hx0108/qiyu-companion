'use strict';

const clientError = (status, code, message) => Object.assign(new Error(message), { status, code });

async function readObject(req, maxBytes = 8192) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
    throw clientError(415, 'JSON_REQUIRED', '请提交 JSON 请求');
  }
  if (Number(req.headers['content-length']) > maxBytes) {
    throw clientError(413, 'PAYLOAD_TOO_LARGE', '请求内容过长');
  }
  const chunks = [];
  let length = 0;
  // Stop buffering as soon as the limit is exceeded. The response closes that connection.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > maxBytes) throw clientError(413, 'PAYLOAD_TOO_LARGE', '请求内容过长');
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks, length).toString('utf8'));
  } catch {
    throw clientError(400, 'INVALID_JSON', '请求格式有误');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw clientError(400, 'INVALID_JSON', '请求格式有误');
  return body;
}

module.exports = { readObject };
