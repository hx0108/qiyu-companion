'use strict';
const {randomUUID} = require('node:crypto');
const {stableHash} = require('../domain/request-body-hash');
const {characterCapacityForAccount,allocateCharacterSlot} = require('../domain/character-capacity');
const {authorizeAction} = require('../domain/authorize-action');
const {error,object,cleanText} = require('./content/fields');
const content = require('./content');
const {assetsFromCatalog,catalogSnapshot} = require('./content/catalog');

const DAY = 86400000, MIN = 60000;
const VERSION = 'role-creation-v1';
const iso = ms => new Date(ms).toISOString();
const day = ms => iso(ms+8*3600000).slice(0,10);
const id = randomUUID;
const same = (a,b) => stableHash([a])===stableHash([b]);
function requireThat(ok,status=400,code='VALIDATION_ERROR',message='请核对输入内容') {
  if (!ok) throw error(status,code,message);
}
function keys(value,names) {
  requireThat(object(value) && Object.keys(value).every(k=>names.includes(k)));
  return value;
}
function exact(current,expected) {
  requireThat(expected!==undefined && same(current,expected),409,'VERSION_CONFLICT','另一处已更新，请刷新并核对差异。');
}
function missing(ok) { requireThat(ok,404,'RESOURCE_NOT_FOUND','内容不存在或无权访问'); }
function valid(row,now) {
  return row && !row.deleted_at && !row.revoked_at && (!row.expires_at || Date.parse(row.expires_at)>now);
}
function put(x,bucket,key,values) {
  const row={...values,id:key,account_id:x.aid};
  x.state[bucket].set(key,row);
  return row;
}
function own(x,bucket,key) {
  const row=x.state[bucket].get(key);
  missing(row && row.account_id===x.aid);
  requireThat(valid(row,x.now),410,bucket==='drafts'?'DRAFT_EXPIRED':'CONTENT_REVOKED','内容已失效，请重新选择。');
  return row;
}
function live(x,bucket) {
  return [...x.state[bucket].values()].filter(row=>row.account_id===x.aid && valid(row,x.now));
}
const output=(body,status=200,ref)=>({status,body,ref});
function flag(x,name) {
  requireThat(x.flags[name],503,'DEPENDENCY_UNAVAILABLE','当前功能暂不可用，请保留已有设置。');
}
function switches(config,aid) {
  if (!config) return {};
  const inGroup=!config.accounts || config.accounts.includes(aid);
  const on=config.enabled===true && inGroup;
  const flags=Object.fromEntries(['catalog','generation','rehearsal','commit','adjustment'].map(k=>[k,on && config[k]!==false]));
  const enabled=flags.commit && flags.catalog;
  return {...flags,enabled,oc_import:enabled && config.ocImport!==false,
    ...(on&&config.dialogueModel?{dialogue_model:config.dialogueModel}:{})};
}
function capacity(x) {
  const limit=characterCapacityForAccount(x.aid,{emailAuthenticated:x.email,membership:x.store.cnMembership});
  allocateCharacterSlot(x.store,x.aid,{capacity:limit});
}
async function scope(store,aid,config,domain,email) {
  const account=store.account(aid);
  requireThat(account,401,'AUTH_REQUIRED','请登录后继续。');
  const state=store.roleCreation;
  if (!state) throw error(503,'DEPENDENCY_UNAVAILABLE','角色存储尚未就绪。');
  const now=config.now?.()??Date.now();
  const notice=state.consent.get('creation');
  let text= !email && config.textConsent===true, stamp=String(text);
  if (email) {
    // Only a newly loaded email catalog or match carries this grant. A null
    // value records the absence of a grant in that same transaction.
    let grant=store.roleSessionTextAccess;
    if(grant===undefined) {
      const {rows}=await store.client.query("SELECT enabled,notice_version,updated_at::text AS stamp FROM companion_feature_access WHERE account_id=$1 AND feature='text' AND notice_version IN ('bailian-tencent-v1','bailian-kimi-tencent-v2')",[aid]);
      grant=rows[0];
    }
    text=grant?.enabled===true && (!switches(config,aid).dialogue_model || grant.notice_version==='bailian-kimi-tencent-v2');
    stamp=grant?.stamp || 'none';
  }
  const creation=notice?.enabled===true && notice.version===VERSION;
  const epoch=stableHash([account.revocation_epoch,notice?.epoch??0,stamp,text]);
  const catalogConfig={demo:config.demo===true,approvals:config.approvals,verifiedAudio:config.verifiedAudio,now};
  const {catalog,catalogVersion}=catalogSnapshot(catalogConfig);
  const assets=assetsFromCatalog(catalog);
  return {store,state,aid,account,config,domain,email,now,text,creation,epoch,catalog,assets,
    catalogVersion,flags:switches(config,aid)};
}
function access(x,action='CREATE_CHARACTER') { authorizeAction(x.account,action,x.store); }
function consent(x,type) {
  requireThat(x[type],403,'FEATURE_NOT_ENABLED',type==='creation'?'请先确认角色创作与内容审核授权。':'请先开启文字聊天。');
}
function template(x,ref) {
  keys(ref,['template_id','revision']);
  const item=x.catalog.find(r=>r.template_id===ref.template_id && r.revision===ref.revision);
  requireThat(item,422,'ASSET_UNAVAILABLE','该版本已下架或授权到期，请重新选择。');
  return item;
}
function usage(x) {
  const key=day(x.now);
  return x.state.usage.get(key) || {id:key,account_id:x.aid,creative:0,rehearsal:0,creative_reserved:0,rehearsal_reserved:0,external_calls:0,expires_at:iso(x.now+31*DAY)};
}
function remaining(x) {
  const u=usage(x);
  return {creative:Math.max(0,10-u.creative-u.creative_reserved),rehearsal:Math.max(0,12-u.rehearsal-u.rehearsal_reserved)};
}
function noPending(x,target) {
  requireThat(!live(x,'operations').some(op=>op.target_ref===target && ['RESERVED','RUNNING','UNKNOWN'].includes(op.phase)),
    409,'TURN_IN_PROGRESS','上一条结果仍在确认，请稍后查看。');
}
function textList(list,limit=6,max=40) {
  requireThat(Array.isArray(list) && list.length<=limit);
  return [...new Set(list.map(v=>cleanText(v,max,'tags')))];
}
module.exports={DAY,MIN,VERSION,iso,day,id,same,keys,exact,missing,valid,own,live,put,output,flag,switches,capacity,scope,access,consent,template,usage,remaining,noPending,textList,cleanText,requireThat,stableHash,error,content};
