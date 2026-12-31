'use strict';
const {isRoleRoute}=require('./routes');
const {switches,scope,requireThat}=require('./core');
const {createRoleCreationState}=require('../persistence/postgres-role-creation');
const {handle}=require('./service');
const {execute,keyFor}=require('./operations');
const {publicPresentation}=require('./formal');

// DevelopmentStore is single-process. A failed local write must not leave a
// partial character or conversation. Production uses PostgresStore instead.
const queues=new WeakMap();
async function localTransaction(store,accountId,fn) {
  const previous=queues.get(store)||Promise.resolve();
  const pending=previous.then(async()=>{
    const byAccount=store.roleCreationAccounts??=new Map();
    const next=structuredClone(byAccount.get(accountId)||createRoleCreationState());
    const names=['characters','conversations','userPreferences','worldStates','accounts','deletionJobs','deletionTargets'];
    const child=Object.create(store);
    for(const key of names) child[key]=structuredClone(store[key]);
    child.roleCreation=next;
    const result=await fn(child);
    for(const key of names) store[key]=child[key];
    store.sequence=child.sequence;
    byAccount.set(accountId,next);
    return result;
  });
  queues.set(store,pending.then(()=>undefined,()=>undefined));
  return pending;
}
function scopeFor(method,path) {
  if(path==='/api/v1/home-bootstrap') return {mode:'home'};
  const conversation=/^\/api\/v1\/conversations\/([\w-]+)\/messages$/.exec(path);
  if(conversation && method==='POST') return {mode:'chat',conversationId:conversation[1]};
  if(/^\/api\/v1\/conversation-streams\/[\w-]+$/.test(path)) return {mode:'chat'};
  if(/^\/api\/v1\/(?:characters\/[\w-]+\/preferences|data-exports\/relationship-profile|privacy\/raw-interaction-retention|account-deletions|conversations\/[\w-]+(?:\/deletion-impact)?)$/.test(path)) return true;
  return null;
}
async function dispatch(context,aid,domain) {
  const {req,url,store,roleCreation:config}=context;
  const email=Boolean(context.emailAuthenticated && context.publicProfile==='email-companion');
  requireThat(config && (config.enabled===true || config.readExisting===true) &&
    (!context.trialAuthEnabled || context.publicProfile==='email-companion'),404,'ROUTE_NOT_FOUND','接口不存在');
  requireThat(aid,401,'AUTH_REQUIRED','请登录后继续。');
  const path=url.pathname.slice(7);
  const input={method:req.method,path,query:url.searchParams,key:req.headers['idempotency-key'],body:context.body};
  const work=async fn=>{
    const run=async session=>fn(await scope(session,aid,config,domain,email));
    if(!store.withAccountTransaction) return localTransaction(store,aid,run);
    const light=/^\/(?:role-(?:drafts|catalog|imports|rehearsals|matches|operations|creation-events)|privacy\/role-creation)(?:\/|$)/.test(path) && !path.endsWith('/commit');
    const [,type,subject]=path.split('/');
    const sessionScope={mode:'session',textAccess:email,
      read:req.method==='GET'?type:undefined,
      matchKey:req.method==='POST' && path==='/role-matches'?keyFor({aid},req.method,path,input.key):undefined,
      operationId:type==='role-operations'?subject:undefined,
      draftId:type==='role-drafts'?subject:undefined,
      rehearsalId:type==='role-rehearsals'?subject:undefined};
    return store.withAccountTransaction(aid,run,{roleCreationScope:light?sessionScope:true});
  };
  const {status,body,job}=await work(x=>handle(x,input));
  if(job) {
    // The receipt has committed before any external dispatch. A lease remains
    // visible to reconciliation if the process dies after provider acceptance.
    void execute(work,config,job).catch(e=>{
      const audit={event:'role_operation_reconcile_required',code:/^[A-Z_]{3,72}$/.test(e.code||'')?e.code:'STORE_UNAVAILABLE'};
      if(config.onFailure) config.onFailure(audit);
      else console.error(JSON.stringify(audit));
    });
  }
  return {status,body};
}
function home(result,store,accountId,config) {
  if(!config) return result;
  const flags=switches(config,accountId);
  if(config.enabled || config.readExisting) result.role_privacy_available=true;
  if(flags.enabled) result.role_creation=flags;
  const state=store.roleCreation;
  if(!state) return result;
  for(const c of result.characters||[]) {
    const ref=state.presentations.get(c.character_id)?.template_ref;
    if(ref) c.template_ref=ref;
  }
  const p=state.presentations.get(result.character?.character_id);
  if(p) result.role_presentation=publicPresentation(p,result.conversation?.conversation_id,
    require('./content').assets({demo:config.demo===true,approvals:config.approvals,verifiedAudio:config.verifiedAudio,now:config.now?.()??Date.now()}));
  return result;
}
module.exports={dispatch,home,isRoleRoute,scopeFor,switches};
