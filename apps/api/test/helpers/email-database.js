'use strict';

const { join, resolve } = require('node:path');
const { readFile, readdir } = require('node:fs/promises');
const { createRequire } = require('node:module');
const { Pool } = require('pg');

// In-memory PostgreSQL-compatible database. This fixture never accepts an external database URL.
async function startEmailDatabase(t) {
  const runtime = process.env.QIYU_ANALYTICS_PGLITE_MODULE;
  const fixture = createRequire(join(runtime, 'package.json'));
  const { PGlite } = require(runtime);
  const { pgcrypto } = fixture('@electric-sql/pglite/contrib/pgcrypto');
  const { vector } = fixture('@electric-sql/pglite-pgvector');
  const { PGLiteSocketServer } = fixture('@electric-sql/pglite-socket');
  const db = new PGlite({ extensions: { pgcrypto, vector } });
  const socket = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 0 });
  let pool;
  t.after(async () => {
    await pool?.end();
    await socket.stop();
    await db.close();
  });
  const root = resolve(__dirname, '../../../../infra/postgres');
  await db.exec(await readFile(join(root, 'init/00-extensions-and-roles.sql'), 'utf8'));
  for (const file of (await readdir(join(root, 'migrations'))).filter(name => name.endsWith('.sql')).sort()) {
    const sequence = Number(file.slice(0, 3));
    if (process.env.QIYU_EMAIL_SCHEMA_BASELINE === '079-analytics' && sequence >= 80 && sequence <= 111) continue;
    await db.exec(await readFile(join(root, 'migrations', file), 'utf8'));
  }
  await socket.start();
  pool = new Pool({ host: '127.0.0.1', port: Number(socket.getServerConn().split(':').at(-1)),
    database: 'postgres', user: 'postgres', max: 1, connectionTimeoutMillis: 5000 });
  return pool;
}

module.exports = { startEmailDatabase };
