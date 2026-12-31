'use strict';
const {state}=require('./context');
const {requireThat}=require('./core');
const grant=Symbol.for('qiyu.role-creation.kimi-granted');

// Never infer a provider from a user-supplied prompt, character name or style.
// The server stores the route on commit. Re-check the live grant at admission
// and in the deferred stream transaction, before dispatching any content.
async function chatPolicy(store,account,conversation,attachmentCount=0,config=null){
  const aid=account.account_id;
  const data=state(store,aid);
  // A loaded, empty account projection identifies legacy roles. A missing
  // projection on a migrated PG request cannot establish the provider.
  if(config&&store.client)requireThat(data?.presentations,503,'DEPENDENCY_UNAVAILABLE','当前角色服务暂不可用。');
  const p=data?.presentations.get(conversation.character_id);
  if(!p)return {strict:false,kimi:false};
  requireThat(p.account_id===aid,403,'ROLE_SCOPE_MISMATCH','角色已不可用。');
  const kimi=p.dialogue_model==='kimi-k3';
  requireThat(p.dialogue_model===undefined||(kimi&&p.origin!=='legacy'),503,'DEPENDENCY_UNAVAILABLE','当前角色服务暂不可用。');
  if(p.origin==='legacy')return {strict:false,kimi:false};
  if(kimi){
    requireThat(!attachmentCount,422,'UNSUPPORTED_ATTACHMENT','该角色暂只支持文字。');
    requireThat(store.client && require('./core').switches(config,aid).dialogue_model==='kimi-k3',503,'DEPENDENCY_UNAVAILABLE','当前角色服务暂不可用。');
    const {rowCount}=await store.client.query(
      "SELECT 1 FROM companion_feature_access WHERE account_id=$1 AND feature='text' AND enabled AND notice_version='bailian-kimi-tencent-v2'",[aid]);
    requireThat(rowCount===1,403,'FEATURE_NOT_ENABLED','请先确认新角色的文字聊天授权。');
  }
  return {strict:true,kimi};
}
function mark(pack,policy) {
  if(policy.strict&&!policy.kimi&&!pack.context_images?.length){
    pack[Symbol.for('qiyu.role-creation.qwen-text')]=true;
  }
  if(policy.kimi){
    requireThat(pack.role_style,409,'CHARACTER_SCOPE_CHANGED','角色已更新，请重新发送。');
    pack[grant]=true;
  }
}
module.exports={chatPolicy,mark};
