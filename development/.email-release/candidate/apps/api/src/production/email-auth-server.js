'use strict';

const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { isIP } = require('node:net');
const { EmailLogin } = require('../persistence/email-login');
const { createEmailOtpDelivery } = require('../providers/email-otp-delivery');

const API = '/api/v1/auth/';
const { readObject } = require('./request-json');
const clientError = (status, code, message) => Object.assign(new Error(message), { status, code });

function clientAddress(req, proxies) {
  const peer = req.socket.remoteAddress;
  const forwarded = req.headers['x-real-ip'];
  if (proxies.has(peer) && typeof forwarded === 'string' && isIP(forwarded)) return forwarded;
  return peer;
}

async function createProductionEmailAuth({ pool, key, delivery, trustedProxyIps = [] }) {
  const login = new EmailLogin({ pool, key, delivery });
  const proxies = new Set(trustedProxyIps);
  for (const ip of proxies) if (!isIP(ip)) throw new Error('Invalid trusted proxy IP');
  const result = await pool.query('SELECT app.email_auth_role_ready() AS ready');
  if (result.rows[0]?.ready !== true) throw new Error('Restricted email database role is required');
  const routes = new Map([
    [API + 'email-challenges', [200, (body, req) => login.challenge(body, clientAddress(req, proxies))]],
    [API + 'email-sessions', [201, (body, req) => login.session(body, req.headers.authorization)]],
    [API + 'email-sessions/logout', [200, body => login.logout(body)]],
    [API + 'email-sessions/refresh', [200, body => login.refresh(body)]]
  ]);

  return http.createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    const requestId = randomUUID();
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Request-Id', requestId);
    try {
      if (req.method === 'GET' && req.url === '/health') {
        await pool.query('SELECT 1');
        res.end(JSON.stringify({ status: 'ok', service: 'email-auth' }));
        return;
      }
      const route = req.method === 'POST' && routes.get(req.url);
      if (!route) throw clientError(404, 'ROUTE_NOT_FOUND', '接口不存在');
      const [status, handler] = route;
      const output = await handler(await readObject(req), req);
      res.statusCode = status;
      res.end(JSON.stringify(output));
    } catch (error) {
      const known = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599;
      res.statusCode = known ? error.status : 503;
      if (res.statusCode === 413) res.setHeader('Connection', 'close');
      if (!known) console.error('Email authentication request failed', requestId);
      res.end(JSON.stringify({ error: {
        code: known ? error.code : 'EMAIL_SERVICE_UNAVAILABLE',
        message: known ? error.message : '邮箱登录暂时不可用',
        request_id: requestId
      } }));
    }
  });
}

async function start() {
  const env = process.env;
  if (env.NODE_ENV !== 'production' || !env.QIYU_EMAIL_DATABASE_URL) {
    throw new Error('Production email database configuration is required');
  }
  const port = Number(env.PORT || 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid service port');
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: env.QIYU_EMAIL_DATABASE_URL, connectionTimeoutMillis: 5000,
    statement_timeout: 10000, idle_in_transaction_session_timeout: 15000 });
  pool.on('error', () => console.error('Idle email database connection failed'));
  try {
    const server = await createProductionEmailAuth({
      pool, key: env.QIYU_EMAIL_AUTH_KEY, delivery: createEmailOtpDelivery(env),
      trustedProxyIps: (env.QIYU_EMAIL_TRUSTED_PROXY_IPS || '').split(',').map(ip => ip.trim()).filter(Boolean)
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, env.HOST || '127.0.0.1', resolve);
    });
    const close = () => server.close(() => pool.end().catch(() => { process.exitCode = 1; }));
    process.once('SIGTERM', close);
    process.once('SIGINT', close);
    console.log('Production email authentication is ready');
  } catch (error) {
    await pool.end();
    throw error;
  }
}

if (require.main === module) {
  start().catch(() => {
    console.error('Production email authentication startup failed. Check database role, migrations and mail configuration.');
    process.exitCode = 1;
  });
}
module.exports = { createProductionEmailAuth };
