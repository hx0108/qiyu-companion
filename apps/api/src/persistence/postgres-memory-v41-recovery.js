'use strict';

// Offline recovery only. No URL, login, provider, file or live traffic switch.
// The caller must discard or keep the target offline on ANY error. Account
// transactions can commit separately, so a partial run is never a receipt.
const {PostgresRequestStore}=require('./postgres-store');
const adapter=require('./postgres-memory-v41');
const {automaticAllowed}=require('../domain/memory-turn');
const {closeOpportunity,validStoredAsset}=require('../domain/memory-v41-scope');
const {revokeCandidateSources}=require('../domain/memory-deletion');
const {loadLedgerJobs,replayIntoStore}=require('../../scripts/run-deletion-ledger-replay');

function requireRecovery(ok,reason) {
  if (!ok) throw Error('RECOVERY_'+reason);
}

// Restriction join only. Never copy chat text, candidates, positive memories,
// capabilities or permissions from the source into the backup.
function mergeRecoveryControls(current,restored,id) {
  const account=restored.accounts.get(id), latest=current.accounts.get(id);
  const p=restored.memoryV41State?.get(id), now=current.memoryV41State?.get(id);
  requireRecovery(account?.account_id===id && latest?.account_id===id && p && now,'MISSING_SCOPE');
  requireRecovery(account.account_status===latest.account_status && now.grant>=p.grant,'STALE_SCOPE');
  const role=(s,key)=>s.characters.get(key);
  for (const c of restored.characters.values()) {
    if (c.account_id!==id || c.deleted_at || c.status==='DELETED') continue;
    const live=role(current,c.character_id);
    requireRecovery(live?.account_id===id && !live.deleted_at && live.status===c.status,'ROLE_CHANGED');
  }
  for (const [key,c] of now.controls) {
    if (!c.active) continue;
    requireRecovery(role(current,c.character_id)?.account_id===id && role(restored,c.character_id)?.account_id===id,
      'CONTROL_ROLE_MISSING');
    const old=p.controls.get(key);
    requireRecovery(!old || (old.character_id===c.character_id && old.kind===c.kind && old.fact_key===c.fact_key),
      'CONTROL_MISMATCH');
    if (old?.active) continue;
    const asset=restored.assets.get(c.asset_id);
    if (c.asset_id && !asset) requireRecovery(c.fact_key,'CONTROL_ASSET_MISSING');
    if (asset) requireRecovery(asset.account_id===id && asset.character_id===c.character_id,'CONTROL_OWNER');
    p.controls.set(key,{...c,asset_id:asset ? c.asset_id : null});
  }
  for (const [key,m] of now.modes) {
    const chat=restored.conversations.get(key);
    if (!chat || chat.deleted_at || chat.status==='DELETED') continue;
    const live=current.conversations.get(key);
    requireRecovery(chat.account_id===id && live?.account_id===id && live.character_id===chat.character_id,
      'MODE_OWNER');
    const old=p.modes.get(key);
    p.modes.set(key,{mode:old?.mode==='TEMPORARY'?'TEMPORARY':m.mode,version:Math.max(m.version,old?.version||0)});
  }
  // A revoke/regrant is not continuous permission. Removing that category
  // avoids moving a generation in place (forbidden by v41_guard_scope).
  p.categories=p.categories.filter(q=>now.categories.includes(q) &&
    Number.isSafeInteger(p.categoryGrants[q]) && p.categoryGrants[q]===now.categoryGrants[q]);
  p.categoryGrants=Object.fromEntries(p.categories.map(q=>[q,p.categoryGrants[q]]));
  p.grant=now.grant;
  // A correction can supersede a fact without creating a deletion job.
  // Refuse certification if the restored copy has a usable positive proof
  // that the authoritative account can no longer substantiate.
  for (const key of p.evidence.keys()) {
    const row=restored.assets.get(key);
    if (!row || !validStoredAsset(restored,p,row)) continue;
    const live=current.assets.get(key);
    requireRecovery(live?.account_id===id && live.character_id===row.character_id &&
      validStoredAsset(current,now,live),'PROOF_CHANGED');
  }
  p.paused ||= now.paused || !automaticAllowed(latest) || account.account_status!=='OPEN';
  if (!automaticAllowed(latest) && automaticAllowed(account)) {
    account.automatic_memory_enabled=false;
    account.automatic_memory_preference_version=Math.max(Number(latest.automatic_memory_preference_version),
      Number(account.automatic_memory_preference_version))+1;
  }
  // Invalidate old raw context, pending tasks and all pre-restore tickets.
  p.boundary=Math.max(p.boundary,now.boundary+1);
  p.revision=Math.max(p.revision,now.revision+1);
  delete p.notice;
  delete p.clearPreview;
  for (const task of p.continuations.values()) closeOpportunity(task);
  const withdrawn=[];
  for (const [key,c] of restored.candidates) {
    if (c.account_id!==id || c.deleted_at || c.state==='DELETED') continue;
    const live=current.candidates.get(key);
    const message=current.messages.get(c.source_message_id);
    const chat=message && current.conversations.get(message.conversation_id);
    const usable=c.state!=='CANDIDATE' || (chat?.account_id===id && chat.character_id===c.character_id &&
      !chat.deleted_at && chat.status!=='DELETED' && !message.deleted_at && !message.memory_revoked_at &&
      !message.memory_refused && !message.memory_turn?.context_blocked);
    if (live && live.account_id===id && live.character_id===c.character_id && !live.deleted_at &&
        live.state===c.state && live.version===c.version && live.source_message_id===c.source_message_id &&
        usable && !['REJECTED','DELETED','EXPIRED'].includes(live.state)) continue;
    withdrawn.push(c);
  }
  const time=new Date().toISOString();
  revokeCandidateSources(restored,account,withdrawn,time);
  for (const c of withdrawn) {
    c.state='DELETED';
    c.deleted_at=time;
    c.display_text='';
    c.normalized_value={};
  }
}

