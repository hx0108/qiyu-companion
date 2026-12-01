'use strict';

const { execFileSync } = require('node:child_process');
const { randomBytes, randomUUID } = require('node:crypto');
const { readFile, readdir } = require('node:fs/promises');
const { resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { Pool } = require('pg');

async function startNativeEmailDatabase(t, {baseline=process.env.QIYU_EMAIL_SCHEMA_BASELINE}={}) {
  // Only an isolated, randomly named disposable container; never use an external DSN.
  const name = 'qiyu-email-pg-' + randomUUID();
  const password = randomBytes(32).toString('hex');
  const docker = (...args) => execFileSync('docker', args, {
    encoding: 'utf8', env: { ...process.env, POSTGRES_PASSWORD: password }, timeout: 30_000
  }).trim();
  docker('run', '--detach', '--rm', '--pull=never', '--name', name, '--publish', '127.0.0.1::5432',
    '--tmpfs', '/var/lib/postgresql/data', '-e', 'POSTGRES_PASSWORD', 'pgvector/pgvector:pg16');
  const pools = [];
  t.after(async () => {
    try { await Promise.all(pools.map(p => p.end())); }
    finally { docker('stop', '-t', '1', name); }
  });
  const port = Number(docker('port', name, '5432/tcp').split(':').at(-1));
  for (let i = 0; i < 60; i++) {
    try { docker('exec', name, 'pg_isready', '-h', '127.0.0.1', '-p', '5432'); break; }
    catch (error) { if (i === 59) throw error; await delay(500); }
  }
  function pool(user, password) {
    const p = new Pool({host:'127.0.0.1', port, user, password, database:'postgres', connectionTimeoutMillis:5000, max:3});
    pools.push(p);
    return p;
  }
  const admin = pool('postgres', password);
  const sqlDir = resolve(__dirname, '../../../../infra/postgres');
  await admin.query(await readFile(resolve(sqlDir, 'init/00-extensions-and-roles.sql'), 'utf8'));
  let migrations = (await readdir(resolve(sqlDir, 'migrations'))).filter(f => f.endsWith('.sql')).sort();
  const sequence = file => Number(file.slice(0, 3));
  const appliedOnInvite = file => sequence(file) <= 79 || (sequence(file) >= 112 && sequence(file) <= 122);
  if (baseline === '079-analytics') {
    migrations = migrations.filter(file => appliedOnInvite(file) || (sequence(file) >= 123 && sequence(file) <= 128));
  } else if (baseline === 'upgrade-from-invite') {
    migrations = migrations.filter(appliedOnInvite).concat(migrations.filter(file => !appliedOnInvite(file)));
  }
  for (const file of migrations) {
    await admin.query(await readFile(resolve(sqlDir, 'migrations', file), 'utf8'));
  }
  await admin.query(await readFile(resolve(sqlDir, 'scripts/prepare-production-email-roles.sql'), 'utf8'));
  async function login(name, group, inherit) {
    const secret = randomBytes(32).toString('hex');
    await admin.query('CREATE ROLE '+ name +' LOGIN '+(inherit ? 'INHERIT' : 'NOINHERIT')+" PASSWORD '"+secret+"'");
    await admin.query('GRANT '+group+' TO '+name+' WITH INHERIT '+ (inherit ? 'TRUE' : 'FALSE'));
    return pool(name, secret);
  }
  return { admin, mailer: await login('fixture_mailer', 'qiyu_email_auth', true),
    reader: await login('fixture_reader', 'qiyu_email_session_reader', true),
    businessPool: await login('fixture_business', 'qiyu_app', false) };
}
module.exports = { startNativeEmailDatabase };
