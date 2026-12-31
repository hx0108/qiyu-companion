'use strict';

const { BACKUP_RETENTION_DAYS, registerDeletionTargets, completeDeletionTarget } = require('./deletion-orchestration');

// MESSAGE is an existing ledger scope. The dedicated version and target must
// never be interpreted as a request to erase a formal message or conversation.
const VERSION = 'qiyu-role-intro-v1';
const TARGET = 'ROLE_INTRO_ITEM';
const invalid = () => { throw Error('INVALID_INTRO_DELETION'); };
const identifier = s => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(s);
function decode(ref, owner) {
  let parts;
  try { parts = JSON.parse(ref); } catch { invalid(); }
  if (!Array.isArray(parts) || parts.length !== 5 || parts[0] !== owner ||
      !parts.slice(0,4).every(identifier) || (parts[4] !== null && !identifier(parts[4]))) invalid();
  const [account_id,character_id,conversation_id,id,pair_id] = parts;
  return {account_id,character_id,conversation_id,id,pair_id};
}

function removeInMemory(items, ref) {
  const matches = row => row.account_id === ref.account_id && row.character_id === ref.character_id &&
    row.conversation_id === ref.conversation_id && (row.pair_id ?? null) === ref.pair_id;
  const item = items.get(ref.id);
  if (item && !matches(item)) invalid();
  items.delete(ref.id);
  if (ref.pair_id) for (const row of items.values()) {
    if (matches(row)) row.context_disabled = true;
  }
}

function record(store, account, job, targetRef, now) {
  account.revocation_epoch = Math.max(Number(account.revocation_epoch || 0),job.revocation_epoch);
  if (store.deletionJobs.has(job.deletion_job_id)) return;
  store.deletionJobs.set(job.deletion_job_id, job);
  registerDeletionTargets(store,job,[{target_type:TARGET,target_ref:targetRef}],now);
  completeDeletionTarget(store,job,TARGET,targetRef,{completed_at:now,context_disabled:true},now);
}

function forgetIntroItem(store, account, items, item, now) {
  const at = new Date(now).toISOString();
  const target = JSON.stringify([item.account_id,item.character_id,item.conversation_id,item.id,item.pair_id ?? null]);
  const ref = decode(target,account.account_id);
  const job = {
    deletion_job_id:store.next('del'),account_id:account.account_id,asset_id:null,
    scope:'MESSAGE',state:'COMPLETED',physical_cleanup_state:'COMPLETED',receipt_version:VERSION,
    revocation_epoch:Number(account.revocation_epoch || 0)+1,created_at:at,online_disabled_at:at,
    backup_deadline:new Date(now+BACKUP_RETENTION_DAYS*86400000).toISOString()
  };
  removeInMemory(items,ref);
  record(store,account,job,target,at);
}

async function replayIntroItem(store, account, ledger, now) {
  if (ledger.account_id !== account.account_id || !identifier(ledger.deletion_job_id) ||
      ledger.receipt_version !== VERSION || ledger.targets?.length !== 1 ||
      ledger.targets[0]?.target_type !== TARGET || ledger.targets[0].state !== 'COMPLETED' ||
      !Number.isFinite(Date.parse(ledger.online_disabled_at)) || !Number.isFinite(Date.parse(ledger.backup_deadline)) ||
      !Number.isSafeInteger(Number(ledger.revocation_epoch)) || Number(ledger.revocation_epoch)<1) invalid();
  const target = ledger.targets[0].target_ref;
  const ref = decode(target,account.account_id);
  const prior = store.deletionJobs.get(ledger.deletion_job_id);
  if (prior) {
    const targets = [...store.deletionTargets.values()].filter(item=>item.deletion_job_id===ledger.deletion_job_id);
    if (prior.account_id !== ref.account_id || prior.scope !== 'MESSAGE' || prior.receipt_version !== VERSION ||
        prior.state !== 'COMPLETED' || targets.length !== 1 || targets[0].target_type !== TARGET ||
        targets[0].account_id !== ref.account_id || targets[0].target_ref !== target || targets[0].state !== 'COMPLETED') invalid();
  }
  const job = {
    deletion_job_id:ledger.deletion_job_id,account_id:ref.account_id,asset_id:null,
    scope:'MESSAGE',state:'COMPLETED',physical_cleanup_state:'COMPLETED',receipt_version:VERSION,
    revocation_epoch:Number(ledger.revocation_epoch),created_at:now.toISOString(),
    online_disabled_at:new Date(ledger.online_disabled_at).toISOString(),
    backup_deadline:new Date(ledger.backup_deadline).toISOString()
  };
  // The PG replay transaction already holds the account lock. Touch only this
  // one prefix, including expired rows normally invisible to the read path.
  if (store.client) {
    await require('../persistence/postgres-role-creation').replayIntroRemoval(store.client,ref);
  } else {
    const items = (store.roleCreation || store.roleCreationAccounts?.get(ref.account_id))?.intro;
    if (!items) invalid();
    removeInMemory(items,ref);
  }
  record(store,account,job,target,now.toISOString());
  return {replayed:'MESSAGE',final_state:'COMPLETED'};
}

module.exports = { VERSION, TARGET, forgetIntroItem, replayIntroItem };
