'use strict';

const { join, resolve } = require('node:path');
const { readFile, readdir } = require('node:fs/promises');
const { createRequire } = require('node:module');
const { Pool } = require('pg');
const fixtures = new WeakMap();

// Return a one-process restore function, never a database URL or disk copy.
// Only pools created below can be snapshotted. Call between transactions.
async function snapshotEmailDatabase(pool) {
  const fixture = fixtures.get(pool);
  if (!fixture || pool.idleCount !== pool.totalCount) throw Error('Expected an idle synthetic email database');
  const snapshot = await fixture.db.dumpDataDir('none');
  const runtime = fixture.runtime;
  return t => openEmailDatabase(t,snapshot,undefined,undefined,runtime);
}

// In-memory PostgreSQL-compatible database. This fixture never accepts an external database URL.
async function startEmailDatabase(t,{baseline=process.env.QIYU_EMAIL_SCHEMA_BASELINE,beforeUpgrade,runtime}={}) {
  return openEmailDatabase(t,undefined,baseline,beforeUpgrade,runtime);
}

async function openEmailDatabase(t,loadDataDir,baseline,beforeUpgrade,runtime=process.env.QIYU_ANALYTICS_PGLITE_MODULE || resolve(__dirname,'../../node_modules/@electric-sql/pglite')) {
  const fixture = createRequire(join(runtime, 'package.json'));
  const { PGlite } = require(runtime);
  const { pgcrypto } = fixture('@electric-sql/pglite/contrib/pgcrypto');
  const { vector } = fixture('@electric-sql/pglite-pgvector');
  const { PGLiteSocketServer } = fixture('@electric-sql/pglite-socket');
  const db = new PGlite({ extensions: { pgcrypto, vector },loadDataDir });
  // The email HTTP test also opens a dedicated LISTEN connection outside the one-slot API pool.
  const socket = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 0, maxConnections: 2 });
  let pool;
  t.after(async () => {
    await pool?.end();
    await socket.stop();
    await db.close();
  });
  if (!loadDataDir) {
    const root = resolve(__dirname, '../../../../infra/postgres');
    await db.exec(await readFile(join(root, 'init/00-extensions-and-roles.sql'), 'utf8'));
    const files = (await readdir(join(root, 'migrations'))).filter(name => name.endsWith('.sql')).sort();
    const migrate = async names => {
      for (const file of names) await db.exec(await readFile(join(root, 'migrations', file), 'utf8'));
    };
    if (baseline === '079-analytics' || baseline === 'upgrade-from-079-analytics') {
      // The archived email schema predates the 080–111 backfill. Later
      // migrations (notably 131) require those objects to be present.
      const historical = name => {
        const n = Number(name.slice(0,3));
        return n<=79 || (n>=112 && n<=128);
      };
      await migrate(files.filter(historical));
      if (baseline === 'upgrade-from-079-analytics') {
        await beforeUpgrade?.(db);
        await migrate(files.filter(file=>!historical(file)));
      }
    } else {
      await migrate(files);
    }
  }
  await socket.start();
  pool = new Pool({ host: '127.0.0.1', port: Number(socket.getServerConn().split(':').at(-1)),
    database: 'postgres', user: 'postgres', max: 1, connectionTimeoutMillis: 5000 });
  fixtures.set(pool,{db,runtime});
  return pool;
}

module.exports = { startEmailDatabase, snapshotEmailDatabase };
