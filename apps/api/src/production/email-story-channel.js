'use strict';
const {AsyncLocalStorage}=require('node:async_hooks');
const {createHash}=require('node:crypto');
const {PostgresRepository}=require('../persistence/postgres-repository');
const bindings=new WeakMap();
const check=(ok,code)=>{if(!ok)throw Error(code)};
async function createPublicStory(pool,env,fetchImpl){
  const context=new AsyncLocalStorage();
  async function call(owner,sql,args,{reserve=false}={}){
    const c=await pool.connect(),tx=new PostgresRepository(c);
    let destroy;
    try{
      await tx.beginAccountScope(owner||'');
      // Command polling holds this account FOR UPDATE. Wait before taking the
      // shared budget locks, then recheck all gates in reserve's own snapshot.
      // The SQL function keeps NOWAIT and never runs twice for a dispatch.
      if(reserve)await c.query("SET LOCAL lock_timeout='250ms'; SELECT 1 FROM public.accounts WHERE account_id=app.current_account_id() FOR SHARE");
      const result=await c.query(sql,args);
      await tx.commit();
      return result.rows[0]?.ok===true;
    }catch(error){
      try{await tx.rollback()}catch(rollback){destroy=rollback}
      if(reserve&&error.code==='55P03')throw Error('BILLING_BUSY',{cause:error});
      throw error;
    }finally{c.release(destroy)}
  }
  check(await call(null,'select story_billing.ready() as ok',[]),'STORY_BILLING_UNAVAILABLE');
  function lookup(key){
    const state=context.getStore();
    check(state&&state.active,'STORY_CONTEXT');
    const kind=key===state.id?'model':key===state.id+':in'?'in':key===state.id+':out'?'out':null;
    check(kind,'STORY_KEY');
    return {...state,kind};
  }
  const meter=Object.freeze({
    market:'cn',row:key=>context.getStore()?.rows.get(key),
    async reserve(key,stage,units=1){
      const {owner,id,kind,rows}=lookup(key);
      check(stage===kind&&Number.isSafeInteger(units)&&!rows.has(key),'STORY_STAGE');
      check(await call(owner,'select story_billing.reserve($1,$2,$3) as ok',[id,kind,units],{reserve:true}),'BUDGET');
      rows.set(key,{actual:null});
    },
    async settle(key,bill){
      const {owner,id,kind,rows}=lookup(key);
      check(rows.has(key)&&typeof bill.receipt==='string'&&bill.receipt.trim()&&bill.receipt.length<=256&&Number.isSafeInteger(bill.nano),'RECEIPT');
      const proof=createHash('sha256').update(bill.receipt).digest();
      check(await call(owner,'select story_billing.settle($1,$2,$3,$4) as ok',[id,kind,proof,bill.nano]),'RECEIPT');
      rows.set(key,{actual:bill.nano,input:bill.input});
    },
    async fail(key){lookup(key)} // Intentionally keep the full unconfirmed hold.
  });
  const provider=require('../providers/email-story-provider.mjs').createStoryChannel({
    token:env.QIYU_BAILIAN_API_KEY||env.QWEN_API_KEY,id:env.TENCENT_SECRET_ID,secret:env.TENCENT_SECRET_KEY,
    region:env.TENCENT_REGION||'ap-guangzhou',biz:env.TENCENT_TEXT_MODERATION_BIZ_TYPE,fetcher:fetchImpl,moderatorFetch:fetchImpl},meter);
  const channel=Object.freeze({...provider,publicMember:true,runAs(owner,id,work){
    const state={owner,id,active:true,rows:new Map()};
    return context.run(state,async()=>{
      try{return await work()}finally{state.active=false;state.rows.clear();provider.timings.delete(id)}
    });
  }});
  const config=Object.freeze({channel});
  bindings.set(config,pool);
  return config;
}
module.exports={createPublicStory,isPublicStory:(cfg,pool)=>!!pool&&bindings.get(cfg)===pool};