function checkPair(source,target,offline) {
  const a=source?.pool?.options,b=target?.pool?.options;
  const tag=/^qiyu_v41_([a-f0-9]{12})_test$/.exec(a?.database)?.[1];
  requireRecovery(offline===true && tag && b?.database==='qiyu_v41_restore_'+tag+'_test' &&
    a.host==='127.0.0.1' && b.host===a.host && a.port===b.port && Number.isInteger(a.port) &&
    a.port>1024 && a.port<=65535 && a.port!==5432 && !a.connectionString && !b.connectionString,'PAIR');
}

async function identity(client,name) {
  const {rows:[r]}=await client.query(`SELECT current_database() AS name,
    (SELECT system_identifier::text FROM pg_control_system()) AS cluster,
    (SELECT oid FROM pg_database WHERE datname=current_database()) AS db,
    (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname=current_user) AS inventory,
    NOT EXISTS (SELECT FROM pg_stat_activity WHERE datname=current_database()
      AND pid<>pg_backend_pid() AND backend_type='client backend' AND state IS DISTINCT FROM 'idle') AS quiet,
    to_regclass('public.memory_v41_scope') IS NOT NULL AS migrated`);
  requireRecovery(r?.name===name && r.cluster && r.db && r.inventory && r.migrated && r.quiet,'IDENTITY');
  return r;
}

async function recoverMemoryV41({source,target,offline}) {
  checkPair(source,target,offline);
  const reader=await source.pool.connect();
  try {
    await reader.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const from=await identity(reader,source.pool.options.database);
    const to=await identity(target.pool,target.pool.options.database);
    requireRecovery(from.cluster===to.cluster && from.db!==to.db,'IDENTITY');
    const inventory='SELECT account_id FROM public.memory_v41_scope ORDER BY account_id';
    const before=(await target.pool.query(inventory)).rows;
    const current=(await reader.query(inventory)).rows;
    // A missing scope is unknown, not permission to resume the legacy path.
    requireRecovery(before.length>0 && before.length===current.length &&
      before.every((r,i)=>r.account_id===current[i].account_id),'MISSING_SCOPE');
    const ledgerJobs=await loadLedgerJobs(reader);
    const report=await replayIntoStore({targetStore:target,ledgerJobs,apply:true});
    requireRecovery(!report.skipped.length,'LEDGER_INCOMPLETE');
    await reader.query('SET LOCAL ROLE qiyu_app');
    for (const {account_id:id} of current) {
      await reader.query("SELECT set_config('app.account_id',$1,true),set_config('app.character_id','',true)",[id]);
      // A read-only transaction must never seed an account missing at source.
      const live=await PostgresRequestStore.load(reader,id);
      if (live.memoryV41GuardedId===id) await adapter.load(live,null,{forDeletion:true});
      requireRecovery(live.memoryV41Lock!=null,'MISSING_SOURCE');
      await target.withAccountTransaction(id,async restored=>{
        requireRecovery(restored.memoryV41Lock!=null,'MISSING_TARGET');
        mergeRecoveryControls(live,restored,id);
      },{lockMemory:true,memoryDeletionScope:true});
    }
    return {accounts:current.length,jobs:ledgerJobs.map(j=>j.deletion_job_id)};
  } finally {
    try {await reader.query('ROLLBACK');} finally {reader.release();}
  }
}

module.exports={mergeRecoveryControls,recoverMemoryV41};
