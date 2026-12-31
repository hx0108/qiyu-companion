'use strict';
// Dedicated, disposable loopback cluster only. No implicit profiles, remote
// hosts, live model variables or cleanup of existing databases.
const {Client} = require('pg');
const {spawnSync} = require('node:child_process');
const {randomBytes} = require('node:crypto');
const path = require('node:path');
const suites = [
  'memory-v31-barrier-pg',
  'automatic-memory-integration',
  'memory-v3-model-smoke-pg',
  'memory-v3-eval-rehearsal-pg',
  'memory-v3-consolidation-pg',
  'memory-v31-cleanup-pg',
  'call-turn-dispatch-pg',
  'pg-realtime-access',
  'summary-character-scope-pg',
  'pg-companion-continuity',
  'pg-worker-contention',
  'pg-followup-dispatch',
  'pg-companion-plans',
  'pg-message-tts-stream',
  'pg-persona-self-restore',
  'postgres-journal-live',
  'postgres-journal-jobs-live',
  'memory-v3-worker-timing-pg'
];

function target() {
  const raw = process.env.QIYU_MEMORY_V31_TEST_TEMPLATE;
  if (!raw) throw Error('TEMPLATE_REQUIRED');
  const url = new URL(raw);
  if (!['postgresql:','postgres:'].includes(url.protocol) || url.hostname !== '127.0.0.1' ||
      !url.port || url.port === '5432' || url.search || url.hash ||
      !/^\/qiyu_v31_[a-z0-9_]*test$/.test(url.pathname)) throw Error('LOCAL_TEST_TEMPLATE_REQUIRED');
  return url;
}

function databaseName(name, suffix) {
  if (name.startsWith('postgres-journal-')) return 'qiyu_activities_test_journal_' + suffix;
  if (name.includes('model-smoke')) return 'qiyu_v3_smoke_' + suffix;
  if (name.includes('eval-rehearsal')) return 'qiyu_v3_eval_' + suffix;
  if (name.includes('summary-character')) return 'qiyu_character_scope_test_' + suffix;
  return 'qiyu_' + suffix + '_test';
}

async function run() {
  const url = target();
  const template = new Client({connectionString:url.toString()});
  await template.connect();
  try {
    const {rows:[row]} = await template.query(`SELECT current_database() AS db,
      current_setting('server_version_num')::int/10000 AS major,
      (SELECT extversion FROM pg_extension WHERE extname='vector') AS vector,
      (SELECT count(*) FROM schema_migrations WHERE substring(migration_id,1,3) BETWEEN '134' AND '142')::int AS migrations,
      EXISTS (SELECT 1 FROM schema_migrations WHERE migration_id='143_memory_rejection_clock.sql') AS rejection_clock,
      NOT EXISTS (SELECT 1 FROM accounts) AS empty,
      (SELECT rolcreatedb OR rolsuper FROM pg_roles WHERE rolname=current_user) AS can_create`);
    if (row.db !== url.pathname.slice(1) || row.major !== 16 || !row.vector ||
        !row.can_create || !row.empty || row.migrations !== 9 || !row.rejection_clock) throw Error('EXPECTED_EMPTY_MIGRATED_LOCAL_TEMPLATE');
  } finally { await template.end(); }
  const db = new Client({connectionString:new URL('/postgres',url).toString()});
  await db.connect();
  const clone = async id => {
    await db.query('CREATE DATABASE ' + id + ' TEMPLATE ' + url.pathname.slice(1));
    return new URL('/'+id,url).toString();
  };
  let passed=0,failed=0,skipped=0;
  try {
    for (const name of suites) {
      const suffix = randomBytes(6).toString('hex');
      const childURL = await clone(databaseName(name,suffix));
      const env = {NODE_ENV:'test', QIYU_MEMORY_V3_TIMED_TEST:'1'};
      for (const key of ['Path','PATH','TEMP','TMP','SystemRoot','ComSpec']) if (process.env[key]) env[key]=process.env[key];
      for (const key of ['QIYU_PG_TEST_DATABASE_URL','QIYU_MEMORY_V3_TEST_DATABASE_URL','QIYU_MEMORY_V3_SMOKE_DATABASE_URL',
        'QIYU_MEMORY_V3_EVAL_DATABASE_URL','QIYU_SUMMARY_SCOPE_PG_URL','QIYU_JOURNAL_PG_URL']) env[key]=childURL;
      if (name === 'memory-v31-cleanup-pg') {
        env.QIYU_MEMORY_RESTORE_TEST_DATABASE_URL=await clone('qiyu_restore_'+suffix+'_test');
        if (process.env.QIYU_MEMORY_LAB_LOGICAL_RESTORE==='1') {
          env.CAPACITY_LAB=process.env.CAPACITY_LAB;
          env.QIYU_MEMORY_LAB_LOGICAL_RESTORE='1';
        }
      }
      const test = path.resolve(__dirname,'../test',name+'.test.js');
      const result=spawnSync(process.execPath,['--test','--test-reporter=spec',test],{
        cwd:path.resolve(__dirname,'../../..'),env,encoding:'utf8',timeout:390000
      });
      let log = [result.stdout,result.stderr].join('\n').replace(/postgres(?:ql)?:\/\/[^\s]+/g,'[local db]');
      if (url.password) log=log.replaceAll(url.password,'[redacted]').replaceAll(decodeURIComponent(url.password),'[redacted]');
      console.log('--- '+name+'\n'+log);
      const count = key => Number(log.match(new RegExp('ℹ '+key+' (\\d+)'))?.[1]);
      if (!Number.isInteger(count('tests')) || !count('tests') || count('tests')!==count('pass') ||
          count('skipped') !== 0 || result.status !== 0) process.exitCode=1;
      passed += count('pass')||0;
      failed += count('fail')||0;
      skipped += count('skipped')||0;
    }
  } finally { await db.end(); }
  console.log(JSON.stringify({files:suites.length,passed,failed,skipped}));
}
if (require.main===module) run().catch(error=>{
  console.error('Memory integration stopped',error.code||(/^[A-Z_]+$/.test(error.message)?error.message:'LAB_ERROR'));
  process.exitCode=1;
});
