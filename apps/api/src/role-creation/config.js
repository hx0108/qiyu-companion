'use strict';
const {catalog,createRoleGenerator}=require('./content');

// Build only from deployment-owned bindings. No demo directory, local model,
// trial text grants or unreviewed audio enter this code path.
function emailRoleCreation(env,moderate) {
  const on=name=>env['QIYU_ROLE_CREATION_'+name]==='enabled';
  const enabled=env.QIYU_ROLE_CREATION==='enabled';
  if(!enabled && !on('READ_EXISTING')) return null;
  const readExisting={enabled:false,readExisting:true};
  let approvals;
  try { approvals=JSON.parse(env.QIYU_ROLE_CREATION_CATALOG||'[]'); }
  catch { throw Error('Invalid role catalog configuration'); }
  if(!Array.isArray(approvals)||approvals.some(a=>!a||typeof a!=='object'))throw Error('Invalid role catalog configuration');
  const verifiedAudio=require('./approved-audio').verifyAudio(env.QIYU_ROLE_CREATION_AUDIO_DIR,approvals);
  if(!enabled) return approvals.length?{...readExisting,approvals,verifiedAudio}:readExisting;
  const limit=name=>{
    const value=Number(env['QIYU_ROLE_CREATION_'+name]);
    if(!Number.isSafeInteger(value)||value<1||value>2147483647) throw Error('Invalid role creation limit '+name);
    return value;
  };
  if(!catalog({approvals}).length) throw Error('No reviewed role catalog available');
  const accounts=(env.QIYU_ROLE_CREATION_ACCOUNTS||'').split(',').map(s=>s.trim()).filter(Boolean);
  if(!on('ALL') && !accounts.length) throw Error('Missing role creation rollout scope');
  if(!on('CLEANUP') || !on('PRIVACY_APPROVED')) throw Error('Role cleanup and consent review required');
  const dialogueModel=env.QIYU_ROLE_CREATION_DIALOGUE_MODEL||undefined;
  if(dialogueModel && dialogueModel!=='kimi-k3')throw Error('Unsupported role dialogue model');
  const generation=on('GENERATION'),rehearsal=on('REHEARSAL');
  const generate=generation||rehearsal?createRoleGenerator({bailianKey:env.QWEN_API_KEY,dialogueModel,verifyQwen:true}):null;
  if((generation||rehearsal)&&!generate || typeof moderate!=='function') throw Error('Missing role creation provider');
  const channel=prefix=>({
    hourlyLimit:limit(prefix+'_HOURLY_CALL_LIMIT'),dailyLimit:limit(prefix+'_DAILY_CALL_LIMIT'),
    maxConcurrent:limit(prefix+'_MAX_CONCURRENT'),costMicros:limit(prefix+'_COST_MICROS'),
    hourlyBudgetMicros:limit(prefix+'_HOURLY_BUDGET_MICROS'),dailyBudgetMicros:limit(prefix+'_DAILY_BUDGET_MICROS')
  });
  if(dialogueModel && generate && limit('MODEL_COST_MICROS')<2035200)throw Error('Insufficient dialogue reservation');
  return {enabled:true,readExisting:true,approvals,verifiedAudio,dialogueModel,ocImport:on('OC_REVIEW_READY'),accounts:on('ALL')?null:accounts,
    callLimits:{model:generate?channel('MODEL'):undefined,moderation:channel('MODERATION')},
    generation,rehearsal,commit:on('COMMIT'),adjustment:on('ADJUSTMENT'),catalog:true,
    maxExternalCalls:limit('ACCOUNT_CALL_LIMIT'),hourlyLimit:limit('HOURLY_CALL_LIMIT'),
    dailyLimit:limit('DAILY_CALL_LIMIT'),generate,moderate};
}

// Migration 144 installs these together. A missing/ambiguous answer must
// never make an already bound character appear to be a legacy character.
async function hasRoleSchema(client){
  const {rows}=await client.query(`SELECT
    pg_catalog.to_regclass('public.character_presentation') IS NOT NULL AS bindings,
    pg_catalog.to_regclass('public.role_drafts') IS NOT NULL AS drafts`);
  const row=rows[0];
  if(typeof row?.bindings!=='boolean'||row.bindings!==row.drafts) {
    throw Object.assign(Error('Incomplete role schema'),{code:'ROLE_SCHEMA_INCOMPLETE'});
  }
  return row.bindings;
}
async function requireEmailRoleSchema(client,config){
  const migrated=await hasRoleSchema(client);
  const reads=config?.enabled===true||config?.readExisting===true;
  if(migrated!==reads){
    const code=migrated?'ROLE_READ_EXISTING_REQUIRED':'ROLE_SCHEMA_REQUIRED';
    throw Object.assign(Error(code),{code});
  }
}

// An instance started against 143 may still serve traffic after migration.
// Cache only positive results for this pool. A negative must be rechecked.
const migratedPools=new WeakSet();
const readOnly=Object.freeze({enabled:false,readExisting:true});
async function disabledEmailRoleConfig(pool){
  if(!migratedPools.has(pool)){
    if(!await hasRoleSchema(pool))return null;
    migratedPools.add(pool);
  }
  return readOnly;
}
module.exports={emailRoleCreation,requireEmailRoleSchema,disabledEmailRoleConfig};
