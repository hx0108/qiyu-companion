'use strict';

// 恢复演练 / 恢复后重放（P0 数据删除与恢复，PRD 7.0 备份行）：
// 从生产库读取删除账本（deletion_jobs + deletion_targets），在恢复出的
// 备份库上重放同等删除。默认 dry-run 只出报告；--apply 才真正执行。
//
// 用法（在能同时连到两个库的运维机上执行）：
//   node scripts/run-deletion-ledger-replay.js \
//     --source-url=postgres://.../qiyu \
//     --target-url=postgres://.../qiyu_restored \
//     [--apply]
//
// 演练记录写入 development/DELETION_RECOVERY_DRILL_RUNBOOK.md 所述台账。
// 退出码：dry-run 或全量成功 0；--apply 下存在失败/跳过 1（fail loud）。

const { Pool } = require('pg');
const { PostgresStore } = require('../src/persistence/postgres-store');
const { replayDeletionLedger } = require('../src/domain/deletion-ledger-replay');
const introDeletion = require('../src/domain/role-intro-deletion');

function parseArgs(argv) {
  const value = (name) => argv.find((arg) => arg.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
  return { sourceUrl: value('source-url'), targetUrl: value('target-url'), apply: argv.includes('--apply') };
}

async function loadLedgerJobs(sourcePool) {
  // Include committed memory revocations even while individual targets remain
  // pending. Never export user content, provider receipts or error details.
  const result = await sourcePool.query(`
    SELECT d.deletion_job_id, d.account_id, d.scope, d.state, d.asset_id,
      d.online_disabled_at, d.backup_deadline, d.revocation_epoch, d.receipt_version,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('target_type', t.target_type, 'target_ref', t.target_ref, 'state', t.state))
        FROM deletion_targets t WHERE t.account_id = d.account_id AND t.deletion_job_id = d.deletion_job_id
          AND t.deleted_at IS NULL AND t.target_type IN ('LIFE_EVENT','MESSAGES','RELATIONSHIP_ASSET',$1)), '[]') AS targets
    FROM deletion_jobs d
    WHERE d.deleted_at IS NULL AND (d.scope IN ('ACCOUNT','CONVERSATION','MEDIA','RELATIONSHIP_ASSET','LIFE_EVENT')
      OR (d.scope='MESSAGE' AND d.receipt_version=$2))
    ORDER BY d.created_at ASC, d.deletion_job_id`, [introDeletion.TARGET,introDeletion.VERSION]);
  return result.rows.map(row => {
    const unique = type => {
      const matches = (row.targets || []).filter(t => t.target_type === type);
      return matches.length === 1 ? matches[0].target_ref : null;
    };
    return { ...row, conversation_id: unique('MESSAGES'), event_id: unique('LIFE_EVENT') };
  });
}

async function replayIntoStore({targetStore,ledgerJobs,apply=false}) {
  return replayDeletionLedger({
    ledgerJobs,apply,
    openAccount(accountId, operation) {
      // A normal application transaction may seed known development accounts.
      // Preview depends only on ledger metadata and never opens that scope.
      if (!apply) return operation();
      return targetStore.withAccountTransaction(accountId, scoped => {
        const account = scoped.accounts.get(accountId);
        if (!account) throw new Error('RESTORE_ACCOUNT_NOT_FOUND');
        return operation(scoped, account);
      }, {lockMemory:true,memoryDeletionScope:true});
    }
  });
}

async function main() {
  const { sourceUrl, targetUrl, apply } = parseArgs(process.argv.slice(2));
  if (!sourceUrl || !targetUrl) throw new Error('--source-url 与 --target-url 均为必填（源=生产账本库，目标=恢复出的备份库）');
  const sourcePool = new Pool({ connectionString: sourceUrl, max: 1 });
  const targetStore = new PostgresStore({ pool: new Pool({ connectionString: targetUrl, max: 1 }) });
  try {
    const ledgerJobs = await loadLedgerJobs(sourcePool);
    const report = await replayIntoStore({targetStore,ledgerJobs,apply});
    process.stdout.write(`${JSON.stringify({ mode: apply ? 'APPLY' : 'DRY_RUN', ...report }, null, 2)}\n`);
    if (apply && report.skipped.length > 0) process.exitCode = 1;
  } finally {
    await sourcePool.end();
    await targetStore.pool.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`deletion ledger replay failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { main, loadLedgerJobs, replayIntoStore };
