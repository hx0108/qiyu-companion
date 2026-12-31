'use strict';
const path=require('node:path'),fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const http=require('node:http');
const {createRequire}=require('node:module');
const {createApp}=require('../../src/app');
const {PostgresStore}=require('../../src/persistence/postgres-store');
const {readObject}=require('../../src/production/request-json');
const {providers,stage,root}=require('./providers.cjs');
const {sameOrigin,request}=require('./guard.cjs');
const {prepareWeb}=require('./web.cjs');
const {startDatabase}=require('./database.cjs');
const base='/api/email-pilot/app';
const route=base+'/api/v1';
const ttl=6*3600*1000;
function policy(){
  const filename=path.join(root,'deploy/email-pilot/companion-policy.js');
  const mod={exports:{}};
  vm.runInNewContext(fs.readFileSync(filename,'utf8'),{module:mod,require(key){
    if(key!=='node:module')throw Error('POLICY_IMPORT');
    return {createRequire(p){
      if(p!=='/app/apps/api/package.json')throw Error('POLICY_ROOT');
      return createRequire(path.resolve(__dirname,'../../package.json'));
    }};
  }},{filename});
  return input=>!/(realtime-calls|subscription-trials|chat-provider-grants|account-deletions|otp|payments)/.test(input.pathname)
    &&mod.exports.companionPolicy(input);
}
const safe=e=>/^[A-Z0-9_]{3,64}$/.test(e?.code)?e.code:'STAGE_FAILED';
function send(res,status,data){
  if(!res.headersSent)res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});
  res.end(JSON.stringify(data));
}
function fail(res,status=403,code='STAGE_FORBIDDEN'){
  send(res,status,{error:{code,message:status===401?'请重新选择体验账号。':'预发布环境请求未完成。'}});
}
function sessions(db){
  const sessions=new Map();
  function drop(user){if(user){sessions.delete(user.access_token);sessions.delete(user.refresh_token);}}
  function issue(account_id,slot){
    for(const old of sessions.values())if(old.expires_at<=Date.now())drop(old);
    const token=()=>crypto.randomBytes(32).toString('base64url');
    const auth={access_token:token(),refresh_token:token(),expires_at:Date.now()+ttl,expires_in:ttl/1000};
    const user={account_id,slot,...auth};
    sessions.set(auth.access_token,user);sessions.set(auth.refresh_token,user);
    return auth;
  }
  const resolve=(token,kind='access_token')=>{
    const s=sessions.get(token);
    if(s?.expires_at<=Date.now()){drop(s);return;}
    if(s&&s[kind]===token)return s;
  };
  return {resolve,async open(slot){return issue(await db.ensureAccount(slot),slot);},
    renew(ref,logout){const u=resolve(ref,'refresh_token');if(!u)return;drop(u);return logout?{logged_out:true}:issue(u.account_id,u.slot);}};
}
function stageSlot(mode,smoke,{slot,dialogue}){
  if(!Number.isSafeInteger(slot)||slot<1||slot>98)return;
  if(mode==='test')return slot<=12?slot+76:slot>=89?slot:undefined;
  if(mode!=='live'||dialogue!=='kimi-k3-v9')return;
  if(smoke)return slot>=9&&slot<=12?slot+47:undefined;
  return slot<=8?slot:undefined;
}
async function run(mode,smoke=false){
  const port=mode==='live'?39127:39126;
  const origin='http://127.0.0.1:'+port;
  const server=http.createServer();
  const warming=(req,res)=>fail(res,503,'STAGE_STARTING');
  server.on('request',warming);
  await new Promise((ok,bad)=>server.once('error',bad).listen(port,'127.0.0.1',ok));
  let db;
  try{
    process.env.NODE_ENV='development';
    process.env.QIYU_THREE_CHARACTERS='enabled';
    process.env.QIYU_THREE_CHARACTER_EMAIL_ROLLOUT='enabled';
    // Candidate files are immutable. Keep earlier bundles for verification.
    fs.mkdirSync(stage,{recursive:true});
    const web=await prepareWeb({origin,out:fs.mkdtempSync(path.join(stage,'web-')),kimi:mode==='live'});
    const {book,config}=providers(mode);
    db=await startDatabase({dir:path.join(stage,'database'),engine:'postgres'});
    const auth=sessions(mode==='live'?{ensureAccount:slot=>db.ensureAccount(slot,'kimi-k3-v9')}:db);
    const app=createApp({...config,store:new PostgresStore({pool:db.pool}),publicProfile:'email-companion',
      emailSessionReader:{resolveSession(token){const user=auth.resolve(token);return user?{account_id:user.account_id,has_trial_access:false}:null;}},
      publicRequestPolicy:policy(),summaryEnabled:false,mediaStore:{},imageStore:{},
      featureFlags:{LLM_CHAT:true,TEXT_MODERATION:true}});
    const close=()=>server.close(()=>db.close().then(()=>process.exit(0)));
    process.once('SIGTERM',close);process.once('SIGINT',close);
    const lifespan=mode==='live'?24*3600*1000:3600*1000;
    const until=Date.now()+lifespan;
    setTimeout(close,lifespan).unref();
    // Local owner-only shutdown marker. Do not expose an administrative
    // route, kill unrelated listeners or stop the user's Docker Desktop.
    const stop=path.join(stage,mode+'-'+process.pid+'-'+until+'.stop');
    const watch=setInterval(()=>{if(fs.existsSync(stop)){clearInterval(watch);close();}},1500);
    watch.unref();
    async function handle(req,res){
      if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!==new URL(origin).host||!req.url.startsWith('/')||req.url.startsWith('//'))return fail(res);
      if(await web(req,res))return;
      if(!sameOrigin(req,origin))return fail(res);
      const u=new URL(req.url,origin);
      if(u.origin!==origin)return fail(res);
      const p=u.pathname;
      if(p==='/__stage/status'&&req.method==='GET')return send(res,200,{mode,engine:db.engine,until,
        ...(mode==='live'?{dialogue:'kimi-k3-v9',smoke}:{}),...book.status()});
      if(p==='/__stage/session'&&req.method==='POST'&&req.headers['x-qiyu-stage']==='web'){
        const key=stageSlot(mode,smoke,await readObject(req,1024));
        if(!key)return fail(res);
        return send(res,200,await auth.open(key));
      }
      if(!p.startsWith(route+'/'))return fail(res,404);
      if([route+'/auth/email-sessions/logout',route+'/auth/email-sessions/refresh'].includes(p)&&req.method==='POST'){
        const {refresh_token}=await readObject(req,2048);
        const result=auth.renew(refresh_token,p.endsWith('/logout'));
        return result?send(res,200,result):fail(res,401,'AUTH_REQUIRED');
      }
      const user=auth.resolve(req.headers.authorization?.replace(/^Bearer /i,''));
      const stream=req.method==='GET'&&p.startsWith(route+'/conversation-streams/');
      if(!user&&!stream)return fail(res,401,'AUTH_REQUIRED');
      req.url=p.slice(base.length)+u.search;
      require('./audit.cjs').observe(db,user,req,res,mode);
      request.run({slot:user?.slot},()=>app.emit('request',req,res));
    }
    server.off('request',warming);
    server.on('request',(req,res)=>handle(req,res).catch(e=>{
      console.error('STAGE_API',safe(e));
      fail(res,[400,403,404,413,415].includes(e.status)?e.status:503,safe(e));
    }));
    console.log('STAGE_READY',origin,mode,db.engine,path.basename(stop));
    return {server,close};
  }catch(e){server.close();if(db)await db.close();throw e;}
}
if(require.main===module){
  const mode=process.argv[2];
  if(!['live','test'].includes(mode))throw Error('STAGE_MODE_REQUIRED');
  run(mode,process.argv[3]==='--smoke').catch(e=>{console.error('STAGE_STARTUP',safe(e),/^[A-Z0-9_]{3,64}$/.test(e.message)?e.message:'');process.exitCode=1;});
}
module.exports={policy,sessions,run,stageSlot};
