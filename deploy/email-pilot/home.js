'use strict';

const fs = require('node:fs');
const { PostgresStore } = require('/app/apps/api/src/persistence/postgres-store');
const { createApp } = require('/app/apps/api/src/app');
const { emailBusinessPolicy } = require('/app/apps/api/src/production/email-business-server');

// Only account onboarding and home operations are enabled on the public email database.
function homePolicy(request) {
  if (!emailBusinessPolicy(request)) return false;
  if (request.method === 'GET') return true;
  return /^\/api\/v1\/(age\/(declarations|appeals)|characters|conversations|interaction-activity\/heartbeat|required-notices\/[\w-]+\/displayed)$/.test(request.pathname);
}

async function createHome(pool, reader) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    await client.query('SET LOCAL ROLE qiyu_app');
    const result = await client.query('SELECT app.email_business_role_ready() AS ready');
    if (!result.rows[0]?.ready) throw Error('Email business role unavailable');
  } finally {
    try { await client.query('ROLLBACK'); } finally { client.release(); }
  }
  const app = createApp({ store: new PostgresStore({ pool }), emailSessionReader: reader,
    summaryEnabled: false, publicRequestPolicy: homePolicy });
  // Keep the frontend paired with the pinned release image. Scope its network and session
  // namespace to the email deployment, including expired-session and sign-out navigation.
  const original = fs.readFileSync('/app/apps/web/app.js', 'utf8');
  const script = original.replace('const API_BASE = "/api/v1";', 'const API_BASE = "/api/email-pilot/app/api/v1";')
    .replace('"qiyu.closed-trial.session.v1"', '"qiyu.email.session.v1"')
    .replaceAll('state.route = "trial-login";', 'location.replace("/api/email-pilot/");')
    .replace(/^.*navigator\.serviceWorker\.register\(.*$/m, '');
  if (!script.includes('"/api/email-pilot/app/api/v1"') || !script.includes('"qiyu.email.session.v1"')) throw Error('Frontend contract mismatch');
  return (req, res) => {
    if (req.method === 'GET' && req.url.split('?')[0] === '/app.js') {
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      return res.end(script);
    }
    app.emit('request', req, res);
  };
}
module.exports = { createHome };
