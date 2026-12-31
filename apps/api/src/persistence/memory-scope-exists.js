'use strict';

// Prove that legacy processing is safe without touching a missing relation on
// old installations. A worker with no account RLS scope cannot prove absence.
// Never change roles or set a tenant id on behalf of a caller.
async function scopeMetadata(client) {
  const {rows:[meta]}=await client.query(
    "SELECT current_user AS role, current_setting('app.account_id',true) AS scoped_account, "+
    "has_function_privilege(to_regprocedure('app.v41_legacy_summary_allowed(uuid,uuid)'), 'EXECUTE') AS summary_guard "+
    "WHERE to_regclass('public.memory_v41_scope') IS NOT NULL");
  return meta;
}

// A legacy claim can span accounts. Filter each candidate before locking the
// queue, and use no function reference at all on a pre-145 installation.
const guardedWorker=meta=>meta?.role==='qiyu_conversation_summary_worker' && meta.summary_guard===true;
async function summaryClaimGuard(client) {
  const meta=await scopeMetadata(client);
  return !meta ? 'legacy' : guardedWorker(meta) ? 'filter' : 'blocked';
}

async function hasPersistedScope(client, accountId, summaryJobId) {
  const meta=await scopeMetadata(client);
  if (!meta) return false;
  if (summaryJobId && accountId && guardedWorker(meta)) {
    const {rows:[check]}=await client.query(
      'SELECT app.v41_legacy_summary_allowed($1::uuid,$2::uuid) AS allowed',[summaryJobId,accountId]);
    return check?.allowed!==true;
  }
  if (!accountId || meta.role!=='qiyu_app' || meta.scoped_account!==accountId) return true;
  const {rows:[check]}=await client.query(
    'SELECT app.current_account_id()=$1::uuid AS scoped, EXISTS ('+
    'SELECT FROM public.memory_v41_scope WHERE account_id=$1::uuid) AS present',[accountId]);
  return check?.scoped!==true || check.present!==false;
}

module.exports={hasPersistedScope,summaryClaimGuard};
