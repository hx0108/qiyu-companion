'use strict';

const { deleteMemory } = require('./memory-deletion');
const memoryScopes = new Set(['CONVERSATION', 'RELATIONSHIP_ASSET', 'LIFE_EVENT']);

// 删除账本重放（P0 数据删除与恢复，PRD 7.0 备份行）：
// 从生产账本（deletion_jobs）读取已生效的删除决定，在恢复出的备份库上
// 重新执行同等删除。封测级为人工触发（恢复演练 / 真实恢复后立即执行）；
// 公开级才要求恢复流程自动挂接。规则：
//   1) 记忆删除按已提交的在线撤销重放，其余范围仍要求账本已完成。
//   2) ACCOUNT 作用域重放账户清理（仅行级，不再外呼对象存储）；
//   3) CONVERSATION 作用域重放会话删除（消息物理删、派生数据失效）；
//   4) MEDIA / RELATIONSHIP_ASSET 作用域对齐行级软删状态；
//   5) dry-run 模式只报告将要执行的动作，不改任何行。
// 若重放跳过或失败任何账本项，结果必须如实带出（fail loud），由演练记录留档。

async function replayDeletionLedger({ ledgerJobs, openAccount, apply = false, now = new Date() }) {
  if (!Array.isArray(ledgerJobs)) throw new TypeError('ledgerJobs must be an array of deletion ledger entries');
  if (typeof openAccount !== 'function') throw new TypeError('openAccount(accountId, operation) is required');
  const results = [];
  const byAccount = new Map();
  for (const job of ledgerJobs) {
    if (!job || !job.account_id) { results.push({ deletion_job_id: null, applied: false, reason: 'INVALID_LEDGER_ENTRY' }); continue; }
    if (!byAccount.has(job.account_id)) byAccount.set(job.account_id, []);
    byAccount.get(job.account_id).push(job);
  }
  for (const [accountId, jobs] of byAccount) {
    await openAccount(accountId, async (store, account) => {
      for (const job of jobs) {
        const disabled = memoryScopes.has(job.scope) && ['ONLINE_DISABLED','IN_PROGRESS','FAILED'].includes(job.state) &&
          Number.isFinite(Date.parse(job.online_disabled_at));
        if (!disabled && job.state !== 'COMPLETED') { results.push({ deletion_job_id: job.deletion_job_id, scope: job.scope, applied: false, reason: 'NOT_COMPLETED_IN_LEDGER' }); continue; }
        if (!apply) { results.push({ deletion_job_id: job.deletion_job_id, scope: job.scope, applied: false, reason: 'DRY_RUN' }); continue; }
        try {
          const outcome = await replayOne(store, account, job, now);
          results.push({ deletion_job_id: job.deletion_job_id, scope: job.scope, applied: true, ...outcome });
        } catch (error) {
          results.push({ deletion_job_id: job.deletion_job_id, scope: job.scope, applied: false, reason: error.message });
        }
      }
    });
  }
  return {
    applied: apply,
    total: results.length,
    applied_count: results.filter((item) => item.applied).length,
    skipped: results.filter((item) => !item.applied),
    results
  };
}

async function replayOne(store, account, job, now) {
  if (job.scope === 'MESSAGE') {
    return require('./role-intro-deletion').replayIntroItem(store,account,job,now);
  }
  if (job.scope === 'ACCOUNT') {
    const { runAccountDeletionCleanup, registerAccountDeletionTargets } = require('./deletion-orchestration');
    // 账户清理幂等；备份库中的账户此时通常仍是 OPEN——把它视为 CLOSING
    // 终态对齐（账本已证明生产侧注销成立）。
    if (account.account_status === 'OPEN') account.account_status = 'CLOSING';
    let target = [...store.deletionJobs.values()].find((item) => item.deletion_job_id === job.deletion_job_id);
    if (!target) {
      target = { deletion_job_id: job.deletion_job_id, account_id: account.account_id, asset_id: null, scope: 'ACCOUNT', state: 'ONLINE_DISABLED', revocation_epoch: account.revocation_epoch, physical_cleanup_state: 'PENDING_CLEANUP_WORKER', created_at: now.toISOString(), note: '账本重放：按生产删除账本在备份库重建的删除任务。' };
      store.deletionJobs.set(target.deletion_job_id, target);
      // A backup from before the deletion request has neither its job nor its
      // domain receipts. Rebuild both before cleanup, including shared grants.
      registerAccountDeletionTargets(store, account, target, now.toISOString());
    }
    target.__replay_only = true;
    try {
      await runAccountDeletionCleanup(store, account, target, { now });
    } finally {
      delete target.__replay_only;
    }
    return { replayed: 'ACCOUNT', final_state: target.state };
  }
  if (job.scope === 'CHARACTER' && job.character_id) {
    const {requestCharacterDeletion,runCharacterDeletionCleanup}=require('./character-deletion');
    const character=store.characters.get(job.character_id);
    if(!character||character.account_id!==account.account_id)return {replayed:'CHARACTER',applied:false,reason:'CHARACTER_NOT_IN_BACKUP'};
    const target=requestCharacterDeletion(store,{accountId:account.account_id,characterId:job.character_id,expectedVersion:character.version,now});
    target.__replay_only=true;
    try{await runCharacterDeletionCleanup(store,account,target,{now});}finally{delete target.__replay_only;}
    if(target.state!=='COMPLETED')throw Error('CHARACTER_REPLAY_INCOMPLETE');
    return {replayed:'CHARACTER',final_state:target.state};
  }
  if (memoryScopes.has(job.scope)) {
    const id = job.scope === 'CONVERSATION' ? job.conversation_id : job.scope === 'LIFE_EVENT' ? job.event_id : job.asset_id;
    if (!id) return { applied: false, reason: 'MISSING_MEMORY_TARGET' };
    const result = deleteMemory({ store, account, scope: job.scope, id, ledger: job, now });
    return { replayed: job.scope, final_state: result.deletion_job.state };
  }
  if (job.scope === 'MEDIA' && job.asset_id) {
    const asset = store.mediaAssets.get(job.asset_id);
    if (!asset || asset.account_id !== account.account_id) return { replayed: 'MEDIA', applied: false, reason: 'ASSET_NOT_IN_BACKUP' };
    if (asset.state !== 'DELETED') { asset.state = 'DELETED'; asset.deleted_at = now.toISOString(); }
    return { replayed: 'MEDIA', applied: true };
  }
  return { replayed: null, applied: false, reason: 'SCOPE_NOT_REPLAYABLE' };
}

module.exports = { replayDeletionLedger };
